import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { type Sql, migrate, normalizeDatabaseUrl } from './db.js'
import { createInProcessScheduler } from './jobs.js'

const VALID_SHA = '71977d835f51f821f0bc4bceb43228230eadf719'

function wrapPglite(pg: PGlite): Sql {
    return {
        query: <R = Record<string, unknown>>(text: string, params?: unknown[]) => pg.query<R>(text, params),
        exec: (sqlText: string) => pg.exec(sqlText),
        close: () => pg.close(),
    }
}

describe('Facts Library Slice 1: DB invariants, fail-closed auth, and jobs', () => {
    let pglite: PGlite
    let sql: Sql

    beforeEach(async () => {
        pglite = new PGlite()
        sql = wrapPglite(pglite)
        await migrate(sql)
    })

    afterEach(async () => {
        await pglite.close()
    })

    it('enforces Postgres accuracy CHECK constraints on facts and labels', async () => {
        await expect(
            sql.query(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, exposure, first_seen_sha, last_seen_sha)
                 values ('SRF-HQL-0001', 'hogql:fn:convertCurrency', 'surface', 'hogql', 'convertCurrency', 'convertCurrency', 'flag_gated', $1, $1)`,
                [VALID_SHA]
            )
        ).rejects.toThrow(/facts_flag_gated_chk/)

        await expect(
            sql.query(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, exposure, first_seen_sha, last_seen_sha)
                 values ('FCT-HQL-0001', 'hogql:behavior:1', 'behavior', 'hogql', 'arg', 'arg', 'public', $1, $1)`,
                [VALID_SHA]
            )
        ).rejects.toThrow(/facts_hierarchy_chk/)

        const { rows } = await sql.query<{ id: number; tracked: boolean }>(
            `insert into labels (slug, tier, description) values ('hogql', 'platform', 'PostHog SQL') returning id, tracked`
        )
        expect(rows[0]?.tracked).toBe(false)
    })

    it('adds sslmode=no-verify only for remote HostHog Postgres URLs', () => {
        expect(normalizeDatabaseUrl('postgres://u:p@localhost:5432/db')).toBe('postgres://u:p@localhost:5432/db')
        expect(normalizeDatabaseUrl('postgres://u:p@pg.hosthog.internal:5432/db')).toContain('sslmode=no-verify')
    })

    it('fails closed (401) without x-auth-request-email while keeping /healthz open', async () => {
        const jobs = createInProcessScheduler(sql)
        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })

        const health = await app.request('/healthz')
        expect(health.status).toBe(200)

        const unauthUi = await app.request('/jobs')
        expect(unauthUi.status).toBe(401)

        const unauthPost = await app.request('/api/jobs', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ queue: 'discover_surfaces' }),
        })
        expect(unauthPost.status).toBe(401)
    })

    it('enqueues, runs, and renders jobs with the authenticated actor recorded', async () => {
        const jobs = createInProcessScheduler(sql)
        jobs.register('propose_entrypoints', async (payload) => ({
            proposed: 1,
            scope: payload.scope ?? 'all',
        }))
        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })
        const headers = {
            'x-auth-request-email': 'vincent@posthog.com',
            'content-type': 'application/json',
        }

        const createRes = await app.request('/api/jobs', {
            method: 'POST',
            headers,
            body: JSON.stringify({ queue: 'propose_entrypoints', payload: { scope: 'hogql' } }),
        })
        expect(createRes.status).toBe(201)

        await jobs.stop()

        const listRes = await app.request('/api/jobs', { headers })
        expect(listRes.status).toBe(200)
        const body = (await listRes.json()) as { jobs: Array<{ status: string; requested_by: string; result: { scope: string } }> }
        expect(body.jobs).toHaveLength(1)
        expect(body.jobs[0]?.status).toBe('completed')
        expect(body.jobs[0]?.requested_by).toBe('vincent@posthog.com')
        expect(body.jobs[0]?.result).toEqual({ proposed: 1, scope: 'hogql' })

        const htmlRes = await app.request('/jobs', { headers })
        expect(htmlRes.status).toBe(200)
        const html = await htmlRes.text()
        expect(html).toContain('propose_entrypoints')
        expect(html).toContain('vincent@posthog.com')
        expect(html).toContain('pill-completed')
    })
})
