import type { SqlTx } from './db.js'
import type { Inventory, Scope } from './inventory.js'

export async function retire(tx: SqlTx, ids: string[], actor: string) {
    if (!ids.length) return
    // Keep the previous pins and code. They document what was removed.
    await tx.query(
        `with gone as (
        select id,status from facts where (id=any($1::bigint[]) or parent_surface_id=any($1::bigint[]))
        and status<>'removed' for update
    ), retired as (
        update facts f set status='removed',removed_at=now(),updated_by=$2,updated_at=now()
        from gone where f.id=gone.id returning f.id,gone.status
    ) insert into fact_changes(fact_id,change_kind,before_state,after_state,changed_by)
        select id,'removed',jsonb_build_object('status',status),'{"status":"removed"}'::jsonb,$2 from retired`,
        [ids, actor]
    )
}

async function retireMissing(tx: SqlTx, slug: string, keys: string[], actor: string) {
    const { rows } = await tx.query<{ fact_id: string }>(
        `update candidates set disposition='removed' where domain_slug=$1
        and not(identity=any($2::text[])) and disposition<>'removed' returning fact_id`,
        [slug, keys]
    )
    await retire(
        tx,
        rows.flatMap((r) => (r.fact_id ? [r.fact_id] : [])),
        actor
    )
}

// Replaying unchanged registrations keeps the reviewer’s decision, even if line numbers move.
export async function storeInventory(
    tx: SqlTx,
    slug: string,
    scope: Scope,
    sha: string,
    scan: Inventory,
    actor: string
) {
    await tx.query(`insert into labels(slug,tier,updated_by) values($1,'platform',$2) on conflict do nothing`, [
        slug,
        actor,
    ])
    const previous = await tx.query<{ context_hash: string | null }>(
        'select context_hash from inventories where domain_slug=$1 for update',
        [slug]
    )
    const changed = !!previous.rows.length && previous.rows[0]?.context_hash !== (scan.contextHash ?? null)
    await tx.query(
        `insert into inventories(domain_slug,scope,source_sha,files,issues,context_hash) values($1,$2::jsonb,$3,$4,$5,$6)
        on conflict(domain_slug) do update set scope=excluded.scope,source_sha=excluded.source_sha,
        files=excluded.files,issues=excluded.issues,context_hash=excluded.context_hash,scanned_at=now()`,
        [slug, JSON.stringify(scope), sha, scan.files, scan.issues, scan.contextHash ?? null]
    )
    if (!scan.issues.length && scan.candidates.length)
        await retireMissing(
            tx,
            slug,
            scan.candidates.map((c) => c.key),
            actor
        )
    await tx.query(
        `with refreshed as (
        insert into candidates as old(domain_slug,identity,details)
        select $1, c->>'key', c from jsonb_array_elements($2::jsonb) c
        on conflict(domain_slug,identity) do update set details=excluded.details,
        suggestion_job_id=case when $3 or old.details<>excluded.details then null else old.suggestion_job_id end,
        suggestion=case when $3 or old.details<>excluded.details then null else old.suggestion end,
        disposition=
            case when $3 or old.disposition='removed' or (old.details - 'start_line' - 'end_line' #- '{input,start_line}' #- '{input,end_line}') <>
                (excluded.details - 'start_line' - 'end_line' #- '{input,start_line}' #- '{input,end_line}') then 'pending' else old.disposition end
        returning fact_id,disposition
    ) update facts set needs_recheck=true where id in
        (select fact_id from refreshed where disposition='pending')`,
        [slug, JSON.stringify(scan.candidates), changed]
    )
}
