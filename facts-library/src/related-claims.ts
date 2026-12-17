import { z } from 'zod'
import type { SqlTx } from './db.js'
import { streamDocs } from './docs-search.js'
import { declaredName } from './evidence-policy.js'
import type { Candidate } from './inventory.js'
import type { GitReader, GitSearchMatch } from './git.js'
import { askModel, type LlmClient } from './model.js'
import { IncompleteJob } from './jobs.js'

type Pairing = { source: GitSearchMatch; names: string[]; choices: string[] }
type Suggestion = { focus: Candidate; related: Candidate[]; source: GitSearchMatch; reason: string }

function words(s: string) {
    return s
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s_.-]+/)
}

// Start with the names that the writer actually used. A candidate absent from
// the sentence can be found only by crossing back to its neighboring entries.
export function mappingList(hit: GitSearchMatch, known: Map<string, Candidate>): Pairing | undefined {
    if (!/\.mdx?$/.test(hit.path) || hit.text.length > 2000) return
    const names = Array.from(hit.text.matchAll(/\x60([A-Za-z_$][\w$.-]*)\x60/g), (m) => m[1]!)
    if (names.length < 2 || names.some((n) => !known.has(n)) || new Set(names).size !== names.length) return
    const description = hit.text.slice(hit.text.lastIndexOf('`') + 1)
    const parts = description.split(/,\s*(?:(?:or|and)\s+)?|\s+(?:or|and)\s+/i)
    if (parts.length <= names.length) return
    const stems = new Map<string, number>()
    for (const name of names) {
        const tokens = words(name)
        for (let end = 1; end < tokens.length; end++) {
            const prefix = tokens.slice(0, end).join(' ')
            if (prefix.length >= 4) stems.set(prefix, (stems.get(prefix) ?? 0) + 1)
        }
    }
    const shared = [...stems].filter(([, n]) => n >= 2).sort(([a], [b]) => b.length - a.length)[0]?.[0]
    if (!shared) return
    const choices = [...known.keys()].filter(
        (key) =>
            !names.includes(key) &&
            words(key)
                .join(' ')
                .startsWith(shared + ' ')
    )
    if (choices.length) return { source: hit, names, choices: choices.sort() }
}

const choice = z.strictObject({
    index: z.number().int().nonnegative().nullable(),
    reason: z.string().trim().min(8).max(480),
})
const prompt = [
    'Check whether a docs sentence pairs each named operation with a corresponding value in order.',
    'The candidates are registered operations not named in the sentence. Select one only if it fills a specific unmatched item in a one-to-one list.',
    'A non-exhaustive list, an optional example or an unclear correspondence is not evidence. Use null in these cases.',
    'Return JSON {"index":null,"reason":"..."} or the zero-based index of the missing choice with your reason. This is a review lead only.',
].join(' ')

export async function discoverComparisons(
    git: GitReader,
    sha: string,
    client: LlmClient,
    items: Candidate[],
    signal: AbortSignal
) {
    const known = new Map<string, Candidate>()
    const ambiguous = new Set<string>()
    for (const item of items) {
        if (declaredName(item.quote) !== item.name || item.name.startsWith('_')) continue
        if (known.has(item.name)) ambiguous.add(item.name)
        known.set(item.name, item)
    }
    for (const name of ambiguous) known.delete(name)
    const pairs: Pairing[] = []
    if (known.size < 3) return []
    await streamDocs(git, sha, [], (hit) => {
        signal.throwIfAborted()
        if (!hit.text.includes('`')) return
        const pair = mappingList(hit, known)
        if (pair) pairs.push(pair)
    })
    const leads: Suggestion[] = []
    for (const group of pairs) {
        signal.throwIfAborted()
        const { index, reason } = await askModel(client, prompt, group, choice, signal)
        if (index === null) continue
        const term = group.choices[index]
        if (!term) throw new IncompleteJob('Comparison referenced an unknown source name')
        const focus = known.get(term)!
        leads.push({ focus, related: group.names.map((n) => known.get(n)!), source: group.source, reason })
    }
    return leads
}

export async function saveComparisons(tx: SqlTx, jobId: number, sha: string, leads: Suggestion[]) {
    for (const lead of leads) {
        await tx.query(
            `insert into discovery_leads(job_run_id,identity,docs_sha,path,line,related,reason)
            values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
            [
                jobId,
                lead.focus.key,
                sha,
                lead.source.path,
                lead.source.line,
                lead.related.map((c) => c.key),
                lead.reason,
            ]
        )
    }
}
