import { getRepoBindingsStatus } from './catalog-repositories.js'
import { listDomainsSidebar } from './catalog-shell.js'
import type { ProposalsPageData, SyncPageData, WorkQueuePageData } from './catalog-types.js'
import type { Sql } from './db.js'
import { type DecisionTarget, listDecisions } from './decisions.js'
import { previewDecisions } from './decisions-evaluate.js'
import { DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import { JOB_QUEUES, JOB_STATUSES, type JobScheduler, type JobStatus } from './jobs.js'

// Read each source-current fact once. Project independent arrays to avoid a
// labels × pins cross-product. A rule's proposed output is never an input.
async function previewTargets(sql: Sql) {
    const { rows } = await sql.query<DecisionTarget>(
        `select f.code, f.kind, f.canonical_key,
                array(select distinct p.path from fact_pins p where p.fact_id=f.id) as paths,
                array(select l.slug from fact_labels fl join labels l on l.id=fl.label_id
                      left join decisions d on d.id=fl.decision_id
                      where fl.fact_id=f.id and (fl.decision_id is null or d.status='active')) as labels
           from facts f
           left join facts parent on parent.id=f.parent_surface_id
           left join repositories r on r.slug=$1
          where f.status='active' and not f.needs_recheck
            and (r.bound_sha is null or f.last_seen_sha=r.bound_sha)
            and (parent.id is null or (parent.status='active' and not parent.needs_recheck
                 and (r.bound_sha is null or parent.last_seen_sha=r.bound_sha)))`,
        [DEFAULT_MAIN_REPO]
    )
    return rows
}

export async function getProposalsPageData(sql: Sql, rawStatus?: string): Promise<ProposalsPageData> {
    const options = ['proposed', 'active', 'rejected', 'superseded', 'all'] as const
    const statusFilter = options.find((s) => s === rawStatus) ?? options[0]
    const [all, { rows: contestedFacts }] = await Promise.all([
        listDecisions(sql),
        sql.query<ProposalsPageData['contestedFacts'][number]>(
            `select f.code, f.public_name, f.summary, f.updated_by,
                    (select l.slug from fact_labels fl join labels l on l.id = fl.label_id where fl.fact_id = f.id order by l.slug asc limit 1) as domain_slug
             from facts f where f.status='contested' order by f.updated_at desc, f.code`
        ),
    ])
    const counts = { proposed: 0, active: 0, rejected: 0, superseded: 0 }
    for (const d of all) counts[d.status]++
    const visible = all.filter((d) => statusFilter === 'all' || d.status === statusFilter)
    const inspect = visible.some((d) => d.status === 'active' || d.status === 'proposed')
    const decisions = previewDecisions(visible, all, inspect ? await previewTargets(sql) : [])
    return { statusFilter, counts, decisions, contestedFacts }
}

export async function getSyncPageData(sql: Sql, jobs: JobScheduler, git?: GitReader): Promise<SyncPageData> {
    const [
        pool,
        {
            rows: [repo],
        },
        allRecent,
        { rows: propRows },
        repoBindings,
    ] = await Promise.all([
        jobs.getPoolState(),
        sql.query<{
            slug: string
            default_branch: string
            last_processed_sha: string | null
            updated_at: string | Date
        }>(
            `select slug, default_branch, last_processed_sha, updated_at
             from repositories order by case when slug=$1 then 0 else 1 end, updated_at desc limit 1`,
            [DEFAULT_MAIN_REPO]
        ),
        jobs.listRecent(100),
        sql.query<{ count: number }>(`select count(*)::int as count from decisions where status='proposed'`),
        getRepoBindingsStatus(sql, git, { checkRemote: true }),
    ])
    const main = repoBindings.find((b) => b.slug === DEFAULT_MAIN_REPO)
    const ticks = allRecent.filter((j) => j.queue === 'replay_diffs' || j.queue === 'propose_entrypoints')
    const reconcile = allRecent.filter((j) => j.queue === 'discover_surfaces' || j.queue === 'crawl_behavior')
    return {
        repoSlug: repo?.slug ?? DEFAULT_MAIN_REPO,
        defaultBranch: main?.defaultBranch ?? repo?.default_branch ?? 'main',
        lastSha: repo?.last_processed_sha ?? null,
        updatedAt: repo?.updated_at ?? null,
        repoBindings,
        pool,
        activeTick: ticks.find((j) => j.status === 'running') ?? ticks.find((j) => j.status === 'queued') ?? null,
        ticks: ticks.slice(0, 25),
        reconcileRunning: reconcile.filter((j) => j.status === 'running').length,
        reconcileQueued: reconcile.filter((j) => j.status === 'queued').length,
        compileQueued: allRecent.filter(
            (j) => j.queue === 'compile_reference' && (j.status === 'queued' || j.status === 'running')
        ).length,
        pendingProposals: Number(propRows[0]?.count ?? 0),
    }
}

export async function getWorkQueuePageData(
    sql: Sql,
    jobs: JobScheduler,
    opts: { status?: string; queue?: string; domain?: string; q?: string } = {}
): Promise<WorkQueuePageData> {
    const statusFilter = opts.status === 'all' ? 'all' : (JOB_STATUSES.find((s) => s === opts.status) ?? 'queued')
    const queueFilter = JOB_QUEUES.find((q) => q === opts.queue)
    const searchQuery = (opts.q ?? '').trim()
    const [pool, domains, { rows: statusRows }, raw] = await Promise.all([
        jobs.getPoolState(),
        listDomainsSidebar(sql),
        sql.query<{ status: JobStatus; count: number }>(
            'select status,count(*)::int as count from job_runs group by status'
        ),
        jobs.listRecent(100, {
            ...(queueFilter ? { queue: queueFilter } : {}),
            ...(statusFilter === 'all' ? {} : { status: statusFilter }),
        }),
    ])
    const domainFilter = domains.find((d) => d.slug === opts.domain)?.slug
    const query = searchQuery.toLowerCase()
    const selected = raw.filter((j) => {
        if (domainFilter && j.domain_slug !== domainFilter) return false
        const haystack = `${j.id} ${j.queue} ${j.domain_slug ?? ''} ${j.scope_label} ${j.requested_by}`
        return !query || haystack.toLowerCase().includes(query)
    })
    const statusCounts = { queued: 0, running: 0, completed: 0, incomplete: 0, failed: 0, cancelled: 0 }
    for (const r of statusRows) statusCounts[r.status] = Number(r.count)
    return { pool, statusFilter, queueFilter, domainFilter, searchQuery, domains, statusCounts, jobs: selected }
}
