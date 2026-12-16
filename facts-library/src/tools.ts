import { z } from 'zod'
import type { Sql } from './db.js'
import {
    DECISION_KINDS,
    DECISION_STATUSES,
    DecisionTargetSchema,
    EXPOSURE_LEVELS,
    FACT_KINDS,
    MAX_ACTIVE_ALWAYS_DECISIONS,
    UpsertDecisionSchema,
    evaluateDecisions,
    listDecisions,
    setDecisionStatus,
    upsertDecision,
} from './decisions.js'
import { DEFAULT_DOCS_REPO, type GitReader, assertSafeRepoPath } from './git.js'
import { JOB_QUEUES, type JobScheduler } from './jobs.js'
import {
    SettleDocChangeInputSchema,
    SettleDocSectionInputSchema,
    SettleFactsInputSchema,
    VerificationError,
    verifyAndSettleDocChange,
    verifyAndSettleDocSection,
    verifyAndSettleFacts,
} from './verify.js'

export interface ToolContext {
    actor: string
}

export interface FactsTool<TInput = unknown, TOutput = unknown> {
    name: string
    title: string
    description: string
    inputSchema: z.ZodType<TInput>
    execute: (input: TInput, ctx: ToolContext) => Promise<TOutput>
}

const FACT_CODE_RE = /^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/

const ListDecisionsInputSchema = z.strictObject({
    status: z.enum(DECISION_STATUSES).optional(),
    kind: z.enum(DECISION_KINDS).optional(),
})

const SetDecisionStatusInputSchema = z.strictObject({
    id: z.string().regex(/^D-[0-9]{3,}$/, 'Decision ID must match D-001 format'),
    status: z.enum(DECISION_STATUSES),
})

const QueryFactsInputSchema = z.strictObject({
    q: z.string().trim().max(200).optional(),
    fact_type: z.enum(['surface', 'prerequisite', 'procedure', 'behavior']).optional(),
    kind: z.enum(FACT_KINDS).optional(),
    exposure: z.enum(EXPOSURE_LEVELS).optional(),
    status: z.enum(['proposed', 'active', 'contested', 'removed']).optional().default('active'),
    label: z.string().trim().max(80).optional(),
    limit: z.number().int().min(1).max(100).optional().default(25),
})

const EnqueueJobInputSchema = z.strictObject({
    queue: z.enum(JOB_QUEUES),
    payload: z.record(z.string(), z.unknown()).optional().default({}),
    priority: z.number().int().min(0).max(1000).optional(),
    domain_slug: z.string().regex(SLUG_RE).optional(),
    scope_label: z.string().trim().max(200).optional(),
})

const ContestFactInputSchema = z.strictObject({
    code: z.string().regex(FACT_CODE_RE, 'Fact code must match SRF/FCT/PRQ/PRC-DOMAIN-0001 format'),
    reason: z.string().trim().min(3).max(1000),
})

const QueueTargetedDocFixInputSchema = z.strictObject({
    domain_slug: z.string().regex(SLUG_RE, 'domain_slug must match ^[a-z0-9][a-z0-9-]*$'),
    fact_codes: z.array(z.string().regex(FACT_CODE_RE)).min(1).max(2),
    target_path: z.string().trim().min(1).max(400).optional(),
    target_repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional().default(DEFAULT_DOCS_REPO),
    note: z.string().trim().max(1000).optional(),
})

const ControlWorkQueueInputSchema = z.strictObject({
    action: z.enum(['pause', 'resume', 'prioritize', 'cancel', 'status']),
    job_id: z.number().int().positive().optional(),
})

interface FactQueryRow {
    id: string | number
    code: string
    canonical_key: string
    fact_type: string
    kind: (typeof FACT_KINDS)[number]
    internal_name: string
    public_name: string
    summary: string
    exposure: string
    release_stage: string
    feature_flags: string[]
    status: string
    last_seen_sha: string
}

export function createFactsTools(deps: {
    sql: Sql
    jobs: JobScheduler
    git: GitReader
}): FactsTool<any, any>[] {
    const { sql, jobs, git } = deps

    const listDecisionsTool: FactsTool<z.infer<typeof ListDecisionsInputSchema>> = {
        name: 'list_decisions',
        title: 'List repository Decisions',
        description:
            'List Facts Library Decisions (`entrypoint`, `grouping`, `rule`). Decisions start `proposed` when discovered by an agent, then become `active` once reviewed, or `rejected`/`superseded`. Inspect `proposed` and `active` decisions before proposing new ones so you update existing IDs rather than creating duplicates.',
        inputSchema: ListDecisionsInputSchema,
        async execute(input) {
            const decisions = await listDecisions(sql, input)
            return { count: decisions.length, decisions }
        },
    }

    const resolveDecisionsTool: FactsTool<z.infer<typeof DecisionTargetSchema>> = {
        name: 'resolve_decisions',
        title: 'Resolve Triggered Decisions for a target',
        description:
            'Evaluate active Triggered Decisions for a fact or source file (`code`, `kind`, `canonical_key`, `labels`, `paths`). Call this BEFORE proposing or editing facts or entrypoints in an area. Tier 1 (`tier: "matched"`) returns matching rule bodies, deterministic `applied` labels/exposure/release_stage, and any equal-priority `conflicts` (conflicts block settlement until priorities or triggers are disambiguated). Tier 2 (`tier: "cold_start_index"`) returns a 1-line catalog when no domain decision matched.',
        inputSchema: DecisionTargetSchema,
        async execute(target) {
            const active = await listDecisions(sql, { status: 'active' })
            return evaluateDecisions(target, active)
        },
    }

    const upsertDecisionTool: FactsTool<z.infer<typeof UpsertDecisionSchema>> = {
        name: 'upsert_decision',
        title: 'Propose or update a Decision',
        description: `Create or edit a Decision (\`D-001\`..\`D-999\`) with full revision history. Agent proposals MUST leave \`status\` as \`"proposed"\` unless a human explicitly asked to activate. Deterministic rules enforced on write: (1) glob patterns allow \`*\` (single segment) and \`**\` (multi-segment) up to 8 wildcards; (2) active \`grouping\`/\`rule\` decisions require at least one selective trigger; (3) active \`entrypoint\` decisions require \`triggers.paths\` or non-empty \`body_md\` naming the exact runtime wiring files; (4) at most ${MAX_ACTIVE_ALWAYS_DECISIONS} active decisions may set \`triggers.always: true\`.`,
        inputSchema: UpsertDecisionSchema,
        async execute(input, ctx) {
            const decision = await upsertDecision(sql, input, ctx.actor)
            return { decision }
        },
    }

    const setDecisionStatusTool: FactsTool<z.infer<typeof SetDecisionStatusInputSchema>> = {
        name: 'set_decision_status',
        title: 'Transition Decision status',
        description:
            'Transition an existing Decision to `active`, `proposed`, `rejected`, or `superseded`. Re-runs all deterministic trigger and `always: true` cap checks before activating and appends an immutable `decision_revisions` audit entry.',
        inputSchema: SetDecisionStatusInputSchema,
        async execute(input, ctx) {
            const decision = await setDecisionStatus(sql, input.id, input.status, ctx.actor)
            return { decision }
        },
    }

    const queryFactsTool: FactsTool<z.infer<typeof QueryFactsInputSchema>> = {
        name: 'query_facts',
        title: 'Search surfaces and behavioral facts',
        description:
            'Search stored surfaces, prerequisites, procedures, and behavioral facts using Postgres full-text search (`q`) and structured filters (`fact_type`, `kind`, `exposure`, `status`, `label`). Returns each fact with its assigned labels and source-code line pins so you can inspect existing canonical keys and codes before proposing changes.',
        inputSchema: QueryFactsInputSchema,
        async execute(input) {
            const clauses: string[] = [`f.status = $1`]
            const params: unknown[] = [input.status]

            if (input.q && input.q.length > 0) {
                params.push(input.q)
                clauses.push(`f.search_tsv @@ plainto_tsquery('simple', $${params.length})`)
            }
            if (input.fact_type) {
                params.push(input.fact_type)
                clauses.push(`f.fact_type = $${params.length}`)
            }
            if (input.kind) {
                params.push(input.kind)
                clauses.push(`f.kind = $${params.length}`)
            }
            if (input.exposure) {
                params.push(input.exposure)
                clauses.push(`f.exposure = $${params.length}`)
            }
            if (input.label) {
                params.push(input.label)
                clauses.push(
                    `exists (
                        select 1 from fact_labels fl
                        join labels l on l.id = fl.label_id
                        where fl.fact_id = f.id and l.slug = $${params.length}
                    )`
                )
            }
            params.push(input.limit)

            const { rows } = await sql.query<FactQueryRow>(
                `select f.id, f.code, f.canonical_key, f.fact_type, f.kind,
                        f.internal_name, f.public_name, f.summary, f.exposure,
                        f.release_stage, f.feature_flags, f.status, f.last_seen_sha
                 from facts f
                 where ${clauses.join(' and ')}
                 order by f.code asc
                 limit $${params.length}`,
                params
            )

            if (rows.length === 0) {
                return { count: 0, facts: [] }
            }

            const factIds = rows.map((r) => Number(r.id))
            const [{ rows: labelRows }, { rows: pinRows }] = await Promise.all([
                sql.query<{ fact_id: string | number; slug: string; tier: string }>(
                    `select fl.fact_id, l.slug, l.tier
                     from fact_labels fl
                     join labels l on l.id = fl.label_id
                     where fl.fact_id = any($1::bigint[])
                     order by l.slug asc`,
                    [factIds]
                ),
                sql.query<{
                    fact_id: string | number
                    repo: string
                    path: string
                    symbol: string
                    quote: string
                    start_line: number
                    end_line: number
                    commit_sha: string
                }>(
                    `select fact_id, repo, path, symbol, quote, start_line, end_line, commit_sha
                     from fact_pins
                     where fact_id = any($1::bigint[])
                     order by path asc, start_line asc`,
                    [factIds]
                ),
            ])

            const labelsByFact = new Map<number, Array<{ slug: string; tier: string }>>()
            for (const lr of labelRows) {
                const key = Number(lr.fact_id)
                const list = labelsByFact.get(key) ?? []
                list.push({ slug: lr.slug, tier: lr.tier })
                labelsByFact.set(key, list)
            }

            const pinsByFact = new Map<number, Array<Record<string, unknown>>>()
            for (const pr of pinRows) {
                const key = Number(pr.fact_id)
                const list = pinsByFact.get(key) ?? []
                list.push({
                    repo: pr.repo,
                    path: pr.path,
                    symbol: pr.symbol,
                    quote: pr.quote,
                    start_line: pr.start_line,
                    end_line: pr.end_line,
                    commit_sha: pr.commit_sha,
                })
                pinsByFact.set(key, list)
            }

            const facts = rows.map((r) => {
                const id = Number(r.id)
                return {
                    code: r.code,
                    canonical_key: r.canonical_key,
                    fact_type: r.fact_type,
                    kind: r.kind,
                    internal_name: r.internal_name,
                    public_name: r.public_name,
                    summary: r.summary,
                    exposure: r.exposure,
                    release_stage: r.release_stage,
                    feature_flags: r.feature_flags,
                    status: r.status,
                    last_seen_sha: r.last_seen_sha,
                    labels: labelsByFact.get(id) ?? [],
                    pins: pinsByFact.get(id) ?? [],
                }
            })

            return { count: facts.length, facts }
        },
    }

    const settleFactsTool: FactsTool<z.infer<typeof SettleFactsInputSchema>> = {
        name: 'settle_facts',
        title: 'Verify git source pins and settle facts transactionally',
        description:
            'Deterministically verify every fact pin quote verbatim against git lines at commit_sha, evaluate active Triggered Decisions (blocking on equal-priority conflicts or flag_gated without feature_flags), and settle repositories, labels, facts, fact_pins, fact_labels, and fact_changes in one Postgres transaction.',
        inputSchema: SettleFactsInputSchema,
        async execute(input, ctx) {
            return verifyAndSettleFacts(sql, git, input, ctx.actor)
        },
    }

    const settleDocSectionTool: FactsTool<z.infer<typeof SettleDocSectionInputSchema>> = {
        name: 'settle_doc_section',
        title: 'Verify fact citations and settle a Reference Markdown section',
        description:
            'Upsert a compiled Markdown Reference section (`overview`, `prerequisites`, `procedures`, `facts`) for a tracked domain. Deterministically requires `<!-- facts: ... -->` or `<!-- prerequisites: ... -->` HTML comments citing active stored fact codes.',
        inputSchema: SettleDocSectionInputSchema,
        async execute(input) {
            const section = await verifyAndSettleDocSection(sql, input)
            return { section }
        },
    }

    const settleDocChangeTool: FactsTool<z.infer<typeof SettleDocChangeInputSchema>> = {
        name: 'settle_doc_change',
        title: 'Verify and settle a targeted 1-to-2-gap posthog.com docs patch',
        description:
            'Record a surgical, fact-verified diff hunk against `PostHog/posthog.com` covering 1 to 2 related gaps or drifts. Deterministically verifies that every driving fact code is active and explicitly cited inside `patch_diff`.',
        inputSchema: SettleDocChangeInputSchema,
        async execute(input, ctx) {
            const docChange = await verifyAndSettleDocChange(sql, input, ctx.actor)
            return { doc_change: docChange }
        },
    }

    const contestFactTool: FactsTool<z.infer<typeof ContestFactInputSchema>> = {
        name: 'contest_fact',
        title: 'Mark a fact as contested for review',
        description:
            'Flag an existing surface or behavioral fact (`code`) as `contested` with a concrete reason and record an audit row in `fact_changes`. Contested facts surface in the Proposals inbox for human review.',
        inputSchema: ContestFactInputSchema,
        async execute(input, ctx) {
            return sql.withTransaction(async (tx) => {
                const { rows: existing } = await tx.query<{
                    id: string | number
                    code: string
                    status: string
                    summary: string
                }>(`select id, code, status, summary from facts where code = $1 for update`, [input.code])
                const row = existing[0]
                if (!row) {
                    throw new VerificationError(`Fact ${input.code} does not exist`)
                }
                const { rows: updated } = await tx.query<{
                    id: string | number
                    code: string
                    status: string
                    updated_by: string
                }>(
                    `update facts
                     set status = 'contested', updated_by = $2, updated_at = now()
                     where id = $1
                     returning id, code, status, updated_by`,
                    [row.id, ctx.actor]
                )
                await tx.query(
                    `insert into fact_changes (job_run_id, fact_id, change_kind, before_state, after_state, changed_by)
                     values (null, $1, 'updated', $2::jsonb, $3::jsonb, $4)`,
                    [
                        row.id,
                        JSON.stringify({ status: row.status }),
                        JSON.stringify({ status: 'contested', reason: input.reason }),
                        ctx.actor,
                    ]
                )
                return { fact: updated[0], reason: input.reason }
            })
        },
    }

    const queueTargetedDocFixTool: FactsTool<z.infer<typeof QueueTargetedDocFixInputSchema>> = {
        name: 'queue_targeted_doc_fix',
        title: 'Queue a 1-to-2-gap targeted posthog.com docs fix',
        description:
            'Enqueue an atomic `draft_docs_fix` unit in the Work Queue strictly scoped to 1 or 2 active fact codes against `PostHog/posthog.com`.',
        inputSchema: QueueTargetedDocFixInputSchema,
        async execute(input, ctx) {
            if (input.target_path) {
                assertSafeRepoPath(input.target_path)
            }
            const uniqueCodes = [...new Set(input.fact_codes)]
            const { rows } = await sql.query<{ code: string }>(
                `select code from facts where code = any($1::text[]) and status = 'active'`,
                [uniqueCodes]
            )
            const found = new Set(rows.map((r) => r.code))
            const missing = uniqueCodes.filter((c) => !found.has(c))
            if (missing.length > 0) {
                throw new VerificationError(`Cannot queue doc fix for unknown or non-active facts: ${missing.join(', ')}`)
            }

            const scopeLabel = `${uniqueCodes.join(' & ')}${input.target_path ? ` in ${input.target_path}` : ''}`
            const job = await jobs.enqueue(
                'draft_docs_fix',
                {
                    domain_slug: input.domain_slug,
                    fact_codes: uniqueCodes,
                    target_repo: input.target_repo,
                    ...(input.target_path ? { target_path: input.target_path } : {}),
                    ...(input.note ? { note: input.note } : {}),
                },
                ctx.actor,
                { domainSlug: input.domain_slug, scopeLabel }
            )
            return { job }
        },
    }

    const controlWorkQueueTool: FactsTool<z.infer<typeof ControlWorkQueueInputSchema>> = {
        name: 'control_work_queue',
        title: 'Control the single-worker Work Queue pool',
        description:
            'Inspect or control the sequential single-worker pool (`status`, `pause`, `resume`, `prioritize` a queued job to run next, or `cancel` a queued/running job).',
        inputSchema: ControlWorkQueueInputSchema,
        async execute(input) {
            if (input.action === 'status') {
                return { pool: await jobs.getPoolState() }
            }
            if (input.action === 'pause') {
                return { pool: await jobs.pausePool(true) }
            }
            if (input.action === 'resume') {
                return { pool: await jobs.pausePool(false) }
            }
            if (!input.job_id) {
                throw new VerificationError(`Action "${input.action}" requires job_id`)
            }
            if (input.action === 'prioritize') {
                const job = await jobs.prioritizeJob(input.job_id)
                if (!job) throw new VerificationError(`Queued job #${input.job_id} not found`)
                return { job, pool: await jobs.getPoolState() }
            }
            const job = await jobs.cancelJob(input.job_id)
            if (!job) throw new VerificationError(`Active or queued job #${input.job_id} not found`)
            return { job, pool: await jobs.getPoolState() }
        },
    }

    const enqueueJobTool: FactsTool<z.infer<typeof EnqueueJobInputSchema>> = {
        name: 'enqueue_job',
        title: 'Enqueue an atomic Work Queue job',
        description:
            'Enqueue an atomic job unit (`propose_entrypoints`, `discover_surfaces`, `crawl_behavior`, `compile_reference`, `replay_diffs`, `draft_docs_fix`, `daily_dump`) into the single-worker FIFO Work Queue.',
        inputSchema: EnqueueJobInputSchema,
        async execute(input, ctx) {
            const job = await jobs.enqueue(input.queue, input.payload, ctx.actor, {
                priority: input.priority,
                domainSlug: input.domain_slug,
                scopeLabel: input.scope_label,
            })
            return { job }
        },
    }

    return [
        listDecisionsTool,
        resolveDecisionsTool,
        upsertDecisionTool,
        setDecisionStatusTool,
        queryFactsTool,
        settleFactsTool,
        settleDocSectionTool,
        settleDocChangeTool,
        contestFactTool,
        queueTargetedDocFixTool,
        controlWorkQueueTool,
        enqueueJobTool,
    ]
}
