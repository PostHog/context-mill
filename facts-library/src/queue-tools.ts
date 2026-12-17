import { z } from 'zod'
import { JOB_QUEUES, type JobScheduler } from './jobs.js'
import { SLUG_RE, VerificationError } from './settlement-schema.js'
import type { FactsTool } from './tools.js'

// The generic job endpoint cannot bypass the public evidence checks on a targeted draft.
export const EnqueueJob = z.strictObject({
    queue: z.enum(JOB_QUEUES).exclude(['draft_docs_fix', 'daily_dump']),
    payload: z.record(z.string(), z.unknown()).default({}),
    priority: z.number().int().min(0).max(1000).optional(),
    domain_slug: z.string().regex(SLUG_RE).optional(),
    scope_label: z.string().trim().max(240).optional(),
})

export async function enqueueJob(jobs: JobScheduler, raw: z.input<typeof EnqueueJob>, actor: string) {
    const input = EnqueueJob.parse(raw)
    const job = await jobs.enqueue(input.queue, input.payload, actor, {
        priority: input.priority,
        domainSlug: input.domain_slug,
        scopeLabel: input.scope_label,
    })
    return { job }
}

const control = z.strictObject({
    action: z.enum(['pause', 'resume', 'prioritize', 'cancel', 'status']),
    job_id: z.number().int().positive().optional(),
})

async function controlPool(jobs: JobScheduler, { action, job_id }: z.infer<typeof control>) {
    if (action === 'status') return { pool: await jobs.getPoolState() }
    if (action === 'pause' || action === 'resume') return { pool: await jobs.pausePool(action === 'pause') }
    if (!job_id) throw new VerificationError(`Action "${action}" requires job_id`)
    const job = action === 'prioritize' ? await jobs.prioritizeJob(job_id) : await jobs.cancelJob(job_id)
    if (!job) throw new VerificationError(`No eligible job #${job_id} for ${action}`)
    return { job, pool: await jobs.getPoolState() }
}

export function queueTools(jobs: JobScheduler): FactsTool<any, any>[] {
    return [
        {
            name: 'control_work_queue',
            title: 'Manage work queue',
            description: 'Check status, pause or resume the worker. Supply job_id to prioritize or cancel a job.',
            inputSchema: control,
            execute: (input) => controlPool(jobs, control.parse(input)),
        },
        {
            name: 'enqueue_job',
            title: 'Queue a work item',
            description:
                'Queue a scan, behavior check, reference build or sync. Request local docs drafts separately using queue_targeted_doc_fix.',
            inputSchema: EnqueueJob,
            execute: (input, ctx) => enqueueJob(jobs, input, ctx.actor),
        },
    ]
}
