import type {
    AppliedLabel,
    DecisionConflict,
    DecisionResolution,
    DecisionRow,
    DecisionTarget,
} from './decisions-schema.js'
import { matchesTriggers } from './decisions-triggers.js'

function orderedRules(rows: DecisionRow[]) {
    return rows.filter((d) => d.status === 'active').sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
}

// Priority is independent per field. A rule that assigns only labels cannot mask an
// exposure conflict. Keep every tie so a third rule cannot hide a disagreement.
function winningRules(matched: DecisionRow[], field: DecisionConflict['field']) {
    const highest = matched.find((d) => d.apply[field])?.priority
    return highest === undefined ? [] : matched.filter((d) => d.priority === highest && d.apply[field])
}

function conflicts(winners: DecisionRow[], field: DecisionConflict['field']): DecisionConflict[] {
    const first = winners[0]
    if (!first) return []
    const value = first.apply[field]!
    return winners
        .filter((d) => d.apply[field] !== value)
        .map((d) => ({
            field,
            priority: first.priority,
            decisions: [first.id, d.id],
            values: [value, d.apply[field]!],
        }))
}

function labels(matched: DecisionRow[]) {
    const bySlug = new Map<string, AppliedLabel>()
    for (const d of matched) {
        const tier = d.apply.label_tier ?? 'product'
        for (const slug of d.apply.add_labels ?? []) {
            if (!bySlug.has(slug)) bySlug.set(slug, { slug, tier, decision_id: d.id })
        }
    }
    return [...bySlug.values()]
}

export function evaluateDecisions(target: DecisionTarget, activeDecisions: DecisionRow[]): DecisionResolution {
    const active = orderedRules(activeDecisions)
    const matched = active.filter((d) => matchesTriggers(d.triggers, target))
    const scoped = matched.some((d) => !d.triggers.always)
    const exposure = winningRules(matched, 'set_exposure')
    const stage = winningRules(matched, 'set_release_stage')
    return {
        tier: scoped ? 'matched' : 'cold_start_index',
        matched: matched.map(({ id, title, kind, priority, scope_summary, apply, body_md }) => ({
            id,
            title,
            kind,
            priority,
            scope_summary,
            apply,
            body_md,
        })),
        applied: {
            labels: labels(matched),
            ...(exposure[0] ? { exposure: exposure[0].apply.set_exposure } : {}),
            ...(stage[0] ? { release_stage: stage[0].apply.set_release_stage } : {}),
        },
        conflicts: [...conflicts(exposure, 'set_exposure'), ...conflicts(stage, 'set_release_stage')],
        catalog: scoped
            ? []
            : active
                  .filter((d) => !d.triggers.always)
                  .map(({ id, kind, title, scope_summary }) => ({ id, kind, title, scope_summary })),
    }
}

// Simulate each visible proposal on its own. Two pending rules can never make
// each other look conflicted. Count a conflicting rule once across facts and fields.
export function previewDecisions(visible: DecisionRow[], all: DecisionRow[], facts: DecisionTarget[]) {
    const active = orderedRules(all)
    const results = visible.map((decision) => ({ decision, matchingFactCount: 0, conflicts: new Set<string>() }))
    for (const fact of facts) {
        const matched = active.filter((d) => matchesTriggers(d.triggers, fact))
        const winners = {
            set_exposure: winningRules(matched, 'set_exposure'),
            set_release_stage: winningRules(matched, 'set_release_stage'),
        }
        for (const result of results) {
            const d = result.decision
            if (d.status !== 'active' && d.status !== 'proposed') continue
            if (!matchesTriggers(d.triggers, fact)) continue
            result.matchingFactCount++
            for (const field of ['set_exposure', 'set_release_stage'] as const) {
                const value = d.apply[field]
                if (!value) continue
                for (const other of winners[field]) {
                    if (other.id !== d.id && other.priority === d.priority && other.apply[field] !== value) {
                        result.conflicts.add(other.id)
                    }
                }
            }
        }
    }
    return results.map(({ decision, matchingFactCount, conflicts }) => ({
        decision,
        matchingFactCount,
        conflictCount: conflicts.size,
    }))
}
