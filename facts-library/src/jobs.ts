import { randomUUID } from 'node:crypto'
import { type JobAttempt, type JobWithMetadata, PgBoss } from 'pg-boss'
import type { z } from 'zod'
import { type Db, type Tx, inTx } from './db.ts'

/** Who a waiting job is for. The app only takes its own. An agent takes the agents' jobs first, then the app's. */
export type Runner = 'app' | 'agents'

/** What a person sees. pg-boss's own states map onto these in `statusOf`. */
export type Status = 'waiting' | 'running' | 'done' | 'failed'

/** Proof of holding a job. An old holder's proof stops working once the job has moved on. */
export interface Hold {
    id: number
    attempt: JobAttempt
}

/** A job someone holds right now. */
export interface HeldJob<Payload = unknown> extends Hold {
    kind: string
    payload: Payload
}

/** What a job of this kind asks for, how the app does it, and how its result is saved, whoever did it. */
export interface Kind<Payload = any, Result extends Record<string, unknown> = any> {
    payload: z.ZodType<Payload>
    result: z.ZodType<Result>
    /** Does one job in the app. Must stop when `signal` aborts, since the job is no longer its own. */
    work: (job: HeldJob<Payload>, signal: AbortSignal) => Promise<Result>
    /**
     * Writes that must land together with the finished job. `work` can run twice, so save here and nowhere else.
     * Pass `runner` on when adding a follow-up job, so it goes to the same side.
     */
    save?: (tx: Tx, result: Result, job: { id: number; payload: Payload; runner: Runner }) => Promise<void>
}

export interface JobView {
    id: number
    kind: string
    payload: unknown
    requestedBy: string
    runner: Runner
    status: Status
    /** `app`, or the email of the person whose agent has it. Only while running. */
    holder: string | null
    /** Why it failed last, or why it was put back. */
    note: string | null
    result: object | null
}

/** The job was finished, put back or given to someone else. Stop working on it. */
export class LostJob extends Error {
    constructor(id: number) {
        super(`Job ${id} is no longer yours`)
    }
}

/** Thrown by `work` when the model account refuses. The job is put back without using a try, and the app rests. */
export class Refused extends Error {}

export const TIMING = {
    /** A job whose holder hasn't been heard from for this long is taken back, and that uses a try. */
    quietSeconds: 15 * 60,
    /** The longest one try may take. */
    limitSeconds: 60 * 60,
    /** The wait after a failure. */
    retrySeconds: 30,
    /** How long the app takes no jobs after a refusal, and how long a job waits that this version can't do. */
    restSeconds: 15 * 60,
    /** How often the app looks for its next job. */
    pollSeconds: 2,
    /** How soon the app notices that its job was taken away. */
    checkSeconds: 5,
    /** How often to look for quiet jobs. */
    sweepSeconds: 60,
}

// One pg-boss queue holds every kind of job, so the app has one worker, and one rest after a refusal.
const QUEUE = 'jobs'
const RETRIES = 2
const KEEP_WAITING_SECONDS = 10 * 365 * 24 * 60 * 60
const STOP_MS = 5_000
const LOCK_TIMEOUT = '55P03'

// pg-boss takes the highest priority first. A job's priority holds its side and its place in line, which is its
// id. So it keeps its place when it's tried again, put back or handed over.
const AGENTS_FROM = -1_000_000_000
const priorityOf = (id: number, runner: Runner): number => (runner === 'agents' ? AGENTS_FROM : 0) - id
const runnerOf = (job: { priority: number }): Runner => (job.priority > AGENTS_FROM ? 'app' : 'agents')

interface Row {
    id: number
    kind: string
    payload: unknown
    requested_by: string
    boss_id: string
    agent: string | null
    agent_try: number | null
    note: string | null
}

// Lock order: the pg-boss job first, then job_runs. Taking a job can't do it the other way round.
export class Jobs {
    #db: Db
    #timing: typeof TIMING
    #boss: PgBoss
    #kinds = new Map<string, Kind>()
    #running = new Map<string, HeldJob>()
    #rest: NodeJS.Timeout | undefined
    #stopping = new AbortController()

    constructor(db: Db, timing: Partial<typeof TIMING> = {}) {
        this.#db = db
        this.#timing = { ...TIMING, ...timing }
        this.#boss = new PgBoss({
            ...db.boss,
            schedule: false,
            superviseIntervalSeconds: this.#timing.sweepSeconds,
            monitorIntervalSeconds: this.#timing.sweepSeconds,
        })
        this.#boss.on('error', (error) => console.error('pg-boss error', error))
    }

    /** Call before `start`. */
    register<Payload, Result extends Record<string, unknown>>(name: string, kind: Kind<Payload, Result>): void {
        this.#kinds.set(name, kind)
    }

    /** Without the worker, this copy of the app does no jobs itself, and agents still can. */
    async start({ worker = true } = {}): Promise<void> {
        await this.#boss.start()
        const options = {
            retryLimit: RETRIES,
            retryDelay: this.#timing.retrySeconds,
            heartbeatSeconds: this.#timing.quietSeconds,
            expireInSeconds: this.#timing.limitSeconds,
            // pg-boss would delete finished jobs after 7 days, and waiting ones after 14.
            deleteAfterSeconds: 0,
            retentionSeconds: KEEP_WAITING_SECONDS,
        }
        await this.#boss.createQueue(QUEUE, options)
        // createQueue leaves an existing queue as it is.
        await this.#boss.updateQueue(QUEUE, options)
        if (worker) await this.#startWorker()
    }

    /** Puts the app's running job back without using a try, so the next version can take it at once. */
    async stop(): Promise<void> {
        this.#stopping.abort(new Error('The app is stopping'))
        clearTimeout(this.#rest)
        await this.#boss.offWork(QUEUE, { wait: false })
        await Promise.all([...this.#running.values()].map((job) => this.#putBackForStop(job)))
        await this.#boss.stop({ timeout: STOP_MS })
    }

    /** Pass `tx` to add the job together with other writes. */
    async add(
        kind: string,
        payload: unknown,
        { by, runner = 'app', tx }: { by: string; runner?: Runner; tx?: Tx }
    ): Promise<number> {
        this.#kind(kind).payload.parse(payload)
        const insert = async (tx: Tx): Promise<number> => {
            const bossId = randomUUID()
            const { rows } = await tx.query<{ id: number }>(
                'insert into job_runs (kind, payload, requested_by, boss_id) values ($1, $2, $3, $4) returning id',
                [kind, JSON.stringify(payload), by, bossId]
            )
            const { id } = rows[0]!
            await this.#boss.send(QUEUE, null, { id: bossId, priority: priorityOf(id, runner), ...inTx(tx) })
            return id
        }
        return tx ? insert(tx) : this.#db.tx(insert)
    }

    /** The next job for an agent, or null when nothing is waiting. `by` is the email of the agent's person. */
    async take(by: string): Promise<HeldJob | null> {
        for (;;) {
            const held = await this.#db.tx(async (tx) => {
                const options = { includeMetadata: true, ...inTx(tx) } as const
                const [forAgents] = await this.#boss.fetch(QUEUE, { ...options, maxPriority: AGENTS_FROM })
                const job = forAgents ?? (await this.#boss.fetch(QUEUE, options))[0]
                if (!job) return null
                await tx.query('update job_runs set agent = $2, agent_try = $3 where boss_id = $1', [
                    job.id,
                    by,
                    job.retryCount,
                ])
                return this.#held(tx, job)
            })
            if (!held) return null
            const job = await this.#readable(held)
            if (job) return job
        }
    }

    /** An agent's sign of life. Throws LostJob when the job has moved on. */
    async keep(job: Hold): Promise<void> {
        const { affected } = await this.#boss.touch(QUEUE, job.attempt)
        if (!affected) throw new LostJob(job.id)
    }

    /** Finishing twice is fine, since the first reply can get lost. The first result stays and is saved once. */
    async finish(job: Hold, result: unknown): Promise<void> {
        await this.#db.tx(async (tx) => {
            const row = await this.#rowOf(tx, job)
            if (!row) throw new LostJob(job.id)
            const kind = this.#kind(row.kind)
            const valid = kind.result.parse(result)
            const { affected } = await this.#boss.complete(QUEUE, job.attempt, valid, inTx(tx))
            const bossJob = await this.#boss.getJobById(QUEUE, job.attempt.id, inTx(tx))
            if (affected && bossJob) {
                const payload = kind.payload.parse(row.payload)
                return kind.save?.(tx, valid, { id: row.id, payload, runner: runnerOf(bossJob) })
            }
            // A put back also completes the pg-boss job, but then the row points at a new one.
            const finished = bossJob?.state === 'completed' && bossJob.retryCount === job.attempt.retryCount
            if (!finished || !(await this.#rowOf(tx, job))) throw new LostJob(job.id)
        })
    }

    /** Uses a try. The job waits and is taken again, or has failed after the third. */
    async fail(job: Hold, why: string): Promise<void> {
        const { affected } = await this.#boss.fail(QUEUE, job.attempt, { message: why })
        if (!affected) throw new LostJob(job.id)
    }

    /** Gives a job back without using a try. */
    async putBack(job: Hold, why: string): Promise<void> {
        const replaced = await this.#db.tx((tx) => this.#replace(tx, job, why))
        if (!replaced) throw new LostJob(job.id)
    }

    /**
     * Hands jobs to the app or to agents, one or many, whatever they're doing. A waiting job changes sides. A
     * running one is taken from its holder without using a try, unless the right side already has it. A failed one
     * gets one more try. Returns the ids that are now with `to`. A missing id is unknown, finished, or was busy at
     * that very moment, so asking again is safe.
     */
    async assign(ids: number[], to: Runner): Promise<number[]> {
        const assigned: number[] = []
        for (const id of ids) {
            try {
                if (await this.#db.tx((tx) => this.#assign(tx, id, to))) assigned.push(id)
            } catch (error) {
                // One busy job mustn't stop the others.
                if ((error as { code?: string }).code !== LOCK_TIMEOUT) throw error
            }
        }
        return assigned
    }

    async get(id: number): Promise<JobView | null> {
        const found = await this.#db.tx(async (tx) => {
            // Both reads see the same moment, or a job put back in between would look done.
            await tx.query('set transaction isolation level repeatable read')
            const { rows } = await tx.query<Row>('select * from job_runs where id = $1', [id])
            const row = rows[0]
            return row && { row, job: await this.#boss.getJobById<unknown>(QUEUE, row.boss_id, inTx(tx)) }
        })
        if (!found) return null
        const { row, job } = found
        if (!job) throw new Error(`Job ${id} is missing from pg-boss`)
        const status = statusOf(job)
        return {
            id,
            kind: row.kind,
            payload: row.payload,
            requestedBy: row.requested_by,
            runner: runnerOf(job),
            status,
            holder: status === 'running' ? (agentOf(row, job) ?? 'app') : null,
            note: status === 'done' ? null : (errorOf(job) ?? row.note),
            result: status === 'done' ? (job.output as object) : null,
        }
    }

    async #startWorker(): Promise<void> {
        const options = {
            includeMetadata: true,
            minPriority: AGENTS_FROM + 1,
            pollingIntervalSeconds: this.#timing.pollSeconds,
            heartbeatRefreshSeconds: this.#timing.checkSeconds,
        } as const
        await this.#boss.work<unknown, void, typeof options>(QUEUE, options, async ([job]) => this.#work(job!))
    }

    /** One job in the app. Throwing makes pg-boss fail the job, which uses a try. */
    async #work(bossJob: JobWithMetadata<unknown>): Promise<void> {
        const held = await this.#held(this.#db, bossJob)
        if (!held) return
        this.#running.set(held.attempt.id, held)
        try {
            if (this.#stopping.signal.aborted) return await this.#putBackForStop(held)
            const job = await this.#readable(held)
            if (!job) return
            const signal = AbortSignal.any([bossJob.signal, this.#stopping.signal])
            await this.finish(job, await this.#kind(job.kind).work(job, signal))
        } catch (error) {
            // Someone else has the job, or pg-boss already failed it for running too long.
            if (error instanceof LostJob || bossJob.signal.aborted) return
            if (this.#stopping.signal.aborted) return await this.#putBackForStop(held)
            if (error instanceof Refused) {
                this.#startRest()
                return await this.putBack(held, error.message)
            }
            console.error('Job failed', { id: held.id, kind: held.kind, error })
            throw error
        } finally {
            this.#running.delete(held.attempt.id)
        }
    }

    /** Null when the job was handed over right after it was taken. */
    async #held(tx: Tx, job: JobWithMetadata<unknown>): Promise<HeldJob | null> {
        const { rows } = await tx.query<Row>('select * from job_runs where boss_id = $1', [job.id])
        const row = rows[0]
        if (!row) return null
        const attempt = { id: job.id, retryCount: job.retryCount }
        return { id: row.id, kind: row.kind, payload: row.payload, attempt }
    }

    /**
     * The job with its payload checked. Null when this version can't do it, because a newer or older one added it.
     * Then it waits for a version that can, without using a try.
     */
    async #readable(job: HeldJob): Promise<HeldJob | null> {
        const parsed = this.#kinds.get(job.kind)?.payload.safeParse(job.payload)
        if (parsed?.success) return { ...job, payload: parsed.data }
        const why = parsed ? parsed.error.message : `unknown kind ${job.kind}`
        console.error("This version of the app can't do a job", { id: job.id, why })
        const note = `This version of the app can't do the job: ${why}`
        await this.#db.tx((tx) => this.#replace(tx, job, note, this.#timing.restSeconds))
        return null
    }

    #startRest(): void {
        void this.#boss.offWork(QUEUE, { wait: false })
        this.#rest = setTimeout(() => {
            this.#startWorker().catch((error) => console.error('Could not start again after a rest', error))
        }, this.#timing.restSeconds * 1000)
    }

    async #putBackForStop(job: Hold): Promise<void> {
        try {
            await this.putBack(job, 'The app restarted')
        } catch (error) {
            if (!(error instanceof LostJob)) throw error
        }
    }

    /** The job's row, or null when `attempt` belongs to another job or an earlier pg-boss job. */
    async #rowOf(tx: Tx, { id, attempt }: Hold): Promise<Row | null> {
        const { rows } = await tx.query<Row>('select * from job_runs where id = $1 and boss_id = $2', [id, attempt.id])
        return rows[0] ?? null
    }

    async #assign(tx: Tx, id: number, to: Runner): Promise<boolean> {
        const { rows } = await tx.query<Row>('select * from job_runs where id = $1', [id])
        if (!rows[0]) return false
        const bossId = rows[0].boss_id
        const priority = priorityOf(id, to)
        // Each does nothing unless the job is in the state it's for.
        await this.#boss.retry(QUEUE, bossId, inTx(tx))
        const { updated } = await this.#boss.update(QUEUE, undefined, { id: bossId, priority, ...inTx(tx) })
        if (updated) return true

        // Running or done. pg-boss can't change the side of a running job, so this does, and it locks the job.
        const { rows: running } = await tx.query<{ retryCount: number }>(
            `update pgboss.job set priority = $3 where name = $1 and id = $2 and state = 'active'
            returning retry_count as "retryCount"`,
            [QUEUE, bossId, priority]
        )
        if (!running[0]) return false
        const hold = { id, attempt: { id: bossId, retryCount: running[0].retryCount } }
        // Read again, since someone may have taken the job while this waited for it.
        const row = await this.#rowOf(tx, hold)
        if (row && (agentOf(row, hold.attempt) ? 'agents' : 'app') === to) return true
        return this.#replace(tx, hold, `Handed to ${to}`)
    }

    /** Ends this attempt and queues a new pg-boss job with only the tries that are left. False if it has moved on. */
    async #replace(tx: Tx, { attempt }: Hold, why: string, startAfter = 0): Promise<boolean> {
        const { affected } = await this.#boss.complete(QUEUE, attempt, { putBack: why }, inTx(tx))
        const old = await this.#boss.getJobById(QUEUE, attempt.id, inTx(tx))
        if (!affected || !old) return false
        const bossId = await this.#boss.send(QUEUE, null, {
            priority: old.priority,
            retryLimit: old.retryLimit - attempt.retryCount,
            startAfter,
            ...inTx(tx),
        })
        await tx.query(
            'update job_runs set boss_id = $2, agent = null, agent_try = null, note = $3 where boss_id = $1',
            [attempt.id, bossId, why]
        )
        return true
    }

    #kind(name: string): Kind {
        const kind = this.#kinds.get(name)
        if (!kind) throw new Error(`Unknown kind of job ${name}`)
        return kind
    }
}

/** The person whose agent holds a running job, or null when the app holds it. */
function agentOf(row: Row, job: { retryCount: number }): string | null {
    return row.agent_try === job.retryCount ? row.agent : null
}

function statusOf({ state }: JobWithMetadata<unknown>): Status {
    switch (state) {
        case 'created':
        case 'retry':
            return 'waiting'
        case 'active':
            return 'running'
        case 'completed':
            return 'done'
        case 'failed':
            return 'failed'
        default:
            throw new Error(`Unexpected pg-boss state ${state}`)
    }
}

/** pg-boss puts its own errors one level deeper than ours. */
function errorOf({ output }: JobWithMetadata<unknown>): string | null {
    const error = output as { message?: string; value?: { message?: string } } | null
    return error?.message ?? error?.value?.message ?? null
}
