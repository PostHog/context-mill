import type { SqlTx } from './db.js'
import type { Candidate } from './inventory.js'
import { IncompleteJob } from './jobs.js'
import { VerificationError } from './settlement-schema.js'

type Approved = { id: string; code: string; details: Candidate }

// Related names are private search leads until an operator approves each one.
// Preserve the whole dependency set even if the model cites only a subset.
export async function relatedCandidates(sql: SqlTx, domain: string, code: string) {
    const {
        rows: [registered],
    } = await sql.query<{ keys: string[] }>(
        `select array_agg(distinct member order by member) as keys
         from candidates selected join facts f on f.id=selected.fact_id
         join discovery_leads lead on lead.job_run_id=selected.approved_job_id and lead.identity=selected.identity
         join repositories docs on docs.slug='PostHog/posthog.com' and docs.bound_sha=lead.docs_sha
         cross join lateral unnest(lead.related) member
         where f.code=$2 and selected.domain_slug=$1`,
        [domain, code]
    )
    const keys = registered?.keys ?? []
    if (!keys.length) return []
    if (keys.length > 11) throw new IncompleteJob('This comparison needs more pins than one claim can hold.')
    const { rows } = await sql.query<Approved>(
        `select f.id,f.code,c.details from candidates c join facts f on f.id=c.fact_id
           join inventories i on i.domain_slug=c.domain_slug
           join repositories r on r.slug='PostHog/posthog' and r.bound_sha=i.source_sha
           join labels l on l.slug=c.domain_slug and l.tracked
           join fact_labels fl on fl.label_id=l.id and fl.fact_id=f.id
           where c.domain_slug=$1 and c.identity=any($2::text[]) and c.disposition='public'
             and c.decided_by is not null and f.exposure='public' and f.status='active' and f.fact_type='surface'
             and f.last_seen_sha=i.source_sha and not f.needs_recheck and not f.docs_stale
             and f.release_stage='ga' and not f.is_plan_gated and not f.is_cloud_only and cardinality(f.feature_flags)=0
             and not f.requires_reproduction and f.public_name=c.details->>'name'
             and exists (select 1 from fact_pins p where p.fact_id=f.id and p.commit_sha=i.source_sha
                 and p.path=c.details->>'path' and p.quote=c.details->>'quote')
           order by c.identity for share of f,c,l,r`,
        [domain, keys]
    )
    if (rows.length !== keys.length) throw new IncompleteJob('Review all related surfaces before using a comparison.')
    return rows
}

export async function saveDependencies(
    tx: SqlTx,
    domain: string,
    surface: string,
    claims: string[],
    expected: string[]
) {
    const peers = await relatedCandidates(tx, domain, surface)
    if (JSON.stringify(peers.map((p) => p.code)) !== JSON.stringify(expected))
        throw new IncompleteJob('The comparison changed. Check the sources again.')
    await tx.query(
        'delete from claim_dependencies where fact_id in (select id from facts where code=any($1::text[]))',
        [claims]
    )
    if (peers.length)
        await tx.query(
            `insert into claim_dependencies(fact_id,surface_id)
        select id,member from facts cross join unnest($2::bigint[]) member where code=any($1::text[])`,
            [claims, peers.map((p) => p.id)]
        )
}

export async function requireDependencies(tx: SqlTx, domain: string, claims: string[]) {
    const result = await tx.query(
        `select d.surface_id from claim_dependencies d join facts child on child.id=d.fact_id
          join facts s on s.id=d.surface_id left join candidates c on c.fact_id=s.id and c.domain_slug=$1
          join repositories r on r.slug='PostHog/posthog'
          where child.code=any($2::text[]) and (
            c.disposition is distinct from 'public' or c.decided_by is null or s.status<>'active' or s.exposure<>'public'
            or s.last_seen_sha is distinct from r.bound_sha or s.needs_recheck or s.docs_stale or s.requires_reproduction
            or cardinality(s.feature_flags)>0 or s.is_plan_gated or s.is_cloud_only or s.release_stage<>'ga'
            or not exists(select from fact_pins p where p.fact_id=s.id and p.commit_sha=r.bound_sha
                and p.path=c.details->>'path' and p.quote=c.details->>'quote')
            or not exists(select from fact_labels fl join labels l on l.id=fl.label_id
                where fl.fact_id=s.id and l.slug=$1 and l.tracked))`,
        [domain, claims]
    )
    if (result.rows.length) throw new VerificationError('A related surface needs a current public approval.')
}
