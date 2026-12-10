import { type ConstructorOptions, PgBoss } from 'pg-boss'
import type { Sql, SqlTx } from './db.js'

export const JOB_QUEUES = [
    'propose_entrypoints',
    'discover_surfaces',
    'crawl_behavior',
    'replay_diffs',
    'daily_dump',
] as const

export type JobQueueName = (typeof JOB_QUEUES)[number]

export interface JobRunRow {
    id: string | number
    queue: JobQueueName
    status: 'queued' | 'running' | 'completed' | 'failed'
    payload: Record<string, unknown>
    result: Record<string, unknown> | null
    error: string | null
    requested_by: string
    boss_job_id: string | null
    created_at: string | Date
    started_at: string | Date | null
    finished_at: string | Date | null
}

export type JobHandler = (payload: Record<string, unknown>, runId: number) => Promise<Record<string, unknown>>

export interface JobScheduler {
    register(queue: JobQueueName, handler: JobHandler): void
    enqueue(queue: JobQueueName, payload: Record<string, unknown>, requestedBy: string): Promise<JobRunRow>
    listRecent(limit?: number): Promise<JobRunRow[]>
    start(): Promise<void>
    stop(): Promise<void>
}

async function insertJobRun(
    tx: SqlTx,
    queue: JobQueueName,
    payload: Record<string, unknown>,
    requestedBy: string,
    bossJobId: string | null = null
): Promise<JobRunRow> {
    const { rows } = await tx.query<JobRunRow>(
        `insert into job_runs (queue, status, payload, requested_by, boss_job_id)
         values ($1, 'queued', $2::jsonb, $3, $4)
         returning *`,
        [queue, JSON.stringify(payload), requestedBy, bossJobId]
    )
    const row = rows[0]
    if (!row) throw new Error('Failed to insert job_runs row')
    return row
}

async function listRecentJobs(sql: Sql, limit = 50): Promise<JobRunRow[]> {
    const bounded = Math.max(1, Math.min(limit, 200))
    const { rows } = await sql.query<JobRunRow>(`select * from job_runs order by id desc limit $1`, [bounded])
    return rows
}

async function runClaimedJob(
    sql: Sql,
    runId: number,
    payload: Record<string, unknown>,
    handler: JobHandler | undefined
): Promise<void> {
    try {
        const out = handler ? await handler(payload, runId) : { status: 'noop_unregistered_handler' }
        await sql.query(
            `update job_runs
             set status = 'completed', result = $2::jsonb, error = null, finished_at = now()
             where id = $1 and status = 'running'`,
            [runId, JSON.stringify(out)]
        )
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await sql.query(
            `update job_runs
             set status = 'failed', error = $2, finished_at = now()
             where id = $1 and status = 'running'`,
            [runId, message.slice(0, 4000)]
        )
        throw err
    }
}

async function reconcileOrphanedJobs(sql: Sql): Promise<void> {
    await sql.query(
        `update job_runs jr
         set status = case when pj.state = 'completed' then 'completed' else 'failed' end,
             error = case
                 when pj.state = 'completed' then null
                 else coalesce(jr.error, 'Interrupted by worker restart, timeout, or cancellation')
             end,
             finished_at = coalesce(jr.finished_at, now())
         from (
             select jr2.id as run_id, pj2.id, pj2.state::text as state
             from job_runs jr2
             left join pgboss.job pj2 on pj2.id::text = jr2.boss_job_id and pj2.name = jr2.queue
             where jr2.status in ('queued', 'running')
         ) pj
         where jr.id = pj.run_id
           and (pj.id is null or pj.state in ('retry', 'completed', 'cancelled', 'failed'))`
    )
}

export function createPgBossScheduler(sql: Sql, options: Partial<ConstructorOptions> = {}): JobScheduler {
    const boss = new PgBoss({
        db: { executeSql: (text, values) => sql.query(text, values) },
        ...options,
    })
    boss.on('error', (err) => {
        console.error('[pg-boss] error:', err)
    })
    const handlers = new Map<JobQueueName, JobHandler>()

    return {
        register(queue, handler) {
            handlers.set(queue, handler)
        },
        async start() {
            await boss.start()
            await reconcileOrphanedJobs(sql)
            for (const queue of JOB_QUEUES) {
                await boss.createQueue(queue, { policy: 'stately', retryLimit: 2, retryBackoff: true })
                await boss.work<{ payload?: Record<string, unknown> }>(queue, { batchSize: 1 }, async (jobs) => {
                    for (const job of jobs) {
                        const payload = job.data?.payload ?? {}
                        await sql.query(
                            `insert into job_runs (queue, status, payload, requested_by, boss_job_id)
                             values ($1, 'queued', $2::jsonb, 'schedule', $3)
                             on conflict (boss_job_id) do nothing`,
                            [queue, JSON.stringify(payload), job.id]
                        )
                        const { rows } = await sql.query<{ id: string | number }>(
                            `update job_runs
                             set status = 'running', started_at = now(), finished_at = null, error = null
                             where boss_job_id = $1 and status in ('queued', 'failed')
                             returning id`,
                            [job.id]
                        )
                        const claimed = rows[0]
                        if (!claimed) continue
                        await runClaimedJob(sql, Number(claimed.id), payload, handlers.get(queue))
                    }
                })
            }
            await boss.schedule('daily_dump', '0 4 * * *', { payload: { trigger: 'cron' } })
        },
        async enqueue(queue, payload, requestedBy) {
            return sql.withTransaction(async (tx) => {
                const bossId = await boss.send(
                    queue,
                    { payload },
                    {
                        singletonKey: queue,
                        db: { executeSql: (text, values) => tx.query(text, values) },
                    }
                )
                if (!bossId) {
                    const { rows } = await tx.query<JobRunRow>(
                        `select * from job_runs
                         where queue = $1 and status in ('queued', 'running')
                         order by id desc limit 1`,
                        [queue]
                    )
                    if (rows[0]) return rows[0]
                    throw new Error(`Queue ${queue} rejected duplicate enqueue without an active job_runs row`)
                }
                return insertJobRun(tx, queue, payload, requestedBy, bossId)
            })
        },
        listRecent: (limit) => listRecentJobs(sql, limit),
        async stop() {
            await boss.stop({ graceful: true, timeout: 5_000 })
            await reconcileOrphanedJobs(sql).catch(() => {})
        },
    }
}

export function createInProcessScheduler(sql: Sql): JobScheduler {
    const handlers = new Map<JobQueueName, JobHandler>()
    const pending = new Set<Promise<void>>()

    return {
        register(queue, handler) {
            handlers.set(queue, handler)
        },
        async start() {},
        async enqueue(queue, payload, requestedBy) {
            const row = await insertJobRun(sql, queue, payload, requestedBy, null)
            const runId = Number(row.id)
            const task = (async () => {
                const { rows } = await sql.query<{ id: string | number }>(
                    `update job_runs
                     set status = 'running', started_at = now(), finished_at = null, error = null
                     where id = $1 and status in ('queued', 'failed')
                     returning id`,
                    [runId]
                )
                if (!rows[0]) return
                await runClaimedJob(sql, runId, payload, handlers.get(queue))
            })()
                .catch((err) => {
                    // Expected handler failures are already recorded in job_runs; only log unexpected DB state faults.
                    if (err instanceof Error && err.message.startsWith('[db-fault]')) {
                        console.error('[jobs] in-process job fault:', err)
                    }
                })
                .finally(() => {
                    pending.delete(task)
                })
            pending.add(task)
            return row
        },
        listRecent: (limit) => listRecentJobs(sql, limit),
        async stop() {
            await Promise.allSettled([...pending])
        },
    }
}
