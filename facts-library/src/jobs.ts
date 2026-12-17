import { type ConstructorOptions, PgBoss } from 'pg-boss'
import type { Sql } from './db.js'
import { insertJobs, insertJobRun, reconcileOrphanedRunningJobs } from './job-store.js'
import { JobWorker } from './job-worker.js'
import type { JobScheduler } from './job-types.js'

export * from './job-types.js'

export interface PgBossSchedulerOptions extends Partial<ConstructorOptions> {
    maxRetries?: number
    retryDelayMs?: number
}

function controls(pool: JobWorker) {
    const { register, listRecent, getPoolState, pausePool, prioritizeJob, cancelJob } = pool
    return { register, listRecent, getPoolState, pausePool, prioritizeJob, cancelJob }
}

async function startQueues(sql: Sql, boss: PgBoss, pool: JobWorker, schedule: boolean) {
    await boss.start()
    await reconcileOrphanedRunningJobs(sql)
    await boss.createQueue('work_pool', { policy: 'stately', retryLimit: 0, expireInSeconds: 1800 })
    await boss.createQueue('sync_repositories', { policy: 'stately', retryLimit: 2, retryBackoff: true })
    await boss.work('work_pool', { batchSize: 1, pollingIntervalSeconds: 0.5 }, () => pool.drain())
    await boss.work('sync_repositories', { batchSize: 1 }, async () => {
        await insertJobRun(sql, 'replay_diffs', { trigger: 'cron' }, 'schedule', { priority: 20 })
        await pool.drain()
    })
    if (schedule) await boss.schedule('sync_repositories', '0 4 * * *')
}

export function createPgBossScheduler(sql: Sql, options: PgBossSchedulerOptions = {}): JobScheduler {
    const { maxRetries = 2, retryDelayMs = 25, ...bossOptions } = options
    const boss = new PgBoss({ db: { executeSql: (text, values) => sql.query(text, values) }, ...bossOptions })
    boss.on('error', (err) => {
        console.error('[pg-boss] error:', err)
    })
    let started = false
    function wakeBoss() {
        if (started)
            void boss
                .send('work_pool', {}, { singletonKey: 'work_pool_tick' })
                .catch((err) => console.error('[pg-boss] wake failed:', err))
    }
    const pool = new JobWorker(sql, { maxRetries, retryDelayMs, onWake: wakeBoss })
    return {
        ...controls(pool),
        async start() {
            pool.markStarted()
            await startQueues(sql, boss, pool, bossOptions.schedule !== false)
            started = true
            wakeBoss()
            void pool.drain()
        },
        async enqueueMany(items, actor) {
            const rows = await insertJobs(sql, items, actor)
            wakeBoss()
            if (started) void pool.drain()
            return rows
        },
        async enqueue(queue, payload, requestedBy, opts) {
            const row = await insertJobRun(sql, queue, payload, requestedBy, opts)
            wakeBoss()
            if (started) void pool.drain()
            return row
        },
        async stop() {
            started = false
            await pool.stop()
            await boss.stop({ graceful: true, timeout: 5_000 })
            await reconcileOrphanedRunningJobs(sql)
        },
    }
}

export function createInProcessScheduler(sql: Sql, options: { maxRetries?: number } = {}): JobScheduler {
    const pool = new JobWorker(sql, { maxRetries: options.maxRetries ?? 0 })
    return {
        ...controls(pool),
        async start() {
            pool.markStarted()
            void pool.drain()
        },
        async enqueueMany(items, actor) {
            const rows = await insertJobs(sql, items, actor)
            void pool.drain()
            return rows
        },
        async enqueue(queue, payload, requestedBy, opts) {
            const row = await insertJobRun(sql, queue, payload, requestedBy, opts)
            void pool.drain()
            return row
        },
        stop: () => pool.stop(true),
    }
}
