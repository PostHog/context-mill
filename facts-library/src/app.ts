import {createGitReader,type GitReader} from './git.js'
import { WORKER } from './judgment.js'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { csrf } from 'hono/csrf'
import { z } from 'zod'
import { type AuthConfig, requireActor } from './auth.js'
import type { Sql } from './db.js'
import {
    DECISION_KINDS,
    DECISION_STATUSES,
    DecisionValidationError,
    listDecisions,
    setDecisionStatus,
} from './decisions.js'
import { JOB_QUEUES, type JobScheduler } from './jobs.js'
import { handleMcpJsonRpc } from './mcp.js'
import { renderDecisionsPage, renderJobsPage, renderPlaceholderPage } from './render.js'
import { createFactsTools } from './tools.js'

const EnqueueJobSchema = z.object({
    queue: z.enum(JOB_QUEUES).exclude(['draft_docs_fix', 'daily_dump']),
    payload: z.record(z.string(), z.unknown()).optional().default({}),
})

const DecisionStatusBodySchema = z.object({
    revision: z.string().length(64),
    status: z.enum(DECISION_STATUSES),
})

const DecisionListQuerySchema = z.object({
    status: z.enum(DECISION_STATUSES).optional(),
    kind: z.enum(DECISION_KINDS).optional(),
})

export interface AppDeps {
    sql: Sql
    jobs: JobScheduler
    auth?: AuthConfig
    git?: GitReader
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

export function createApp({ sql, jobs, auth, git=createGitReader() }: AppDeps) {
    const app = new Hono<{ Variables: { actor: string } }>()
    const tools = createFactsTools({ sql, jobs, git })

    app.get('/healthz', async (c) => {
        try {
            await sql.query('select 1')
            return c.json({ ok: true })
        } catch {
            return c.json({ ok: false }, 503)
        }
    })

    app.use('*', requireActor(auth))
    app.use('*',async (c,next)=>c.get('actor')===WORKER?c.json({error:'Operator authentication required'},403):next())
    app.use('*', browserOriginGuard())
    app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 }))
    app.use('/mcp', bodyLimit({ maxSize: 256 * 1024 }))

    app.get('/', (c) => c.redirect('/decisions', 302))

    app.get('/jobs', async (c) => {
        const recent = await jobs.listRecent(50)
        return c.html(renderJobsPage(recent))
    })

    app.get('/decisions', async (c) => {
        const parsedQuery = DecisionListQuerySchema.safeParse({
            status: c.req.query('status'),
            kind: c.req.query('kind'),
        })
        const statusFilter = parsedQuery.success ? parsedQuery.data.status : undefined
        const decisions = await listDecisions(sql, { status: statusFilter })
        return c.html(renderDecisionsPage(decisions, statusFilter))
    })

    app.get('/surfaces', (c) =>
        c.html(renderPlaceholderPage('surfaces', 'Surfaces', 'Surface discovery lands in PR 3.'))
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

    app.get('/api/decisions', async (c) => {
        const parsedQuery = DecisionListQuerySchema.safeParse({
            status: c.req.query('status'),
            kind: c.req.query('kind'),
        })
        if (!parsedQuery.success) {
            return c.json({ error: 'Invalid decision query parameters', issues: parsedQuery.error.issues }, 400)
        }
        const decisions = await listDecisions(sql, parsedQuery.data)
        return c.json({ decisions })
    })

    app.post('/api/decisions/:id/status', async (c) => {
        const id = c.req.param('id')
        if (!/^D-[0-9]{3,}$/.test(id)) {
            return c.json({ error: 'Invalid decision ID' }, 400)
        }

        const contentType = (c.req.header('content-type') ?? '').toLowerCase()
        const isForm = contentType.startsWith('application/x-www-form-urlencoded')
        const isJson = contentType.startsWith('application/json')
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }

        let rawBody: unknown
        if (isForm) {
            const form = await c.req.parseBody()
            rawBody = { status: form.status, revision: form.revision }
        } else {
            try {
                rawBody = await c.req.json()
            } catch {
                return c.json({ error: 'Malformed JSON body' }, 400)
            }
        }

        const parsed = DecisionStatusBodySchema.safeParse(rawBody)
        if (!parsed.success) {
            return c.json({ error: 'Invalid status update', issues: parsed.error.issues }, 400)
        }

        try {
            const decision = await setDecisionStatus(sql, id, parsed.data.status, c.get('actor'), parsed.data.revision)
            if (isForm) {
                return c.redirect('/decisions', 303)
            }
            return c.json({ decision })
        } catch (err) {
            if (err instanceof DecisionValidationError) {
                return c.json({ error: err.message }, 422)
            }
            throw err
        }
    })

    app.on(['GET', 'DELETE'], '/mcp', (c) =>
        c.json({ error: 'Stateless Streamable HTTP MCP accepts POST /mcp only' }, 405)
    )

    app.post('/mcp', async (c) => {
        const contentType = (c.req.header('content-type') ?? '').toLowerCase()
        if (!contentType.startsWith('application/json')) {
            return c.json({ error: 'Content-Type must be application/json' }, 415)
        }

        let payload: unknown
        try {
            payload = await c.req.json()
        } catch {
            return c.json(
                { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: malformed JSON' } },
                400
            )
        }

        const out = await handleMcpJsonRpc(tools, payload, c.get('actor'))
        if (out.status === 202 || !out.body) {
            return c.body(null, 202)
        }
        return c.json(out.body, out.status)
    })

    return app
}
