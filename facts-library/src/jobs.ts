import PgBoss from 'pg-boss'
import { type Sql, normalizeDatabaseUrl } from './db.js'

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
    sql: Sql,
    queue: JobQueueName,
    payload: Record<string, unknown>,
    requestedBy: string
): Promise<JobRunRow> {
    const { rows } = await sql.query<JobRunRow>(
        `insert into job_runs (queue, status, payload, requested_by)
         values ($1, 'queued', $2::jsonb, $3)
         returning *`,
        [queue, JSON.stringify(payload), requestedBy]
    )
    const row = rows[0]
    if (!row) throw new Error('Failed to insert job_runs row')
    return row
}

export async function executeRecordedJob(
    sql: Sql,
    runId: number,
    payload: Record<string, unknown>,
    handler: JobHandler | undefined
): Promise<void> {
    await sql.query(`update job_runs set status = 'running', started_at = now() where id = $1`, [runId])
    try {
        const out = handler ? await handler(payload, runId) : { status: 'noop_unregistered_handler' }
        await sql.query(
            `update job_runs set status = 'completed', result = $2::jsonb, finished_at = now() where id = $1`,
            [runId, JSON.stringify(out)]
        )
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await sql.query(`update job_runs set status = 'failed', error = $2, finished_at = now() where id = $1`, [
            runId,
            message.slice(0, 4000),
        ])
        throw err
    }
}

export async function listRecentJobs(sql: Sql, limit = 50): Promise<JobRunRow[]> {
    const bounded = Math.max(1, Math.min(limit, 200))
    const { rows } = await sql.query<JobRunRow>(`select * from job_runs order by id desc limit $1`, [bounded])
    return rows
}

export function createPgBossScheduler(databaseUrl: string, sql: Sql): JobScheduler {
    const boss = new PgBoss({ connectionString: normalizeDatabaseUrl(databaseUrl), max: 5 })
    const handlers = new Map<JobQueueName, JobHandler>()

    return {
        register(queue, handler) {
            handlers.set(queue, handler)
        },
        async start() {
            await boss.start()
            for (const queue of JOB_QUEUES) {
                await boss.createQueue(queue)
                await boss.work<{ runId?: number; payload?: Record<string, unknown> }>(
                    queue,
                    { batchSize: 1 },
                    async (jobs) => {
                        for (const job of jobs) {
                            const payload = job.data?.payload ?? {}
                            let runId = job.data?.runId
                            if (!runId) {
                                const created = await insertJobRun(sql, queue, payload, 'schedule')
                                runId = Number(created.id)
                            }
                            await executeRecordedJob(sql, runId, payload, handlers.get(queue))
                        }
                    }
                )
            }
            await boss.schedule('daily_dump', '0 4 * * *', { payload: { trigger: 'cron' } })
        },
        async enqueue(queue, payload, requestedBy) {
            const row = await insertJobRun(sql, queue, payload, requestedBy)
            const runId = Number(row.id)
            const bossId = await boss.send(queue, { runId, payload }, { retryLimit: 2, retryBackoff: true })
            if (bossId) {
                await sql.query(`update job_runs set boss_job_id = $2 where id = $1`, [runId, bossId])
                row.boss_job_id = bossId
            }
            return row
        },
        listRecent: (limit) => listRecentJobs(sql, limit),
        async stop() {
            await boss.stop({ graceful: true, timeout: 5000 })
        },
    }
}

export function createInProcessScheduler(sql: Sql): JobScheduler {
    const handlers = new Map<JobQueueName, JobHandler>()
    const pending: Promise<void>[] = []

    return {
        register(queue, handler) {
            handlers.set(queue, handler)
        },
        async start() {},
        async enqueue(queue, payload, requestedBy) {
            const row = await insertJobRun(sql, queue, payload, requestedBy)
            const runId = Number(row.id)
            const task = executeRecordedJob(sql, runId, payload, handlers.get(queue)).catch(() => {})
            pending.push(task)
            return row
        },
        listRecent: (limit) => listRecentJobs(sql, limit),
        async stop() {
            await Promise.allSettled(pending)
        },
    }
}
