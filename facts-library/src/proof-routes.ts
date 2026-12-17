import { unsupported } from './route-input.js'
import type { Hono } from 'hono'
import { z } from 'zod'
import { getShellHeaderData } from './catalog.js'
import type { Sql } from './db.js'
import { EvidenceError, factCodeSchema, requestVerification } from './evidence.js'
import type { GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import { renderProof, renderReviews } from './proof-view.js'
import { renderLayout } from './render.js'

export function registerProofRoutes(
    app: Hono<{ Variables: { actor: string } }>,
    sql: Sql,
    jobs: JobScheduler,
    git: GitReader
) {
    app.get('/proof/:code', async (c) => {
        const code = c.req.param('code')
        if (!factCodeSchema.safeParse(code).success) return c.json({ error: 'Invalid fact code' }, 400)
        try {
            const [header, body] = await Promise.all([getShellHeaderData(sql, jobs, git), renderProof(sql, code)])
            c.header('Cache-Control', 'private, no-store')
            return c.html(renderLayout(`Evidence · ${code}`, 'proposals', header, body))
        } catch (error) {
            if (error instanceof EvidenceError) return c.json({ error: error.message }, error.status)
            throw error
        }
    })

    app.get('/reviews', async (c) => {
        const after = Number(c.req.query('after') ?? 0)
        if (!Number.isSafeInteger(after) || after < 0) return c.json({ error: 'Invalid review cursor' }, 400)
        const [header, body] = await Promise.all([getShellHeaderData(sql, jobs, git), renderReviews(sql, after)])
        c.header('Cache-Control', 'private, no-store')
        return c.html(renderLayout('Verification queue', 'proposals', header, body))
    })

    app.post('/api/verify/:code', async (c) => {
        const code = c.req.param('code')
        const type = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
        const form = type === 'application/x-www-form-urlencoded'
        if (!form && type !== 'application/json') return unsupported(c)
        try {
            const data = form ? await c.req.parseBody() : await c.req.json()
            if (!data || typeof data !== 'object' || Array.isArray(data))
                return c.json({ error: 'Expected an object' }, 400)
            const job = await requestVerification(sql, { ...data, code }, c.get('actor'))
            return form ? c.redirect(`/proof/${code}`, 303) : c.json(job)
        } catch (error) {
            if (error instanceof SyntaxError) return c.json({ error: 'Malformed JSON body' }, 400)
            if (error instanceof z.ZodError)
                return c.json({ error: 'Invalid review request', issues: error.issues }, 400)
            if (error instanceof EvidenceError) return c.json({ error: error.message }, error.status)
            throw error
        }
    })
}
