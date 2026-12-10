import { Hono } from 'hono'
import { z } from 'zod'
import { type AuthConfig, requireActor } from './auth.js'
import type { Sql } from './db.js'
import { JOB_QUEUES, type JobScheduler } from './jobs.js'
import { renderJobsPage, renderPlaceholderPage } from './render.js'

const EnqueueJobSchema = z.object({
    queue: z.enum(JOB_QUEUES),
    payload: z.record(z.unknown()).optional().default({}),
})

export interface AppDeps {
    sql: Sql
    jobs: JobScheduler
    auth?: AuthConfig
}

export function createApp({ sql, jobs, auth }: AppDeps) {
    const app = new Hono<{ Variables: { actor: string } }>()

    app.get('/healthz', async (c) => {
        await sql.query('select 1')
        return c.json({ ok: true })
    })

    app.use('*', requireActor(auth))

    app.get('/', (c) => c.redirect('/jobs', 302))

    app.get('/jobs', async (c) => {
        const recent = await jobs.listRecent(50)
        return c.html(renderJobsPage(recent))
    })

    app.get('/surfaces', (c) =>
        c.html(renderPlaceholderPage('surfaces', 'Surfaces', 'Surface discovery lands in PR 3.'))
    )
    app.get('/decisions', (c) =>
        c.html(renderPlaceholderPage('decisions', 'Decisions', 'Triggered Decisions and /mcp land in PR 2.'))
    )
    app.get('/docs', (c) =>
        c.html(renderPlaceholderPage('docs', 'Docs', 'Sectioned Markdown compiler lands in PR 4.'))
    )

    app.get('/api/jobs', async (c) => {
        const recent = await jobs.listRecent(50)
        return c.json({ jobs: recent })
    })

    app.post('/api/jobs', async (c) => {
        const contentType = c.req.header('content-type') ?? ''
        let rawBody: unknown
        const isForm = contentType.includes('application/x-www-form-urlencoded')
        if (isForm) {
            const form = await c.req.parseBody()
            rawBody = { queue: form.queue, payload: {} }
        } else {
            rawBody = await c.req.json().catch(() => ({}))
        }

        const parsed = EnqueueJobSchema.safeParse(rawBody)
        if (!parsed.success) {
            return c.json({ error: 'Invalid job request', issues: parsed.error.issues }, 400)
        }

        const job = await jobs.enqueue(parsed.data.queue, parsed.data.payload, c.get('actor'))
        if (isForm) {
            return c.redirect('/jobs', 303)
        }
        return c.json({ job }, 201)
    })

    return app
}
