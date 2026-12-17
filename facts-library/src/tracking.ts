import type { SqlTx } from './db.js'
import { VerificationError } from './settlement-schema.js'

export class TrackRequired extends VerificationError {
    constructor(slug?: string) {
        super(
            slug
                ? `Track ${slug} before writing to its catalog.`
                : 'Provide a tracked domain before writing to the catalog.'
        )
    }
}

// Lock in slug order until the caller commits. A rule adding another label is
// subject to exactly the same gate as an explicitly requested domain.
export async function requireTracked(tx: SqlTx, domains: Iterable<string>) {
    const slugs = [...new Set(domains)]
    if (!slugs.length) throw new TrackRequired()
    const { rows } = await tx.query<{ slug: string; id: string | number }>(
        'select id,slug from labels where tracked and slug=any($1::text[]) order by slug for share',
        [slugs]
    )
    const ids = new Map(rows.map((row) => [row.slug, row.id]))
    for (const slug of slugs) if (!ids.has(slug)) throw new TrackRequired(slug)
    return ids
}

export async function requireTrackedFact(tx: SqlTx, code: string) {
    const { rows } = await tx.query<{ slug: string }>(
        `select l.slug from facts f join fact_labels fl on fl.fact_id=f.id
         join labels l on l.id=fl.label_id where f.code=$1 order by l.slug`,
        [code]
    )
    await requireTracked(
        tx,
        rows.map((r) => r.slug)
    )
}

export async function startTracking(tx: SqlTx, slug: string, actor: string, workerManaged = false) {
    const { rows } = await tx.query<{ id: string | number; slug: string; tracked: boolean }>(
        `insert into labels(slug,tier,tracked,updated_by,worker_managed) values($1,'platform',true,$2,$3)
        on conflict(slug) do update set tracked=true,worker_managed=labels.worker_managed or excluded.worker_managed,updated_by=excluded.updated_by,updated_at=now()
        returning id,slug,tracked`,
        [slug, actor, workerManaged]
    )
    return rows[0]!
}

type Scheduled = { queue: string; payload: Record<string, unknown>; domain_slug: string | null }

export async function checkScheduledDomains(tx: SqlTx, jobs: Scheduled[]) {
    const domains = new Set<string>()
    for (const { queue, payload, domain_slug } of jobs) {
        const slug = payload.domain_slug ?? domain_slug
        if (domain_slug && domain_slug !== slug) throw new TrackRequired()
        if (!slug && ['propose_entrypoints', 'daily_dump', 'replay_diffs'].includes(queue)) continue
        if (typeof slug !== 'string' || !slug) throw new TrackRequired()
        domains.add(slug)
    }
    if (domains.size) await requireTracked(tx, domains)
}
