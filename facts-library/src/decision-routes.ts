import { decisionRevision } from './access-policy.js'
import { z } from 'zod'
import { approveDecisionAndQueue } from './catalog-actions.js'
import type { Sql } from './db.js'
import { DecisionListQuery } from './decision-tools.js'
import { DECISION_STATUSES, DecisionValidationError, listDecisions } from './decisions.js'
import type { JobScheduler } from './jobs.js'
import { localRedirect, readAction, type FactsApp } from './route-input.js'

const change = z.object({
    status: z.enum(DECISION_STATUSES),
    enqueue: z.boolean().default(false),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
})

export function registerDecisionRoutes(app: FactsApp, sql: Sql, jobs: JobScheduler) {
    app.get('/api/decisions', async (c) => {
        const query = DecisionListQuery.safeParse({ status: c.req.query('status'), kind: c.req.query('kind') })
        if (!query.success)
            return c.json({ error: 'Invalid decision query parameters', issues: query.error.issues }, 400)
        const rows = await listDecisions(sql, query.data)
        return c.json({ decisions: rows.map((row) => ({ ...row, revision: decisionRevision(row) })) })
    })

    app.post('/api/decisions/:id/status', async (c) => {
        const id = c.req.param('id')
        if (!/^D-[0-9]{3,}$/.test(id)) return c.json({ error: 'Invalid decision ID' }, 400)
        const input = await readAction(c, change, 'Invalid status update', (f) => ({
            status: f.status,
            revision: f.revision,
            enqueue: f.enqueue === '1' || f.enqueue === 'true',
        }))
        if (input instanceof Response) return input
        try {
            const result = await approveDecisionAndQueue(
                sql,
                jobs,
                id,
                input.data.status,
                c.get('actor'),
                input.data.enqueue,
                input.data.revision
            )
            if (!input.isForm) return c.json(result)
            return c.redirect(localRedirect(input.redirectTo, result.enqueued.length ? '/queue' : '/proposals'), 303)
        } catch (error) {
            if (error instanceof DecisionValidationError) return c.json({ error: error.message }, 422)
            throw error
        }
    })
}
