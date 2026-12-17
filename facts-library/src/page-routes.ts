import { getReviewSummary } from './inventory-routes.js'
import { getDocChangeDetail } from './catalog-docs.js'
import { getDomainCatalogData } from './catalog-domain.js'
import { getProposalsPageData, getSyncPageData, getWorkQueuePageData } from './catalog-pages.js'
import { getShellHeaderData } from './catalog-shell.js'
import type { Sql } from './db.js'
import type { GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import {
    renderCatalogPage,
    renderDocFixPage,
    renderProposalsPage,
    renderSyncPage,
    renderWorkQueuePage,
} from './render.js'
import type { FactsApp } from './route-input.js'
import { SLUG_RE } from './settlement-schema.js'

export function registerPages(
    app: FactsApp,
    sql: Sql,
    jobs: JobScheduler,
    gitReader: GitReader,
    examples: string[] = []
) {
    app.get('/', (c) => c.redirect('/catalog', 302))
    app.get('/decisions', (c) => {
        const status = c.req.query('status')
        return c.redirect(status ? `/proposals?status=${encodeURIComponent(status)}` : '/proposals', 302)
    })
    app.get('/jobs', (c) => c.redirect('/queue', 302))

    app.get('/catalog/:domain?', async (c) => {
        const domain = c.req.param('domain')
        if (c.req.query('tab') === 'proposals') return c.redirect('/proposals', 302)
        if (domain && !SLUG_RE.test(domain)) return c.json({ error: 'Invalid domain slug' }, 400)
        const [header, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getDomainCatalogData(
                sql,
                {
                    domainSlug: domain ?? c.req.query('domain'),
                    tab: c.req.query('tab'),
                    page: Number(c.req.query('page')),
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
        return c.html(renderCatalogPage(data, header, examples))
    })

    app.get('/catalog/:domain/fixes/:id', async (c) => {
        const domain = c.req.param('domain')
        if (c.req.query('tab') === 'proposals') return c.redirect('/proposals', 302)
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
        const [header, reviews, data] = await Promise.all([
            getShellHeaderData(sql, jobs, gitReader),
            getReviewSummary(sql),
            getProposalsPageData(sql, c.req.query('status')),
        ])
        return c.html(renderProposalsPage(data, header, reviews))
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
}
