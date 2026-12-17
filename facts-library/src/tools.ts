import { rootTools } from './lookout.js'
import { createGitReader } from './git.js'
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
import { JOB_QUEUES, type JobScheduler } from './jobs.js'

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
    queue: z.enum(JOB_QUEUES).exclude(['draft_docs_fix', 'daily_dump']),
    payload: z.record(z.string(), z.unknown()).optional().default({}),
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

export function createFactsTools(deps: { sql: Sql; jobs: JobScheduler }): FactsTool<any, any>[] {
    const { sql, jobs } = deps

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
                    start_line: number
                    end_line: number
                    commit_sha: string
                }>(
                    `select fact_id, repo, path, symbol, start_line, end_line, commit_sha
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

    const enqueueJobTool: FactsTool<z.infer<typeof EnqueueJobInputSchema>> = {
        name: 'enqueue_job',
        title: 'Enqueue a background crawl or replay job',
        description:
            'Enqueue a single-flight background job (`propose_entrypoints`, `discover_surfaces`, `crawl_behavior`, `replay_diffs`). Each queue runs stately single-flight so duplicate clicks or calls return the active queued run instead of racing concurrent workers.',
        inputSchema: EnqueueJobInputSchema,
        async execute(input, ctx) {
            const job = await jobs.enqueue(input.queue, input.payload, ctx.actor)
            return { job }
        },
    }

    return [
        ...rootTools(createGitReader()),
        listDecisionsTool,
        resolveDecisionsTool,
        upsertDecisionTool,
        setDecisionStatusTool,
        queryFactsTool,
        enqueueJobTool,
    ]
}
