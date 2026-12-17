import { createHash } from 'node:crypto'
import type { Sql, SqlTx } from './db.js'
import type { Candidate } from './inventory.js'
import type { Verdict } from './discovery.js'
import { possibleAliases } from './aliases.js'
import { IncompleteJob, type JobHandlerContext } from './jobs.js'
import { suggestPage } from './judgment.js'
import type { LlmClient } from './model.js'
import { requireTracked } from './tracking.js'

type Answer = {
    key: string
    reason: 'model' | 'shared declaration' | 'abstained' | 'rejected'
    suggestion: Verdict | null
}

async function manifest(tx: SqlTx, slug: string, sha: string, lock = false) {
    const { rows } = await tx.query<{ details: Candidate; disposition: string }>(
        `select c.details,c.disposition,i.context_hash from candidates c join inventories i using(domain_slug)
           where c.domain_slug=$1 and i.source_sha=$2 and disposition<>'removed'
           order by c.identity ${lock ? 'for update of c' : ''}`,
        [slug, sha]
    )
    const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    return { digest, rows }
}

export async function discoveryPass(
    sql: Sql,
    slug: string,
    sha: string,
    client: LlmClient,
    context: unknown,
    ctx: JobHandlerContext
) {
    const initial = await manifest(sql, slug, sha)
    const pending = initial.rows.filter((r) => r.disposition === 'pending').map((r) => r.details)
    const aliases = possibleAliases(initial.rows.map((r) => r.details))
    const answers: Answer[] = []
    const errors: string[] = []
    const size = 14
    for (let start = 0; start < pending.length; start += size) {
        ctx.signal.throwIfAborted()
        const items = pending.slice(start, start + size)
        await ctx.setStep(`classifying ${start}/${pending.length}`)
        const { suggestions, error } = await suggestPage(client, items, aliases, ctx.signal, context)
        if (error) errors.push(error)
        const found = new Map(suggestions.map((s) => [s.key, s]))
        for (const item of items) {
            const suggestion = found.get(item.key) ?? null
            const reason = suggestion
                ? aliases.has(item.key)
                    ? 'shared declaration'
                    : 'model'
                : error
                  ? 'rejected'
                  : 'abstained'
            answers.push({ key: item.key, reason, suggestion })
        }
    }
    await sql.withTransaction(async (tx) => {
        await requireTracked(tx, [slug])
        ctx.signal.throwIfAborted()
        const matching = await tx.query(
            `select id from job_runs where id=$1 and domain_slug=$2 and status='running' and queue='discover_surfaces' for share`,
            [ctx.runId, slug]
        )
        if (!matching.rows.length) throw new IncompleteJob('No active discovery job')
        await tx.query('select domain_slug from inventories where domain_slug=$1 for update', [slug])
        const current = await tx.query(
            "select slug from repositories where slug='PostHog/posthog' and bound_sha=$1 for share",
            [sha]
        )
        if (!current.rows.length) throw new IncompleteJob('The source changed during discovery.')
        const now = await manifest(tx, slug, sha, true)
        if (!answers.length || initial.digest !== now.digest)
            throw new IncompleteJob('The candidate set changed during discovery.')
        const json = JSON.stringify(answers)
        const hash = createHash('sha256').update(initial.digest).update(JSON.stringify(context)).digest('hex')
        await tx.query(
            `insert into discovery_passes(job_run_id,domain_slug,source_sha,model,manifest_sha256,answers)
            values ($1,$2,$3,$4,$5,$6::jsonb)`,
            [ctx.runId, slug, sha, client.provider, hash, json]
        )
        await tx.query(
            `update candidates c set suggestion=v.suggestion,suggestion_job_id=$1
            from jsonb_to_recordset($2::jsonb) v(key text,suggestion jsonb)
            where c.domain_slug=$3 and c.identity=v.key and c.disposition='pending'`,
            [ctx.runId, json, slug]
        )
    })
    return {
        suggested: answers.filter((a) => a.suggestion).length,
        rejected: answers.filter((a) => a.reason === 'rejected').length,
        errors,
    }
}
