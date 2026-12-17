import { z } from 'zod'
import type { Sql } from './db.js'
import { checkClaim } from './recheck-docs.js'
import { allocateCode, boundVersion } from './discovery.js'
import type { GitReader } from './git.js'
import { IncompleteJob, type JobHandlerContext } from './jobs.js'
import type { LlmClient } from './model.js'
import { ask, WORKER } from './judgment.js'
import { verifyAndSettleFacts, type SettleFactsInput } from './verify.js'
import type { Candidate } from './inventory.js'
import { checkedPins } from './recheck-source.js'

export { checkClaim } from './recheck-docs.js'

type Surface = {
    id: string
    code: string
    public_name: string
    kind: Candidate['kind']
    exposure: 'public' | 'flag_gated'
    feature_flags: string[]
    is_plan_gated: boolean
    is_cloud_only: boolean
    last_seen_sha: string
}
type Span = Awaited<ReturnType<typeof checkedPins>>[number]
const behavior = z.strictObject({
    attribute: z.string().regex(/^[a-z0-9][a-z0-9-]{0,65}$/),
    summary: z.string().trim().min(8).max(2000),
    rationale: z.string().trim().min(8).max(1200),
    evidence: z.array(z.number().int().nonnegative()).min(1).max(12),
    requires_reproduction: z.boolean(),
})
const response = z.strictObject({ facts: z.array(behavior).min(1).max(20) })
const extractPrompt = [
    'Explain one user-facing surface. Every observation must follow directly from a quoted code span.',
    'Name the stable attribute, e.g. max-arguments, default, permission. One behavior per attribute. Do not infer it from spelling.',
    'Use zero-based indices of supporting spans. Mark runtime, conditional or ambiguous claims requires_reproduction.',
    'Return {"facts":[{"attribute":"...","summary":"...","rationale":"...","evidence":[0],"requires_reproduction":false}]}.',
    'When the source is insufficient, return an empty facts array for independent investigation.',
].join(' ')

async function sourceInput(sql: Sql, git: GitReader, domain: string, code: string) {
    const { rows } = await sql.query<Surface>(
        `select f.* from facts f join fact_labels fl on fl.fact_id=f.id
        join labels l on l.id=fl.label_id where f.code=$1 and f.fact_type='surface' and f.status='active'
        and f.exposure in ('public','flag_gated') and not f.needs_recheck
        and l.slug=$2 and l.tracked`,
        [code, domain]
    )
    const surface = rows[0]
    if (!surface || surface.last_seen_sha !== (await boundVersion(sql)))
        throw new IncompleteJob('Track this domain and sync its surface first.')
    const spans = await checkedPins(sql, git, surface.id, code)
    return { surface, spans }
}

async function prepareClaim(
    sql: Sql,
    domain: string,
    surface: Surface,
    spans: Span[],
    claim: z.infer<typeof behavior>
) {
    const canonical_key = surface.code + ':' + claim.attribute
    const { rows } = await sql.query<{ code: string }>('select code from facts where canonical_key=$1', [canonical_key])
    const code = rows[0]?.code ?? (await allocateCode(sql, 'FCT'))
    const pins = [...new Set(claim.evidence)].map((id) => {
        if (!spans[id]) throw new IncompleteJob('Model referenced a missing source span')
        return spans[id]!
    })
    return {
        code,
        canonical_key,
        fact_type: 'behavior' as const,
        parent_surface_code: surface.code,
        kind: surface.kind,
        internal_name: claim.attribute,
        public_name: surface.public_name,
        summary: claim.summary,
        evidence_note: claim.rationale,
        requires_reproduction: claim.requires_reproduction,
        exposure: surface.exposure,
        feature_flags: surface.feature_flags,
        is_cloud_only: surface.is_cloud_only,
        is_plan_gated: surface.is_plan_gated,
        pins,
        labels: [domain],
    }
}

export async function extractSurface(
    sql: Sql,
    git: GitReader,
    client: LlmClient | null,
    domain: string,
    code: string,
    ctx: JobHandlerContext
) {
    await ctx.setStep('read_surface')
    const { surface, spans } = await sourceInput(sql, git, domain, code)
    await ctx.setStep('extract_behavior')
    const data = await ask(client, extractPrompt, { name: surface.public_name, spans }, response, ctx.signal)
    const facts: SettleFactsInput['facts'] = []
    for (const claim of data.facts) facts.push(await prepareClaim(sql, domain, surface, spans, claim))
    await ctx.setStep('verify_pins_and_rules')
    ctx.signal.throwIfAborted()
    await verifyAndSettleFacts(sql, git, { commit_sha: surface.last_seen_sha, facts }, WORKER, ctx.runId)
    await ctx.setStep('check_docs')
    const { rows: missing } = await sql.query<{ code: string }>(
        `select code from facts where parent_surface_id=$1 and status='active'
            and exposure in ('public','flag_gated') and needs_recheck order by code`,
        [surface.id]
    )
    const outstanding = missing.map((row) => row.code)
    for (const fact of facts) {
        const result = await checkClaim(
            sql,
            git,
            client,
            { code: fact.code, query: surface.public_name, summary: fact.summary!, source_sha: surface.last_seen_sha },
            ctx.signal,
            ctx.runId
        )
        if (result.status === 'unknown') outstanding.push(fact.code)
    }
    const expected = facts.length + missing.length
    return {
        domain_slug: domain,
        expected,
        settled: expected - outstanding.length,
        outstanding,
        reason: outstanding.length ? 'Confirm unresolved docs matches or omissions under Evidence.' : undefined,
    }
}
