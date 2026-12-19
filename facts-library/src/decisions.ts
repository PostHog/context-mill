import { z } from 'zod'
import type { Sql, SqlTx } from './db.js'

export const MAX_ACTIVE_ALWAYS_DECISIONS = 5

export const FACT_KINDS = [
    'api',
    'ui',
    'settings',
    'mcp',
    'hogql',
    'ingest',
    'toolbar',
    'cdp',
    'cli',
    'rbac',
    'doc',
] as const

export const EXPOSURE_LEVELS = ['public', 'flag_gated', 'staff_only', 'internal'] as const
export const RELEASE_STAGES = ['alpha', 'beta', 'ga', 'deprecated'] as const
export const LABEL_TIERS = ['platform', 'product', 'misc', 'category'] as const
export const DISCOVERY_STAGES = ['intake', 'scope', 'interfaces', 'actions', 'review', 'evidence'] as const
export const DECISION_KINDS = ['entrypoint', 'grouping', 'rule'] as const
export const DECISION_STATUSES = ['proposed', 'active', 'rejected', 'superseded'] as const

export type DecisionKind = (typeof DECISION_KINDS)[number]
export type DecisionStatus = (typeof DECISION_STATUSES)[number]

const GlobPatternSchema = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => (s.match(/\*/g)?.length ?? 0) <= 8, 'Pattern may contain at most 8 wildcard (*) characters')

const LabelSlugSchema = z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Label slug must match ^[a-z0-9][a-z0-9-]*$')

export const DecisionTriggersSchema = z.strictObject({
    stages: z.array(z.enum(DISCOVERY_STAGES)).min(1).max(DISCOVERY_STAGES.length).optional(),
    match: z.enum(['any', 'all']).optional().default('any'),
    always: z.boolean().optional().default(false),
    id_patterns: z.array(GlobPatternSchema).max(32).optional(),
    kinds: z.array(z.enum(FACT_KINDS)).max(16).optional(),
    labels: z.array(LabelSlugSchema).max(32).optional(),
    paths: z.array(GlobPatternSchema).max(64).optional(),
    key_patterns: z.array(GlobPatternSchema).max(32).optional(),
})

export const DecisionApplySchema = z.strictObject({
    add_labels: z.array(LabelSlugSchema).max(16).optional(),
    label_tier: z.enum(LABEL_TIERS).optional(),
    set_exposure: z.enum(EXPOSURE_LEVELS).optional(),
    set_release_stage: z.enum(RELEASE_STAGES).optional(),
})

export const UpsertDecisionSchema = z.strictObject({
    id: z.string().regex(/^D-[0-9]{3,}$/, 'Decision ID must match D-001 format (^D-[0-9]{3,}$)'),
    title: z.string().trim().min(3).max(160),
    kind: z.enum(DECISION_KINDS),
    status: z.enum(DECISION_STATUSES).optional().default('proposed'),
    priority: z.number().int().min(0).max(1000).optional().default(50),
    scope_summary: z.string().trim().min(3).max(280),
    triggers: DecisionTriggersSchema.optional().default({ match: 'any', always: false }),
    apply: DecisionApplySchema.optional().default({}),
    body_md: z.string().max(16_000).optional().default(''),
})

export const DecisionTargetSchema = z.strictObject({
    stage: z.enum(DISCOVERY_STAGES).optional(),
    code: z.string().trim().optional(),
    kind: z.enum(FACT_KINDS).optional(),
    canonical_key: z.string().trim().optional(),
    labels: z.array(z.string().trim()).optional().default([]),
    paths: z.array(z.string().trim()).optional().default([]),
})

export type DecisionTriggers = z.infer<typeof DecisionTriggersSchema>
export type DecisionApply = z.infer<typeof DecisionApplySchema>
export type UpsertDecisionInput = z.input<typeof UpsertDecisionSchema>
export type DecisionTarget = z.infer<typeof DecisionTargetSchema>

export interface DecisionRow {
    id: string
    title: string
    kind: DecisionKind
    status: DecisionStatus
    priority: number
    scope_summary: string
    triggers: DecisionTriggers
    apply: DecisionApply
    body_md: string
    updated_by: string
    updated_at: string | Date
}

export interface DecisionConflict {
    field: 'set_exposure' | 'set_release_stage'
    priority: number
    decisions: [string, string]
    values: [string, string]
}

export interface AppliedLabel {
    slug: string
    tier: (typeof LABEL_TIERS)[number]
    decision_id: string
}

export interface DecisionResolution {
    tier: 'matched' | 'cold_start_index'
    matched: Array<{
        id: string
        title: string
        kind: DecisionKind
        priority: number
        scope_summary: string
        apply: DecisionApply
        body_md: string
    }>
    applied: {
        labels: AppliedLabel[]
        exposure?: (typeof EXPOSURE_LEVELS)[number]
        release_stage?: (typeof RELEASE_STAGES)[number]
    }
    conflicts: DecisionConflict[]
    catalog: Array<{
        id: string
        kind: DecisionKind
        title: string
        scope_summary: string
    }>
}

export class DecisionValidationError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'DecisionValidationError'
    }
}

function tokenizeGlob(pattern: string): string[] {
    const tokens: string[] = []
    for (let i = 0; i < pattern.length; i += 1) {
        if (pattern[i] === '*' && pattern[i + 1] === '*') {
            if (pattern[i + 2] === '/') {
                tokens.push('**/')
                i += 2
            } else {
                if (tokens[tokens.length - 1] !== '**') tokens.push('**')
                i += 1
            }
        } else if (pattern[i] === '*') {
            if (tokens[tokens.length - 1] !== '*' && tokens[tokens.length - 1] !== '**') tokens.push('*')
        } else {
            tokens.push(pattern[i]!)
        }
    }
    return tokens
}

export function matchGlob(pattern: string, value: string): boolean {
    const tokens = tokenizeGlob(pattern)
    const n = value.length
    let dp = new Array<boolean>(n + 1).fill(false)
    dp[0] = true

    for (const tok of tokens) {
        const next = new Array<boolean>(n + 1).fill(false)
        if (tok === '**') {
            let seen = false
            for (let j = 0; j <= n; j += 1) {
                seen = seen || Boolean(dp[j])
                next[j] = seen
            }
        } else if (tok === '**/') {
            let seen = false
            for (let j = 0; j <= n; j += 1) {
                if (dp[j]) {
                    next[j] = true
                    seen = true
                }
                if (j > 0 && seen && value[j - 1] === '/') {
                    next[j] = true
                }
            }
        } else if (tok === '*') {
            let run = false
            for (let j = 0; j <= n; j += 1) {
                if (j > 0 && value[j - 1] === '/') run = false
                run = run || Boolean(dp[j])
                next[j] = run
            }
        } else {
            for (let j = 1; j <= n; j += 1) {
                next[j] = Boolean(dp[j - 1]) && value[j - 1] === tok
            }
        }
        dp = next
    }
    return Boolean(dp[n])
}

function hasSelectiveTrigger(t: DecisionTriggers): boolean {
    return Boolean(
        t.always ||
        t.stages?.length ||
        t.id_patterns?.length ||
        t.kinds?.length ||
        t.labels?.length ||
        t.paths?.length ||
        t.key_patterns?.length
    )
}

function matchesTriggers(t: DecisionTriggers, target: DecisionTarget): boolean {
    if (t.always) return true
    const checks: boolean[] = []
    if (t.id_patterns?.length) {
        checks.push(Boolean(target.code && t.id_patterns.some((p) => matchGlob(p, target.code!))))
    }
    if (t.kinds?.length) {
        checks.push(Boolean(target.kind && t.kinds.includes(target.kind)))
    }
    if (t.labels?.length) {
        const set = new Set(target.labels)
        checks.push(t.labels.some((l) => set.has(l)))
    }
    if (t.paths?.length) {
        checks.push(target.paths.some((path) => t.paths!.some((p) => matchGlob(p, path))))
    }
    if (t.key_patterns?.length) {
        checks.push(Boolean(target.canonical_key && t.key_patterns.some((p) => matchGlob(p, target.canonical_key!))))
    }
    if (checks.length === 0) return Boolean(t.stages?.length)
    return t.match === 'all' ? checks.every(Boolean) : checks.some(Boolean)
}

export function evaluateDecisions(target: DecisionTarget, activeDecisions: DecisionRow[]): DecisionResolution {
    const sorted = [...activeDecisions]
        // Stage limits both matches and cold-start suggestions, even for always-on rules.
        .filter(
            (d) =>
                d.status === 'active' &&
                (!d.triggers.stages || (target.stage !== undefined && d.triggers.stages.includes(target.stage)))
        )
        .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))

    const matchedRows = sorted.filter((d) => matchesTriggers(d.triggers, target))
    const hasSpecificMatch = matchedRows.some((d) => !d.triggers.always)

    const seenLabels = new Map<string, AppliedLabel>()
    let exposureWinner: { value: (typeof EXPOSURE_LEVELS)[number]; priority: number; id: string } | undefined
    let stageWinner: { value: (typeof RELEASE_STAGES)[number]; priority: number; id: string } | undefined
    const conflicts: DecisionConflict[] = []

    for (const d of matchedRows) {
        const tier = d.apply.label_tier ?? 'product'
        for (const slug of d.apply.add_labels ?? []) {
            if (!seenLabels.has(slug)) {
                seenLabels.set(slug, { slug, tier, decision_id: d.id })
            }
        }
        if (d.apply.set_exposure) {
            if (!exposureWinner) {
                exposureWinner = { value: d.apply.set_exposure, priority: d.priority, id: d.id }
            } else if (
                exposureWinner.priority === d.priority &&
                exposureWinner.value !== d.apply.set_exposure
            ) {
                conflicts.push({
                    field: 'set_exposure',
                    priority: d.priority,
                    decisions: [exposureWinner.id, d.id],
                    values: [exposureWinner.value, d.apply.set_exposure],
                })
            }
        }
        if (d.apply.set_release_stage) {
            if (!stageWinner) {
                stageWinner = { value: d.apply.set_release_stage, priority: d.priority, id: d.id }
            } else if (
                stageWinner.priority === d.priority &&
                stageWinner.value !== d.apply.set_release_stage
            ) {
                conflicts.push({
                    field: 'set_release_stage',
                    priority: d.priority,
                    decisions: [stageWinner.id, d.id],
                    values: [stageWinner.value, d.apply.set_release_stage],
                })
            }
        }
    }

    const catalog = hasSpecificMatch
        ? []
        : sorted
              .filter((d) => !d.triggers.always)
              .map((d) => ({
                  id: d.id,
                  kind: d.kind,
                  title: d.title,
                  scope_summary: d.scope_summary,
              }))

    return {
        tier: hasSpecificMatch ? 'matched' : 'cold_start_index',
        matched: matchedRows.map((d) => ({
            id: d.id,
            title: d.title,
            kind: d.kind,
            priority: d.priority,
            scope_summary: d.scope_summary,
            apply: d.apply,
            body_md: d.body_md,
        })),
        applied: {
            labels: [...seenLabels.values()],
            ...(exposureWinner ? { exposure: exposureWinner.value } : {}),
            ...(stageWinner ? { release_stage: stageWinner.value } : {}),
        },
        conflicts,
        catalog,
    }
}

function assertActivatable(
    kind: DecisionKind,
    status: DecisionStatus,
    triggers: DecisionTriggers,
    bodyMd: string
): void {
    if (status !== 'active') return
    if ((kind === 'grouping' || kind === 'rule') && !hasSelectiveTrigger(triggers)) {
        throw new DecisionValidationError(
            `Cannot activate ${kind} decision without at least one trigger (stages, id_patterns, kinds, labels, paths, key_patterns, or always: true)`
        )
    }
    if (kind === 'entrypoint' && !triggers.paths?.length && bodyMd.trim().length === 0) {
        throw new DecisionValidationError(
            'Cannot activate entrypoint decision without trigger paths or non-empty body_md entrypoint guidance'
        )
    }
}

async function assertAlwaysBudget(tx: SqlTx, id: string, status: DecisionStatus, triggers: DecisionTriggers): Promise<void> {
    if (status !== 'active' || !triggers.always) return
    const { rows } = await tx.query<{ id: string }>(
        `select id from decisions
         where status = 'active'
           and id <> $1
           and coalesce((triggers->>'always')::boolean, false) = true
         for update`,
        [id]
    )
    if (rows.length >= MAX_ACTIVE_ALWAYS_DECISIONS) {
        throw new DecisionValidationError(
            `Active always:true decision cap (${MAX_ACTIVE_ALWAYS_DECISIONS}) reached (${rows.map((r) => r.id).join(', ')}). Supersede or narrow triggers first.`
        )
    }
}

async function recordDecisionRevision(tx: SqlTx, row: DecisionRow, actor: string): Promise<void> {
    await tx.query(
        `insert into decision_revisions (decision_id, title, status, priority, scope_summary, triggers, apply, body_md, changed_by)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)`,
        [
            row.id,
            row.title,
            row.status,
            row.priority,
            row.scope_summary,
            JSON.stringify(row.triggers),
            JSON.stringify(row.apply),
            row.body_md,
            actor,
        ]
    )
}

function hydrateDecisionRow(raw: DecisionRow): DecisionRow {
    return {
        ...raw,
        triggers: DecisionTriggersSchema.parse(raw.triggers ?? {}),
        apply: DecisionApplySchema.parse(raw.apply ?? {}),
    }
}

export async function listDecisions(
    sql: Sql,
    filter: { status?: DecisionStatus; kind?: DecisionKind } = {}
): Promise<DecisionRow[]> {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter.status) {
        params.push(filter.status)
        clauses.push(`status = $${params.length}`)
    }
    if (filter.kind) {
        params.push(filter.kind)
        clauses.push(`kind = $${params.length}`)
    }
    const where = clauses.length > 0 ? `where ${clauses.join(' and ')}` : ''
    const { rows } = await sql.query<DecisionRow>(
        `select * from decisions ${where}
         order by case status when 'proposed' then 0 when 'active' then 1 when 'rejected' then 2 else 3 end,
                  priority desc,
                  id asc`,
        params
    )
    return rows.map(hydrateDecisionRow)
}

export async function upsertDecision(sql: Sql, input: UpsertDecisionInput, actor: string): Promise<DecisionRow> {
    const parsed = UpsertDecisionSchema.parse(input)
    assertActivatable(parsed.kind, parsed.status, parsed.triggers, parsed.body_md)

    return sql.withTransaction(async (tx) => {
        await assertAlwaysBudget(tx, parsed.id, parsed.status, parsed.triggers)

        if (parsed.apply.add_labels?.length) {
            const explicitTier = parsed.apply.label_tier
            const tier = explicitTier ?? 'product'
            for (const slug of parsed.apply.add_labels) {
                await tx.query(
                    explicitTier
                        ? `insert into labels (slug, tier, updated_by)
                           values ($1, $2, $3)
                           on conflict (slug) do update set tier = excluded.tier, updated_by = excluded.updated_by, updated_at = now()`
                        : `insert into labels (slug, tier, updated_by)
                           values ($1, $2, $3)
                           on conflict (slug) do nothing`,
                    [slug, tier, actor]
                )
            }
        }

        const { rows } = await tx.query<DecisionRow>(
            `insert into decisions (id, title, kind, status, priority, scope_summary, triggers, apply, body_md, updated_by, updated_at)
             values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, now())
             on conflict (id) do update set
                 title = excluded.title,
                 kind = excluded.kind,
                 status = excluded.status,
                 priority = excluded.priority,
                 scope_summary = excluded.scope_summary,
                 triggers = excluded.triggers,
                 apply = excluded.apply,
                 body_md = excluded.body_md,
                 updated_by = excluded.updated_by,
                 updated_at = now()
             returning *`,
            [
                parsed.id,
                parsed.title,
                parsed.kind,
                parsed.status,
                parsed.priority,
                parsed.scope_summary,
                JSON.stringify(parsed.triggers),
                JSON.stringify(parsed.apply),
                parsed.body_md,
                actor,
            ]
        )
        const saved = rows[0]
        if (!saved) throw new Error(`Failed to upsert decision ${parsed.id}`)
        const hydrated = hydrateDecisionRow(saved)
        await recordDecisionRevision(tx, hydrated, actor)
        return hydrated
    })
}

export async function setDecisionStatus(
    sql: Sql,
    id: string,
    status: DecisionStatus,
    actor: string
): Promise<DecisionRow> {
    return sql.withTransaction(async (tx) => {
        const { rows: existingRows } = await tx.query<DecisionRow>(
            `select * from decisions where id = $1 for update`,
            [id]
        )
        const existing = existingRows[0]
        if (!existing) {
            throw new DecisionValidationError(`Decision ${id} does not exist`)
        }
        const hydratedExisting = hydrateDecisionRow(existing)
        assertActivatable(hydratedExisting.kind, status, hydratedExisting.triggers, hydratedExisting.body_md)
        await assertAlwaysBudget(tx, id, status, hydratedExisting.triggers)

        const { rows } = await tx.query<DecisionRow>(
            `update decisions
             set status = $2, updated_by = $3, updated_at = now()
             where id = $1
             returning *`,
            [id, status, actor]
        )
        const updated = hydrateDecisionRow(rows[0]!)
        await recordDecisionRevision(tx, updated, actor)
        return updated
    })
}
