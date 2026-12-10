import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { csrf } from 'hono/csrf'
import { z } from 'zod'
import { type AuthConfig, requireActor } from './auth.js'
import type { Sql } from './db.js'
import { JOB_QUEUES, type JobScheduler } from './jobs.js'
import { renderJobsPage, renderPlaceholderPage } from './render.js'

const EnqueueJobSchema = z.object({
    queue: z.enum(JOB_QUEUES),
    payload: z.record(z.string(), z.unknown()).optional().default({}),
})

export interface AppDeps {
    sql: Sql
    jobs: JobScheduler
    auth?: AuthConfig
}

function allowedOrigins(c: Context): Set<string> {
    const reqUrl = new URL(c.req.url)
    const allowed = new Set<string>([reqUrl.origin])
    const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
    const host = (c.req.header('x-forwarded-host') ?? c.req.header('host'))?.split(',')[0]?.trim().toLowerCase()
    if (host && (proto === 'http' || proto === 'https')) {
        allowed.add(`${proto}://${host}`)
    } else if (host) {
        allowed.add(`${reqUrl.protocol}//${host}`)
    }
    return allowed
}

function browserOriginGuard(): MiddlewareHandler {
    const formCsrf = csrf({
        origin: (origin, c) => allowedOrigins(c).has(origin),
        secFetchSite: 'same-origin',
    })
    return async (c, next) => {
        if (!/^(GET|HEAD|OPTIONS)$/i.test(c.req.method)) {
            const origin = c.req.header('origin')
            if (origin !== undefined && !allowedOrigins(c).has(origin)) {
                return c.json({ error: 'Cross-origin request rejected' }, 403)
            }
            const secFetchSite = c.req.header('sec-fetch-site')
            if (secFetchSite !== undefined && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
                return c.json({ error: 'Cross-site browser request rejected' }, 403)
            }
        }
        return formCsrf(c, next)
    }
}

export function createApp({ sql, jobs, auth }: AppDeps) {
    const app = new Hono<{ Variables: { actor: string } }>()

    app.get('/healthz', async (c) => {
        try {
            await sql.query('select 1')
            return c.json({ ok: true })
        } catch {
            return c.json({ ok: false }, 503)
        }
    })

    app.use('*', requireActor(auth))
    app.use('*', browserOriginGuard())
    app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 }))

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
        const contentType = (c.req.header('content-type') ?? '').toLowerCase()
        const isForm = contentType.startsWith('application/x-www-form-urlencoded')
        const isJson = contentType.startsWith('application/json')
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }

        let rawBody: unknown
        if (isForm) {
            const form = await c.req.parseBody()
            rawBody = { queue: form.queue, payload: {} }
        } else {
            try {
                rawBody = await c.req.json()
            } catch {
                return c.json({ error: 'Malformed JSON body' }, 400)
            }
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
