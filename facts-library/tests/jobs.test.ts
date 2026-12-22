import assert from 'node:assert/strict'
import { type TestContext, describe, test } from 'node:test'
import { z } from 'zod'
import { type Db, type Tx, openPostgres } from '../src/db.ts'
import { type HeldJob, Jobs, LostJob, Refused, type Runner, TIMING } from '../src/jobs.ts'
import { migrate } from '../src/migrate.ts'
import { emptyDatabase, needsPostgres, onBoth, until } from './support.ts'

const ME = 'me@posthog.com'
const payload = z.object({ part: z.string() })
const FAST = { quietSeconds: 10, retrySeconds: 0, pollSeconds: 0.5, checkSeconds: 1, sweepSeconds: 1 }
type Payload = z.infer<typeof payload>
interface Options {
    /** Without it, the app takes nothing and the test acts as the agent. */
    work?: (job: HeldJob<Payload>, signal: AbortSignal) => Promise<Record<string, unknown>>
    save?: (tx: Tx, result: object, job: { payload: Payload; runner: Runner }) => Promise<void>
    timing?: Partial<typeof TIMING>
}

/** A started queue with one kind of job, called `scan`. */
async function start(t: TestContext, db: Db, { work, save, timing }: Options = {}): Promise<Jobs> {
    await migrate(db)
    const jobs = new Jobs(db, { ...FAST, ...timing })
    jobs.register('scan', {
        payload,
        result: z.looseObject({ n: z.number().optional() }),
        work: work ?? (async () => assert.fail('no worker')),
        ...(save && { save }),
    })
    await jobs.start({ worker: !!work })
    t.after(async () => {
        await jobs.stop()
        await db.close()
    })
    return jobs
}
const add = (jobs: Jobs, part = 'a', runner?: 'app' | 'agents') =>
    jobs.add('scan', { part }, { by: ME, ...(runner && { runner }) })
const take = async (jobs: Jobs) => (await jobs.take(ME)) ?? assert.fail('nothing to take')
const status = async (jobs: Jobs, id: number) => (await jobs.get(id))?.status
const pause = () => new Promise((resolve) => setTimeout(resolve, 1_500)) // Three polls of the app.

/** Runs `then` once, right after the first query that contains `text`. */
function after(db: Db, text: string, then: () => Promise<unknown>): Db {
    let waiting = true
    const wrap = ({ query }: Tx): Tx['query'] => async (sql, values) => {
        const result = await query<any>(sql, values)
        if (waiting && sql.includes(text)) {
            waiting = false
            await then()
        }
        return result
    }
    return { ...db, query: wrap(db), tx: (fn) => db.tx((tx) => fn({ ...tx, query: wrap(tx) })) }
}

/** A handler that waits until the test lets it go, or until the app tells it to stop. */
function held() {
    const started: number[] = []
    const stopped: number[] = []
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    const work: Options['work'] = (job, signal) =>
        new Promise((resolve, reject) => {
            started.push(job.id)
            signal.addEventListener('abort', () => (stopped.push(job.id), reject(signal.reason)))
            void gate.then(() => resolve({ by: 'app' }))
        })
    return { work, started, stopped, open: () => open() }
}

onBoth('Jobs', (open) => {
    // A result saved apart from the job's end can be lost or saved twice after a crash. An agent's result used to
    // need its own way to be saved.
    for (const who of ['the app', 'an agent']) {
        test(`${who} does a job and its result is saved with it`, async (t) => {
            const db = await open()
            await db.exec('create table found (part text)')
            const jobs = await start(t, db, {
                ...(who === 'the app' && { work: async () => ({ n: 1 }) }),
                save: async (tx, _, job) => void (await tx.query('insert into found values ($1)', [job.payload.part])),
            })
            const id = await add(jobs, 'notebooks')
            if (who === 'an agent') await jobs.finish(await take(jobs), { n: 1 })
            await until('the job is done', async () => (await status(jobs, id)) === 'done')
            assert.deepEqual((await db.query('select part from found')).rows, [{ part: 'notebooks' }])
            assert.deepEqual((await jobs.get(id))?.result, { n: 1 })
        })
    }

    // A failed save that still finished the job would lose the result for good. So would a result nobody can read.
    test('a failed save or a bad result leaves the job running', async (t) => {
        const jobs = await start(t, await open(), { save: () => Promise.reject(new Error('disk')) })
        await add(jobs)
        const job = await take(jobs)
        await assert.rejects(jobs.finish(job, { n: 'one' }), z.ZodError)
        await assert.rejects(jobs.finish(job, { n: 1 }), /disk/)
        assert.equal(await status(jobs, job.id), 'running')
    })

    // A worker whose first reply got lost used to be told the job wasn't its own.
    test('finishing twice keeps the first result and saves once', async (t) => {
        let saves = 0
        const jobs = await start(t, await open(), { save: async () => void saves++ })
        await add(jobs)
        const job = await take(jobs)
        await jobs.finish(job, { n: 1 })
        await jobs.finish(job, { n: 2 })
        assert.equal(saves, 1)
        assert.deepEqual((await jobs.get(job.id))?.result, { n: 1 })
    })

    // An agent could finish the job it holds under another job's id, and save the result there.
    test("a job can't be finished under another job's id", async (t) => {
        const jobs = await start(t, await open())
        const other = await add(jobs, 'a', 'agents')
        const id = await add(jobs, 'b', 'agents')
        const [first, second] = [await take(jobs), await take(jobs)]
        await assert.rejects(jobs.finish({ id: other, attempt: second.attempt }, {}), LostJob)
        assert.deepEqual([first.id, second.id], [other, id])
        assert.equal(await status(jobs, id), 'running')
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

    // An old worker's late answer used to be accepted after a put back, and then lost. After a failure, the next try
    // is the same pg-boss job, so only the try count tells the two holders apart.
    for (const move of ['putBack', 'fail'] as const) {
        test(`someone who lost a job through ${move} can no longer change it`, async (t) => {
            const jobs = await start(t, await open())
            await add(jobs)
            const old = await take(jobs)
            await jobs[move](old, 'moved on')
            const now = await take(jobs)
            const lost = [() => jobs.finish(old, {}), () => jobs.fail(old, ''), () => jobs.putBack(old, ''), () => jobs.keep(old)]
            for (const change of lost) await assert.rejects(change, LostJob)
            await jobs.finish(now, { by: 'new' })
            for (const change of lost) await assert.rejects(change, LostJob)
            assert.deepEqual((await jobs.get(old.id))?.result, { by: 'new' })
        })
    }

    // A swallowed error would show a job as done that never was.
    test("a job fails for good after the app's third error", async (t) => {
        let calls = 0
        const jobs = await start(t, await open(), { work: () => Promise.reject(new Error(`error ${++calls}`)) })
        const id = await add(jobs)
        await until('the job has failed', async () => (await status(jobs, id)) === 'failed')
        assert.deepEqual([calls, (await jobs.get(id))?.note], [3, 'error 3'])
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

    // After a rollback, the old version used up the tries of every newer job it didn't know. An agent asking for work
    // was told that it had lost a job.
    test("a job this version can't do waits with a reason, and the next one is taken", async (t) => {
        const db = await open()
        const jobs = await start(t, db)
        const [badPayload, badKind, good] = [await add(jobs), await add(jobs), await add(jobs)]
        await assert.rejects(jobs.add('scan', { part: 1 }, { by: ME }), z.ZodError)
        await db.query(`update job_runs set payload = '{"old":true}' where id = $1`, [badPayload])
        await db.query(`update job_runs set kind = 'later' where id = $1`, [badKind])
        assert.equal((await take(jobs)).id, good)
        assert.equal(await jobs.take(ME), null)
        assert.match((await jobs.get(badPayload))!.note!, /can't do the job.*part/s)
        assert.match((await jobs.get(badKind))!.note!, /unknown kind later/)
        const { rows } = await db.query("select retry_limit from pgboss.job where state = 'created'")
        assert.deepEqual(rows, [{ retry_limit: 2 }, { retry_limit: 2 }])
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
        assert.equal(await jobs.take(ME), null)
        assert.equal((await db.query('select 1 from job_runs')).rows.length, 0)
    })

    // The app is meant to work one job at a time, and to leave the agents' jobs alone.
    test('the app does its own jobs one at a time', async (t) => {
        const { work, started, open: letGo } = held()
        const jobs = await start(t, await open(), { work })
        const forAgents = await add(jobs, 'a', 'agents')
        const [first, second] = [await add(jobs, 'b'), await add(jobs, 'c')]
        await until('the first job starts', () => started.length)
        assert.equal(await status(jobs, second), 'waiting')
        letGo()
        await until('both are done', async () => (await status(jobs, second)) === 'done')
        await pause()
        assert.deepEqual(started, [first, second])
        assert.equal(await status(jobs, forAgents), 'waiting')
    })

    // An agent that had to be given each job first would make taking over annoying.
    test("an agent takes the agents' jobs first, then the app's", async (t) => {
        const jobs = await start(t, await open())
        const [forApp, forAgents] = [await add(jobs, 'a'), await add(jobs, 'b', 'agents')]
        assert.equal((await take(jobs)).id, forAgents)
        assert.equal((await take(jobs)).id, forApp)
        assert.equal(await jobs.take(ME), null)
        assert.equal((await jobs.get(forApp))?.holder, ME)
    })

    // Handing over a batch has to reach the job that's already running, or two sides work on it.
    test('agents take over a batch, and hand it back', async (t) => {
        const { work, started, stopped, open: letGo } = held()
        const jobs = await start(t, await open(), { work })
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

    // A deploy or a hand-over used to send the job behind everyone who was waiting.
    test('a job keeps its place when it fails, is put back or is handed over', async (t) => {
        const jobs = await start(t, await open())
        const ids = [await add(jobs, 'a'), await add(jobs, 'b'), await add(jobs, 'c')]
        for (const move of ['fail', 'putBack'] as const) await jobs[move](await take(jobs), 'again')
        assert.deepEqual(await jobs.assign(ids.toReversed(), 'agents'), ids.toReversed())
        for (const id of ids) assert.equal((await take(jobs)).id, id)
    })

    // Agents used to lose the job to the app after its next failure, although the hand-over said it was theirs. Its
    // follow-up jobs would go to the app as well.
    test('a job an agent already took from the app stays with agents', async (t) => {
        const runners: Runner[] = []
        const jobs = await start(t, await open(), { save: async (_tx, _result, job) => void runners.push(job.runner) })
        const id = await add(jobs)
        const job = await take(jobs)
        assert.deepEqual(await jobs.assign([id], 'agents'), [id])
        await jobs.keep(job)
        await jobs.fail(job, 'broken')
        assert.equal((await jobs.get(id))?.runner, 'agents')
        const again = await take(jobs)
        await jobs.assign([id], 'agents')
        await jobs.finish(again, {})
        assert.deepEqual(runners, ['agents'])
    })

    // A failed job had no way back, and a finished one must not run again.
    test('handing over retries a failed job once and leaves a finished one', async (t) => {
        const jobs = await start(t, await open())
        const failed = await add(jobs, 'a')
        for (let i = 0; i < 3; i++) await jobs.fail(await take(jobs), 'broken')
        const done = await add(jobs, 'b')
        await jobs.finish(await take(jobs), {})

        assert.deepEqual(await jobs.assign([failed, done, 999], 'agents'), [failed])
        const again = await take(jobs)
        assert.deepEqual([again.id, (await jobs.get(failed))?.runner], [failed, 'agents'])
        await jobs.fail(again, 'still broken')
        assert.equal(await status(jobs, failed), 'failed')
        assert.equal(await status(jobs, done), 'done')
    })

    // Without a rest, the app would call a model account that refuses again and again.
    test('after a refusal the app rests while agents go on', async (t) => {
        let calls = 0
        const work = async () => {
            if (++calls === 1) throw new Refused('no credit left')
            return {}
        }
        const jobs = await start(t, await open(), { work, timing: { restSeconds: 3 } })
        const id = await add(jobs)
        await until('the job is put back', async () => (await jobs.get(id))?.note === 'no credit left')
        const mine = await take(jobs)
        assert.equal(mine.attempt.retryCount, 0)
        await jobs.putBack(mine, 'your turn')
        await pause()
        assert.equal(calls, 1)
        await until('the app works again', async () => (await status(jobs, id)) === 'done')
    })
})

describe('Jobs with several workers on Postgres', needsPostgres, () => {
    // Each deploy used to mark the old version's running job as failed.
    test('a new version leaves a running job alone, then gets it when the old one stops', async (t) => {
        const url = await emptyDatabase()
        const [before, next] = [held(), held()]
        const old = await start(t, openPostgres(url), before)
        const id = await add(old)
        await until('the old version starts it', () => before.started.length)
        const app = await start(t, openPostgres(url), next)
        await pause()
        assert.deepEqual([before.stopped, next.started], [[], []])

        await old.stop()
        await until('the new version has it', () => next.started.length)
        const { status: now, note } = (await app.get(id))!
        assert.deepEqual({ now, note }, { now: 'running', note: 'The app restarted' })
        next.open()
        await until('it is done', async () => (await status(app, id)) === 'done')
    })

    // Without these settings pg-boss deletes finished jobs after 7 days and waiting ones after 14, and gives a try 15
    // minutes. A queue that already exists used to keep its old settings.
    test('a new version updates the settings of the queue', async (t) => {
        const url = await emptyDatabase()
        await start(t, openPostgres(url), { timing: { limitSeconds: 5 } })
        const db = openPostgres(url)
        await add(await start(t, db, { timing: TIMING }))
        const { rows } = await db.query(`select deletion_seconds, expire_seconds, heartbeat_seconds, retry_delay,
            extract(year from age(keep_until, created_on))::int as years from pgboss.job`)
        const expected = { deletion_seconds: 0, expire_seconds: 3600, heartbeat_seconds: 900, retry_delay: 30, years: 9 }
        assert.deepEqual(rows, [expected])
    })

    // A job the worker picked up during a stop would start, and then be cut off by the end of the process.
    test('a job taken while the app stops is put back', async (t) => {
        const db = openPostgres(await emptyDatabase())
        let worked = false
        const work = async () => ({ worked: (worked = true) })
        const stopping = after(db, 'where boss_id', async () => void jobs.stop())
        const jobs = await start(t, stopping, { work })
        const id = await add(jobs)
        const note = async () => (await db.query<{ note: string }>('select note from job_runs where id = $1', [id])).rows[0]?.note
        await until('the job is put back', async () => (await note()) === 'The app restarted')
        assert.equal(worked, false)
    })

    // The app used to be mistaken for the agent that had the job before. Then a hand-over to agents did nothing.
    for (const move of ['fail', 'putBack'] as const) {
        test(`agents can take back a job the app took after an agent's ${move}`, async (t) => {
            const url = await emptyDatabase()
            const jobs = await start(t, openPostgres(url))
            const id = await add(jobs)
            await jobs[move](await take(jobs), 'your turn')
            const { work, started, stopped } = held()
            await start(t, openPostgres(url), { work })
            await until('the app has it', () => started.length)
            assert.equal((await jobs.get(id))?.holder, 'app')
            await jobs.assign([id], 'agents')
            await until('the app stops', () => stopped.length)
            await jobs.putBack(await take(jobs), 'later')
            assert.equal((await jobs.get(id))?.runner, 'agents')
        })
    }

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

    // The holder used to be read before the take was done. So the app was told it had a job that an agent kept, or
    // the agents' hand-over took the job from the agent that had just got it.
    test('a hand-over sees an agent that took the job a moment ago', async (t) => {
        const url = await emptyDatabase()
        const jobs = await start(t, openPostgres(url))
        const id = await add(jobs)
        const handOver = async (to: 'app' | 'agents') => {
            let job: HeldJob | undefined
            const during = after(openPostgres(url), 'from job_runs', async () => (job = await take(jobs)))
            assert.deepEqual(await (await start(t, during)).assign([id], to), [id])
            return job!
        }
        await jobs.keep(await handOver('agents'))
        await jobs.assign([id], 'app')
        await assert.rejects(jobs.keep(await handOver('app')), LostJob)
    })

    // A job put back between the two reads used to look done.
    test('a job looked at during a put back is never shown as done', async (t) => {
        const url = await emptyDatabase()
        const jobs = await start(t, openPostgres(url))
        const id = await add(jobs)
        const job = await take(jobs)
        const during = after(openPostgres(url), 'from job_runs', () => jobs.putBack(job, 'no credit'))
        assert.equal(await status(await start(t, during), id), 'running')
        assert.equal(await status(jobs, id), 'waiting')
    })

    // One job that was busy for 10 seconds used to fail the whole batch, after some jobs had already moved.
    test('a busy job is left out of a batch and the others move', async (t) => {
        const db = openPostgres(await emptyDatabase())
        const jobs = await start(t, db)
        const [first, busy, last] = [await add(jobs), await add(jobs), await add(jobs)]
        await db.tx(async (tx) => {
            await tx.query('select 1 from pgboss.job where id = (select boss_id from job_runs where id = $1) for update', [busy])
            assert.deepEqual(await jobs.assign([first, busy, last], 'agents'), [first, last])
        })
    })

    // A connection cut in the middle must not leave half a finish, or a broken connection in the pool.
    test('a connection cut while finishing leaves the job running', async (t) => {
        const db = openPostgres(await emptyDatabase())
        let cuts = 0
        const save = async (tx: Tx) => {
            if (cuts++) return
            const { rows } = await tx.query<{ pid: number }>('select pg_backend_pid() as pid')
            await db.query('select pg_terminate_backend($1)', [rows[0]!.pid])
            await tx.query('select 1')
        }
        const jobs = await start(t, db, { save })
        await add(jobs)
        const job = await take(jobs)
        await assert.rejects(jobs.finish(job, {}))
        assert.equal(await status(jobs, job.id), 'running')
        await jobs.finish(job, {})
        assert.equal(await status(jobs, job.id), 'done')
    })
})
