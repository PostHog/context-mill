import { z } from 'zod'
import { assertSafeRepoPath, GitValidationError } from './git.js'
import type { JobScheduler } from './jobs.js'
import { enqueueJob, EnqueueJob } from './queue-tools.js'
import { contentType, field, localRedirect, readAction, unsupported, type FactsApp } from './route-input.js'

function jobForm(form: Record<string, unknown>) {
    const domain_slug = field(form.domain_slug)
    const path = field(form.path)
    const path_prefix = field(form.path_prefix)
    const surface_code = field(form.surface_code)
    return {
        queue: form.queue,
        domain_slug,
        scope_label: field(form.scope_label) ?? (path_prefix ? `Scan ${path_prefix}` : undefined),
        payload: { domain_slug, path, path_prefix, surface_code },
    }
}

export function registerQueueRoutes(app: FactsApp, jobs: JobScheduler) {
    app.get('/api/jobs', async (c) => {
        const [pool, recent] = await Promise.all([jobs.getPoolState(), jobs.listRecent(50)])
        return c.json({ pool, jobs: recent })
    })

    app.post('/api/jobs', async (c) => {
        const input = await readAction(c, EnqueueJob, 'Invalid job request', jobForm)
        if (input instanceof Response) return input
        const { path, path_prefix } = input.data.payload
        try {
            for (const value of [path, path_prefix]) if (typeof value === 'string') assertSafeRepoPath(value)
        } catch (error) {
            if (error instanceof GitValidationError) return c.json({ error: error.message }, 400)
            throw error
        }
        const out = await enqueueJob(jobs, input.data, c.get('actor'))
        return input.isForm ? c.redirect(localRedirect(input.redirectTo, '/queue'), 303) : c.json(out, 201)
    })

    app.post('/api/queue/pool', async (c) => {
        const input = await readAction(c, z.object({ paused: z.boolean() }), 'Invalid pool control request', (f) => ({
            paused: f.paused === 'true' || f.paused === '1',
        }))
        if (input instanceof Response) return input
        const pool = await jobs.pausePool(input.data.paused)
        return input.isForm ? c.redirect(localRedirect(input.redirectTo, '/queue'), 303) : c.json({ pool })
    })

    for (const action of ['prioritize', 'cancel'] as const) {
        app.post(`/api/jobs/:id/${action}`, async (c) => {
            const id = Number(c.req.param('id'))
            if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'Invalid job ID' }, 400)
            const type = contentType(c)
            if (!type) return unsupported(c)
            const job = action === 'prioritize' ? await jobs.prioritizeJob(id) : await jobs.cancelJob(id)
            if (type === 'form') return c.redirect('/queue', 303)
            if (!job)
                return c.json(
                    { error: action === 'prioritize' ? 'Queued job not found' : 'Queued or running job not found' },
                    404
                )
            return c.json({ job })
        })
    }
}
