import { createHash } from 'node:crypto'
import type { SqlTx } from './db.js'
import { VerificationError } from './settlement-schema.js'
import type { FactsApp } from './route-input.js'

export const WORKER = 'worker@hogref.local'

export async function verifyWorker(tx: SqlTx, actor: string, id: number, queue: 'crawl_behavior' | 'draft_docs_fix') {
    if (actor !== WORKER) throw new VerificationError('Only a worker can supply a job ID.')
    const {
        rows: [job],
    } = await tx.query<{ domain_slug: string; payload: Record<string, unknown> }>(
        `select j.domain_slug,j.payload from job_runs j join labels l on l.slug=j.domain_slug
          where l.tracked and j.id=$1 and j.status='running' and j.queue=$2 for share of j,l`,
        [id, queue]
    )
    if (!job || job.payload.domain_slug !== job.domain_slug)
        throw new VerificationError('A matching running job is required.')
    return job
}

// A model-backed review has an immutable input. Operators may review its
// proposals, but cannot replace the worker's facts, search, or generated patch.
export async function forbidReplacement(tx: SqlTx, domains: string[], codes: string[] = []) {
    const { rows } = await tx.query(
        `select 1 from labels l where l.worker_managed and (l.slug=any($1::text[]) or exists (
            select from facts f join fact_labels fl on fl.fact_id=f.id
            where f.code=any($2::text[]) and fl.label_id=l.id
        )) for share`,
        [domains, codes]
    )
    if (rows.length)
        throw new VerificationError('This domain uses worker discovery. Use Proposals or request a worker check.')
}

export async function requireFrozenReview(tx: SqlTx, slug: string, sha: string, keys: string[]) {
    const { rows } = await tx.query(
        `select 1 from labels l join candidates c on c.domain_slug=l.slug
           left join discovery_passes p on p.job_run_id=c.suggestion_job_id
                and p.domain_slug=l.slug and p.source_sha=$2
          where l.slug=$1 and l.worker_managed and c.identity=any($3::text[]) and p.job_run_id is null limit 1`,
        [slug, sha, keys]
    )
    if (rows.length) throw new VerificationError('Finish a discovery pass on these candidates before reviewing them.')
}

export function registerLineage(app: FactsApp, sql: SqlTx) {
    app.get('/api/domains/:slug/passes/:id', async (c) => {
        const id = c.req.param('id')
        if (!/^[1-9][0-9]{0,15}$/.test(id)) return c.json({ error: 'Invalid job' }, 400)
        const {
            rows: [pass],
        } = await sql.query('select * from discovery_passes where domain_slug=$1 and job_run_id=$2', [
            c.req.param('slug'),
            id,
        ])
        c.header('Cache-Control', 'private, no-store')
        return pass ? c.json(pass) : c.json({ error: 'No frozen pass for this domain and job.' }, 404)
    })
    app.get('/api/domains/:slug/lineage', async (c) => {
        const args = [c.req.param('slug')]
        const [domain, passes, facts, drafts, jobs] = await Promise.all([
            sql.query(`select slug,tracked,updated_at from labels where slug=$1`, args),
            sql.query(
                `select job_run_id,source_sha,model,manifest_sha256,frozen_at,
                jsonb_array_length(answers) as total from discovery_passes where domain_slug=$1 order by job_run_id`,
                args
            ),
            sql.query(
                `select f.code,f.fact_type,parent.code as parent,c.identity,c.approved_job_id,
                       c.decided_by,latest.job_run_id,latest.changed_by,doc.job_run_id as docs_job_id,
                       doc.checked_by,doc.checked_at,f.requires_reproduction,f.docs_status
                    from facts f join fact_labels fl on fl.fact_id=f.id join labels l on l.id=fl.label_id
                    left join facts parent on parent.id=f.parent_surface_id
                    left join candidates c on c.fact_id=f.id and c.domain_slug=l.slug
                    left join doc_checks doc on doc.fact_id=f.id
                    left join lateral (select job_run_id,changed_by from fact_changes
                        where fact_id=f.id and after_state ? 'summary' order by id desc limit 1) latest on true
                    where l.slug=$1 order by f.code`,
                args
            ),
            sql.query(
                `select id,job_run_id,fact_codes,created_by,target_sha,target_path,status,created_at
                from doc_changes where domain_slug=$1 order by id`,
                args
            ),
            sql.query(
                `select id,queue,status,created_at,started_at,finished_at,step from job_runs
                where domain_slug=$1 order by id`,
                args
            ),
        ])
        c.header('Cache-Control', 'private, no-store')
        return c.json({
            domain: domain.rows[0] ?? null,
            passes: passes.rows,
            facts: facts.rows,
            drafts: drafts.rows,
            jobs: jobs.rows,
        })
    })
}

export function surfaceKey(slug: string, key: string) {
    const full = slug + ':' + key
    return full.length <= 240 ? full : slug + ':' + createHash('sha256').update(key).digest('hex')
}

export async function verifyProjection(
    tx: SqlTx,
    scope: { slug: string; keys: string[] },
    sha: string,
    rows: {
        canonical_key: string
        internal_name: string
        fact_type: string
        labels: string[]
        pins: { path: string; quote: string; start_line: number }[]
    }[]
) {
    const { slug, keys } = scope
    if (!slug || !Array.isArray(keys) || keys.length !== rows.length)
        throw new VerificationError('Expected one approval for each surface.')
    await requireFrozenReview(tx, slug, sha, keys)
    const { rows: pending } = await tx.query<{
        identity: string
        details: { name: string; path: string; quote: string; start_line: number }
    }>(
        `select c.identity,c.details from candidates c join inventories i using(domain_slug)
         where c.domain_slug=$1 and i.source_sha=$2 and c.identity=any($3::text[]) and c.disposition='pending' for update of c`,
        [slug, sha, keys]
    )
    const allowed = new Map(pending.map((c) => [surfaceKey(slug, c.identity), c.details]))
    for (const row of rows) {
        const info = allowed.get(row.canonical_key)
        if (
            row.fact_type !== 'surface' ||
            !row.labels.includes(slug) ||
            !info ||
            row.internal_name !== info.name ||
            !row.pins.some((p) => p.path === info.path && p.start_line === info.start_line && p.quote === info.quote)
        )
            throw new VerificationError('The projected surface is not the reviewed proposal.')
    }
}
