import { type JobAttempt, type JobWithMetadata, PgBoss } from 'pg-boss'
import type { z } from 'zod'
import { type Db, type Tx, inTx } from './db.ts'

/** Who a waiting job is for. The app only takes its own. An agent takes the agents' jobs first, then the app's. */
export type Runner = 'app' | 'agents'

/** What a person sees. pg-boss's own states map onto these in `statusOf`. */
export type Status = 'waiting' | 'running' | 'done' | 'failed'

/** A job someone holds right now. `attempt` proves it, so an old holder can't end a job that has moved on. */
export interface HeldJob<Payload = unknown> {
    id: number
    queue: string
    payload: Payload
    /** Pass this on when adding a follow-up job, so it goes to the same side. */
    runner: Runner
    attempt: JobAttempt
}

export interface Done {
    result: object
    /** Writes that must land together with the finished job. A job can run twice, so save here and nowhere else. */
    save?: (tx: Tx) => Promise<void>
}

export interface Queue<Payload = any> {
    payload: z.ZodType<Payload>
    /** Does one job in the app. Must stop when `signal` aborts, since the job is no longer its own. */
    work: (job: HeldJob<Payload>, signal: AbortSignal) => Promise<Done>
    /** How many jobs the app does at once. 1 by default, and 0 leaves them all to agents. */
    workers?: number
}

export interface JobView {
    id: number
    queue: string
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
    /** How long the app takes no jobs after a refusal. */
    restSeconds: 15 * 60,
    /** How often the app looks for its next job. */
    pollSeconds: 2,
    /** How soon the app notices that its job was taken away. */
    checkSeconds: 5,
    /** How often to look for quiet jobs. */
    sweepSeconds: 60,
}

const RETRIES = 2
const KEEP_WAITING_SECONDS = 10 * 365 * 24 * 60 * 60
const STOP_MS = 5_000

// The side a job is on is its pg-boss priority, because pg-boss can change that on a waiting job without
// touching its tries, and lets a worker ask for a range of it.
const PRIORITY: Record<Runner, number> = { app: 0, agents: -1 }

interface Row {
    id: number
    queue: string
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
    #queues = new Map<string, Queue>()
    #running = new Map<string, HeldJob>()
    #rests = new Map<string, NodeJS.Timeout>()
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
    register<Payload>(name: string, queue: Queue<Payload>): void {
        this.#queues.set(name, queue)
    }

    async start(): Promise<void> {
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
        for (const name of this.#queues.keys()) {
            await this.#boss.createQueue(name, options)
            // createQueue leaves an existing queue as it is.
            await this.#boss.updateQueue(name, options)
            await this.#startWorkers(name)
        }
    }

    /** Puts the app's running jobs back without using a try, so the next version can take them at once. */
    async stop(): Promise<void> {
        this.#stopping.abort(new Error('The app is stopping'))
        for (const rest of this.#rests.values()) clearTimeout(rest)
        for (const name of this.#queues.keys()) await this.#boss.offWork(name, { wait: false })
        await Promise.all([...this.#running.values()].map((job) => this.#putBackForStop(job)))
        await this.#boss.stop({ timeout: STOP_MS })
    }

    /** Pass `tx` to add the job together with other writes. */
    async add(
        name: string,
        payload: unknown,
        { by, runner = 'app', tx }: { by: string; runner?: Runner; tx?: Tx }
    ): Promise<number> {
        const valid = this.#queue(name).payload.parse(payload)
        const insert = async (tx: Tx): Promise<number> => {
            const bossId = await this.#boss.send(name, null, { priority: PRIORITY[runner], ...inTx(tx) })
            const { rows } = await tx.query<{ id: number }>(
                'insert into job_runs (queue, payload, requested_by, boss_id) values ($1, $2, $3, $4) returning id',
                [name, JSON.stringify(valid), by, bossId]
            )
            return rows[0]!.id
        }
        return tx ? insert(tx) : this.#db.tx(insert)
    }

    /** The next job for an agent, or null when nothing is waiting. `by` is the email of the agent's person. */
    async take(name: string, by: string): Promise<HeldJob | null> {
        const held = await this.#db.tx(async (tx) => {
            const options = { includeMetadata: true, ...inTx(tx) } as const
            const [forAgents] = await this.#boss.fetch(name, { ...options, maxPriority: PRIORITY.agents })
            const job = forAgents ?? (await this.#boss.fetch(name, options))[0]
            if (!job) return null
            await tx.query('update job_runs set agent = $2, agent_try = $3 where boss_id = $1', [
                job.id,
                by,
                job.retryCount,
            ])
            return this.#held(tx, job)
        })
        return held && this.#checked(held)
    }

    /** An agent's sign of life. Throws LostJob when the job has moved on. */
    async keep(job: HeldJob): Promise<void> {
        const { affected } = await this.#boss.touch(job.queue, job.attempt)
        if (!affected) throw new LostJob(job.id)
    }

    /** Finishing twice is fine, since the first reply can get lost. The first result stays and `save` runs once. */
    async finish(job: HeldJob, { result, save }: Done): Promise<void> {
        await this.#db.tx(async (tx) => {
            const { affected } = await this.#boss.complete(job.queue, job.attempt, result, inTx(tx))
            if (affected) return save?.(tx)
            if (!(await this.#finishedBy(tx, job))) throw new LostJob(job.id)
        })
    }

    /** Uses a try. The job waits and is taken again, or has failed after the third. */
    async fail(job: HeldJob, why: string): Promise<void> {
        const { affected } = await this.#boss.fail(job.queue, job.attempt, { message: why })
        if (!affected) throw new LostJob(job.id)
    }

    /** Gives a job back without using a try. */
    async putBack(job: HeldJob, why: string): Promise<void> {
        const replaced = await this.#db.tx((tx) => this.#replace(tx, job.queue, job.attempt, job.runner, why))
        if (!replaced) throw new LostJob(job.id)
    }

    /**
     * Hands jobs to the app or to agents, one or many, whatever they're doing. A waiting job changes sides. A
     * running one is taken from its holder without using a try, unless the right side already has it. A failed one
     * gets one more try. Returns the ids that are now with `to`. A missing id is unknown, finished, or was moving
     * at that very moment, so asking again is safe.
     */
    async assign(ids: number[], to: Runner): Promise<number[]> {
        const assigned: number[] = []
        for (const id of ids) {
            if (await this.#db.tx((tx) => this.#assign(tx, id, to))) assigned.push(id)
        }
        return assigned
    }

    async get(id: number): Promise<JobView | null> {
        const { rows } = await this.#db.query<Row>('select * from job_runs where id = $1', [id])
        const row = rows[0]
        if (!row) return null
        const job = await this.#boss.getJobById<unknown>(row.queue, row.boss_id)
        if (!job) throw new Error(`Job ${id} is missing from pg-boss`)
        const status = statusOf(job)
        return {
            id,
            queue: row.queue,
            payload: row.payload,
            requestedBy: row.requested_by,
            runner: runnerOf(job),
            status,
            holder: status === 'running' ? (agentOf(row, job) ?? 'app') : null,
            note: status === 'done' ? null : (errorOf(job) ?? row.note),
            result: status === 'done' ? (job.output as object) : null,
        }
    }

    async #startWorkers(name: string): Promise<void> {
        const { workers = 1 } = this.#queue(name)
        if (!workers) return
        const options = {
            includeMetadata: true,
            minPriority: PRIORITY.app,
            localConcurrency: workers,
            pollingIntervalSeconds: this.#timing.pollSeconds,
            heartbeatRefreshSeconds: this.#timing.checkSeconds,
        } as const
        await this.#boss.work<unknown, void, typeof options>(name, options, async ([job]) => this.#work(job!))
    }

    /** One job in the app. Throwing makes pg-boss fail the job, which uses a try. */
    async #work(bossJob: JobWithMetadata<unknown>): Promise<void> {
        const held = await this.#held(this.#db, bossJob)
        if (!held) return
        this.#running.set(held.attempt.id, held)
        try {
            if (this.#stopping.signal.aborted) return await this.#putBackForStop(held)
            const job = await this.#checked(held)
            const signal = AbortSignal.any([bossJob.signal, this.#stopping.signal])
            await this.finish(job, await this.#queue(job.queue).work(job, signal))
        } catch (error) {
            // Someone else has the job, or pg-boss already failed it for running too long.
            if (error instanceof LostJob || bossJob.signal.aborted) return
            if (this.#stopping.signal.aborted) return await this.#putBackForStop(held)
            if (error instanceof Refused) {
                this.#rest(held.queue)
                return await this.putBack(held, error.message)
            }
            console.error('Job failed', { id: held.id, queue: held.queue, error })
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
        return { id: row.id, queue: row.queue, payload: row.payload, runner: runnerOf(job), attempt }
    }

    /** An older version of the app may have added the job, so its payload is checked again when it's taken. */
    async #checked(job: HeldJob): Promise<HeldJob> {
        const parsed = this.#queue(job.queue).payload.safeParse(job.payload)
        if (parsed.success) return { ...job, payload: parsed.data }
        await this.fail(job, `The request doesn't fit this version of the app: ${parsed.error.message}`)
        throw new LostJob(job.id)
    }

    #rest(name: string): void {
        if (this.#rests.has(name)) return
        void this.#boss.offWork(name, { wait: false })
        const wake = () => {
            this.#rests.delete(name)
            this.#startWorkers(name).catch((error) => console.error('Could not start again after a rest', error))
        }
        this.#rests.set(name, setTimeout(wake, this.#timing.restSeconds * 1000))
    }

    async #putBackForStop(job: HeldJob): Promise<void> {
        try {
            await this.putBack(job, 'The app restarted')
        } catch (error) {
            if (!(error instanceof LostJob)) throw error
        }
    }

    async #finishedBy(tx: Tx, { id, queue, attempt }: HeldJob): Promise<boolean> {
        const { rows } = await tx.query('select 1 from job_runs where id = $1 and boss_id = $2', [id, attempt.id])
        const job = await this.#boss.getJobById(queue, attempt.id, inTx(tx))
        return rows.length === 1 && job?.state === 'completed' && job.retryCount === attempt.retryCount
    }

    async #assign(tx: Tx, id: number, to: Runner): Promise<boolean> {
        const { rows } = await tx.query<Row>('select * from job_runs where id = $1', [id])
        const row = rows[0]
        if (!row) return false
        // Each does nothing unless the job is in the state it's for.
        await this.#boss.retry(row.queue, row.boss_id, inTx(tx))
        const moved = await this.#boss.update(row.queue, undefined, {
            id: row.boss_id,
            priority: PRIORITY[to],
            ...inTx(tx),
        })
        if (moved.updated) return true

        const job = await this.#boss.getJobById(row.queue, row.boss_id, inTx(tx))
        if (job?.state !== 'active') return false
        if ((agentOf(row, job) ? 'agents' : 'app') === to) return true
        return this.#replace(tx, row.queue, { id: job.id, retryCount: job.retryCount }, to, `Handed to ${to}`)
    }

    /** Ends this attempt and queues a new pg-boss job with only the tries that are left. False if it has moved on. */
    async #replace(tx: Tx, queue: string, attempt: JobAttempt, runner: Runner, why: string): Promise<boolean> {
        const old = await this.#boss.getJobById(queue, attempt.id, inTx(tx))
        const { affected } = await this.#boss.complete(queue, attempt, { putBack: why }, inTx(tx))
        if (!affected || !old) return false
        const bossId = await this.#boss.send(queue, null, {
            priority: PRIORITY[runner],
            retryLimit: old.retryLimit - attempt.retryCount,
            ...inTx(tx),
        })
        await tx.query(
            'update job_runs set boss_id = $2, agent = null, agent_try = null, note = $3 where boss_id = $1',
            [attempt.id, bossId, why]
        )
        return true
    }

    #queue(name: string): Queue {
        const queue = this.#queues.get(name)
        if (!queue) throw new Error(`Unknown queue ${name}`)
        return queue
    }
}

function runnerOf(job: { priority: number }): Runner {
    return job.priority === PRIORITY.agents ? 'agents' : 'app'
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
