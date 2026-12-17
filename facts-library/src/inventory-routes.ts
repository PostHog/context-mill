import { groupPage, groupForReview } from './review-group.js'
import { decisionDigest, type CandidateRow } from './discovery.js'
import type { Hono } from 'hono'
import { z } from 'zod'
import { getShellHeaderData } from './catalog.js'
import type { Sql } from './db.js'
import type { GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import { Classifications, classifyCandidates, listCandidates, scanScope } from './discovery.js'
import { ScopeSchema, type Scope } from './inventory.js'
import { renderLayout, escapeHtml } from './render.js'
import { renderInventory, renderInventoryIndex, type DomainSummary } from './inventory-view.js'

const slug = z
    .string()
    .trim()
    .toLowerCase()
    .transform((s) => s.replace(/\s+/g, '-'))
    .pipe(z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/))
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

function parseForm(body: Record<string, unknown>, examples: Record<string, Scope>) {
    const preset = text(body.example)
    const name = slug.parse(preset || text(body.domain))
    const value = text(body.scope)
    const roots = text(body.paths)
        .split(/\r?\n/)
        .filter(Boolean)
        .map((path) => ({ path: path.trim() }))
    const scope = ScopeSchema.parse(preset ? examples[preset] : value ? JSON.parse(value) : { roots })
    return { name, scope }
}

function problem(e: unknown) {
    const msg =
        e instanceof z.ZodError
            ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ')
            : e instanceof SyntaxError
              ? 'Check the JSON syntax in the source configuration.'
              : e instanceof Error
                ? e.message
                : 'Unable to save these sources.'
    return `<p>${escapeHtml(msg)}</p><a href="/proposals/surfaces">Back to surface proposals</a>`
}

export const getReviewSummary = async (sql: Sql) =>
    (
        await sql.query<DomainSummary>(
            `select i.domain_slug,i.source_sha,i.issues,count(c.identity)::int total,
         count(*) filter (where c.disposition='pending')::int pending
         from inventories i left join candidates c on c.domain_slug=i.domain_slug and c.disposition<>'removed'
         group by i.domain_slug order by i.domain_slug`
        )
    ).rows

export function registerInventoryRoutes(
    app: Hono<{ Variables: { actor: string } }>,
    sql: Sql,
    jobs: JobScheduler,
    git: GitReader,
    examples: Record<string, Scope>
) {
    app.get('/inventory/:slug?', (c) =>
        c.redirect(
            '/proposals/surfaces' + (c.req.param('slug') ? '/' + encodeURIComponent(c.req.param('slug')!) : ''),
            302
        )
    )
    app.get('/proposals/surfaces', async (c) => {
        const [header, domains] = await Promise.all([getShellHeaderData(sql, jobs, git), getReviewSummary(sql)])
        return c.html(renderLayout('Surface proposals', 'proposals', header, renderInventoryIndex(domains, examples)))
    })
    app.get('/proposals/surfaces/:slug', async (c) => {
        const name = c.req.param('slug')
        const data = await sql.query<{ scope: Scope }>('select scope from inventories where domain_slug=$1', [name])
        if (!data.rows[0]) return c.redirect('/proposals/surfaces')
        const view = {
            filter: c.req.query('filter') ?? '',
            q: (c.req.query('q') ?? '').slice(0, 120),
            after: c.req.query('after') ?? '',
            key: c.req.query('key') ?? '',
        }
        const [header, domains, page] = await Promise.all([
            getShellHeaderData(sql, jobs, git),
            getReviewSummary(sql),
            listCandidates(sql, name, view.after, 40, view.filter === 'pending', view.q, view.filter),
        ])
        const html = renderInventory(name, page, view, data.rows[0].scope, header.llmProvider, domains)
        return c.html(renderLayout('Surface proposals', 'proposals', header, html))
    })
    app.post('/api/inventory', async (c) => {
        try {
            const { name, scope } = parseForm(await c.req.parseBody(), examples)
            await scanScope(sql, git, name, scope, c.get('actor'))
            return c.redirect('/proposals/surfaces/' + name, 303)
        } catch (e) {
            return c.html(problem(e), 400)
        }
    })
    app.post('/api/inventory/:slug/retry', async (c) => {
        const name = slug.parse(c.req.param('slug'))
        await jobs.enqueue(
            'discover_surfaces',
            { domain_slug: name, classify: true, retryRejected: true },
            c.get('actor')
        )
        return c.redirect('/queue?domain=' + name, 303)
    })
    app.post('/api/inventory/:slug/suggest', async (c) => {
        const name = slug.parse(c.req.param('slug'))
        await jobs.enqueue('discover_surfaces', { domain_slug: name, classify: true }, c.get('actor'))
        return c.redirect('/queue?domain=' + name, 303)
    })
    app.get('/proposals/surfaces/:slug/comparison', async (c) => {
        try {
            const domain = slug.parse(c.req.param('slug'))
            const key = c.req.query('key') ?? ''
            const [items, header] = await Promise.all([
                groupForReview(sql, domain, key),
                getShellHeaderData(sql, jobs, git),
            ])
            return c.html(renderLayout('Review a comparison', 'proposals', header, groupPage(domain, key, items)))
        } catch (error) {
            return c.html(problem(error), 409)
        }
    })
    app.post('/api/inventory/:slug/accept', async (c) => {
        const domain = slug.parse(c.req.param('slug'))
        const form = await c.req.parseBody()
        const { key, sha, review } = form
        if (typeof key !== 'string' || typeof sha !== 'string')
            return c.json({ error: 'Review the current suggestion first.' }, 400)
        try {
            const args = [domain, key]
            const group = form.group === 'yes'
            const items = group
                ? await groupForReview(sql, domain, key)
                : (await sql.query<CandidateRow>('select * from candidates where domain_slug=$1 and identity=$2', args))
                      .rows
            const tokens = new Map<string, string>()
            for (const item of items) {
                const expected = decisionDigest(item)
                if (group ? form['approve-' + expected] !== 'yes' : review !== expected)
                    throw new Error('Review each current suggestion before approving.')
                if (!item.suggestion || item.suggestion.key !== item.identity)
                    throw new Error('No matching suggestion.')
                tokens.set(item.identity, expected)
            }
            const input = Classifications.parse({
                domain_slug: domain,
                source_sha: sha,
                decisions: items.map((r) => r.suggestion),
            })
            await classifyCandidates(sql, git, input, c.get('actor'), null, tokens)
            const {
                rows: [surface],
            } = await sql.query<{ code: string }>(
                `select f.code from candidates c join facts f on f.id=c.fact_id
                 where c.domain_slug=$1 and c.identity=$2 and f.status='active'
                   and f.exposure in ('public','flag_gated') and c.disposition in ('public','flag_gated')`,
                args
            )
            if (surface) {
                await jobs.enqueue(
                    'crawl_behavior',
                    { domain_slug: domain, surface_code: surface.code, source_sha: sha },
                    c.get('actor'),
                    { priority: 70 }
                )
                return c.redirect('/catalog/' + domain + '?fact=' + encodeURIComponent(surface.code), 303)
            }
            return c.redirect('/proposals/surfaces/' + domain, 303)
        } catch (err) {
            return c.html(problem(err), 409)
        }
    })
    app.post('/api/inventory/:slug/decision', async (c) => {
        try {
            const name = slug.parse(c.req.param('slug'))
            const body = await c.req.parseBody()
            const input = {
                domain_slug: name,
                source_sha: body.sha,
                decisions: [
                    {
                        key: body.key,
                        disposition: body.disposition,
                        rationale: body.rationale,
                        public_name: body.public_name,
                        is_plan_gated: !!body.plan,
                        is_cloud_only: !!body.cloud,
                        feature_flags: text(body.flags)
                            .split(',')
                            .map((v) => v.trim())
                            .filter(Boolean),
                    },
                ],
            }
            await classifyCandidates(sql, git, Classifications.parse(input), c.get('actor'))
            return c.redirect('/proposals/surfaces/' + name, 303)
        } catch (e) {
            return c.html(problem(e), 400)
        }
    })
}
