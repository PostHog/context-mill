import { checkScheduledDomains, TrackRequired } from './tracking.js'
import type { Sql } from './db.js'
import { claimNextQueuedJob, listRecentJobs, readPoolState, updatePrioritizeJob } from './job-store.js'
import { IncompleteJob, type JobHandler, type JobQueueName, type JobRunRow, type JobStatus } from './job-types.js'

interface Options {
    maxRetries: number
    retryDelayMs?: number
    onWake?: () => void
}

function requireComplete(result: Record<string, unknown>) {
    if (
        result.incomplete ||
        (typeof result.expected === 'number' && result.settled !== result.expected) ||
        Number(result.rejected ?? 0) > 0
    ) {
        throw new IncompleteJob(String(result.reason || 'Some work remains unverified'), result)
    }
}

export class JobWorker {
    private readonly handlers = new Map<JobQueueName, JobHandler>()
    private readonly attempts = new Map<number, number>()
    private running?: { id: number; controller: AbortController }
    private activeDrain: Promise<void> | null = null
    private wakeRequested = false
    private stopped = false

    constructor(
        private sql: Sql,
        private options: Options
    ) {}

    private async finish(
        id: number,
        status: 'completed' | 'incomplete' | 'failed',
        result: Record<string, unknown> | null,
        error: string | null
    ) {
        await this.sql.query(
            `update job_runs set status=$2, step=$2, result=$3::jsonb, error=$4, finished_at=now()
             where id=$1 and status='running'`,
            [id, status, result === null ? null : JSON.stringify(result), error]
        )
        this.attempts.delete(id)
    }

    private async onError(id: number, err: unknown) {
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 4000)
        if (
            err instanceof TrackRequired ||
            err instanceof IncompleteJob ||
            (err instanceof Error && err.name === 'TimeoutError')
        ) {
            return this.finish(id, 'incomplete', err instanceof IncompleteJob ? err.counts : {}, message)
        }
        const prior = this.attempts.get(id) ?? 0
        if (
            this.stopped ||
            prior >= this.options.maxRetries ||
            (err instanceof Error && err.name === 'AgentConfigError')
        ) {
            return this.finish(id, 'failed', null, message)
        }
        this.attempts.set(id, prior + 1)
        await this.sql.query(
            `update job_runs set status='queued',step='retrying',error=$2
            where id=$1 and status='running'`,
            [id, message]
        )
        const delay = this.options.retryDelayMs ?? 0
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    }

    private async run(job: JobRunRow) {
        const runId = Number(job.id)
        const controller = new AbortController()
        this.running = { id: runId, controller }
        const setStep = async (step: string) => {
            await this.sql.query("update job_runs set step=$2 where id=$1 and status='running'", [
                runId,
                step.slice(0, 80),
            ])
        }
        try {
            await checkScheduledDomains(this.sql, [job])
            const handler = this.handlers.get(job.queue)
            if (!handler) throw new IncompleteJob('No handler registered for ' + job.queue)
            const result = await handler(job.payload ?? {}, { runId, setStep, signal: controller.signal })
            requireComplete(result)
            if (!controller.signal.aborted) await this.finish(runId, 'completed', result, null)
        } catch (err) {
            if (!controller.signal.aborted) await this.onError(runId, err)
        } finally {
            this.running = undefined
        }
    }

    private async runUntilIdle() {
        while (!this.stopped) {
            this.wakeRequested = false
            const job = await claimNextQueuedJob(this.sql)
            if (job) await this.run(job)
            else if (!this.wakeRequested) break
        }
    }

    drain(): Promise<void> {
        if (this.stopped) return Promise.resolve()
        if (this.activeDrain) {
            // A submit can race with an empty claim. Make another pass before idling.
            this.wakeRequested = true
            return this.activeDrain
        }
        this.activeDrain = this.runUntilIdle()
            .catch((err) => {
                if (!this.stopped) console.error('[jobs] pool fault:', err)
            })
            .finally(() => {
                this.activeDrain = null
                if (this.wakeRequested && !this.stopped) void this.drain()
            })
        return this.activeDrain
    }

    private wake() {
        if (this.stopped) return
        this.options.onWake?.()
        void this.drain()
    }

    readonly register = (queue: JobQueueName, handler: JobHandler) => {
        this.handlers.set(queue, handler)
    }
    readonly getPoolState = () => readPoolState(this.sql)
    readonly listRecent = (limit?: number, filter?: { queue?: JobQueueName; status?: JobStatus }) =>
        listRecentJobs(this.sql, limit, filter)
    readonly pausePool = async (paused: boolean) => {
        await this.sql.query(
            `insert into worker_pool (id,paused,updated_at) values (1,$1,now())
               on conflict (id) do update set paused=excluded.paused,updated_at=now()`,
            [paused]
        )
        if (!paused) this.wake()
        return this.getPoolState()
    }
    readonly prioritizeJob = async (id: number) => {
        const row = await updatePrioritizeJob(this.sql, id)
        if (row) this.wake()
        return row
    }
    readonly cancelJob = async (id: number) => {
        if (this.running?.id === id) this.running.controller.abort()
        this.attempts.delete(id)
        const { rows } = await this.sql.query<JobRunRow>(
            `update job_runs set status='cancelled',step='cancelled',finished_at=now()
             where id=$1 and status in ('queued','running') returning *`,
            [id]
        )
        if (rows.length) this.wake()
        return rows[0] ?? null
    }

    markStarted() {
        this.stopped = false
    }

    async stop(drainAll = false) {
        if (!drainAll) this.stopped = true
        while (this.activeDrain) await this.activeDrain
        this.stopped = true
    }
}
