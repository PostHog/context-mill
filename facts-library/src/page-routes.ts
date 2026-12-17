import { getReviewSummary } from './inventory-routes.js'
import { getProposalsPageData, getSyncPageData, getWorkQueuePageData } from './catalog-pages.js'
import { getShellHeaderData } from './catalog-shell.js'
import type { Sql } from './db.js'
import type { GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import {
    renderProposalsPage,
    renderSyncPage,
    renderWorkQueuePage,
} from './render.js'
import type { FactsApp } from './route-input.js'

export function registerPages(app: FactsApp, sql: Sql, jobs: JobScheduler, gitReader: GitReader) {
    app.get('/', (c) => c.redirect('/proposals', 302))
    app.get('/decisions', (c) => {
        const status = c.req.query('status')
        return c.redirect(status ? `/proposals?status=${encodeURIComponent(status)}` : '/proposals', 302)
    })
    app.get('/jobs', (c) => c.redirect('/queue', 302))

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
