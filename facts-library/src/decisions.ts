import { decisionRevision, enforceRestrictions } from './access-policy.js'
import type { Sql, SqlTx } from './db.js'
import {
    DecisionApplySchema,
    DecisionTriggersSchema,
    DecisionValidationError,
    MAX_ACTIVE_ALWAYS_DECISIONS,
    UpsertDecisionSchema,
    type DecisionKind,
    type DecisionRow,
    type DecisionStatus,
    type DecisionTriggers,
    type UpsertDecisionInput,
} from './decisions-schema.js'
import { hasSelectiveTrigger } from './decisions-triggers.js'

export * from './decisions-schema.js'
export { evaluateDecisions } from './decisions-evaluate.js'
export { matchGlob } from './decisions-triggers.js'

function assertActivatable(
    kind: DecisionKind,
    status: DecisionStatus,
    triggers: DecisionTriggers,
    bodyMd: string
): void {
    if (status !== 'active') return
    if ((kind === 'grouping' || kind === 'rule') && !hasSelectiveTrigger(triggers)) {
        throw new DecisionValidationError(
            `Cannot activate ${kind} decision without at least one trigger (id_patterns, kinds, labels, paths, key_patterns, or always: true)`
        )
    }
    if (kind === 'entrypoint' && !triggers.paths?.length && bodyMd.trim().length === 0) {
        throw new DecisionValidationError(
            'Cannot activate entrypoint decision without trigger paths or non-empty body_md entrypoint guidance'
        )
    }
}

async function assertAlwaysBudget(
    tx: SqlTx,
    id: string,
    status: DecisionStatus,
    triggers: DecisionTriggers
): Promise<void> {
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
    const { rows } = await sql.query<DecisionRow>(
        `select * from decisions
         where ($1::text is null or status=$1) and ($2::text is null or kind=$2)
         order by case status when 'proposed' then 0 when 'active' then 1 when 'rejected' then 2 else 3 end,
                  priority desc, id asc`,
        [filter.status ?? null, filter.kind ?? null]
    )
    return rows.map(hydrateDecisionRow)
}

async function applyLabels(tx: SqlTx, decision: DecisionRow, actor: string) {
    if (decision.status !== 'active') return
    const { add_labels, label_tier } = decision.apply
    for (const slug of add_labels ?? []) {
        await tx.query(
            label_tier
                ? `insert into labels (slug, tier, updated_by)
                   values ($1, $2, $3)
                   on conflict (slug) do update set tier = excluded.tier, updated_by = excluded.updated_by, updated_at = now()`
                : `insert into labels (slug, tier, updated_by)
                   values ($1, $2, $3)
                   on conflict (slug) do nothing`,
            [slug, label_tier ?? 'product', actor]
        )
    }
}

export async function upsertDecision(sql: Sql, input: UpsertDecisionInput, actor: string): Promise<DecisionRow> {
    const parsed = UpsertDecisionSchema.parse(input)
    assertActivatable(parsed.kind, parsed.status, parsed.triggers, parsed.body_md)

    return sql.withTransaction(async (tx) => {
        if (parsed.status === 'active') await tx.query('lock table decisions in share row exclusive mode')
        await assertAlwaysBudget(tx, parsed.id, parsed.status, parsed.triggers)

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
             where excluded.status <> 'proposed' or decisions.status = 'proposed'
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
        if (!saved)
            throw new DecisionValidationError(`Decision ${parsed.id} has already been reviewed. Propose a new ID.`)
        const hydrated = hydrateDecisionRow(saved)
        if (parsed.status === 'active') await enforceRestrictions(tx, actor)
        await applyLabels(tx, hydrated, actor)
        await recordDecisionRevision(tx, hydrated, actor)
        return hydrated
    })
}

export async function setDecisionStatus(
    sql: Sql,
    id: string,
    status: DecisionStatus,
    actor: string,
    revision?: string
): Promise<DecisionRow> {
    return sql.withTransaction(async (tx) => {
        await tx.query('lock table decisions in share row exclusive mode')
        const { rows: existingRows } = await tx.query<DecisionRow>(`select * from decisions where id = $1 for update`, [
            id,
        ])
        const existing = existingRows[0]
        if (!existing) {
            throw new DecisionValidationError(`Decision ${id} does not exist`)
        }
        const hydratedExisting = hydrateDecisionRow(existing)
        if (revision !== undefined && decisionRevision(hydratedExisting) !== revision) {
            throw new DecisionValidationError('Proposal changed. Refresh Proposals before approving.')
        }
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
        if (existing.status === 'active' || updated.status === 'active') await enforceRestrictions(tx, actor)
        await applyLabels(tx, updated, actor)
        await recordDecisionRevision(tx, updated, actor)
        return updated
    })
}
