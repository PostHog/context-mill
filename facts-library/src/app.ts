import { registerLineage } from './lineage.js'
import { HTTPException } from 'hono/http-exception'
import { TrackRequired } from './tracking.js'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { csrf } from 'hono/csrf'
import { type AuthConfig, requireActor } from './auth.js'
import type { Sql } from './db.js'
import { registerDecisionRoutes } from './decision-routes.js'
import { registerDomainRoutes } from './domain-routes.js'
import { type GitReader, createGitReader } from './git.js'
import type { Scope } from './inventory.js'
import { registerInventoryRoutes } from './inventory-routes.js'
import type { JobScheduler } from './jobs.js'
import { WORKER } from './judgment.js'
import { resolveEnvLlmClient } from './model.js'
import { handleMcpJsonRpc } from './mcp.js'
import { registerPages } from './page-routes.js'
import { registerProofRoutes } from './proof-routes.js'
import { registerQueueRoutes } from './queue-routes.js'
import { registerRepositoryRoutes } from './repository-routes.js'
import { contentType, type FactsApp } from './route-input.js'
import { createFactsTools } from './tools.js'

export interface AppDeps {
    modelAvailable?: boolean
    examples?: Record<string, Scope>
    sql: Sql
    jobs: JobScheduler
    git?: GitReader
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

export function createApp(deps: AppDeps) {
    const { sql, jobs, git, auth } = deps
    const app = new Hono<{ Variables: { actor: string } }>()
    const gitReader = git ?? createGitReader()
    const tools = createFactsTools({ sql, jobs, git: gitReader })

    app.onError((err, c) => {
        if (err instanceof TrackRequired) return c.json({ error: err.message }, 409)
        if (err instanceof HTTPException) return err.getResponse()
        console.error(err)
        return c.text('Internal Server Error', 500)
    })
    app.get('/healthz', async (c) => {
        try {
            await sql.query('select 1')
            return c.json({ ok: true })
        } catch {
            return c.json({ ok: false }, 503)
        }
    })

    app.use('*', requireActor(auth))
    app.use('*', async (c, next) =>
        c.get('actor') === WORKER ? c.json({ error: 'Operator authentication required' }, 403) : next()
    )
    app.use('*', browserOriginGuard())
    app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 }))
    app.use('/mcp', bodyLimit({ maxSize: 256 * 1024 }))

    registerInventoryRoutes(app, sql, jobs, gitReader, deps.examples ?? {})
    registerLineage(app, sql)
    registerProofRoutes(app, sql, jobs, gitReader)
    registerPages(app, sql, jobs, gitReader, Object.keys(deps.examples ?? {}))
    registerQueueRoutes(app, jobs)
    registerDecisionRoutes(app, sql, jobs)
    registerDomainRoutes(
        app,
        sql,
        jobs,
        gitReader,
        deps.modelAvailable ?? Boolean(resolveEnvLlmClient()),
        deps.examples ?? {}
    )
    registerRepositoryRoutes(app, sql, gitReader)

    registerMcp(app, tools)
    return app
}

function registerMcp(app: FactsApp, tools: ReturnType<typeof createFactsTools>) {
    app.on(['GET', 'DELETE'], '/mcp', (c) =>
        c.json({ error: 'Stateless Streamable HTTP MCP accepts POST /mcp only' }, 405)
    )

    app.post('/mcp', async (c) => {
        if (contentType(c) !== 'json') {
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
}
