import { z } from 'zod'
import type { Sql } from './db.js'
import {
    DECISION_KINDS,
    DECISION_STATUSES,
    DecisionTargetSchema,
    UpsertDecisionSchema,
    evaluateDecisions,
    listDecisions,
    upsertDecision,
} from './decisions.js'
import type { FactsTool } from './tools.js'

export const DecisionListQuery = z.strictObject({
    status: z.enum(DECISION_STATUSES).optional(),
    kind: z.enum(DECISION_KINDS).optional(),
})

const proposal = UpsertDecisionSchema.extend({ status: z.literal('proposed').default('proposed') })

export function decisionTools(sql: Sql): FactsTool<any, any>[] {
    return [
        {
            name: 'list_decisions',
            title: 'List decisions',
            description: 'Check existing rules before proposing changes. Filter by status or kind.',
            inputSchema: DecisionListQuery,
            async execute(input) {
                const decisions = await listDecisions(sql, input)
                return { count: decisions.length, decisions }
            },
        },
        {
            name: 'resolve_decisions',
            title: 'Check which decisions apply',
            description:
                'Run the active rules for a given code, kind, canonical key, labels or paths. Resolve conflicts before settling a fact.',
            inputSchema: DecisionTargetSchema,
            async execute(input) {
                return evaluateDecisions(input, await listDecisions(sql, { status: 'active' }))
            },
        },
        {
            name: 'upsert_decision',
            title: 'Propose a decision',
            description:
                'Create or edit a pending proposal. Pick a fresh ID for changes to a reviewed decision. Only an operator in Proposals can activate rules.',
            inputSchema: proposal,
            async execute(input, ctx) {
                return { decision: await upsertDecision(sql, proposal.parse(input), ctx.actor) }
            },
        },
    ]
}
