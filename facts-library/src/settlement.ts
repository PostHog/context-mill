import { saveDependencies } from './peer-approval.js'
import { verifyWorker, forbidReplacement, verifyProjection } from './lineage.js'
import { requireTracked, TrackRequired } from './tracking.js'
import { stricter } from './access-policy.js'
import type { Sql, SqlTx } from './db.js'
import { evaluateDecisions, listDecisions, type DecisionRow } from './decisions.js'
import { DEFAULT_DOCS_REPO, type GitReader, assertSafeRepoPath } from './git.js'
import {
    SettleFactsInputSchema,
    VerificationError,
    type Batch,
    type CheckedFact,
    type Fact,
    type Pin,
    type ResolvedFact,
    type SettleFactsInput,
    type SettleFactsResult,
} from './settlement-schema.js'
import { writeFact } from './settlement-store.js'

// Source settlement cannot vouch for a docs hit or a miss. Both require a checked search.
function validateBatch({ facts }: Batch) {
    const codes = new Set<string>()
    const keys = new Set<string>()
    for (const fact of facts) {
        if (codes.has(fact.code) || keys.has(fact.canonical_key)) {
            throw new VerificationError('Duplicate code or canonical key in batch')
        }
        codes.add(fact.code)
        keys.add(fact.canonical_key)
        if (fact.status === 'removed' || !fact.pins.length) {
            throw new VerificationError('Live facts require pins. Use a complete inventory sync to record removals.')
        }
        if (
            fact.docs_status !== 'unknown' ||
            fact.docs_path ||
            fact.docs_line ||
            fact.docs_excerpt ||
            fact.docs_checked_sha
        ) {
            throw new VerificationError('Use settle_bindings to verify docs coverage, quotes and misses.')
        }
        if (fact.fact_type === 'surface' && fact.parent_surface_code) {
            throw new VerificationError(`Surface fact ${fact.code} must not set parent_surface_code`)
        }
        if (fact.fact_type !== 'surface' && !fact.parent_surface_code) {
            throw new VerificationError(`Non-surface fact ${fact.code} requires parent_surface_code`)
        }
    }
}

async function versions(sql: SqlTx, git: GitReader, batch: Batch) {
    const slugs = new Set([batch.repo])
    for (const fact of batch.facts) {
        for (const pin of fact.pins) if (pin.repo) slugs.add(pin.repo)
    }
    if (slugs.has(DEFAULT_DOCS_REPO)) throw new VerificationError('Docs cannot be used as source evidence')
    const { rows } = await sql.query<{ slug: string; bound_sha: string }>(
        'select slug,bound_sha from repositories where bound_sha is not null and slug=any($1::text[])',
        [[...slugs]]
    )
    const heads = new Map(rows.map((r) => [r.slug, r.bound_sha]))
    // On a new checkout the reader, never the agent, determines the initial commit.
    if (!heads.has(batch.repo)) heads.set(batch.repo, await git.resolveHeadSha(batch.repo))
    if (heads.get(batch.repo) !== batch.commit_sha) {
        throw new VerificationError('Source commit differs from the bound snapshot. Refresh and retry.')
    }
    return heads
}

export async function checkPin(git: GitReader, pin: Pin, code: string, heads: Map<string, string>) {
    const { repo, path, start_line: start, end_line: end, commit_sha: sha, quote } = pin
    if (end < start) throw new VerificationError(`Pin for ${code} has end_line (${end}) < start_line (${start})`)
    if (heads.get(repo) !== sha) throw new VerificationError('Pin does not match the bound commit for ' + repo)
    const location = `${path}:${start}-${end} @ ${sha.slice(0, 7)}`
    let source
    try {
        source = await git.readLinesAtSha(sha, path, start, end, repo)
    } catch (err) {
        throw new VerificationError(
            `Pin verification failed for ${code} (${location}): ${err instanceof Error ? err.message : err}`
        )
    }
    if (
        source.startLine !== start ||
        source.endLine !== end ||
        !/[\p{L}\p{N}]{2,}/u.test(quote) ||
        quote.split('\n').length !== end - start + 1 ||
        !source.text.replace(/\r\n/g, '\n').includes(quote)
    ) {
        throw new VerificationError(`Verbatim quote mismatch for ${code} at ${location}`)
    }
}

async function checkFact(git: GitReader, fact: Fact, batch: Batch, heads: Map<string, string>): Promise<CheckedFact> {
    const pins: Pin[] = []
    const seen = new Set<string>()
    for (const input of fact.pins) {
        const repo = input.repo ?? batch.repo
        const pin = {
            ...input,
            repo,
            path: assertSafeRepoPath(input.path),
            commit_sha: input.commit_sha ?? heads.get(repo) ?? batch.commit_sha,
            quote: input.quote.replace(/\r\n/g, '\n'),
        }
        const span = JSON.stringify([repo, pin.path, pin.start_line, pin.end_line])
        if (seen.has(span)) throw new VerificationError('Duplicate source span for ' + fact.code)
        seen.add(span)
        await checkPin(git, pin, fact.code, heads)
        pins.push(pin)
    }
    return { ...fact, pins }
}

function applyRules(fact: CheckedFact, decisions: DecisionRow[], used: Set<string>): ResolvedFact {
    const { code, kind, canonical_key, labels, pins } = fact
    const result = evaluateDecisions({ code, kind, canonical_key, labels, paths: pins.map((p) => p.path) }, decisions)
    const conflict = result.conflicts[0]
    if (conflict) {
        throw new VerificationError(
            `Equal-priority decision conflict for ${code} on ${conflict.field} at priority ${conflict.priority}: ${conflict.decisions.join(' vs ')} (${conflict.values.join(' vs ')})`
        )
    }
    const exposure = stricter(fact.exposure, result.applied.exposure ?? fact.exposure)
    if (exposure === 'public' && fact.feature_flags.length)
        throw new VerificationError('Public facts cannot require feature flags. Record the flag gate.')
    if (exposure === 'flag_gated' && !fact.feature_flags.length) {
        throw new VerificationError(`Fact ${code} resolved to exposure=flag_gated without non-empty feature_flags`)
    }
    for (const m of result.matched) used.add(m.id)
    return {
        ...fact,
        exposure,
        release_stage: result.applied.release_stage ?? fact.release_stage,
        appliedLabels: result.applied.labels,
    }
}

async function lockVersions(tx: SqlTx, heads: Map<string, string>) {
    for (const [repo, sha] of [...heads].sort()) {
        await tx.query(
            `insert into repositories(slug,bound_sha) values($1,$2)
            on conflict(slug) do update set bound_sha=excluded.bound_sha where repositories.bound_sha is null`,
            [repo, sha]
        )
        const { rows } = await tx.query<{ bound_sha: string }>(
            'select bound_sha from repositories where slug=$1 for share',
            [repo]
        )
        if (rows[0]?.bound_sha !== sha) throw new VerificationError('Source changed during settlement')
    }
}

export async function verifyAndSettleFacts(
    sql: Sql,
    git: GitReader,
    rawInput: SettleFactsInput,
    actor: string,
    jobRunId: number | null = null,
    review?: { slug: string; keys: string[] },
    peers: string[] = []
): Promise<SettleFactsResult> {
    const batch = SettleFactsInputSchema.parse(rawInput)
    validateBatch(batch)
    const heads = await versions(sql, git, batch)
    const checked: CheckedFact[] = []
    for (const fact of batch.facts) checked.push(await checkFact(git, fact, batch, heads))
    // The parent can be created by the same batch. Never move the replay cursor here.
    checked.sort((a, b) => Number(b.fact_type === 'surface') - Number(a.fact_type === 'surface'))
    return sql.withTransaction(async (tx) => {
        await lockVersions(tx, heads)
        // Keep the rule set fixed until every new row is visible to later activations.
        await tx.query('lock table decisions in share mode')
        const decisions = await listDecisions({ ...sql, query: tx.query.bind(tx) }, { status: 'active' })
        const used = new Set<string>()
        const counts = { added: 0, updated: 0, removed: 0 }
        const resolved = checked.map((fact) => applyRules(fact, decisions, used))
        const targets = resolved.flatMap((fact) => {
            const slugs = [...fact.labels, ...fact.appliedLabels.map((rule) => rule.slug)]
            if (!slugs.length) throw new TrackRequired()
            return slugs
        })
        const labels = await requireTracked(tx, targets)
        if (jobRunId !== null) {
            const job = await verifyWorker(tx, actor, jobRunId, 'crawl_behavior')
            if (
                resolved.some(
                    (f) =>
                        f.fact_type !== 'behavior' ||
                        f.parent_surface_code !== job.payload.surface_code ||
                        !f.labels.includes(job.domain_slug)
                )
            )
                throw new VerificationError('Only the scheduled surface can receive behavior facts.')
        } else if (!review) {
            await forbidReplacement(
                tx,
                targets,
                resolved.flatMap((f) => [f.code, ...(f.parent_surface_code ? [f.parent_surface_code] : [])])
            )
        } else await verifyProjection(tx, review, batch.commit_sha, resolved)
        const context = { tx, actor, jobRunId, sha: batch.commit_sha, labels }
        for (const fact of resolved) {
            const change = await writeFact(context, fact)
            counts[change]++
        }
        if (jobRunId !== null) {
            const primary = resolved[0]!
            await saveDependencies(
                tx,
                primary.labels[0]!,
                primary.parent_surface_code!,
                resolved.map((f) => f.code),
                peers
            )
        }
        return {
            ...counts,
            settled_count: checked.length,
            codes: checked.map((f) => f.code),
            applied_decisions: [...used].sort(),
        }
    })
}
