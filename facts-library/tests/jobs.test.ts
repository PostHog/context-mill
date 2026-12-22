import assert from 'node:assert/strict'
import { type TestContext, describe, test } from 'node:test'
import { z } from 'zod'
import { type Db, openPostgres } from '../src/db.ts'
import { type Done, type HeldJob, Jobs, LostJob, Refused, TIMING } from '../src/jobs.ts'
import { migrate } from '../src/migrate.ts'
import { emptyDatabase, needsPostgres, onBoth, until } from './support.ts'

const ME = 'me@posthog.com'
const payload = z.object({ part: z.string() })
const FAST = { quietSeconds: 10, retrySeconds: 0, pollSeconds: 0.5, checkSeconds: 1, sweepSeconds: 1 }
type Work = (job: HeldJob<{ part: string }>, signal: AbortSignal) => Promise<Done>

/** A started queue called `scan`. Without `work`, the app takes nothing and the test acts as the agent. */
async function start(t: TestContext, db: Db, work?: Work, timing: Partial<typeof TIMING> = {}): Promise<Jobs> {
    await migrate(db)
    const jobs = new Jobs(db, { ...FAST, ...timing })
    jobs.register('scan', { payload, work: work ?? (async () => assert.fail('no worker')), workers: work ? 1 : 0 })
    await jobs.start()
    t.after(async () => {
        await jobs.stop()
        await db.close()
    })
    return jobs
}
const add = (jobs: Jobs, part = 'a', runner?: 'app' | 'agents') =>
    jobs.add('scan', { part }, { by: ME, ...(runner && { runner }) })
const take = async (jobs: Jobs) => (await jobs.take('scan', ME)) ?? assert.fail('nothing to take')
const status = async (jobs: Jobs, id: number) => (await jobs.get(id))?.status

/** A handler that waits until the test lets it go, or until the app tells it to stop. */
function held() {
    const started: number[] = []
    const stopped: number[] = []
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    const work: Work = (job, signal) =>
        new Promise((resolve, reject) => {
            started.push(job.id)
            signal.addEventListener('abort', () => (stopped.push(job.id), reject(signal.reason)))
            void gate.then(() => resolve({ result: { by: 'app' } }))
        })
    return { work, started, stopped, open: () => open() }
}

onBoth('Jobs', (open) => {
    // A result saved apart from the job's end can be lost or saved twice after a crash.
    test('the app does a job and saves its result with it', async (t) => {
        const db = await open()
        await db.exec('create table found (part text)')
        const jobs = await start(t, db, async (job) => ({
            result: { found: 1 },
            save: async (tx) => void (await tx.query('insert into found values ($1)', [job.payload.part])),
        }))
        const id = await add(jobs, 'notebooks')
        await until('the job is done', async () => (await status(jobs, id)) === 'done')
        assert.deepEqual((await db.query('select part from found')).rows, [{ part: 'notebooks' }])
        assert.deepEqual((await jobs.get(id))?.result, { found: 1 })
    })

    // A failed save that still finished the job would lose the result for good.
    test('a failed save leaves the job running', async (t) => {
        const jobs = await start(t, await open())
        const job = await take((await add(jobs), jobs))
        await assert.rejects(jobs.finish(job, { result: {}, save: () => Promise.reject(new Error('disk')) }), /disk/)
        assert.equal(await status(jobs, job.id), 'running')
    })

    // A worker whose first reply got lost used to be told the job wasn't its own.
    test('finishing twice keeps the first result and saves once', async (t) => {
        const jobs = await start(t, await open())
        const job = await take((await add(jobs), jobs))
        let saves = 0
        const save = async () => void saves++
        await jobs.finish(job, { result: { n: 1 }, save })
        await jobs.finish(job, { result: { n: 2 }, save })
        assert.equal(saves, 1)
        assert.deepEqual((await jobs.get(job.id))?.result, { n: 1 })
    })

    // Putting a job back used to give it all its tries again, so a job that kept failing never ended.
    // f is a failure, b is a put back.
    for (const moves of ['fff', 'ffbf', 'bfbfbbf']) {
        test(`${moves} ends as failed on the third failure`, async (t) => {
            const jobs = await start(t, await open())
            const id = await add(jobs)
            let failures = 0
            for (const move of moves) {
                assert.equal(await status(jobs, id), 'waiting')
                const job = await take(jobs)
                if (move === 'f') await jobs.fail(job, `failure ${++failures}`)
                else await jobs.putBack(job, 'no credit')
            }
            const { status: end, note } = (await jobs.get(id))!
            assert.deepEqual({ end, note }, { end: 'failed', note: 'failure 3' })
        })
    }

    // An old worker's late answer used to be accepted after a put back, and then lost.
    test('someone who lost a job can no longer change it', async (t) => {
        const jobs = await start(t, await open())
        await add(jobs)
        const old = await take(jobs)
        await jobs.putBack(old, 'no credit')
        const now = await take(jobs)
        const lost = [() => jobs.finish(old, { result: {} }), () => jobs.fail(old, ''), () => jobs.putBack(old, ''), () => jobs.keep(old)]
        for (const change of lost) await assert.rejects(change, LostJob)
        await jobs.finish(now, { result: { by: 'new' } })
        await assert.rejects(jobs.finish(old, { result: { by: 'old' } }), LostJob)
        assert.deepEqual((await jobs.get(old.id))?.result, { by: 'new' })
    })

    // An agent that dies without a word, or never ends, would otherwise hold its job forever.
    for (const [name, column, why] of [
        ['a quiet job', 'heartbeat_on', /heartbeat/],
        ['a job over the time limit', 'started_on', /timed out/],
    ] as const) {
        test(`${name} is taken back, and that uses a try`, async (t) => {
            const db = await open()
            const jobs = await start(t, db)
            const id = await add(jobs)
            for (let tries = 0; tries < 3; tries++) {
                const job = await take(jobs)
                await db.query(`update pgboss.job set ${column} = now() - interval '2 hours' where id = $1`, [job.attempt.id])
                await until('the job is taken back', async () => (await status(jobs, id)) !== 'running')
                await assert.rejects(jobs.keep(job), LostJob)
            }
            assert.equal(await status(jobs, id), 'failed')
            assert.match((await jobs.get(id))!.note!, why)
        })
    }

    // A payload from an older version could reach a handler that can't read it.
    test('a job whose payload no longer fits fails with a reason', async (t) => {
        const db = await open()
        const jobs = await start(t, db)
        const id = await add(jobs)
        await assert.rejects(jobs.add('scan', { part: 1 }, { by: ME }), z.ZodError)
        await db.query(`update job_runs set payload = '{"old":true}'`)
        await assert.rejects(jobs.take('scan', ME), LostJob)
        assert.match((await jobs.get(id))!.note!, /doesn't fit this version/)
    })

    // Work queued by a change that was rolled back would run on data that doesn't exist.
    test('a job added in a transaction goes away when it rolls back', async (t) => {
        const db = await open()
        const jobs = await start(t, db)
        const rolledBack = db.tx(async (tx) => {
            await jobs.add('scan', { part: 'a' }, { by: ME, tx })
            throw new Error('changed my mind')
        })
        await assert.rejects(rolledBack, /changed my mind/)
        assert.equal(await jobs.take('scan', ME), null)
        assert.equal((await db.query('select 1 from job_runs')).rows.length, 0)
    })

    // The app is meant to work one job at a time, and to leave the agents' jobs alone.
    test('the app does its own jobs one at a time', async (t) => {
        const { work, started, open: letGo } = held()
        const jobs = await start(t, await open(), work)
        const forAgents = await add(jobs, 'a', 'agents')
        const [first, second] = [await add(jobs, 'b'), await add(jobs, 'c')]
        await until('the first job starts', () => started.length)
        assert.equal(await status(jobs, second), 'waiting')
        letGo()
        await until('both are done', async () => (await status(jobs, second)) === 'done')
        await new Promise((resolve) => setTimeout(resolve, 1_500)) // Time for the app to look again.
        assert.deepEqual(started, [first, second])
        assert.equal(await status(jobs, forAgents), 'waiting')
    })

    // An agent that had to be given each job first would make taking over annoying.
    test("an agent takes the agents' jobs first, then the app's", async (t) => {
        const jobs = await start(t, await open())
        const [forApp, forAgents] = [await add(jobs, 'a'), await add(jobs, 'b', 'agents')]
        assert.equal((await take(jobs)).id, forAgents)
        assert.equal((await take(jobs)).id, forApp)
        assert.equal(await jobs.take('scan', ME), null)
        assert.equal((await jobs.get(forApp))?.holder, ME)
    })

    // Handing over a batch has to reach the job that's already running, or two sides work on it.
    test('agents take over a batch, and hand it back', async (t) => {
        const { work, started, stopped, open: letGo } = held()
        const jobs = await start(t, await open(), work)
        const ids = [await add(jobs, 'a'), await add(jobs, 'b'), await add(jobs, 'c')]
        await until('the app starts one', () => started.length)
        assert.equal((await jobs.get(ids[0]!))?.holder, 'app')

        assert.deepEqual(await jobs.assign(ids, 'agents'), ids)
        await until('the app stops working on it', () => stopped.length)
        assert.deepEqual(stopped, [ids[0]])
        const mine = await take(jobs)
        assert.deepEqual(await jobs.assign([mine.id], 'agents'), [mine.id])
        await jobs.keep(mine) // Still held, since agents already had it.

        letGo()
        assert.deepEqual(await jobs.assign(ids, 'app'), ids)
        await assert.rejects(jobs.keep(mine), LostJob)
        await until('the app does all three', async () => {
            const all = await Promise.all(ids.map((id) => status(jobs, id)))
            return all.every((one) => one === 'done')
        })
    })

    // A failed job had no way back, and a finished one must not run again.
    test('handing over retries a failed job once and leaves a finished one', async (t) => {
        const jobs = await start(t, await open())
        const failed = await add(jobs, 'a')
        for (let i = 0; i < 3; i++) await jobs.fail(await take(jobs), 'broken')
        const done = await add(jobs, 'b')
        await jobs.finish(await take(jobs), { result: {} })

        assert.deepEqual(await jobs.assign([failed, done, 999], 'agents'), [failed])
        const again = await take(jobs)
        assert.deepEqual([again.id, again.runner], [failed, 'agents'])
        await jobs.fail(again, 'still broken')
        assert.equal(await status(jobs, failed), 'failed')
        assert.equal(await status(jobs, done), 'done')
    })

    // Without a rest, the app would call a model account that refuses again and again.
    test('after a refusal the app rests while agents go on', async (t) => {
        let calls = 0
        const work: Work = async () => {
            if (++calls === 1) throw new Refused('no credit left')
            return { result: {} }
        }
        const jobs = await start(t, await open(), work, { restSeconds: 3 })
        const id = await add(jobs)
        await until('the job is put back', async () => (await jobs.get(id))?.note === 'no credit left')
        const mine = await take(jobs)
        assert.equal(mine.attempt.retryCount, 0)
        await jobs.putBack(mine, 'your turn')
        await new Promise((resolve) => setTimeout(resolve, 1_500))
        assert.equal(calls, 1)
        await until('the app works again', async () => (await status(jobs, id)) === 'done')
    })
})

describe('Jobs with several workers on Postgres', needsPostgres, () => {
    // Each deploy used to mark the old version's running job as failed.
    test('a new version leaves a running job alone, then gets it when the old one stops', async (t) => {
        const url = await emptyDatabase()
        const [before, after] = [held(), held()]
        const old = await start(t, openPostgres(url), before.work)
        const failedOnce = await add(old)
        await until('the old version starts it', () => before.started.length)
        const next = await start(t, openPostgres(url), after.work)
        await new Promise((resolve) => setTimeout(resolve, 1_500))
        assert.deepEqual([before.stopped, after.started], [[], []])

        await old.stop()
        await until('the new version has it', () => after.started.length)
        const { status: now, note } = (await next.get(failedOnce))!
        assert.deepEqual({ now, note }, { now: 'running', note: 'The app restarted' })
        after.open()
        await until('it is done', async () => (await status(next, failedOnce)) === 'done')
    })

    // Taking and handing over lock the same two rows. In opposite orders they would block each other.
    test('a job can be handed over while someone is taking it', async (t) => {
        const db = openPostgres(await emptyDatabase())
        const jobs = await start(t, db)
        const id = await add(jobs)
        const assigned = await db.tx(async (tx) => {
            await tx.query('select 1 from pgboss.job for update') // What a take locks first.
            const assigned = jobs.assign([id], 'agents')
            const waiting = "select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"
            await until('the hand-over waits', async () => (await db.query(waiting)).rows.length)
            await tx.query('update job_runs set agent = agent') // What a take locks next.
            return { assigned }
        })
        assert.deepEqual(await assigned.assigned, [id])
    })

    // A connection cut in the middle must not leave half a finish, or a broken connection in the pool.
    test('a connection cut while finishing leaves the job running', async (t) => {
        const db = openPostgres(await emptyDatabase())
        const jobs = await start(t, db)
        await add(jobs)
        const job = await take(jobs)
        const cut = jobs.finish(job, {
            result: {},
            save: async (tx) => {
                const { rows } = await tx.query<{ pid: number }>('select pg_backend_pid() as pid')
                await db.query('select pg_terminate_backend($1)', [rows[0]!.pid])
                await tx.query('select 1')
            },
        })
        await assert.rejects(cut)
        assert.equal(await status(jobs, job.id), 'running')
        await jobs.finish(job, { result: {} })
        assert.equal(await status(jobs, job.id), 'done')
    })
})
