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

export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled', 'incomplete'] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

// Only the first step is assigned when the worker claims a job. Later steps
// come from the handler as it actually does the work.
export const JOB_STEPS: Record<JobQueueName, readonly string[]> = {
    propose_entrypoints: ['scan_tree', 'read_registrations'],
    discover_surfaces: ['read_registrations'],
    crawl_behavior: ['read_surface', 'extract_behavior', 'verify_pins_and_rules', 'check_docs'],
    compile_reference: ['load_facts', 'compile_sections'],
    replay_diffs: ['pack_pr_range', 'map_diff', 'verify_pins_and_rules', 'settle_tx'],
    draft_docs_fix: ['read_target', 'check_patch'],
    daily_dump: ['running'],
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

export class IncompleteJob extends Error {
    override name = 'IncompleteJob'
    constructor(
        message: string,
        readonly counts: Record<string, unknown> = {}
    ) {
        super(message)
    }
}

export type JobHandler = (payload: Record<string, unknown>, ctx: JobHandlerContext) => Promise<Record<string, unknown>>

export interface WorkItem {
    queue: JobQueueName
    payload: Record<string, unknown>
    options?: EnqueueOptions
}

export interface JobScheduler {
    enqueueMany(items: WorkItem[], actor: string): Promise<JobRunRow[]>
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
