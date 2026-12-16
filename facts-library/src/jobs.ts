import { type ConstructorOptions, PgBoss } from 'pg-boss'
import type { Sql, SqlTx } from './db.js'

export const JOB_QUEUES = [
    'propose_entrypoints',
    'discover_surfaces',
    'crawl_behavior',
    'compile_reference',
    'replay_diffs',
    'draft_docs_fix',
    'daily_dump',
] as const

export type JobQueueName = (typeof JOB_QUEUES)[number]

export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

export const JOB_STEPS: Record<JobQueueName, readonly string[]> = {
    propose_entrypoints: ['scan_tree', 'propose_rules', 'dry_run_verify', 'completed'],
    discover_surfaces: ['read_entrypoints', 'extract_1hop', 'verify_pins', 'settle_tx', 'completed'],
    crawl_behavior: ['git_slice', 'agent_extract', 'verify_pins_and_rules', 'settle_tx', 'completed'],
    compile_reference: ['load_facts', 'compile_sections', 'verify_citations', 'settle_tx', 'completed'],
    replay_diffs: ['pack_pr_range', 'map_diff', 'verify_pins_and_rules', 'settle_tx', 'completed'],
    draft_docs_fix: ['locate_doc_target', 'patch_hunk', 'verify_fact_citations', 'completed'],
    daily_dump: ['snapshot', 'completed'],
}

export interface JobRunRow {
    id: string | number
    queue: JobQueueName
    status: JobStatus
    step: string
    priority: number
    domain_slug: string | null
    scope_label: string
    payload: Record<string, unknown>
    result: Record<string, unknown> | null
    error: string | null
    requested_by: string
    boss_job_id: string | null
    created_at: string | Date
    started_at: string | Date | null
    finished_at: string | Date | null
}

export interface EnqueueOptions {
    priority?: number
    domainSlug?: string | null
    scopeLabel?: string
}

export interface PoolState {
    paused: boolean
    concurrency: 1
    runningCount: number
    queuedCount: number
    runningJob: JobRunRow | null
    updatedAt: string | Date
}

export interface JobHandlerContext {
    runId: number
    setStep: (step: string) => Promise<void>
    signal: AbortSignal
}

export type JobHandler = (payload: Record<string, unknown>, ctx: JobHandlerContext) => Promise<Record<string, unknown>>

export interface JobScheduler {
    register(queue: JobQueueName, handler: JobHandler): void
    enqueue(
        queue: JobQueueName,
        payload: Record<string, unknown>,
        requestedBy: string,
        opts?: EnqueueOptions
    ): Promise<JobRunRow>
    listRecent(limit?: number, filter?: { queue?: JobQueueName; status?: JobStatus }): Promise<JobRunRow[]>
    getPoolState(): Promise<PoolState>
    pausePool(paused: boolean): Promise<PoolState>
    prioritizeJob(id: number): Promise<JobRunRow | null>
    cancelJob(id: number): Promise<JobRunRow | null>
    start(): Promise<void>
    stop(): Promise<void>
}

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

async function insertJobRun(
    tx: SqlTx,
    queue: JobQueueName,
    payload: Record<string, unknown>,
    requestedBy: string,
    opts: EnqueueOptions = {},
    bossJobId: string | null = null
): Promise<JobRunRow> {
    const priority = Number.isInteger(opts.priority) ? opts.priority! : 50
    const domainSlug =
        opts.domainSlug !== undefined
            ? opts.domainSlug
            : typeof payload.domain_slug === 'string'
              ? payload.domain_slug
              : null
    const scopeLabel = (opts.scopeLabel ?? defaultScopeLabel(queue, payload, domainSlug)).slice(0, 240)

    const { rows } = await tx.query<JobRunRow>(
        `insert into job_runs (queue, status, step, priority, domain_slug, scope_label, payload, requested_by, boss_job_id)
         values ($1, 'queued', 'queued', $2, $3, $4, $5::jsonb, $6, $7)
         returning *`,
        [queue, priority, domainSlug, scopeLabel, JSON.stringify(payload), requestedBy, bossJobId]
    )
    const row = rows[0]
    if (!row) throw new Error('Failed to insert job_runs row')
    return row
}

async function listRecentJobs(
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
    const order =
        filter.status === 'queued' ? 'order by priority desc, id asc' : 'order by id desc'
    const { rows } = await sql.query<JobRunRow>(
        `select * from job_runs ${where} ${order} limit $${params.length}`,
        params
    )
    return rows
}

async function readPoolState(sql: Sql): Promise<PoolState> {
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
        sql.query<JobRunRow>(
            `select * from job_runs where status = 'running' order by started_at asc, id asc limit 1`
        ),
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

async function claimNextQueuedJob(sql: Sql): Promise<JobRunRow | null> {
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

async function updatePrioritizeJob(sql: Sql, id: number): Promise<JobRunRow | null> {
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

interface PoolRunnerOptions {
    maxRetries?: number
    retryDelayMs?: number
    drainAllOnStop?: boolean
    onWake?: () => void
}

function createSingleWorkerPool(sql: Sql, options: PoolRunnerOptions = {}) {
    const handlers = new Map<JobQueueName, JobHandler>()
    const controllers = new Map<number, AbortController>()
    const attempts = new Map<number, number>()
    const maxRetries = options.maxRetries ?? 0
    const retryDelayMs = options.retryDelayMs ?? 0
    const drainAllOnStop = options.drainAllOnStop ?? false
    let activeDrain: Promise<void> | null = null
    let stopped = false

    async function runOne(job: JobRunRow): Promise<void> {
        const runId = Number(job.id)
        const controller = new AbortController()
        controllers.set(runId, controller)
        const setStep = async (step: string): Promise<void> => {
            await sql.query(`update job_runs set step = $2 where id = $1 and status = 'running'`, [
                runId,
                step.slice(0, 80),
            ])
        }

        try {
            const handler = handlers.get(job.queue)
            const out = handler
                ? await handler(job.payload ?? {}, { runId, setStep, signal: controller.signal })
                : { status: 'noop_unregistered_handler' }
            attempts.delete(runId)
            await sql.query(
                `update job_runs
                 set status = 'completed', step = 'completed', result = $2::jsonb, error = null, finished_at = now()
                 where id = $1 and status = 'running'`,
                [runId, JSON.stringify(out)]
            )
        } catch (err) {
            const message = (err instanceof Error ? err.message : String(err)).slice(0, 4000)
            const isConfigErr = err instanceof Error && err.name === 'AgentConfigError'
            const priorAttempts = attempts.get(runId) ?? 0
            if (!isConfigErr && !controller.signal.aborted && !stopped && priorAttempts < maxRetries) {
                attempts.set(runId, priorAttempts + 1)
                await sql.query(
                    `update job_runs
                     set status = 'queued', step = 'retrying', error = $2
                     where id = $1 and status = 'running'`,
                    [runId, message]
                )
                if (retryDelayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
                }
            } else {
                attempts.delete(runId)
                await sql.query(
                    `update job_runs
                     set status = 'failed', step = 'failed', error = $2, finished_at = now()
                     where id = $1 and status = 'running'`,
                    [runId, message]
                )
            }
        } finally {
            controllers.delete(runId)
        }
    }

    function drain(): Promise<void> {
        if (stopped) return Promise.resolve()
        if (activeDrain) return activeDrain
        activeDrain = (async () => {
            while (!stopped) {
                const job = await claimNextQueuedJob(sql)
                if (!job) break
                await runOne(job)
            }
        })()
            .catch((err) => {
                if (err instanceof Error && err.message.startsWith('[db-fault]')) {
                    console.error('[jobs] pool fault:', err)
                }
            })
            .finally(() => {
                activeDrain = null
            })
        return activeDrain
    }

    return {
        register(queue: JobQueueName, handler: JobHandler) {
            handlers.set(queue, handler)
        },
        drain,
        async pausePool(paused: boolean): Promise<PoolState> {
            await sql.query(
                `insert into worker_pool (id, paused, updated_at)
                 values (1, $1, now())
                 on conflict (id) do update set paused = excluded.paused, updated_at = now()`,
                [paused]
            )
            if (!paused && !stopped) {
                options.onWake?.()
                void drain()
            }
            return readPoolState(sql)
        },
        async prioritizeJob(id: number): Promise<JobRunRow | null> {
            const updated = await updatePrioritizeJob(sql, id)
            if (updated && !stopped) {
                options.onWake?.()
                void drain()
            }
            return updated
        },
        async cancelJob(id: number): Promise<JobRunRow | null> {
            const controller = controllers.get(id)
            if (controller) controller.abort()
            attempts.delete(id)
            const { rows } = await sql.query<JobRunRow>(
                `update job_runs
                 set status = 'cancelled', step = 'cancelled', finished_at = now()
                 where id = $1 and status in ('queued', 'running')
                 returning *`,
                [id]
            )
            return rows[0] ?? null
        },
        getPoolState: () => readPoolState(sql),
        listRecent: (limit?: number, filter?: { queue?: JobQueueName; status?: JobStatus }) =>
            listRecentJobs(sql, limit, filter),
        markStarted() {
            stopped = false
        },
        async stop() {
            if (!drainAllOnStop) {
                stopped = true
            }
            if (activeDrain) {
                await activeDrain.catch(() => {})
            }
            stopped = true
        },
    }
}

async function reconcileOrphanedRunningJobs(sql: Sql): Promise<void> {
    await sql.query(
        `update job_runs
         set status = 'failed',
             step = 'failed',
             error = coalesce(error, 'Interrupted by worker restart, timeout, or cancellation'),
             finished_at = coalesce(finished_at, now())
         where status = 'running'`
    )
}

export interface PgBossSchedulerOptions extends Partial<ConstructorOptions> {
    maxRetries?: number
    retryDelayMs?: number
}

export function createPgBossScheduler(sql: Sql, options: PgBossSchedulerOptions = {}): JobScheduler {
    const { maxRetries = 2, retryDelayMs = 25, ...bossOptions } = options
    const boss = new PgBoss({
        db: { executeSql: (text, values) => sql.query(text, values) },
        ...bossOptions,
    })
    boss.on('error', (err) => {
        console.error('[pg-boss] error:', err)
    })

    let started = false
    const wakeBoss = () => {
        if (!started) return
        void boss.send('work_pool', {}, { singletonKey: 'work_pool_tick' }).catch(() => {})
    }

    const pool = createSingleWorkerPool(sql, {
        maxRetries,
        retryDelayMs,
        onWake: wakeBoss,
    })

    return {
        register: pool.register,
        async start() {
            pool.markStarted()
            await boss.start()
            await reconcileOrphanedRunningJobs(sql)
            await boss.createQueue('work_pool', { policy: 'stately', retryLimit: 0, expireInSeconds: 1800 })
            await boss.createQueue('daily_dump', { policy: 'stately', retryLimit: 2, retryBackoff: true })

            await boss.work('work_pool', { batchSize: 1, pollingIntervalSeconds: 0.5 }, async () => {
                await pool.drain()
            })

            await boss.work<{ payload?: Record<string, unknown> }>('daily_dump', { batchSize: 1 }, async (jobs) => {
                for (const job of jobs) {
                    const payload = job.data?.payload ?? { trigger: 'cron' }
                    await sql.query(
                        `insert into job_runs (queue, status, step, priority, scope_label, payload, requested_by, boss_job_id)
                         values ('daily_dump', 'queued', 'queued', 20, 'daily_dump', $1::jsonb, 'schedule', $2)
                         on conflict (boss_job_id) do nothing`,
                        [JSON.stringify(payload), job.id]
                    )
                    await pool.drain()
                }
            })

            if (bossOptions.schedule !== false) {
                await boss.schedule('daily_dump', '0 4 * * *', { payload: { trigger: 'cron' } })
            }
            started = true
            wakeBoss()
            void pool.drain()
        },
        async enqueue(queue, payload, requestedBy, opts) {
            const row = await insertJobRun(sql, queue, payload, requestedBy, opts)
            wakeBoss()
            if (started) {
                void pool.drain()
            }
            return row
        },
        listRecent: pool.listRecent,
        getPoolState: pool.getPoolState,
        pausePool: pool.pausePool,
        prioritizeJob: pool.prioritizeJob,
        cancelJob: pool.cancelJob,
        async stop() {
            started = false
            await pool.stop()
            await boss.stop({ graceful: true, timeout: 5_000 })
            await reconcileOrphanedRunningJobs(sql).catch(() => {})
        },
    }
}

export function createInProcessScheduler(sql: Sql, options: { maxRetries?: number } = {}): JobScheduler {
    const pool = createSingleWorkerPool(sql, {
        maxRetries: options.maxRetries ?? 0,
        drainAllOnStop: true,
    })

    return {
        register: pool.register,
        async start() {
            pool.markStarted()
            void pool.drain()
        },
        async enqueue(queue, payload, requestedBy, opts) {
            const row = await insertJobRun(sql, queue, payload, requestedBy, opts)
            void pool.drain()
            return row
        },
        listRecent: pool.listRecent,
        getPoolState: pool.getPoolState,
        pausePool: pool.pausePool,
        prioritizeJob: pool.prioritizeJob,
        cancelJob: pool.cancelJob,
        async stop() {
            await pool.stop()
        },
    }
}
