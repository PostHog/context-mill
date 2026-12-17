import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { fromPglite } from 'pg-boss'
import { createApp } from './app.js'
import { type Sql, migrate, normalizeDatabaseUrl, wrapPglite } from './db.js'
import { createInProcessScheduler, createPgBossScheduler } from './jobs.js'

const VALID_SHA = '71977d835f51f821f0bc4bceb43228230eadf719'

describe('Facts Library Slice 1: DB invariants, fail-closed auth, CSRF, and pg-boss jobs', () => {
    let pglite: PGlite
    let sql: Sql

    beforeEach(async () => {
        pglite = new PGlite()
        sql = wrapPglite(pglite)
        await migrate(sql)
    })

    afterEach(async () => {
        await sql.close()
    })

    it('enforces Postgres accuracy CHECK constraints, summary FTS, line-range pins, and MCP audit rows', async () => {
        await assert.rejects(
            sql.query(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, exposure, first_seen_sha, last_seen_sha)
                 values ('SRF-HQL-0001', 'hogql:fn:convertCurrency', 'surface', 'hogql', 'convertCurrency', 'convertCurrency', 'flag_gated', $1, $1)`,
                [VALID_SHA]
            ),
            /facts_flag_gated_chk/
        )

        await assert.rejects(
            sql.query(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, exposure, first_seen_sha, last_seen_sha)
                 values ('FCT-HQL-0001', 'hogql:behavior:1', 'behavior', 'hogql', 'arg', 'arg', 'public', $1, $1)`,
                [VALID_SHA]
            ),
            /facts_hierarchy_chk/
        )

        await assert.rejects(
            sql.query(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, exposure, status, first_seen_sha, last_seen_sha)
                 values ('SRF-HQL-0002', 'hogql:fn:gone', 'surface', 'hogql', 'gone', 'gone', 'public', 'removed', $1, $1)`,
                [VALID_SHA]
            ),
            /facts_removed_at_chk/
        )

        await sql.query(`insert into repositories (slug) values ('PostHog/posthog')`)
        const domain = await startTracking(sql, 'oauth', 'test')
        const factRows = await sql.withTransaction(async (tx) => {
            const { rows: factRows } = await tx.query<{ id: number }>(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, summary, exposure, release_stage, status, first_seen_sha, last_seen_sha, updated_by)
                 values ('SRF-OAUTH2-0001', 'api:oauth2:authorize', 'surface', 'api', 'oauth2_authorize', 'OAuth2 Authorize', 'Validates PKCE challenge parameters', 'public', 'beta', 'proposed', $1, $1, 'editor@example.org')
                 returning id`,
                [VALID_SHA]
            )
            await tx.query("insert into fact_labels(fact_id,label_id,assigned_by) values ($1,$2,'human')", [
                factRows[0]!.id,
                domain.id,
            ])
            return factRows
        })
        const factId = factRows[0]?.id
        assert.ok(factId)

        const { rows: ftsRows } = await sql.query<{ code: string }>(
            `select code from facts where search_tsv @@ plainto_tsquery('simple', 'PKCE')`
        )
        assert.equal(ftsRows[0]?.code, 'SRF-OAUTH2-0001')

        await assert.rejects(
            sql.query(
                `insert into fact_pins (fact_id, repo, path, symbol, quote, start_line, end_line, commit_sha)
                 values ($1, 'PostHog/posthog', 'posthog/api/oauth.py', 'authorize', '   ', 10, 12, $2)`,
                [factId, VALID_SHA]
            )
        )

        // Two distinct line ranges in the same file + symbol are allowed.
        await sql.query(
            `insert into fact_pins (fact_id, repo, path, symbol, quote, start_line, end_line, commit_sha)
             values ($1, 'PostHog/posthog', 'posthog/api/oauth.py', 'authorize', 'def authorize(request):', 10, 12, $2),
                    ($1, 'PostHog/posthog', 'posthog/api/oauth.py', 'authorize', 'verify_pkce(challenge)', 40, 42, $2)`,
            [factId, VALID_SHA]
        )

        // Synchronous /mcp mutations can audit-log without a job_run_id.
        await sql.query(
            `insert into fact_changes (job_run_id, fact_id, change_kind, after_state, changed_by)
             values (null, $1, 'added', '{"status":"proposed"}'::jsonb, 'editor@example.org')`,
            [factId]
        )
    })

    it('normalizes remote HostHog Postgres URLs while keeping IPv4/IPv6 loopback and explicit sslmode intact', () => {
        assert.equal(normalizeDatabaseUrl('postgres://u:p@localhost:5432/db'), 'postgres://u:p@localhost:5432/db')
        assert.equal(normalizeDatabaseUrl('postgres://u:p@127.0.0.1:5432/db'), 'postgres://u:p@127.0.0.1:5432/db')
        assert.equal(normalizeDatabaseUrl('postgres://u:p@[::1]:5432/db'), 'postgres://u:p@[::1]:5432/db')
        assert.match(normalizeDatabaseUrl('postgres://u:p@pg.example.org:5432/db'), /sslmode=no-verify/)
        assert.match(
            normalizeDatabaseUrl('postgres://u:p@pg.example.org:5432/db?sslmode=verify-full'),
            /sslmode=verify-full/
        )
    })

    it('fails closed (401) on missing or malformed x-auth-request-email and returns 503 when DB is down', async () => {
        const jobs = createInProcessScheduler(sql)
        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })

        assert.equal((await app.request('/healthz')).status, 200)
        assert.equal((await app.request('/jobs')).status, 401)
        assert.equal(
            (
                await app.request('/jobs', {
                    headers: { 'x-auth-request-email': '<script>alert(1)</script>@example.org' },
                })
            ).status,
            401
        )

        const brokenSql: Sql = {
            query: async () => {
                throw new Error('connection refused')
            },
            exec: async () => {},
            withTransaction: async (fn) => fn(brokenSql),
            close: async () => {},
        }
        const unhealthyApp = createApp({ sql: brokenSql, jobs, auth: { nodeEnv: 'production' } })
        assert.equal((await unhealthyApp.request('/healthz')).status, 503)
    })

    it('blocks cross-origin CSRF, blocks text/plain smuggling (415), rejects bad payloads (400), and allows same-origin proxy form 303', async () => {
        const jobs = createInProcessScheduler(sql)
        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })
        const actorHeaders = { 'x-auth-request-email': 'editor@example.org' }

        // Cross-origin form POST -> 403
        const crossOriginForm = await app.request('http://localhost/api/jobs', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'application/x-www-form-urlencoded',
                origin: 'https://evil.hosthog.dev',
            },
            body: 'queue=discover_surfaces',
        })
        assert.equal(crossOriginForm.status, 403)

        // Same-site sibling subdomain browser request -> 403
        const siblingSite = await app.request('http://localhost/api/jobs', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'application/json',
                'sec-fetch-site': 'same-site',
            },
            body: JSON.stringify({ queue: 'discover_surfaces' }),
        })
        assert.equal(siblingSite.status, 403)

        // Same-origin text/plain JSON smuggling -> 415
        const textPlainSmuggle = await app.request('http://localhost/api/jobs', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'text/plain',
                origin: 'http://localhost',
            },
            body: JSON.stringify({ queue: 'discover_surfaces' }),
        })
        assert.equal(textPlainSmuggle.status, 415)

        // Invalid queue -> 400
        const badQueue = await app.request('http://localhost/api/jobs', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'application/json',
            },
            body: JSON.stringify({ queue: 'not_a_real_queue' }),
        })
        assert.equal(badQueue.status, 400)

        // Valid same-origin form POST behind HostHog TLS proxy -> 303 redirect
        const validForm = await app.request('http://127.0.0.1:4321/api/jobs', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'application/x-www-form-urlencoded',
                'x-forwarded-proto': 'https',
                host: 'hogref.hosthog.dev',
                origin: 'https://hogref.hosthog.dev',
            },
            body: 'queue=propose_entrypoints',
        })
        assert.equal(validForm.status, 303)
        assert.equal(validForm.headers.get('location'), '/queue')
        await jobs.stop()
    })

    it('escapes HTML in /queue error and result cells', async () => {
        const jobs = createInProcessScheduler(sql)
        jobs.register('propose_entrypoints', async () => {
            throw new Error('<img src=x onerror=alert(1)>')
        })
        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })
        const headers = {
            'x-auth-request-email': 'editor@example.org',
            'content-type': 'application/json',
        }

        const res = await app.request('/api/jobs', {
            method: 'POST',
            headers,
            body: JSON.stringify({ queue: 'propose_entrypoints' }),
        })
        assert.equal(res.status, 201)
        await jobs.stop()

        const html = await (await app.request('/queue?status=failed', { headers })).text()
        assert.ok(!html.includes('<img src=x'))
        assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
        assert.ok(html.includes('pill-failed'))
    })

    it('clears stale retry errors and reconciles orphaned jobs in createPgBossScheduler', async () => {
        let attempts = 0
        const jobs = createPgBossScheduler(sql, {
            backend: 'pglite',
            db: fromPglite(pglite),
            supervise: false,
            schedule: false,
            retryDelayMs: 0,
        })

        // Seed an orphaned 'running' row before start().
        await sql.query(
            `insert into job_runs (queue, status, payload, requested_by, boss_job_id)
             values ('daily_dump', 'running', '{}'::jsonb, 'schedule', '00000000-0000-0000-0000-000000000000')`
        )

        let settledResolve!: () => void
        const settled = new Promise<void>((resolve) => {
            settledResolve = resolve
        })

        jobs.register('discover_surfaces', async (_payload, ctx) => {
            await ctx.setStep('extract_1hop')
            attempts += 1
            if (attempts === 1) {
                throw new Error('transient first-attempt failure')
            }
            setTimeout(() => settledResolve(), 25)
            return { surfaces: 42 }
        })

        await jobs.start()

        const orphans = (await jobs.listRecent(10)).filter((r) => r.queue === 'daily_dump')
        assert.equal(orphans[0]?.status, 'failed')
        assert.match(orphans[0]?.error ?? '', /Interrupted/)

        await startTracking(sql, 'test', 'operator')
        await jobs.enqueue('discover_surfaces', { domain_slug: 'test', repo: 'PostHog/posthog' }, 'editor@example.org')

        await settled
        await jobs.stop()

        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })
        const recent = (await jobs.listRecent(10)).filter((r) => r.queue === 'discover_surfaces')
        assert.equal(recent.length, 1)
        assert.equal(recent[0]?.status, 'completed')
        assert.equal(recent[0]?.error, null)
        assert.deepEqual(recent[0]?.result, { surfaces: 42 })

        const html = await (
            await app.request('/queue?status=completed', { headers: { 'x-auth-request-email': 'editor@example.org' } })
        ).text()
        assert.ok(!html.includes('transient first-attempt failure'))
        assert.ok(html.includes('surfaces: 42'))
    })
})
