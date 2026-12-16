import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { csrf } from 'hono/csrf'
import { z } from 'zod'
import { type AuthConfig, requireActor } from './auth.js'
import {
    approveDecisionAndQueue,
    exportDomainReferenceMarkdown,
    getDocChangeDetail,
    getDomainCatalogData,
    getProposalsPageData,
    getRepoBindingsStatus,
    getShellHeaderData,
    getSyncPageData,
    getWorkQueuePageData,
    recheckStaleDomainFacts,
    refreshRepoBinding,
    rescanDomainAndFanOut,
    trackDomainAndFanOut,
} from './catalog.js'
import type { Sql } from './db.js'
import {
    DECISION_KINDS,
    DECISION_STATUSES,
    DecisionValidationError,
    listDecisions,
} from './decisions.js'
import {
    DEFAULT_DOCS_REPO,
    DEFAULT_MAIN_REPO,
    type GitReader,
    GitValidationError,
    assertSafeRepoPath,
    assertSafeRepoSlug,
    createGitReader,
} from './git.js'
import { JOB_QUEUES, type JobScheduler } from './jobs.js'
import { handleMcpJsonRpc } from './mcp.js'
import {
    renderCatalogPage,
    renderDocFixPage,
    renderProposalsPage,
    renderSyncPage,
    renderWorkQueuePage,
} from './render.js'
import { createFactsTools } from './tools.js'
import { VerificationError } from './verify.js'

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/
const FACT_CODE_RE = /^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$/

const EnqueueJobSchema = z.object({
    queue: z.enum(JOB_QUEUES),
    payload: z.record(z.string(), z.unknown()).optional().default({}),
    priority: z.number().int().min(0).max(1000).optional(),
    domain_slug: z.string().regex(SLUG_RE).optional(),
    scope_label: z.string().trim().max(240).optional(),
})

const DecisionStatusBodySchema = z.object({
    status: z.enum(DECISION_STATUSES),
    enqueue: z.boolean().optional().default(false),
})

const DecisionListQuerySchema = z.object({
    status: z.enum(DECISION_STATUSES).optional(),
    kind: z.enum(DECISION_KINDS).optional(),
})

const PoolControlSchema = z.object({
    paused: z.boolean(),
})

const DocFixBodySchema = z.object({
    domain_slug: z.string().regex(SLUG_RE),
    fact_codes: z.array(z.string().regex(FACT_CODE_RE)).min(1).max(2),
    target_path: z.string().trim().min(1).max(400).optional(),
    target_repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional().default(DEFAULT_DOCS_REPO),
})

const ContestFactBodySchema = z.object({
    reason: z.string().trim().min(3).max(1000),
    redirect_to: z.string().trim().optional(),
})

export interface AppDeps {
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

function parseContentType(c: Context): { isForm: boolean; isJson: boolean } {
    const contentType = (c.req.header('content-type') ?? '').toLowerCase()
    return {
        isForm: contentType.startsWith('application/x-www-form-urlencoded'),
        isJson: contentType.startsWith('application/json'),
    }
}

function safeLocalRedirect(target: string | undefined, fallback: string): string {
    if (!target || !target.startsWith('/') || target.startsWith('//')) return fallback
    return target
}

export function createApp({ sql, jobs, git, auth }: AppDeps) {
    const app = new Hono<{ Variables: { actor: string } }>()
    const gitReader = git ?? createGitReader({ nodeEnv: auth?.nodeEnv })
    const tools = createFactsTools({ sql, jobs, git: gitReader })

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
    app.use('/mcp', bodyLimit({ maxSize: 256 * 1024 }))

    app.get('/', (c) => c.redirect('/catalog', 302))
    app.get('/decisions', (c) => {
        const status = c.req.query('status')
        return c.redirect(status ? `/proposals?status=${encodeURIComponent(status)}` : '/proposals', 302)
    })
    app.get('/jobs', (c) => c.redirect('/queue', 302))

    app.get('/catalog', async (c) => {
        const [header, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getDomainCatalogData(
                sql,
                {
                    domainSlug: c.req.query('domain'),
                    tab: c.req.query('tab'),
                    group: c.req.query('group'),
                    filter: c.req.query('filter'),
                    kind: c.req.query('kind'),
                    q: c.req.query('q'),
                    selectedFactCode: c.req.query('fact'),
                    sectionKey: c.req.query('section'),
                },
                gitReader
            ),
        ])
        return c.html(renderCatalogPage(data, header))
    })

    app.get('/catalog/:domain', async (c) => {
        const domain = c.req.param('domain')
        if (!SLUG_RE.test(domain)) return c.json({ error: 'Invalid domain slug' }, 400)
        const [header, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getDomainCatalogData(
                sql,
                {
                    domainSlug: domain,
                    tab: c.req.query('tab'),
                    group: c.req.query('group'),
                    filter: c.req.query('filter'),
                    kind: c.req.query('kind'),
                    q: c.req.query('q'),
                    selectedFactCode: c.req.query('fact'),
                    sectionKey: c.req.query('section'),
                },
                gitReader
            ),
        ])
        return c.html(renderCatalogPage(data, header))
    })

    app.get('/catalog/:domain/fixes/:id', async (c) => {
        const domain = c.req.param('domain')
        const fixId = Number(c.req.param('id'))
        if (!SLUG_RE.test(domain) || !Number.isInteger(fixId) || fixId <= 0) {
            return c.json({ error: 'Invalid fix path' }, 400)
        }
        const [header, detail] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getDocChangeDetail(sql, domain, fixId, gitReader),
        ])
        if (!detail) return c.json({ error: 'Targeted doc fix not found' }, 404)
        return c.html(renderDocFixPage(detail, header))
    })

    app.get('/proposals', async (c) => {
        const [header, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getProposalsPageData(sql, c.req.query('status')),
        ])
        return c.html(renderProposalsPage(data, header))
    })

    app.get('/sync', async (c) => {
        const [header, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getSyncPageData(sql, jobs, gitReader),
        ])
        return c.html(renderSyncPage(data, header))
    })

    app.get('/queue', async (c) => {
        const [header, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getWorkQueuePageData(sql, jobs, {
                status: c.req.query('status'),
                queue: c.req.query('queue'),
                domain: c.req.query('domain'),
                q: c.req.query('q'),
            }),
        ])
        return c.html(renderWorkQueuePage(data, header))
    })

    app.get('/api/jobs', async (c) => {
        const [pool, recent] = await Promise.all([jobs.getPoolState(), jobs.listRecent(50)])
        return c.json({ pool, jobs: recent })
    })

    app.post('/api/jobs', async (c) => {
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }

        let rawBody: unknown
        let redirectTo: string | undefined
        if (isForm) {
            const form = await c.req.parseBody()
            const domainSlug = typeof form.domain_slug === 'string' && form.domain_slug ? form.domain_slug : undefined
            const targetPath = typeof form.path === 'string' && form.path.trim() ? form.path.trim() : undefined
            const pathPrefix = typeof form.path_prefix === 'string' && form.path_prefix.trim() ? form.path_prefix.trim() : undefined
            const scopeLabel =
                typeof form.scope_label === 'string' && form.scope_label.trim()
                    ? form.scope_label.trim()
                    : pathPrefix
                      ? `Scan ${pathPrefix}`
                      : undefined
            redirectTo = typeof form.redirect_to === 'string' ? form.redirect_to : undefined
            if (targetPath) {
                try {
                    assertSafeRepoPath(targetPath)
                } catch (err) {
                    return c.json({ error: err instanceof Error ? err.message : 'Invalid path' }, 400)
                }
            }
            if (pathPrefix) {
                try {
                    assertSafeRepoPath(pathPrefix)
                } catch (err) {
                    return c.json({ error: err instanceof Error ? err.message : 'Invalid path_prefix' }, 400)
                }
            }
            rawBody = {
                queue: form.queue,
                payload: {
                    ...(domainSlug ? { domain_slug: domainSlug } : {}),
                    ...(targetPath ? { path: targetPath } : {}),
                    ...(pathPrefix ? { path_prefix: pathPrefix } : {}),
                },
                ...(domainSlug ? { domain_slug: domainSlug } : {}),
                ...(scopeLabel ? { scope_label: scopeLabel } : {}),
            }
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

        const job = await jobs.enqueue(parsed.data.queue, parsed.data.payload, c.get('actor'), {
            priority: parsed.data.priority,
            domainSlug: parsed.data.domain_slug,
            scopeLabel: parsed.data.scope_label,
        })
        if (isForm) {
            return c.redirect(safeLocalRedirect(redirectTo, '/queue'), 303)
        }
        return c.json({ job }, 201)
    })

    app.post('/api/queue/pool', async (c) => {
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        let rawBody: unknown
        let redirectTo: string | undefined
        if (isForm) {
            const form = await c.req.parseBody()
            redirectTo = typeof form.redirect_to === 'string' ? form.redirect_to : undefined
            rawBody = { paused: form.paused === 'true' || form.paused === '1' }
        } else {
            try {
                rawBody = await c.req.json()
            } catch {
                return c.json({ error: 'Malformed JSON body' }, 400)
            }
        }
        const parsed = PoolControlSchema.safeParse(rawBody)
        if (!parsed.success) {
            return c.json({ error: 'Invalid pool control request', issues: parsed.error.issues }, 400)
        }
        const pool = await jobs.pausePool(parsed.data.paused)
        if (isForm) return c.redirect(safeLocalRedirect(redirectTo, '/queue'), 303)
        return c.json({ pool })
    })

    app.post('/api/jobs/:id/prioritize', async (c) => {
        const id = Number(c.req.param('id'))
        if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid job ID' }, 400)
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        const job = await jobs.prioritizeJob(id)
        if (isForm) return c.redirect('/queue', 303)
        if (!job) return c.json({ error: 'Queued job not found' }, 404)
        return c.json({ job })
    })

    app.post('/api/jobs/:id/cancel', async (c) => {
        const id = Number(c.req.param('id'))
        if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid job ID' }, 400)
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        const job = await jobs.cancelJob(id)
        if (isForm) return c.redirect('/queue', 303)
        if (!job) return c.json({ error: 'Queued or running job not found' }, 404)
        return c.json({ job })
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

        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }

        let rawBody: unknown
        let redirectTo: string | undefined
        if (isForm) {
            const form = await c.req.parseBody()
            redirectTo = typeof form.redirect_to === 'string' ? form.redirect_to : undefined
            rawBody = {
                status: form.status,
                enqueue: form.enqueue === '1' || form.enqueue === 'true',
            }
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
            const result = await approveDecisionAndQueue(
                sql,
                jobs,
                id,
                parsed.data.status,
                c.get('actor'),
                parsed.data.enqueue
            )
            if (isForm) {
                return c.redirect(
                    safeLocalRedirect(redirectTo, result.enqueued.length > 0 ? '/queue' : '/proposals'),
                    303
                )
            }
            return c.json(result)
        } catch (err) {
            if (err instanceof DecisionValidationError) {
                return c.json({ error: err.message }, 422)
            }
            throw err
        }
    })

    app.post('/api/domains/:slug/track', async (c) => {
        const slug = c.req.param('slug')
        if (!SLUG_RE.test(slug)) return c.json({ error: 'Invalid domain slug' }, 400)
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        try {
            const out = await trackDomainAndFanOut(sql, jobs, slug, c.get('actor'))
            if (isForm) return c.redirect('/queue', 303)
            return c.json(out)
        } catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 404)
        }
    })

    app.post('/api/domains/:slug/rescan', async (c) => {
        const slug = c.req.param('slug')
        if (!SLUG_RE.test(slug)) return c.json({ error: 'Invalid domain slug' }, 400)
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        try {
            const out = await rescanDomainAndFanOut(sql, jobs, slug, c.get('actor'))
            if (isForm) return c.redirect(`/catalog/${encodeURIComponent(slug)}`, 303)
            return c.json(out)
        } catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 404)
        }
    })

    app.post('/api/domains/:slug/recheck-stale', async (c) => {
        const slug = c.req.param('slug')
        if (!SLUG_RE.test(slug)) return c.json({ error: 'Invalid domain slug' }, 400)
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        try {
            const out = await recheckStaleDomainFacts(sql, jobs, gitReader, slug, c.get('actor'))
            if (isForm) return c.redirect(`/catalog/${encodeURIComponent(slug)}`, 303)
            return c.json(out)
        } catch (err) {
            return c.json({ error: err instanceof Error ? err.message : String(err) }, 404)
        }
    })

    app.get('/api/domains/:slug/reference.md', async (c) => {
        const slug = c.req.param('slug')
        if (!SLUG_RE.test(slug)) return c.json({ error: 'Invalid domain slug' }, 400)
        const md = await exportDomainReferenceMarkdown(sql, slug)
        if (md === null) return c.json({ error: 'Domain not found' }, 404)
        return c.text(md, 200, { 'content-type': 'text/markdown; charset=utf-8' })
    })

    app.post('/api/facts/:code/contest', async (c) => {
        const code = c.req.param('code')
        if (!FACT_CODE_RE.test(code)) return c.json({ error: 'Invalid fact code' }, 400)
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }

        let rawBody: unknown
        if (isForm) {
            const form = await c.req.parseBody()
            rawBody = {
                reason: typeof form.reason === 'string' && form.reason.trim() ? form.reason : 'Flagged from UI',
                redirect_to: typeof form.redirect_to === 'string' ? form.redirect_to : undefined,
            }
        } else {
            try {
                rawBody = await c.req.json()
            } catch {
                return c.json({ error: 'Malformed JSON body' }, 400)
            }
        }
        const parsed = ContestFactBodySchema.safeParse(rawBody)
        if (!parsed.success) {
            return c.json({ error: 'Invalid contest payload', issues: parsed.error.issues }, 400)
        }

        const contestTool = tools.find((t) => t.name === 'contest_fact')!
        try {
            const result = await contestTool.execute(
                { code, reason: parsed.data.reason },
                { actor: c.get('actor') }
            )
            if (isForm) {
                return c.redirect(safeLocalRedirect(parsed.data.redirect_to, '/proposals'), 303)
            }
            return c.json(result)
        } catch (err) {
            if (err instanceof VerificationError) return c.json({ error: err.message }, 404)
            throw err
        }
    })

    app.post('/api/doc-fixes', async (c) => {
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        let rawBody: unknown
        if (isForm) {
            const form = await c.req.parseBody()
            const rawCodes = typeof form.fact_codes === 'string' ? form.fact_codes : ''
            const codes = rawCodes
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            if (codes.length !== 1) {
                return c.json({ error: 'UI targeted doc fix requires a single fact code (1 fix for 1 miss)' }, 400)
            }
            rawBody = {
                domain_slug: form.domain_slug,
                fact_codes: codes,
                ...(typeof form.target_path === 'string' && form.target_path.trim()
                    ? { target_path: form.target_path.trim() }
                    : {}),
            }
        } else {
            try {
                rawBody = await c.req.json()
            } catch {
                return c.json({ error: 'Malformed JSON body' }, 400)
            }
        }

        const parsed = DocFixBodySchema.safeParse(rawBody)
        if (!parsed.success) {
            return c.json({ error: 'Invalid targeted doc fix request', issues: parsed.error.issues }, 400)
        }
        if (parsed.data.target_path) {
            try {
                assertSafeRepoPath(parsed.data.target_path)
            } catch (err) {
                return c.json({ error: err instanceof Error ? err.message : 'Invalid target path' }, 400)
            }
        }

        const fixTool = tools.find((t) => t.name === 'queue_targeted_doc_fix')!
        try {
            const out = await fixTool.execute(parsed.data, { actor: c.get('actor') })
            if (isForm) return c.redirect('/queue', 303)
            return c.json(out, 201)
        } catch (err) {
            if (err instanceof VerificationError) return c.json({ error: err.message }, 422)
            throw err
        }
    })

    app.get('/api/repos', async (c) => {
        const forceRemote = c.req.query('check') === '1' || c.req.query('check') === 'true'
        const bindings = await getRepoBindingsStatus(sql, gitReader, { checkRemote: true, forceRemote })
        return c.json({ bindings })
    })

    app.post('/api/repos/check', async (c) => {
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        let redirectTo: string | undefined
        if (isForm) {
            const form = await c.req.parseBody()
            redirectTo = typeof form.redirect_to === 'string' ? form.redirect_to : undefined
        }
        const bindings = await getRepoBindingsStatus(sql, gitReader, { checkRemote: true, forceRemote: true })
        if (isForm) return c.redirect(safeLocalRedirect(redirectTo, '/sync'), 303)
        return c.json({ bindings })
    })

    app.post('/api/repos/refresh', async (c) => {
        const { isForm, isJson } = parseContentType(c)
        if (!isForm && !isJson) {
            return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
        }
        let repoParam = 'all'
        let redirectTo: string | undefined
        if (isForm) {
            const form = await c.req.parseBody()
            if (typeof form.repo === 'string' && form.repo.trim()) repoParam = form.repo.trim()
            redirectTo = typeof form.redirect_to === 'string' ? form.redirect_to : undefined
        } else {
            try {
                const body = (await c.req.json()) as { repo?: unknown }
                if (typeof body.repo === 'string' && body.repo.trim()) repoParam = body.repo.trim()
            } catch {
                return c.json({ error: 'Malformed JSON body' }, 400)
            }
        }

        const targets =
            repoParam === 'all'
                ? [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO].filter((slug) => gitReader.hasRepo(slug))
                : [repoParam]

        try {
            const refreshed = []
            for (const slug of targets) {
                assertSafeRepoSlug(slug)
                refreshed.push(await refreshRepoBinding(sql, gitReader, slug))
            }
            const bindings = await getRepoBindingsStatus(sql, gitReader, { checkRemote: true })
            if (isForm) return c.redirect(safeLocalRedirect(redirectTo, '/sync'), 303)
            return c.json({ refreshed, bindings })
        } catch (err) {
            if (err instanceof GitValidationError) return c.json({ error: err.message }, 400)
            return c.json({ error: err instanceof Error ? err.message : 'Failed to refresh repository binding' }, 502)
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
