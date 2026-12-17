import { checkScheduledDomains, TrackRequired } from './tracking.js'
import type { Sql } from './db.js'
import {
    JOB_STEPS,
    type EnqueueOptions,
    type JobRunRow,
    type JobQueueName,
    type JobStatus,
    type PoolState,
    type WorkItem,
} from './job-types.js'

function defaultScopeLabel(queue: JobQueueName, payload: Record<string, unknown>, domainSlug?: string | null): string {
    const parts: string[] = []
    if (domainSlug) parts.push(domainSlug)
    if (typeof payload.path === 'string' && payload.path) parts.push(payload.path)
    else if (typeof payload.target_path === 'string' && payload.target_path) parts.push(payload.target_path)
    else if (typeof payload.section_key === 'string' && payload.section_key) parts.push(payload.section_key)
    else if (typeof payload.from_sha === 'string' && typeof payload.to_sha === 'string') {
        parts.push(`${payload.from_sha.slice(0, 7)}..${payload.to_sha.slice(0, 7)}`)
    } else if (typeof payload.repo === 'string' && payload.repo) {
        parts.push(payload.repo)
    }
    return parts.join(' · ') || queue
}

// Record a fan-out under one pool lock. A double click returns the original active
// work instead of racing the worker between individual insertions.
export async function insertJobs(sql: Sql, items: WorkItem[], actor: string): Promise<JobRunRow[]> {
    if (!items.length) return []
    const payloads = items.map(({ queue, payload, options }, ord) => {
        const domain_slug =
            options?.domainSlug ?? (typeof payload.domain_slug === 'string' ? payload.domain_slug : null)
        if (options?.domainSlug && payload.domain_slug !== undefined && payload.domain_slug !== options.domainSlug)
            throw new TrackRequired()
        return {
            queue,
            payload: domain_slug ? { ...payload, domain_slug } : payload,
            domain_slug,
            ord,
            priority: options?.priority ?? 50,
            scope_label: (options?.scopeLabel ?? defaultScopeLabel(queue, payload, domain_slug)).slice(0, 240),
        }
    })
    return sql.withTransaction(async (tx) => {
        const started = payloads.flatMap((p) =>
            p.domain_slug && p.queue === 'discover_surfaces' && p.payload.classify === true ? [p.domain_slug] : []
        )
        if (started.length)
            await tx.query('update labels set worker_managed=true where tracked and slug=any($1::text[])', [started])
        await checkScheduledDomains(tx, payloads)
        await tx.query('select id from worker_pool where id=1 for update')
        const { rows } = await tx.query<JobRunRow>(
            `with incoming as (
            select * from jsonb_to_recordset($1::jsonb)
                as t(ord int,queue text,domain_slug text,scope_label text,priority int,payload jsonb)
        ), unique_tasks as (
            select distinct on (queue,domain_slug,payload) * from incoming order by queue,domain_slug,payload,ord
        ), active as (
            select j.* from job_runs j join unique_tasks t on t.queue=j.queue and t.payload=j.payload
                and t.domain_slug is not distinct from j.domain_slug where j.status in ('queued','running')
        ), created as (
            insert into job_runs(queue,domain_slug,scope_label,priority,payload,requested_by)
            select t.queue,t.domain_slug,t.scope_label,t.priority,t.payload,$2 from unique_tasks t
            where not exists(select 1 from active a where a.queue=t.queue and a.payload=t.payload
                and a.domain_slug is not distinct from t.domain_slug)
            order by t.ord returning *
        ) select * from (select * from active union all select * from created) tasks order by id`,
            [JSON.stringify(payloads), actor]
        )
        return rows
    })
}

export async function insertJobRun(
    sql: Sql,
    queue: JobQueueName,
    payload: Record<string, unknown>,
    actor: string,
    options?: EnqueueOptions
) {
    const [row] = await insertJobs(sql, [{ queue, payload, options }], actor)
    if (!row) throw new Error('Queue insertion returned no work')
    return row
}

export async function listRecentJobs(
    sql: Sql,
    limit = 50,
    filter: { queue?: JobQueueName; status?: JobStatus } = {}
): Promise<JobRunRow[]> {
    const bounded = Math.max(1, Math.min(limit, 200))
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter.queue) {
        params.push(filter.queue)
        clauses.push(`queue = $${params.length}`)
    }
    if (filter.status) {
        params.push(filter.status)
        clauses.push(`status = $${params.length}`)
    }
    params.push(bounded)
    const where = clauses.length > 0 ? `where ${clauses.join(' and ')}` : ''
    const order = filter.status === 'queued' ? 'order by priority desc, id asc' : 'order by id desc'
    const { rows } = await sql.query<JobRunRow>(
        `select * from job_runs ${where} ${order} limit $${params.length}`,
        params
    )
    return rows
}

export async function readPoolState(sql: Sql): Promise<PoolState> {
    const [{ rows: poolRows }, { rows: countRows }, { rows: runningRows }] = await Promise.all([
        sql.query<{ paused: boolean; updated_at: string | Date }>(
            `select paused, updated_at from worker_pool where id = 1`
        ),
        sql.query<{ status: JobStatus; count: string | number }>(
            `select status, count(*)::int as count
             from job_runs
             where status in ('queued', 'running')
             group by status`
        ),
        sql.query<JobRunRow>(`select * from job_runs where status = 'running' order by started_at asc, id asc limit 1`),
    ])

    let runningCount = 0
    let queuedCount = 0
    for (const r of countRows) {
        if (r.status === 'running') runningCount = Number(r.count)
        if (r.status === 'queued') queuedCount = Number(r.count)
    }
    const pool = poolRows[0]
    return {
        paused: Boolean(pool?.paused),
        concurrency: 1,
        runningCount,
        queuedCount,
        runningJob: runningRows[0] ?? null,
        updatedAt: pool?.updated_at ?? new Date().toISOString(),
    }
}

export async function claimNextQueuedJob(sql: Sql): Promise<JobRunRow | null> {
    return sql.withTransaction(async (tx) => {
        const { rows: poolRows } = await tx.query<{ paused: boolean }>(
            `select paused from worker_pool where id = 1 for update`
        )
        if (poolRows[0]?.paused) return null

        const { rows: runningRows } = await tx.query<{ id: string | number }>(
            `select id from job_runs where status = 'running' limit 1`
        )
        if (runningRows.length > 0) return null

        const { rows: nextRows } = await tx.query<JobRunRow>(
            `select * from job_runs
             where status = 'queued'
             order by priority desc, id asc
             limit 1
             for update skip locked`
        )
        const next = nextRows[0]
        if (!next) return null

        const firstStep = JOB_STEPS[next.queue]?.[0] ?? 'running'
        const { rows: claimed } = await tx.query<JobRunRow>(
            `update job_runs
             set status = 'running', step = $2, started_at = now(), finished_at = null, error = null
             where id = $1 and status = 'queued'
             returning *`,
            [next.id, firstStep]
        )
        return claimed[0] ?? null
    })
}

export async function updatePrioritizeJob(sql: Sql, id: number): Promise<JobRunRow | null> {
    return sql.withTransaction(async (tx) => {
        const { rows: targetRows } = await tx.query<JobRunRow>(
            `select * from job_runs where id = $1 and status = 'queued' for update`,
            [id]
        )
        if (!targetRows[0]) return null
        const { rows: maxRows } = await tx.query<{ max_priority: number }>(
            `select coalesce(max(priority), 50)::int as max_priority from job_runs where status = 'queued'`
        )
        const nextPriority = Math.max(100, Number(maxRows[0]?.max_priority ?? 50) + 10)
        const { rows: updated } = await tx.query<JobRunRow>(
            `update job_runs set priority = $2 where id = $1 and status = 'queued' returning *`,
            [id, nextPriority]
        )
        return updated[0] ?? null
    })
}

export async function reconcileOrphanedRunningJobs(sql: Sql): Promise<void> {
    await sql.query(
        `update job_runs
         set status = 'failed',
             step = 'failed',
             error = coalesce(error, 'Interrupted by worker restart, timeout, or cancellation'),
             finished_at = coalesce(finished_at, now())
         where status = 'running'`
    )
}
