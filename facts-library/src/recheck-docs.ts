import { z } from 'zod'
import { searchDocs, settleBindings } from './bindings.js'
import type { Sql } from './db.js'
import { boundVersion } from './discovery.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import { IncompleteJob } from './jobs.js'
import { ask, WORKER } from './judgment.js'
import type { LlmClient } from './model.js'
import { type Claim, requireCurrentClaim } from './recheck-source.js'

const judgePrompt = [
    'Judge each docs line against the exact behavior. A name or link alone does not document behavior.',
    'Return {"judgments":[{"index":0,"verdict":"supports","rationale":"..."}]}. Each zero-based index exactly once.',
    'Use supports, contradicts or unrelated. Never treat uncertain statements as support.',
].join(' ')
const judgments = z.strictObject({
    judgments: z.array(
        z.strictObject({
            index: z.number().int().nonnegative(),
            verdict: z.enum(['supports', 'contradicts', 'unrelated']),
            rationale: z.string().trim().min(8).max(2000),
        })
    ),
})

async function judgePage(
    client: LlmClient | null,
    summary: string,
    hits: Awaited<ReturnType<typeof searchDocs>>['hits'],
    signal: AbortSignal
) {
    if (!hits.length) return []
    const { judgments: answers } = await ask(client, judgePrompt, { claim: summary, hits }, judgments, signal)
    if (new Set(answers.map((j) => j.index)).size !== hits.length || answers.length !== hits.length) {
        throw new IncompleteJob('Missing or duplicate docs judgments')
    }
    return answers.map(({ index, verdict, rationale }) => {
        const hit = hits[index]
        if (!hit) throw new IncompleteJob('Unknown docs match')
        return { path: hit.path, line: hit.line, excerpt: hit.text, verdict, rationale }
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
