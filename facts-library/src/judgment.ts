import { z } from 'zod'
import type { Candidate } from './inventory.js'
import { Classifications, type Verdict } from './discovery.js'
import { IncompleteJob } from './jobs.js'
import { askModel as ask, type LlmClient } from './model.js'

export { WORKER } from './lineage.js'

export { ask }

export const REACHABILITY = [
    'Classify each registration inside the supplied user-facing domain. Inspect the surrounding caller evidence and access restrictions.',
    'A UI search source, filter, action or keyboard control reachable in this domain is a capability. Internal storage or a helper alone is not.',
    'Check who can invoke it. Account for staff checks, feature flags, plan restrictions and alternate paths. Do not propagate unrelated flags.',
    'Use public for ordinary users, flag_gated with the literal feature_flags value for gated items, staff_only, internal, excluded for aliases/duplicates, or pending for uncertainty.',
    'Preserve the exact source spelling and case for an identifier. For named registry keys return that same key as public_name.',
    'Trace from the user action. A plan entitlement, paid organization or organization admin can still be a customer. Distinguish these from employee-only or debug tools.',
    'Exclude presentation-only states such as disabled progress labels, enclosing menu headers and placeholders. A component rendering behind a flag is gated even when its action exists elsewhere.',
    'Treat concrete CLI, API, UI and MCP actions as distinct entry points even if they call the same code.',
    'For equivalent keyboard spellings keep the lowercase version. Keep case-sensitive function names distinct. Do not use folder names as proof.',
    'For registries trace visibility and lookup rules. Exclude aliases, container-only namespaces and unsupported encodings. Hidden metadata is not necessarily unreachable.',
    'A gated launch site stays gated when an equivalent route exists elsewhere. Explicitly handle staff tools and private shortcuts.',
    'Do not promote hidden or private entries. A config allowlist is not a feature flag. Do not claim a flag without proof of its literal key and polarity.',
    'Use pending when access is uncertain. Include a brief rationale (under 35 words) for each decision.',
    'Submit one decision per zero-based input index. For public or gated candidates copy name exactly into public_name. Use null for other labels.',
    'Give concrete evidence in the rationale. Include feature_flags (empty if none), is_cloud_only and is_plan_gated. Use pending if these cannot be established.',
].join(' ')

const decision = Classifications.shape.decisions.element
const row = decision.omit({ key: true }).extend({
    index: z.number().int().nonnegative(),
    public_name: decision.shape.public_name.unwrap().nullable(),
    feature_flags: decision.shape.feature_flags.unwrap(),
    is_cloud_only: z.boolean(),
    is_plan_gated: z.boolean(),
})

export async function judgeAccess(
    client: LlmClient | null,
    items: Candidate[],
    signal?: AbortSignal,
    context: unknown = []
) {
    const candidates = items.map(({ key, ...c }, index) => ({ index, ...c }))
    const { decisions } = await ask(
        client,
        REACHABILITY,
        { context, candidates },
        z.strictObject({ decisions: z.array(row) }),
        signal
    )
    if (
        decisions.length !== items.length ||
        new Set(decisions.map((r) => r.index)).size !== items.length ||
        decisions.some((d) => !items[d.index])
    ) {
        throw new IncompleteJob('Model skipped, invented or repeated a candidate', {
            expected: items.length,
            settled: 0,
        })
    }
    for (const d of decisions) {
        const visible = d.disposition === 'public' || d.disposition === 'flag_gated'
        if ((visible || d.public_name !== null) && d.public_name !== items[d.index]!.name)
            throw new IncompleteJob('Submitted identifier does not match its candidate.')
    }
    const unresolved: string[] = []
    const accepted = decisions.flatMap(({ index, disposition, ...d }) => {
        const key = items[index]!.key
        if (
            disposition === 'pending' ||
            (disposition === 'flag_gated' && !d.feature_flags?.length) ||
            (disposition === 'public' && d.feature_flags?.length)
        ) {
            unresolved.push(key)
            return []
        }
        return [{ key, disposition, ...d, public_name: d.public_name ?? undefined }]
    })
    return { decisions: accepted, unresolved }
}

// Keep every spelling reviewable. Shared source spans can suggest aliases but
// cannot establish which spelling, if either, should appear in the docs.
export async function suggestPage(
    client: LlmClient,
    items: Candidate[],
    aliases: Map<string, string>,
    signal: AbortSignal,
    context: unknown
) {
    const suggestions: Verdict[] = []
    const rest: Candidate[] = []
    for (const item of items) {
        const short = aliases.get(item.key)
        if (!short) rest.push(item)
        else
            suggestions.push({
                key: item.key,
                disposition: 'excluded',
                rationale: `Possible alias of ${short}. Both spellings share a declaration and access hints. Confirm they resolve to the same action before excluding this one.`,
            })
    }
    if (rest.length) {
        try {
            const { decisions } = await judgeAccess(client, rest, signal, context)
            suggestions.push(...decisions)
        } catch (e) {
            if (!(e instanceof IncompleteJob)) throw e
            return { suggestions, skipped: rest.length, error: e.message }
        }
    }
    return { suggestions, skipped: 0, error: null }
}
