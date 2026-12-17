import { createHash } from 'node:crypto'
import type { SqlTx } from './db.js'
import { evaluateDecisions } from './decisions-evaluate.js'
import { type DecisionRow, type DecisionTarget, EXPOSURE_LEVELS } from './decisions-schema.js'

type Exposure = (typeof EXPOSURE_LEVELS)[number]

// Compare the same fields that the operator saw, under the decision write lock.
export function decisionRevision(row: DecisionRow) {
    const { id, kind, status, title, priority, triggers, apply, scope_summary, body_md } = row
    return createHash('sha256')
        .update(JSON.stringify({ id, kind, status, title, priority, triggers, apply, scope_summary, body_md }))
        .digest('hex')
}

export function stricter(left: Exposure, right: Exposure) {
    return EXPOSURE_LEVELS.indexOf(left) > EXPOSURE_LEVELS.indexOf(right) ? left : right
}

// A parent's restriction applies to every child. A future relaxation needs fresh evidence.
export async function restrictFamily(tx: SqlTx, ids: string[], level: Exposure, actor: string) {
    if (!ids.length || level === 'public') return
    const { rows } = await tx.query<{ code: string }>(
        `with restricted as (
        update facts set exposure=case
                when exposure='internal' or $2='internal' then 'internal'
                when exposure='staff_only' or $2='staff_only' then 'staff_only'
                when cardinality(feature_flags)>0 then 'flag_gated' else 'internal' end,
            needs_recheck=case when $2 in ('staff_only','internal') then false else needs_recheck end,
            updated_at=now()
        where (id=any($1::bigint[]) or parent_surface_id=any($1::bigint[])) and status<>'removed'
        returning id,code,exposure
    ) insert into fact_changes (fact_id,change_kind,after_state,changed_by)
        select id, 'updated',jsonb_build_object('code',code,'exposure',exposure),$3 from restricted
        returning after_state->>'code' as code`,
        [ids, level, actor]
    )
    const codes = rows.map((r) => r.code)
    await tx.query('delete from doc_sections where fact_codes && $1::text[]', [codes])
    await tx.query("update doc_changes set status='archived' where status='ready' and fact_codes && $1::text[]", [
        codes,
    ])
}

// Removing a high-priority rule can uncover a previously overridden restriction.
// Re-evaluate the winners without ever automatically relaxing a recorded access check.
export async function enforceRestrictions(tx: SqlTx, actor: string) {
    const { rows: rules } = await tx.query<DecisionRow>(
        "select * from decisions where status='active' and apply ? 'set_exposure'"
    )
    if (!rules.some((rule) => rule.apply.set_exposure !== 'public')) return
    const { rows } = await tx.query<
        DecisionTarget & { id: string; exposure: Exposure }
    >(`select f.id,f.code,f.canonical_key,f.kind,f.exposure,
        array(select distinct path from fact_pins where fact_id=f.id) paths,
        array(select l.slug from labels l join fact_labels fl on l.id=fl.label_id
            left join decisions d on d.id=fl.decision_id
            where fl.fact_id=f.id and (fl.decision_id is null or d.status='active')) labels
        from facts f where f.status<>'removed' for update`)
    const groups = new Map<Exposure, string[]>()
    for (const fact of rows) {
        const { applied, conflicts } = evaluateDecisions(fact, rules)
        const level = conflicts.some((c) => c.field === 'set_exposure') ? 'internal' : applied.exposure
        if (!level || stricter(fact.exposure, level) === fact.exposure) continue
        if (!groups.has(level)) groups.set(level, [])
        groups.get(level)!.push(fact.id)
    }
    for (const [level, ids] of groups) await restrictFamily(tx, ids, level, actor)
}
