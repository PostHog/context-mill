import { z } from 'zod'
import type { Sql } from './db.js'
import { listDecisions } from './decisions.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import type { JobHandlerContext, JobScheduler } from './jobs.js'
import type { FactsTool } from './tools.js'
import {
    verifyAndSettleDocChange,
    verifyAndSettleDocSection,
} from './verify.js'

export class AgentConfigError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'AgentConfigError'
    }
}

export interface LlmToolCall {
    id: string
    name: string
    arguments: Record<string, unknown>
}

export interface LlmTurnMessage {
    role: 'system' | 'user' | 'assistant' | 'tool'
    content: string
    toolCalls?: LlmToolCall[]
    toolCallId?: string
    toolName?: string
}

export interface LlmResponse {
    text: string
    toolCalls: LlmToolCall[]
}

export interface LlmClient {
    provider: string
    complete(params: {
        messages: LlmTurnMessage[]
        tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>
        signal?: AbortSignal
    }): Promise<LlmResponse>
}

function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
    const raw = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
    const { $schema: _ignored, ...rest } = raw
    return rest
}

export function buildAnthropicMessages(messages: LlmTurnMessage[]): {
    system: string
    anthropicMessages: Array<Record<string, unknown>>
} {
    const systemParts = messages.filter((m) => m.role === 'system').map((m) => m.content)
    const anthropicMessages: Array<Record<string, unknown>> = []
    for (const m of messages) {
        if (m.role === 'system') continue
        if (m.role === 'user') {
            const prev = anthropicMessages[anthropicMessages.length - 1]
            if (prev && prev.role === 'user') {
                if (Array.isArray(prev.content)) {
                    ;(prev.content as Array<Record<string, unknown>>).push({ type: 'text', text: m.content })
                } else {
                    prev.content = `${String(prev.content)}\n\n${m.content}`
                }
            } else {
                anthropicMessages.push({ role: 'user', content: m.content })
            }
        } else if (m.role === 'assistant') {
            const blocks: Array<Record<string, unknown>> = []
            if (m.content) blocks.push({ type: 'text', text: m.content })
            for (const tc of m.toolCalls ?? []) {
                blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments })
            }
            if (blocks.length > 0) {
                anthropicMessages.push({ role: 'assistant', content: blocks })
            }
        } else if (m.role === 'tool') {
            const toolBlock = {
                type: 'tool_result',
                tool_use_id: m.toolCallId ?? 'tool',
                content: m.content,
            }
            const prev = anthropicMessages[anthropicMessages.length - 1]
            if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
                ;(prev.content as Array<Record<string, unknown>>).push(toolBlock)
            } else {
                anthropicMessages.push({ role: 'user', content: [toolBlock] })
            }
        }
    }
    return { system: systemParts.join('\n\n'), anthropicMessages }
}

async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('Job cancelled')
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        const onAbort = () => {
            clearTimeout(timer)
            reject(new Error('Job cancelled'))
        }
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

function createAnthropicClient(apiKey: string, baseUrl: string, model: string): LlmClient {
    return {
        provider: `anthropic:${model}`,
        async complete({ messages, tools, signal }) {
            const { system, anthropicMessages } = buildAnthropicMessages(messages)
            const endpoint = `${baseUrl.replace(/\/$/, '')}/v1/messages`
            const payload = JSON.stringify({
                model,
                max_tokens: 8192,
                system,
                messages: anthropicMessages,
                tools: tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: t.inputSchema,
                })),
            })

            let res: Response | null = null
            for (let attempt = 0; attempt < 3; attempt += 1) {
                res = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        'x-api-key': apiKey,
                        'anthropic-version': '2023-06-01',
                    },
                    body: payload,
                    signal,
                })
                if (res.ok || (res.status !== 429 && res.status !== 529 && res.status !== 503)) {
                    break
                }
                if (attempt < 2) {
                    const retryAfter = Number(res.headers.get('retry-after'))
                    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
                        ? Math.min(retryAfter * 1000, 15_000)
                        : (attempt + 1) * 2500
                    await sleepWithSignal(waitMs, signal)
                }
            }
            if (!res || !res.ok) {
                const detail = res ? (await res.text()).slice(0, 500) : 'No response'
                throw new Error(`Anthropic API error (${res?.status ?? 0}): ${detail}`)
            }
            const body = (await res.json()) as {
                content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>
            }
            const textParts: string[] = []
            const toolCalls: LlmToolCall[] = []
            for (const block of body.content ?? []) {
                if (block.type === 'text' && block.text) textParts.push(block.text)
                if (block.type === 'tool_use' && block.id && block.name) {
                    toolCalls.push({ id: block.id, name: block.name, arguments: block.input ?? {} })
                }
            }
            return { text: textParts.join('\n'), toolCalls }
        },
    }
}

function createOpenAiCompatClient(url: string, apiKey: string | undefined, model: string, providerLabel: string): LlmClient {
    return {
        provider: `${providerLabel}:${model}`,
        async complete({ messages, tools, signal }) {
            const payloadMessages: Array<Record<string, unknown>> = messages.map((m) => {
                if (m.role === 'assistant' && m.toolCalls?.length) {
                    return {
                        role: 'assistant',
                        content: m.content || null,
                        tool_calls: m.toolCalls.map((tc) => ({
                            id: tc.id,
                            type: 'function',
                            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
                        })),
                    }
                }
                if (m.role === 'tool') {
                    return {
                        role: 'tool',
                        tool_call_id: m.toolCallId ?? 'tool',
                        content: m.content,
                    }
                }
                return { role: m.role, content: m.content }
            })

            const headers: Record<string, string> = { 'content-type': 'application/json' }
            if (apiKey) headers.authorization = `Bearer ${apiKey}`

            const endpoint = url.endsWith('/chat/completions')
                ? url
                : `${url.replace(/\/$/, '')}/chat/completions`

            const res = await fetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    model,
                    messages: payloadMessages,
                    tools: tools.map((t) => ({
                        type: 'function',
                        function: { name: t.name, description: t.description, parameters: t.inputSchema },
                    })),
                }),
                signal,
            })
            if (!res.ok) {
                throw new Error(`LLM gateway error (${res.status}): ${(await res.text()).slice(0, 500)}`)
            }
            const body = (await res.json()) as {
                choices?: Array<{
                    message?: {
                        content?: string | null
                        tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>
                    }
                }>
            }
            const msg = body.choices?.[0]?.message
            const toolCalls: LlmToolCall[] = []
            for (const tc of msg?.tool_calls ?? []) {
                if (!tc.function?.name) continue
                let parsedArgs: Record<string, unknown> = {}
                try {
                    parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {}
                } catch {
                    parsedArgs = {}
                }
                toolCalls.push({
                    id: tc.id ?? `call_${toolCalls.length + 1}`,
                    name: tc.function.name,
                    arguments: parsedArgs,
                })
            }
            return { text: msg?.content ?? '', toolCalls }
        },
    }
}

export function resolveEnvLlmClient(env: NodeJS.ProcessEnv = process.env): LlmClient | null {
    if (env.LLM_GATEWAY_URL) {
        const model = env.LLM_MODEL || 'claude-sonnet-4-6'
        return createOpenAiCompatClient(
            env.LLM_GATEWAY_URL,
            env.LLM_GATEWAY_API_KEY || env.OPENAI_API_KEY,
            model,
            'gateway'
        )
    }
    if (env.ANTHROPIC_API_KEY) {
        const baseUrl = env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
        const model = env.ANTHROPIC_MODEL || 'claude-sonnet-4-6'
        return createAnthropicClient(env.ANTHROPIC_API_KEY, baseUrl, model)
    }
    if (env.GEMINI_API_KEY) {
        const model = env.GEMINI_MODEL || 'gemini-2.5-flash'
        return createOpenAiCompatClient(
            'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
            env.GEMINI_API_KEY,
            model,
            'gemini'
        )
    }
    return null
}

export function createReadOnlyGitTools(git: GitReader): FactsTool<any, any>[] {
    const listFilesSchema = z.strictObject({
        sha: z.string().regex(/^[0-9a-f]{40}$/),
        path_prefix: z.string().trim().max(300).optional(),
        repo: z.string().trim().max(120).optional(),
    })

    const readFileSchema = z.strictObject({
        sha: z.string().regex(/^[0-9a-f]{40}$/),
        path: z.string().trim().min(1).max(400),
        start_line: z.number().int().min(1),
        end_line: z.number().int().min(1),
        repo: z.string().trim().max(120).optional(),
    })

    const searchRepoSchema = z.strictObject({
        sha: z.string().regex(/^[0-9a-f]{40}$/),
        pattern: z.string().trim().min(1).max(200),
        paths: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
        repo: z.string().trim().max(120).optional(),
    })

    return [
        {
            name: 'list_repo_files',
            title: 'List files in git repo at SHA',
            description: 'List repository file paths at a pinned 40-hex commit SHA, optionally under a relative path_prefix.',
            inputSchema: listFilesSchema,
            async execute(input) {
                const files = await git.listFilesAtSha(input.sha, input.path_prefix, input.repo)
                return { count: files.length, files: files.slice(0, 300), truncated: files.length > 300 }
            },
        },
        {
            name: 'read_repo_file',
            title: 'Read numbered source lines at SHA',
            description:
                'Read 1-indexed source lines [start_line..end_line] from a file at a pinned 40-hex commit SHA. Returns compact "<line>: <text>" numbered lines; copy exact text WITHOUT the "<line>: " prefix for pin quotes.',
            inputSchema: readFileSchema,
            async execute(input) {
                const slice = await git.readLinesAtSha(input.sha, input.path, input.start_line, input.end_line, input.repo)
                return {
                    repo: slice.repo,
                    path: slice.path,
                    sha: slice.sha,
                    startLine: slice.startLine,
                    endLine: slice.endLine,
                    totalLines: slice.totalLines,
                    numbered_lines: slice.lines.map((l) => `${l.line}: ${l.text}`).join('\n'),
                }
            },
        },
        {
            name: 'search_repo',
            title: 'Search repository files at SHA',
            description: 'Fixed-string search across files at a pinned 40-hex commit SHA.',
            inputSchema: searchRepoSchema,
            async execute(input) {
                const matches = await git.searchAtSha(input.sha, input.pattern, input.paths, input.repo)
                return { count: matches.length, matches }
            },
        },
    ]
}

export async function runAgentToolLoop(params: {
    client: LlmClient | null
    tools: FactsTool<any, any>[]
    systemPrompt: string
    userPrompt: string
    actor: string
    maxTurns?: number
    signal?: AbortSignal
    logLabel?: string
}): Promise<{ provider: string; turns: number; toolCallsExecuted: number; finalText: string }> {
    const { client, tools, systemPrompt, userPrompt, actor, maxTurns = 16, signal, logLabel } = params
    if (!client) {
        throw new AgentConfigError(
            'LLM_UNCONFIGURED: Set ANTHROPIC_API_KEY, GEMINI_API_KEY, or LLM_GATEWAY_URL to run autonomous extraction. You can settle verified facts directly via POST /mcp (settle_facts).'
        )
    }

    const toolSpecs = tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: toJsonSchema(t.inputSchema),
    }))
    const toolByName = new Map(tools.map((t) => [t.name, t]))

    const messages: LlmTurnMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
    ]

    let turns = 0
    let toolCallsExecuted = 0
    let finalText = ''

    while (turns < maxTurns) {
        if (signal?.aborted) throw new Error('Job cancelled')
        turns += 1
        const response = await client.complete({ messages, tools: toolSpecs, signal })
        finalText = response.text

        if (logLabel) {
            const callSummary = response.toolCalls.map((c) => c.name).join(', ') || 'done'
            console.log(`[agent] ${logLabel} turn ${turns}/${maxTurns} -> ${callSummary}`)
        }

        if (response.toolCalls.length === 0) {
            break
        }

        messages.push({ role: 'assistant', content: response.text, toolCalls: response.toolCalls })

        for (const call of response.toolCalls) {
            if (signal?.aborted) throw new Error('Job cancelled')
            const tool = toolByName.get(call.name)
            let outputText: string
            if (!tool) {
                outputText = JSON.stringify({ error: `Unknown tool: ${call.name}` })
            } else {
                const parsed = tool.inputSchema.safeParse(call.arguments)
                if (!parsed.success) {
                    outputText = JSON.stringify({
                        error: 'Validation failed',
                        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
                    })
                    if (logLabel) {
                        console.log(`[agent] ${logLabel} validation error (${call.name}): ${outputText.slice(0, 240)}`)
                    }
                } else {
                    try {
                        const out = await tool.execute(parsed.data, { actor })
                        outputText = JSON.stringify(out)
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err)
                        outputText = JSON.stringify({ error: msg })
                        if (logLabel) {
                            console.log(`[agent] ${logLabel} tool error (${call.name}): ${msg.slice(0, 240)}`)
                        }
                    }
                }
            }
            toolCallsExecuted += 1
            messages.push({
                role: 'tool',
                toolCallId: call.id,
                toolName: call.name,
                content: outputText.slice(0, 24_000),
            })
        }
    }

    return { provider: client.provider, turns, toolCallsExecuted, finalText }
}

async function compileDomainDeterministically(
    sql: Sql,
    domainSlug: string,
    ctx: JobHandlerContext
): Promise<Record<string, unknown>> {
    await ctx.setStep('load_facts')
    const { rows: labelRows } = await sql.query<{ id: string | number; slug: string }>(
        `select id, slug from labels where slug = $1`,
        [domainSlug]
    )
    if (!labelRows[0]) {
        throw new Error(`Domain "${domainSlug}" not found`)
    }
    const labelId = Number(labelRows[0].id)

    const { rows: facts } = await sql.query<{
        code: string
        fact_type: string
        kind: string
        public_name: string
        internal_name: string
        summary: string
        exposure: string
        release_stage: string
        feature_flags: string[]
        last_seen_sha: string
    }>(
        `select f.code, f.fact_type, f.kind, f.public_name, f.internal_name, f.summary,
                f.exposure, f.release_stage, f.feature_flags, f.last_seen_sha
         from facts f
         join fact_labels fl on fl.fact_id = f.id
         where fl.label_id = $1 and f.status = 'active'
         order by f.fact_type asc, f.code asc`,
        [labelId]
    )

    if (facts.length === 0) {
        return { domain_slug: domainSlug, sections_compiled: 0, note: 'No active facts to compile' }
    }

    await ctx.setStep('compile_sections')
    const sourceSha = facts[0]!.last_seen_sha
    const prereqs = facts.filter((f) => f.fact_type === 'prerequisite')
    const procs = facts.filter((f) => f.fact_type === 'procedure')
    const behaviors = facts.filter((f) => f.fact_type === 'behavior')
    const surfaces = facts.filter((f) => f.fact_type === 'surface')

    const toBuild: Array<{
        section_key: string
        section_kind: 'prerequisites' | 'procedures' | 'facts'
        position: number
        heading: string
        items: typeof facts
    }> = []

    if (prereqs.length > 0) {
        toBuild.push({
            section_key: 'prerequisites',
            section_kind: 'prerequisites',
            position: 0,
            heading: 'Prerequisites',
            items: prereqs,
        })
    }
    if (procs.length > 0) {
        toBuild.push({
            section_key: 'procedures',
            section_kind: 'procedures',
            position: 1,
            heading: 'Procedures',
            items: procs,
        })
    }
    const factItems = behaviors.length > 0 ? behaviors : surfaces
    if (factItems.length > 0) {
        toBuild.push({
            section_key: 'verified-facts',
            section_kind: 'facts',
            position: 2,
            heading: behaviors.length > 0 ? 'Verified Behaviors' : 'Mapped Surfaces',
            items: factItems.slice(0, 50),
        })
    }

    await ctx.setStep('verify_citations')
    const compiledKeys: string[] = []
    for (const sec of toBuild) {
        const codes = sec.items.map((i) => i.code)
        const tag = sec.section_kind === 'prerequisites' ? 'prerequisites' : 'facts'
        const lines = sec.items.map((i, idx) => {
            const gate =
                i.exposure === 'flag_gated'
                    ? ` (flag: \`${i.feature_flags.join(', ')}\`)`
                    : i.release_stage !== 'ga'
                      ? ` (${i.release_stage})`
                      : ''
            const prefix = sec.section_kind === 'procedures' ? `${idx + 1}.` : '-'
            return `${prefix} \`${i.public_name}\`${gate}: ${i.summary || i.internal_name} <!-- ${tag}: ${i.code} -->`
        })
        const bodyMd = lines.join('\n')
        await ctx.setStep('settle_tx')
        await verifyAndSettleDocSection(sql, {
            domain_slug: domainSlug,
            section_key: sec.section_key,
            section_kind: sec.section_kind,
            position: sec.position,
            heading: sec.heading,
            body_md: bodyMd,
            fact_codes: codes,
            source_sha: sourceSha,
        })
        compiledKeys.push(sec.section_key)
    }

    return {
        domain_slug: domainSlug,
        sections_compiled: compiledKeys.length,
        section_keys: compiledKeys,
        source_sha: sourceSha,
    }
}

export interface AgentDeps {
    sql: Sql
    git: GitReader
    tools: FactsTool<any, any>[]
    llmClient?: LlmClient | null
}

export const JOB_TOOL_ALLOWLIST = {
    propose_entrypoints: ['list_decisions', 'upsert_decision', 'list_repo_files', 'read_repo_file', 'search_repo'],
    discover_surfaces: [
        'list_decisions',
        'resolve_decisions',
        'query_facts',
        'settle_facts',
        'list_repo_files',
        'read_repo_file',
        'search_repo',
    ],
    crawl_behavior: [
        'list_decisions',
        'resolve_decisions',
        'query_facts',
        'settle_facts',
        'list_repo_files',
        'read_repo_file',
        'search_repo',
    ],
    compile_reference: ['query_facts', 'settle_doc_section'],
    replay_diffs: [
        'list_decisions',
        'resolve_decisions',
        'upsert_decision',
        'query_facts',
        'settle_facts',
        'list_repo_files',
        'read_repo_file',
        'search_repo',
    ],
    draft_docs_fix: ['query_facts', 'settle_doc_change', 'list_repo_files', 'read_repo_file', 'search_repo'],
} as const

export function registerJobHandlers(jobs: JobScheduler, deps: AgentDeps): void {
    const { sql, git, tools } = deps
    const getClient = () => (deps.llmClient !== undefined ? deps.llmClient : resolveEnvLlmClient())
    const allAgentTools = [...tools, ...createReadOnlyGitTools(git)]
    const toolsFor = (jobKind: keyof typeof JOB_TOOL_ALLOWLIST): FactsTool<any, any>[] => {
        const allowed = new Set<string>(JOB_TOOL_ALLOWLIST[jobKind])
        return allAgentTools.filter((t) => allowed.has(t.name))
    }

    const nextAvailableCodesHint = async (): Promise<string> => {
        const { rows } = await sql.query<{ code: string }>(`select code from facts`)
        const maxByPrefix = new Map<string, number>()
        for (const r of rows) {
            const m = r.code.match(/^((?:SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-)([0-9]+)$/)
            if (!m) continue
            const prefix = m[1]!
            const num = Number(m[2])
            if (num > (maxByPrefix.get(prefix) ?? 0)) maxByPrefix.set(prefix, num)
        }
        if (maxByPrefix.size === 0) return ''
        const items = [...maxByPrefix.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([prefix, max]) => `${prefix}${String(max + 1).padStart(4, '0')}`)
        return ` Next unused codes for new facts (never reuse an existing code for a different canonical_key): ${items.join(', ')}.`
    }

    const lastAutoRefreshMs = new Map<string, number>()
    const AUTO_REFRESH_COOLDOWN_MS = 2 * 60 * 1000

    const resolveBoundSha = async (repo: string): Promise<string> => {
        // Automatically fetch origin/<defaultBranch> on cooldown so jobs never run against stale checkouts,
        // without touching the user's local working tree or HEAD.
        const now = Date.now()
        const last = lastAutoRefreshMs.get(repo) ?? 0
        if (now - last >= AUTO_REFRESH_COOLDOWN_MS && git.hasRepo(repo)) {
            lastAutoRefreshMs.set(repo, now)
            try {
                const fetched = await git.fetchRepoOrigin(repo)
                await sql.query(
                    `insert into repositories (slug, default_branch, bound_ref, bound_sha, updated_at)
                     values ($1, $2, $3, $4, now())
                     on conflict (slug) do update set
                         default_branch = excluded.default_branch,
                         bound_ref = excluded.bound_ref,
                         bound_sha = excluded.bound_sha,
                         updated_at = now()`,
                    [repo, fetched.defaultBranch, fetched.ref, fetched.sha]
                )
                return fetched.sha
            } catch (err) {
                console.warn(
                    `[agent] auto-fetch skipped for ${repo}:`,
                    err instanceof Error ? err.message : String(err)
                )
            }
        }

        const { rows } = await sql.query<{ bound_ref: string | null }>(
            `select bound_ref from repositories where slug = $1`,
            [repo]
        )
        const ref = rows[0]?.bound_ref?.trim() || 'HEAD'
        try {
            return await git.resolveHeadSha(repo, ref)
        } catch {
            return git.resolveHeadSha(repo, 'HEAD')
        }
    }

    const resolveDocsSha = async (docsRepo = DEFAULT_DOCS_REPO): Promise<string | null> => {
        if (!git.hasRepo(docsRepo)) return null
        try {
            return await resolveBoundSha(docsRepo)
        } catch {
            return null
        }
    }

    jobs.register('propose_entrypoints', async (payload, ctx) => {
        const repo = typeof payload.repo === 'string' ? payload.repo : DEFAULT_MAIN_REPO
        const prefix = typeof payload.path_prefix === 'string' ? payload.path_prefix : undefined
        const focus = typeof payload.focus === 'string' ? payload.focus : undefined

        await ctx.setStep('scan_tree')
        const sha = typeof payload.sha === 'string' ? payload.sha : await resolveBoundSha(repo)
        const files = await git.listFilesAtSha(sha, prefix, repo)

        // Summarize directory structure generically so any repo tree is readable.
        const dirCounts = new Map<string, number>()
        for (const f of files) {
            const parts = f.split('/')
            const key = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0]!
            dirCounts.set(key, (dirCounts.get(key) ?? 0) + 1)
        }
        const topDirs = [...dirCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 40)
            .map(([dir, count]) => `${dir} (${count} files)`)

        await ctx.setStep('propose_rules')
        const run = await runAgentToolLoop({
            client: getClient(),
            tools: toolsFor('propose_entrypoints'),
            actor: 'agent@hogref.local',
            signal: ctx.signal,
            maxTurns: 16,
            logLabel: `job#${ctx.runId} propose_entrypoints`,
            systemPrompt: [
                'You map a repository\'s real runtime entrypoints (registries, routers, public function tables, CLI/API wiring) into HogRef Decisions.',
                'Step 1: Call list_decisions first so you see existing IDs and never create duplicates.',
                'Step 2: Use list_repo_files (with targeted path_prefix) and read_repo_file to verify real runtime wiring files. Skip tests and dead code.',
                'Step 3: Propose 2 to 6 high-signal Decisions with upsert_decision using status: "proposed".',
                '- For kind: "entrypoint", list concrete exact source file paths in triggers.paths (avoid broad globs) so each approved entrypoint creates bounded 1-file discover_surfaces tasks, and set apply: { add_labels: ["<domain-slug>"], label_tier: "platform" | "product" | "misc" }.',
                '- Use ONE canonical domain slug per Decision in apply.add_labels (for example ["hogql"], ["toolbar"], or ["posthog-cli"]). Never add sub-labels like "hogql-functions" or "hogql-limits".',
                '- Also propose a matching kind: "grouping" rule (with path globs like "dir/**") for any domain lacking one.',
                '- Use sequential D-001, D-002, ... IDs that do not collide with existing decisions.',
            ].join('\n'),
            userPrompt: [
                `Inspect repo ${repo} @ ${sha} (${files.length} files${prefix ? ` under ${prefix}` : ''}).`,
                focus ? `Operator focus: ${focus}.` : '',
                prefix
                    ? `Files under ${prefix}:\n${files.slice(0, 120).join('\n')}`
                    : `Top directories:\n${topDirs.join('\n')}`,
            ]
                .filter(Boolean)
                .join('\n\n'),
        })

        await ctx.setStep('dry_run_verify')
        const proposed = await listDecisions(sql, { status: 'proposed' })
        return { repo, sha, files_scanned: files.length, proposed_count: proposed.length, ...run }
    })

    jobs.register('discover_surfaces', async (payload, ctx) => {
        const repo = typeof payload.repo === 'string' ? payload.repo : DEFAULT_MAIN_REPO
        const entrypointPath = typeof payload.path === 'string' ? payload.path : undefined
        const decisionId = typeof payload.decision_id === 'string' ? payload.decision_id : undefined
        const domainSlug = typeof payload.domain_slug === 'string' ? payload.domain_slug : undefined

        await ctx.setStep('read_entrypoints')
        const sha = typeof payload.sha === 'string' ? payload.sha : await resolveBoundSha(repo)
        const activeEntrypoints = await listDecisions(sql, { status: 'active', kind: 'entrypoint' })
        const scopeFiles = entrypointPath ? [entrypointPath] : activeEntrypoints.flatMap((d) => d.triggers.paths ?? [])
        const codeHint = await nextAvailableCodesHint()

        await ctx.setStep('extract_1hop')
        const run = await runAgentToolLoop({
            client: getClient(),
            tools: toolsFor('discover_surfaces'),
            actor: 'agent@hogref.local',
            signal: ctx.signal,
            maxTurns: 16,
            logLabel: `job#${ctx.runId} discover_surfaces`,
            systemPrompt: [
                'You discover real 1-hop outward-facing surfaces from active entrypoint source files and settle them transactionally. Keep this pass fast: inventory surfaces only and leave docs_status as "unknown" (docs coverage runs later when a domain is tracked).',
                'Step 1: Call resolve_decisions for the target path(s) and query_facts for the domain (if known) to see existing codes and active rules.',
                'Step 2: Read the target file(s) with read_repo_file (if a glob path is given, expand with list_repo_files first). If a file is longer than 400 lines, read in slices.',
                'Step 3: Extract genuine user-facing surfaces (fact_type: "surface") wired in those files. Skip commented-out entries, internal-only helpers, and tests. Do not search the docs repo in this step.',
                'Step 4: Call settle_facts in batches of up to 25 surfaces per call.',
                '- Code format: SRF-<DOMAINPREFIX>-0001 (e.g. SRF-HQL-0001). Never reuse an existing code for a different surface.',
                '- Every pin MUST use exact 1-indexed start_line/end_line and a verbatim substring quote copied from read_repo_file WITHOUT the "<line>: " prefix.',
                '- Include a clear 1-line summary describing what the surface does.',
            ].join('\n'),
            userPrompt: `Discover 1-hop outward-facing surfaces in ${repo} @ ${sha}${decisionId ? ` for Decision ${decisionId}` : ''}${domainSlug ? ` (domain: ${domainSlug})` : ''}. Target entrypoint paths: ${scopeFiles.join(', ') || '(inspect active entrypoint decisions)'}.${codeHint}`,
        })

        await ctx.setStep('verify_pins')
        await ctx.setStep('settle_tx')
        return { repo, sha, decision_id: decisionId ?? null, paths: scopeFiles, ...run }
    })

    jobs.register('crawl_behavior', async (payload, ctx) => {
        const repo = typeof payload.repo === 'string' ? payload.repo : DEFAULT_MAIN_REPO
        const domainSlug = typeof payload.domain_slug === 'string' ? payload.domain_slug : 'unassigned'
        const targetPath = typeof payload.path === 'string' ? payload.path : undefined

        await ctx.setStep('git_slice')
        const sha = typeof payload.sha === 'string' ? payload.sha : await resolveBoundSha(repo)
        const docsSha = await resolveDocsSha(DEFAULT_DOCS_REPO)
        const codeHint = await nextAvailableCodesHint()

        await ctx.setStep('agent_extract')
        const run = await runAgentToolLoop({
            client: getClient(),
            tools: toolsFor('crawl_behavior'),
            actor: 'agent@hogref.local',
            signal: ctx.signal,
            maxTurns: 20,
            logLabel: `job#${ctx.runId} crawl_behavior`,
            systemPrompt: [
                'You extract concrete behavioral facts, prerequisites, and procedures for a tracked domain and verify their documentation coverage against PostHog/posthog.com.',
                'Step 1: Call query_facts(label: domainSlug, limit: 100) and resolve_decisions to see existing surfaces (SRF-*) and their exact codes and source pins.',
                'Step 2: Read the exact source file(s) in repo @ sha using read_repo_file to verify real limits, arity, lowering targets, flags, defaults, quirks, prerequisites (PRQ-*), procedures (PRC-*), and behaviors (FCT-*).',
                docsSha
                    ? `Step 3: Check ${DEFAULT_DOCS_REPO} @ ${docsSha} using search_repo and read_repo_file (pass repo: "${DEFAULT_DOCS_REPO}", sha: "${docsSha}") to determine real docs_status for each surface and behavior:\n  - "covered" when docs accurately document it (include docs_path, docs_line, short docs_excerpt).\n  - "miss" when undocumented OR when docs contradict code truth (include docs_path/docs_line/docs_excerpt of the wrong/outdated line if it exists, or omit docs_excerpt if completely absent).`
                    : 'Step 3: Leave docs_status as "unknown" because the docs repository is unavailable.',
                'Step 4: Settle verified facts via settle_facts (up to 25 per call).',
                '- Every non-surface fact (behavior, prerequisite, procedure) MUST set parent_surface_code to an active SRF-* surface code.',
                '- Also re-settle parent SRF-* surfaces (keeping their exact code and canonical_key) when updating their docs_status/docs_path/docs_line/docs_excerpt.',
                '- Copy every pin quote verbatim from read_repo_file WITHOUT the "<line>: " prefix, with exact 1-indexed start_line and end_line.',
            ].join('\n'),
            userPrompt: `Crawl behavioral facts and check docs coverage for tracked domain "${domainSlug}" in ${repo} @ ${sha}${targetPath ? ` scoped to ${targetPath}` : ''}.${docsSha ? ` Docs repo ${DEFAULT_DOCS_REPO} @ ${docsSha} is available.` : ''}${codeHint}`,
        })

        await ctx.setStep('verify_pins_and_rules')
        await ctx.setStep('settle_tx')
        return { repo, sha, domain_slug: domainSlug, path: targetPath ?? null, ...run }
    })

    jobs.register('compile_reference', async (payload, ctx) => {
        const domainSlug = typeof payload.domain_slug === 'string' ? payload.domain_slug : ''
        if (!domainSlug) {
            throw new Error('compile_reference requires payload.domain_slug')
        }
        const client = getClient()
        if (!client || payload.deterministic === true) {
            return compileDomainDeterministically(sql, domainSlug, ctx)
        }
        await ctx.setStep('load_facts')
        const run = await runAgentToolLoop({
            client,
            tools: toolsFor('compile_reference'),
            actor: 'agent@hogref.local',
            signal: ctx.signal,
            maxTurns: 12,
            logLabel: `job#${ctx.runId} compile_reference`,
            systemPrompt: [
                'You compile clean, structured Markdown Reference sections from active verified Postgres facts.',
                'Step 1: Call query_facts(label: domainSlug, limit: 100) to inspect all active surfaces, prerequisites, procedures, and behaviors along with their last_seen_sha.',
                'Step 2: Call settle_doc_section for each section (prerequisites, procedures, and logically grouped facts sections).',
                '- Every section MUST cite its backing active fact codes inside <!-- facts: CODE1, CODE2 --> or <!-- prerequisites: CODE1 --> comments and list those exact codes in fact_codes.',
                '- Pass the 40-hex source_sha from the loaded facts.',
                '- Keep prose terse and factual. Never invent claims not backed by loaded facts. Avoid em dashes, en dashes, and semicolons.',
            ].join('\n'),
            userPrompt: `Compile Reference sections for tracked domain "${domainSlug}".`,
        })
        await ctx.setStep('verify_citations')
        await ctx.setStep('settle_tx')
        return { domain_slug: domainSlug, ...run }
    })

    jobs.register('replay_diffs', async (payload, ctx) => {
        const repo = typeof payload.repo === 'string' ? payload.repo : DEFAULT_MAIN_REPO

        await ctx.setStep('pack_pr_range')
        const toSha = typeof payload.to_sha === 'string' ? payload.to_sha : await resolveBoundSha(repo)
        const { rows: repoRows } = await sql.query<{ last_processed_sha: string | null }>(
            `select last_processed_sha from repositories where slug = $1`,
            [repo]
        )
        const fromSha =
            typeof payload.from_sha === 'string'
                ? payload.from_sha
                : repoRows[0]?.last_processed_sha ?? toSha

        if (fromSha === toSha) {
            await ctx.setStep('settle_tx')
            return { repo, from_sha: fromSha, to_sha: toSha, commits: 0, status: 'up_to_date' }
        }

        const commits = await git.logRangeAtSha(fromSha, toSha, repo)
        const touchedFiles = [...new Set(commits.flatMap((c) => c.files))]

        await ctx.setStep('map_diff')
        const run = await runAgentToolLoop({
            client: getClient(),
            tools: toolsFor('replay_diffs'),
            actor: 'agent@hogref.local',
            signal: ctx.signal,
            maxTurns: 16,
            logLabel: `job#${ctx.runId} replay_diffs`,
            systemPrompt:
                'You replay merged repository commit ranges into updated code-verified facts. Call resolve_decisions and query_facts first, inspect touched files with read_repo_file, and settle changed facts with settle_facts using verbatim quotes.',
            userPrompt: `Replay ${repo} range ${fromSha}..${toSha} (${commits.length} commits, ${touchedFiles.length} files): ${touchedFiles.slice(0, 40).join(', ')}`,
        })

        await ctx.setStep('verify_pins_and_rules')
        await ctx.setStep('settle_tx')
        await sql.query(
            `insert into repositories (slug, last_processed_sha, updated_at)
             values ($1, $2, now())
             on conflict (slug) do update set last_processed_sha = excluded.last_processed_sha, updated_at = now()`,
            [repo, toSha]
        )
        return { repo, from_sha: fromSha, to_sha: toSha, commits: commits.length, touched_files: touchedFiles.length, ...run }
    })

    jobs.register('draft_docs_fix', async (payload, ctx) => {
        const domainSlug = typeof payload.domain_slug === 'string' ? payload.domain_slug : 'unassigned'
        const factCodes = Array.isArray(payload.fact_codes)
            ? payload.fact_codes.filter((c): c is string => typeof c === 'string')
            : []
        const targetRepo = typeof payload.target_repo === 'string' ? payload.target_repo : DEFAULT_DOCS_REPO
        const targetPath = typeof payload.target_path === 'string' ? payload.target_path : undefined

        await ctx.setStep('locate_doc_target')
        if (factCodes.length < 1 || factCodes.length > 4) {
            throw new Error('draft_docs_fix requires 1..4 fact_codes')
        }

        // Support pre-supplied patch_diff for deterministic verification & tests, or LLM agent drafting.
        if (typeof payload.patch_diff === 'string' && targetPath) {
            await ctx.setStep('patch_hunk')
            await ctx.setStep('verify_fact_citations')
            const saved = await verifyAndSettleDocChange(
                sql,
                {
                    domain_slug: domainSlug,
                    target_repo: targetRepo,
                    target_path: targetPath,
                    fact_codes: factCodes,
                    patch_diff: payload.patch_diff,
                    pr_brief_md: typeof payload.pr_brief_md === 'string' ? payload.pr_brief_md : '',
                },
                'agent@hogref.local',
                ctx.runId
            )
            return { doc_change_id: Number(saved.id), target_path: saved.target_path, fact_codes: saved.fact_codes }
        }

        const docsSha = await resolveDocsSha(targetRepo)
        await ctx.setStep('patch_hunk')
        const run = await runAgentToolLoop({
            client: getClient(),
            tools: toolsFor('draft_docs_fix'),
            actor: 'agent@hogref.local',
            signal: ctx.signal,
            maxTurns: 12,
            logLabel: `job#${ctx.runId} draft_docs_fix`,
            systemPrompt: [
                'You draft minimal surgical patches for PostHog/posthog.com strictly scoped to 1 or 2 verified fact codes without rewriting surrounding prose.',
                'Step 1: Call query_facts to inspect the driving fact_codes and their exact code pins.',
                docsSha
                    ? `Step 2: Locate and read the exact lines in ${targetRepo} @ ${docsSha} using search_repo / read_repo_file (repo: "${targetRepo}", sha: "${docsSha}").`
                    : 'Step 2: Use the provided target_path.',
                'Step 3: Call settle_doc_change with a minimal unified diff hunk (patch_diff) that explicitly cites every driving fact code inside <!-- facts: ... --> and a concise pr_brief_md.',
            ].join('\n'),
            userPrompt: `Draft a targeted docs fix in ${targetRepo}${docsSha ? ` @ ${docsSha}` : ''}${targetPath ? ` (${targetPath})` : ''} for domain "${domainSlug}" strictly covering facts: ${factCodes.join(', ')}.`,
        })

        await ctx.setStep('verify_fact_citations')
        return { domain_slug: domainSlug, target_repo: targetRepo, fact_codes: factCodes, ...run }
    })

    jobs.register('daily_dump', async (_payload, ctx) => {
        await ctx.setStep('snapshot')
        const [{ rows: f }, { rows: d }, { rows: l }, { rows: s }, { rows: c }] = await Promise.all([
            sql.query<{ count: number }>(`select count(*)::int as count from facts`),
            sql.query<{ count: number }>(`select count(*)::int as count from decisions`),
            sql.query<{ count: number }>(`select count(*)::int as count from labels`),
            sql.query<{ count: number }>(`select count(*)::int as count from doc_sections`),
            sql.query<{ count: number }>(`select count(*)::int as count from doc_changes`),
        ])
        return {
            snapshot_at: new Date().toISOString(),
            facts: Number(f[0]?.count ?? 0),
            decisions: Number(d[0]?.count ?? 0),
            labels: Number(l[0]?.count ?? 0),
            doc_sections: Number(s[0]?.count ?? 0),
            doc_changes: Number(c[0]?.count ?? 0),
        }
    })
}
