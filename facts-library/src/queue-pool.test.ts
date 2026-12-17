import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { migrate, wrapPglite } from './db.js'
import { createInProcessScheduler } from './jobs.js'

async function pool(t: TestContext, maxRetries = 0) {
    const sql = wrapPglite(new PGlite())
    const jobs = createInProcessScheduler(sql, { maxRetries })
    t.after(async () => {
        await jobs.stop()
        await sql.close()
    })
    await migrate(sql)
    for (const domain of ['sql']) await startTracking(sql, domain, 'test')
    return { sql, jobs }
}

test('one worker obeys pause, priority and cancellation and records live steps', async (t) => {
    const { sql, jobs } = await pool(t)
    let runningNow = 0
    let maxConcurrent = 0
    const executedOrder: string[] = []
    const observedSteps: string[] = []

    jobs.register('crawl_behavior', async (payload, ctx) => {
        runningNow += 1
        maxConcurrent = Math.max(maxConcurrent, runningNow)
        const tag = String(payload.tag)
        await ctx.setStep('agent_extract')
        const { rows } = await sql.query<{ step: string }>(`select step from job_runs where id = $1`, [ctx.runId])
        observedSteps.push(rows[0]?.step ?? '')
        await new Promise((r) => setTimeout(r, 20))
        await ctx.setStep('settle_tx')
        executedOrder.push(tag)
        runningNow -= 1
        return { tag }
    })

    // Pause pool before enqueuing 3 jobs.
    const pausedState = await jobs.pausePool(true)
    assert.equal(pausedState.paused, true)

    const j1 = await jobs.enqueue('crawl_behavior', { domain_slug: 'sql', tag: 'first' }, 'editor@example.org', {
        scopeLabel: 'first',
    })
    const j2 = await jobs.enqueue('crawl_behavior', { domain_slug: 'sql', tag: 'second' }, 'editor@example.org', {
        scopeLabel: 'second',
    })
    const j3 = await jobs.enqueue('crawl_behavior', { domain_slug: 'sql', tag: 'third' }, 'editor@example.org', {
        scopeLabel: 'third',
    })

    // Wait briefly and confirm nothing ran while paused.
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(executedOrder, [])

    // Prioritize j2 to run next, and cancel j3.
    const boosted = await jobs.prioritizeJob(Number(j2.id))
    assert.ok((boosted?.priority ?? 0) > j1.priority)
    const cancelled = await jobs.cancelJob(Number(j3.id))
    assert.equal(cancelled?.status, 'cancelled')

    // Resume pool -> drains j2 then j1 strictly 1 at a time, skipping j3.
    await jobs.pausePool(false)
    await jobs.stop()

    assert.equal(maxConcurrent, 1)
    assert.deepEqual(executedOrder, ['second', 'first'])
    assert.deepEqual(observedSteps, ['agent_extract', 'agent_extract'])

    const all = await jobs.listRecent(10)
    const byId = new Map(all.map((r) => [Number(r.id), r]))
    assert.equal(byId.get(Number(j2.id))?.status, 'completed')
    assert.equal(byId.get(Number(j2.id))?.step, 'completed')
    assert.equal(byId.get(Number(j1.id))?.status, 'completed')
    assert.equal(byId.get(Number(j3.id))?.status, 'cancelled')
})

test('a short result is incomplete and a deliberate second pass retains both receipts', async (t) => {
    const { jobs } = await pool(t, 2)
    let calls = 0
    jobs.register('replay_diffs', async () => ({ expected: 3, settled: ++calls === 1 ? 2 : 3 }))
    const enqueue = () => jobs.enqueue('replay_diffs', { domain_slug: 'sql' }, 'operator')
    const partial = await enqueue()
    await jobs.stop()
    const [first] = await jobs.listRecent()
    assert.equal(first?.status, 'incomplete')
    assert.deepEqual(first?.result, { expected: 3, settled: 2 })
    assert.equal(calls, 1)
    await jobs.start()
    const retry = await enqueue()
    await jobs.stop()
    assert.notEqual(retry.id, partial.id)
    const [next, original] = await jobs.listRecent()
    assert.equal(calls, 2)
    assert.equal(next?.status, 'completed')
    assert.equal(next?.error, null)
    assert.deepEqual(next?.result, { expected: 3, settled: 3 })
    assert.equal(original?.status, 'incomplete')
})

test('simultaneous identical submissions and a transient retry keep a single job id', async (t) => {
    const { jobs } = await pool(t, 1)
    await jobs.pausePool(true)
    const attempts: number[] = []
    const enqueue = () =>
        jobs.enqueue('crawl_behavior', { domain_slug: 'sql', surface_code: 'SRF-APP-0001' }, 'operator')
    jobs.register('crawl_behavior', async (_, ctx) => {
        attempts.push(ctx.runId)
        if (attempts.length === 1) {
            const same = await enqueue()
            assert.equal(Number(same.id), ctx.runId)
            throw new Error('Transient')
        }
        return { expected: 1, settled: 1 }
    })
    const [a, b] = await Promise.all([enqueue(), enqueue()])
    assert.equal(a.id, b.id)
    assert.equal((await jobs.getPoolState()).queuedCount, 1)
    await jobs.pausePool(false)
    await jobs.stop()
    const rows = await jobs.listRecent()
    assert.deepEqual(attempts, [Number(a.id), Number(a.id)])
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.status, 'completed')
    assert.equal(rows[0]?.error, null)
})

test('explicitly rejected results and a missing worker cannot claim completion', async (t) => {
    const { jobs } = await pool(t)
    jobs.register('crawl_behavior', async () => ({
        expected: 1,
        settled: 1,
        rejected: 1,
        reason: 'One invalid binding',
    }))
    await jobs.enqueue('crawl_behavior', { domain_slug: 'sql' }, 'operator')
    await jobs.enqueue('replay_diffs', {}, 'operator')
    await jobs.stop()
    const [unhandled, rejected] = await jobs.listRecent()
    assert.equal(unhandled?.status, 'incomplete')
    assert.match(unhandled?.error ?? '', /No handler/)
    assert.equal(rejected?.status, 'incomplete')
    assert.equal(rejected?.error, 'One invalid binding')
    assert.equal(rejected?.result?.rejected, 1)
})

test('hundreds of rechecks are one atomic batch, including duplicate submissions', async (t) => {
    const { sql, jobs } = await pool(t)
    await jobs.pausePool(true)
    const items = Array.from({ length: 201 }, (_, i) => ({
        queue: 'crawl_behavior' as const,
        payload: { domain_slug: 'sql', surface_code: 'case-' + i },
    }))
    const original = sql.withTransaction.bind(sql)
    let transactions = 0
    sql.withTransaction = (fn) => {
        transactions++
        return original(fn)
    }
    const first = await jobs.enqueueMany([...items, items[0]!], 'operator')
    const second = await jobs.enqueueMany(items, 'operator')
    assert.equal(first.length, 201)
    assert.deepEqual(
        first.map((r) => r.id),
        second.map((r) => r.id)
    )
    assert.ok(transactions < 9, 'The worker should not need a write transaction per item')
})
