import { basename } from 'node:path'
import type { Sql } from './db.js'
import type { LlmClient } from './model.js'
import { IncompleteJob, type JobHandlerContext, type WorkItem, type JobScheduler } from './jobs.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import { checkClaim } from './recheck-docs.js'
import { checkedPins } from './recheck-source.js'

interface Target {
    id: string
    code: string
    parent_id: string
    parent_code: string
    domain_slug: string
    source_sha: string
    docs_sha: string
    needs_recheck: boolean
    query: string
    aliases: string[]
    summary: string
    revision: string
    path: string
}

type Selection = { domain: string; codes: string[] }

// A changed behavior can be extracted again only through a current surface.
// A changed passage needs just the original search, never another extraction.
async function targets(sql: Sql, selection?: Selection) {
    const { rows } = await sql.query<Target>(
        `select distinct on (f.code) f.id,f.code,f.needs_recheck,f.updated_at::text revision,
            p.id parent_id,p.code parent_code,l.slug domain_slug,src.bound_sha source_sha,d.bound_sha docs_sha,
            c.query,c.aliases,coalesce(nullif(f.summary,''),f.public_name) summary,
            (select path from fact_pins where fact_id=f.id order by id limit 1) path
        from facts f
        join facts p on p.id=coalesce(f.parent_surface_id,f.id)
        join fact_labels fl on fl.fact_id=f.id
        join labels l on l.id=fl.label_id and l.tracked
        join fact_labels pl on pl.fact_id=p.id and pl.label_id=l.id
        join repositories src on src.slug=$1 and src.bound_sha=p.last_seen_sha
        join repositories d on d.slug=$2 and d.bound_sha is not null
        left join doc_checks c on c.fact_id=f.id
        where p.status='active' and f.status='active' and not p.needs_recheck
          and p.exposure in ('public','flag_gated') and f.exposure in ('public','flag_gated')
          and ($3::text is null or (l.slug=$3 and f.code=any($4::text[])))
          and exists(select 1 from fact_pins where fact_id=p.id)
          and ((f.needs_recheck and f.fact_type='behavior')
               or (not f.needs_recheck and f.last_seen_sha=src.bound_sha and c.query is not null
                   and (f.docs_stale or ($3::text is not null and f.docs_checked_sha<>d.bound_sha))))
        order by f.code,l.slug`,
        [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO, selection?.domain ?? null, selection?.codes ?? null]
    )
    return rows
}

async function attempted(sql: Sql) {
    const { rows } = await sql.query<{ code: string }>(
        `select distinct case when j.payload ? 'recheck_code' then 'docs/' || (j.payload->>'recheck_code')
             else 'source/' || (j.payload->>'surface_code') end as code
         from job_runs j
         join repositories src on src.slug=$1 and src.bound_sha=j.payload->>'source_sha'
         join repositories d on d.slug=$2 and d.bound_sha=j.payload->>'docs_sha'
         where j.queue='crawl_behavior'`,
        [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO]
    )
    return new Set(rows.map((r) => r.code))
}

export async function queueRechecks(sql: Sql, jobs: JobScheduler, actor: string, selection?: Selection) {
    const [items, seen] = await Promise.all([targets(sql, selection), selection ? new Set<string>() : attempted(sql)])
    const enqueued: WorkItem[] = []
    const domains = new Set<string>()
    for (const item of items) {
        const { domain_slug, source_sha, docs_sha } = item
        const code = item.needs_recheck ? item.parent_code : item.code
        const key = (item.needs_recheck ? 'source/' : 'docs/') + code
        if (seen.has(key)) continue
        seen.add(key)
        const action = item.needs_recheck ? { surface_code: code } : { recheck_code: code }
        const scopeLabel = domain_slug + ' · Recheck ' + code + ' · ' + basename(item.path ?? '')
        enqueued.push({
            queue: 'crawl_behavior',
            payload: { domain_slug, source_sha, docs_sha, ...action },
            options: { priority: 55, domainSlug: domain_slug, scopeLabel },
        })
        domains.add(domain_slug)
    }
    for (const domain_slug of domains) {
        enqueued.push({
            queue: 'compile_reference',
            payload: { domain_slug },
            options: { priority: 40, domainSlug: domain_slug },
        })
    }
    return jobs.enqueueMany(enqueued, actor)
}

// Suppress repeat attempts for the same snapshots, including failures. A user
// can explicitly request another attempt without waiting for the next change.
export async function enqueueRechecks(sql: Sql, jobs: JobScheduler, actor: string): Promise<number> {
    return (await queueRechecks(sql, jobs, actor)).filter((row) => row.queue === 'crawl_behavior').length
}

export async function recheckClaim(
    sql: Sql,
    git: GitReader,
    client: LlmClient | null,
    domain: string,
    code: string,
    ctx: JobHandlerContext,
    expected: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
    ctx.signal.throwIfAborted()
    await ctx.setStep('verify_pins_and_rules')
    const [target] = await targets(sql, { domain, codes: [code] })
    if (!target || target.needs_recheck)
        throw new IncompleteJob('A tracked claim with current source and a saved docs search is required.')
    if (
        (expected.source_sha && expected.source_sha !== target.source_sha) ||
        (expected.docs_sha && expected.docs_sha !== target.docs_sha)
    ) {
        throw new IncompleteJob('Repository binding changed before review. Sync and retry.')
    }
    await checkedPins(sql, git, target.id, target.code)
    if (target.code !== target.parent_code) await checkedPins(sql, git, target.parent_id, target.parent_code)
    await ctx.setStep('check_docs')
    const result = await checkClaim(sql, git, client, target, ctx.signal, ctx.runId)
    const incomplete = result.status === 'unknown'
    return {
        code,
        ...result,
        expected: 1,
        settled: incomplete ? 0 : 1,
        incomplete,
        reason: incomplete ? 'Review unresolved evidence or confirm the docs gap.' : undefined,
    }
}
