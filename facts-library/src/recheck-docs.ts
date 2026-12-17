import { z } from 'zod'
import type { HitWindow } from './docs-search.js'
import { settleBindings } from './bindings.js'
import type { Sql } from './db.js'
import { boundVersion } from './discovery.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import { IncompleteJob } from './jobs.js'
import { ask, WORKER } from './judgment.js'
import type { LlmClient } from './model.js'
import { type Claim, requireCurrentClaim } from './recheck-source.js'

const judgePrompt = [
    'Judge each hit against the exact claim. Read the context provided in lines, starting at the absolute line number first. A name or link alone does not document behavior.',
    'Return {"judgments":[{"index":0,"verdict":"supports","rationale":"..."}]}. Each zero-based index exactly once.',
    'Choose the smallest complete passage that justifies the verdict. Supply start_line and end_line as absolute integers including the hit. Combine a heading, list or example with its explanation when required.',
    'For paired lists, check that each named operation actually has a counterpart. A mismatched or missing entry in an explicit correspondence can contradict a declaration even when its own name is absent.',
    'Use supports, contradicts or unrelated. Never treat uncertain statements as support.',
].join(' ')
const judgments = z.strictObject({
    judgments: z.array(
        z.strictObject({
            index: z.number().int().nonnegative(),
            start_line: z.number().int().positive().optional(),
            end_line: z.number().int().positive().optional(),
            verdict: z.enum(['supports', 'contradicts', 'unrelated']),
            rationale: z.string().trim().min(8).max(2000),
        })
    ),
})

async function judgePage(client: LlmClient | null, summary: string, hits: HitWindow[], signal: AbortSignal) {
    if (!hits.length) return []
    const { judgments: answers } = await ask(client, judgePrompt, { claim: summary, hits }, judgments, signal)
    if (new Set(answers.map((j) => j.index)).size !== hits.length || answers.length !== hits.length) {
        throw new IncompleteJob('Missing or duplicate docs judgments')
    }
    return answers.map(({ index, verdict, rationale, start_line, end_line }) => {
        const hit = hits[index]
        if (!hit) throw new IncompleteJob('Unknown docs match')
        const start = start_line ?? hit.line
        const end = end_line ?? hit.line
        if (start > hit.line || end < hit.line || start < hit.first || end >= hit.first + hit.lines.length)
            throw new IncompleteJob('Passage outside the source window')
        const parts = hit.lines.slice(start - hit.first, end - hit.first + 1)
        while (parts.length && !parts[0]!.trim()) parts.shift()
        while (parts.length && !parts.at(-1)!.trim()) parts.pop()
        let actual = start
        while (actual < hit.line && !hit.lines[actual - hit.first]!.trim()) actual++
        return {
            path: hit.path,
            line: actual,
            end_line: actual + parts.length - 1,
            excerpt: parts.join('\n').trim(),
            verdict,
            rationale,
        }
    })
}

export async function checkClaim(
    sql: Sql,
    git: GitReader,
    client: LlmClient | null,
    claim: Claim,
    signal: AbortSignal,
    jobId?: number
) {
    const [source_sha, docs_sha] = await Promise.all([boundVersion(sql), boundVersion(sql, DEFAULT_DOCS_REPO)])
    if ((claim.source_sha && source_sha !== claim.source_sha) || (claim.docs_sha && docs_sha !== claim.docs_sha)) {
        throw new IncompleteJob('Repository binding changed. Sync and retry.')
    }
    const scope = { code: claim.code, source_sha, docs_sha, query: claim.query, aliases: claim.aliases }
    return settleBindings(sql, git, { ...scope, bindings: [] }, WORKER, false, {
        signal,
        jobId,
        judge: (hits) => judgePage(client, claim.summary, hits, signal),
        check: (tx) => requireCurrentClaim(tx, claim, source_sha, docs_sha),
    })
}
