import type { SqlTx } from './db.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import { IncompleteJob } from './jobs.js'
import { checkPin } from './settlement.js'
import type { Pin } from './settlement-schema.js'

export async function checkedPins(sql: SqlTx, git: GitReader, id: string, code: string) {
    const { rows } = await sql.query<Pin & { bound_sha: string | null }>(
        `select p.repo,p.path,p.symbol,p.quote,p.start_line,p.end_line,p.commit_sha,r.bound_sha
         from fact_pins p join repositories r on p.repo=r.slug where p.fact_id=$1 order by p.id`,
        [id]
    )
    if (!rows.length) throw new IncompleteJob('Source evidence is missing for ' + code)
    const heads = new Map(rows.map((row) => [row.repo, row.bound_sha ?? '']))
    const pins: Pin[] = []
    for (const { bound_sha, ...pin } of rows) {
        if (!bound_sha || pin.repo === DEFAULT_DOCS_REPO)
            throw new IncompleteJob('Source binding unavailable for ' + code)
        try {
            await checkPin(git, pin, code, heads)
        } catch (e) {
            throw new IncompleteJob(e instanceof Error ? e.message : 'Source validation failed for ' + code)
        }
        pins.push(pin)
    }
    return pins
}

export type Claim = {
    code: string
    query: string
    aliases?: string[]
    summary: string
    source_sha?: string
    docs_sha?: string
    revision?: string
}

// Never apply a judgment to a replacement claim or to a newer checkout. The
// worker does all model calls before taking this short write lock.
export async function requireCurrentClaim(tx: SqlTx, claim: Claim, source: string, docs: string) {
    const { rows } = await tx.query(
        `select f.id from facts f
        join repositories src on src.slug=$1 and src.bound_sha=$2
        join repositories d on d.slug=$3 and d.bound_sha=$4
        join facts parent on parent.id=coalesce(f.parent_surface_id,f.id)
        where f.code=$5 and f.last_seen_sha=src.bound_sha and f.status='active' and not f.needs_recheck
          and parent.status='active' and not parent.needs_recheck and parent.last_seen_sha=src.bound_sha
          and f.exposure in ('public','flag_gated') and parent.exposure in ('public','flag_gated')
          and coalesce(nullif(f.summary,''),f.public_name)=$6
          and ($7::text is null or f.updated_at=$7::timestamptz)
        for update of f for share of parent,src,d`,
        [DEFAULT_MAIN_REPO, source, DEFAULT_DOCS_REPO, docs, claim.code, claim.summary, claim.revision ?? null]
    )
    if (!rows.length) throw new IncompleteJob('Source, docs or claim changed during review. Sync and retry.')
}
