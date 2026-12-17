import type { Scope } from './inventory.js'
import { z } from 'zod'
import {
    UnknownDomain,
    recheckStaleDomainFacts,
    rescanDomainAndFanOut,
    trackDomainAndFanOut,
} from './catalog-actions.js'
import { exportDomainReferenceMarkdown } from './catalog-docs.js'
import type { Sql } from './db.js'
import { DraftRequest, queueDraft } from './docs-tools.js'
import { contestFact } from './fact-tools.js'
import { type GitReader, GitValidationError } from './git.js'
import type { JobScheduler } from './jobs.js'
import { contentType, field, localRedirect, readAction, unsupported, type FactsApp } from './route-input.js'
import { FACT_CODE_RE, SLUG_RE, VerificationError } from './settlement-schema.js'

const contest = z.object({ reason: z.string().trim().min(3).max(1000) })

export function registerDomainRoutes(
    app: FactsApp,
    sql: Sql,
    jobs: JobScheduler,
    git: GitReader,
    modelAvailable: boolean,
    examples: Record<string, Scope> = {}
) {
    const actions = {
        track: (slug: string, actor: string) =>
            trackDomainAndFanOut(
                sql,
                jobs,
                slug,
                actor,
                modelAvailable,
                Object.hasOwn(examples, slug) ? examples[slug] : undefined
            ),
        rescan: (slug: string, actor: string) => rescanDomainAndFanOut(sql, jobs, slug, actor, modelAvailable),
        'recheck-stale': (slug: string, actor: string) => recheckStaleDomainFacts(sql, jobs, git, slug, actor),
    }
    for (const [name, action] of Object.entries(actions)) {
        app.post(`/api/domains/:slug/${name}`, async (c) => {
            const slug = c.req.param('slug')
            if (!SLUG_RE.test(slug)) return c.json({ error: 'Invalid domain slug' }, 400)
            const type = contentType(c)
            if (!type) return unsupported(c)
            try {
                const out = await action(slug, c.get('actor'))
                return type === 'form' ? c.redirect(name === 'track' ? '/queue' : '/catalog/' + slug, 303) : c.json(out)
            } catch (error) {
                if (error instanceof UnknownDomain) return c.json({ error: error.message }, 404)
                throw error
            }
        })
    }
    app.get('/api/domains/:slug/reference.md', async (c) => {
        const slug = c.req.param('slug')
        if (!SLUG_RE.test(slug)) return c.json({ error: 'Invalid domain slug' }, 400)
        let md: string | null
        try {
            md = await exportDomainReferenceMarkdown(sql, slug)
        } catch (error) {
            if (error instanceof VerificationError) return c.json({ error: error.message }, 422)
            throw error
        }
        if (md === null) return c.json({ error: 'Domain not found' }, 404)
        return c.text(md, 200, { 'content-type': 'text/markdown; charset=utf-8' })
    })

    registerFactActions(app, sql, jobs, git)
}

function registerFactActions(app: FactsApp, sql: Sql, jobs: JobScheduler, git: GitReader) {
    app.post('/api/facts/:code/contest', async (c) => {
        const code = c.req.param('code')
        if (!FACT_CODE_RE.test(code)) return c.json({ error: 'Invalid fact code' }, 400)
        const input = await readAction(c, contest, 'Invalid contest payload', (f) => ({
            reason: field(f.reason),
        }))
        if (input instanceof Response) return input
        try {
            const result = await contestFact(sql, { code, reason: input.data.reason }, c.get('actor'))
            return input.isForm ? c.redirect(localRedirect(input.redirectTo, '/proposals'), 303) : c.json(result)
        } catch (error) {
            if (error instanceof VerificationError) return c.json({ error: error.message }, 404)
            throw error
        }
    })

    app.post('/api/doc-fixes', async (c) => {
        const input = await readAction(c, DraftRequest, 'Invalid targeted doc fix request', (f) => ({
            domain_slug: field(f.domain_slug),
            fact_codes: [field(f.fact_codes)],
            target_path: field(f.target_path),
            target_repo: field(f.target_repo),
            note: field(f.note),
        }))
        if (input instanceof Response) return input
        try {
            const out = await queueDraft(sql, jobs, git, input.data, c.get('actor'))
            return input.isForm ? c.redirect('/queue', 303) : c.json(out, 201)
        } catch (error) {
            if (error instanceof GitValidationError) return c.json({ error: error.message }, 400)
            if (error instanceof VerificationError) return c.json({ error: error.message }, 422)
            throw error
        }
    })
}
