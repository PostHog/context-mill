import { requireFrozenReview, surfaceKey } from './lineage.js'
import { declaredName, registeredNames } from './evidence-policy.js'
import { requireTracked } from './tracking.js'
import { retire, storeInventory } from './inventory-store.js'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Sql, SqlTx } from './db.js'
import { DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import { inventory, ScopeSchema, type Candidate, type Scope, type Inventory } from './inventory.js'
import type { FactsTool } from './tools.js'
import { verifyAndSettleFacts } from './settlement.js'
import type { SettleFactsInput } from './settlement-schema.js'

const domain = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)
const version = z.string().regex(/^[a-f0-9]{40}$/)
const decision = z.strictObject({
    key: z.string().min(1).max(240),
    disposition: z.enum(['public', 'internal', 'staff_only', 'flag_gated', 'excluded', 'pending']),
    rationale: z.string().trim().min(8).max(2000),
    feature_flags: z.array(z.string().min(1)).max(16).optional(),
    public_name: z.string().trim().min(1).max(240).optional(),
    is_cloud_only: z.boolean().optional(),
    is_plan_gated: z.boolean().optional(),
})
export const Classifications = z.strictObject({
    domain_slug: domain,
    source_sha: version,
    decisions: z.array(decision).min(1).max(100),
})
export type Verdict = z.infer<typeof decision>
export interface CandidateRow {
    identity: string
    details: Candidate
    disposition: string
    rationale: string
    code: string | null
    suggestion_job_id?: number | string | null
    suggestion: Verdict | null
    public_name?: string
    comparison?: string | null
    decided_by?: string
}
export async function boundVersion(sql: SqlTx, repo = DEFAULT_MAIN_REPO) {
    const { rows } = await sql.query<{ bound_sha: string | null }>('select bound_sha from repositories where slug=$1', [
        repo,
    ])
    if (!rows[0]?.bound_sha) throw new Error('Refresh ' + repo + ' in Sync first')
    return rows[0].bound_sha
}

export async function progress(sql: SqlTx, slug: string) {
    const { rows } = await sql.query<{
        source_sha: string
        issues: string[]
        total: number
        tracked: boolean
        pending: number
        excluded: number
    }>(
        `
        select i.source_sha, i.issues, bool_and(l.tracked) as tracked, count(c.identity)::int as total,
            count(*) filter(where c.disposition='pending')::int as pending,
            count(*) filter(where c.disposition in ('excluded','internal','staff_only'))::int as excluded
        from inventories i join labels l on l.slug=i.domain_slug left join candidates c on c.domain_slug=i.domain_slug and c.disposition<>'removed'
        where i.domain_slug=$1 group by i.domain_slug`,
        [slug]
    )
    if (!rows[0]) throw new Error('Scan this domain first')
    const { total, pending, issues } = rows[0]
    return { ...rows[0], settled: total - pending, incomplete: !total || pending > 0 || issues.length > 0 }
}

// Adding a selector cannot make a live item look deleted. A rule that now matches
// a whole prefix can replace a list of exact names. Re-pinning a generator is safe.
export function includesRoot(next: Scope['roots'][number], old: Scope['roots'][number]) {
    const shape = ({ prefixes, include, derived, ...rest }: Scope['roots'][number]) => ({
        ...rest,
        derived: derived?.map(({ sha256, ...rule }) => rule),
    })
    if (!isDeepStrictEqual(shape(next), shape(old))) return false
    if (!next.include && !next.prefixes) return true
    if (!old.include && !old.prefixes) return false
    const within = (name: string) => next.prefixes?.some((prefix) => name.startsWith(prefix)) ?? false
    return (
        (old.include ?? []).every((name) => next.include?.includes(name) || within(name)) &&
        (old.prefixes ?? []).every(within)
    )
}

// Older configurations did not select a factory branch. Pinning one cannot
// count as a product removal, even if the first named branch looks valid.
async function keepsScope(tx: SqlTx, slug: string, previous: Scope, next: Scope, scan: Inventory) {
    const changed = previous.roots.filter((old) => !next.roots.some((root) => includesRoot(root, old)))
    if (!changed.length) return true
    const explicit = changed.every(
        (old) =>
            !old.factoryArgs && next.roots.some(({ factoryArgs, ...rest }) => factoryArgs && includesRoot(rest, old))
    )
    if (!explicit || scan.issues.length) return false
    const { rows } = await tx.query(
        "select identity from candidates where domain_slug=$1 and disposition<>'removed' and not(identity=any($2::text[])) limit 1",
        [slug, scan.candidates.map((item) => item.key)]
    )
    return !rows.length
}

export async function scanScope(sql: Sql, git: GitReader, slug: string, scope: Scope, actor: string) {
    const sha = await boundVersion(sql)
    const scan = await inventory(git, sha, scope)
    return sql.withTransaction(async (tx) => {
        if ((await boundVersion(tx)) !== sha) throw new Error('The source changed during discovery')
        const { rows } = await tx.query<{ scope: Scope }>(
            'select scope from inventories where domain_slug=$1 for update',
            [domain.parse(slug)]
        )
        if (rows[0] && !(await keepsScope(tx, slug, rows[0].scope, scope, scan))) {
            throw new Error('Keep all existing roots or use a new domain for a different scope')
        }
        await storeInventory(tx, slug, scope, sha, scan, actor)
        return progress(tx, slug)
    })
}

export async function listCandidates(
    sql: SqlTx,
    slug: string,
    after = '',
    limit = 25,
    pending = false,
    query = '',
    filter = ''
) {
    const page = await progress(sql, slug)
    const { rows } = await sql.query<CandidateRow>(
        `select identity,details,disposition,rationale,suggestion,suggestion_job_id,f.code,f.public_name,decided_by,
            (select l.reason from discovery_leads l join repositories doc on doc.bound_sha=l.docs_sha
             where l.job_run_id=c.suggestion_job_id and l.identity=c.identity and doc.slug='PostHog/posthog.com'
             order by l.path,l.line limit 1) as comparison
        from candidates c left join facts f on f.id=c.fact_id
        where domain_slug=$1 and identity>$2 and disposition<>'removed' and (not $4::boolean or disposition='pending')
        and ($5='' or position(lower($5) in lower(concat_ws(' ',identity,details->>'path',f.public_name)))>0)
        and ($6='' or disposition=$6 or ($6='comparisons' and exists(
              select 1 from discovery_leads l join repositories doc on doc.bound_sha=l.docs_sha
               where l.job_run_id=c.suggestion_job_id and l.identity=c.identity and doc.slug='PostHog/posthog.com')) or ($6='hidden' and disposition in ('internal','staff_only','excluded')))
        order by identity limit $3`,
        [slug, after, limit + 1, pending, query, filter]
    )
    return { ...page, items: rows.slice(0, limit), next_after: rows.length > limit ? rows[limit - 1]!.identity : null }
}

export async function allocateCode(tx: SqlTx, prefix: 'SRF' | 'FCT') {
    const { rows } = await tx.query<{ n: string }>("select nextval('fact_code_seq') as n")
    return prefix + '-REG-' + String(rows[0]!.n).padStart(6, '0')
}

async function prepareSurface(tx: SqlTx, slug: string, d: Verdict, row: CandidateRow) {
    if (d.disposition === 'excluded' || d.disposition === 'pending') return null
    const c = row.details
    const code = row.code ?? (await allocateCode(tx, 'SRF'))
    const fact: SettleFactsInput['facts'][number] = {
        code,
        canonical_key: surfaceKey(slug, c.key),
        fact_type: 'surface',
        kind: c.kind,
        internal_name: c.name,
        public_name: d.public_name ?? c.name,
        summary: declaredName(c.quote) === c.name ? registeredNames([c.name]) : '',
        exposure: d.disposition,
        evidence_note: d.rationale,
        requires_reproduction:
            d.disposition !== 'public' ||
            c.hints.some((h) =>
                /scope|hidden|gated|permission|access|role|staff|feature.?flag|entitle|requires|condition/i.test(h)
            ),
        feature_flags: d.feature_flags,
        is_cloud_only: d.is_cloud_only,
        is_plan_gated: d.is_plan_gated,
        labels: [slug],
        pins: [
            { path: c.path, start_line: c.start_line, end_line: c.end_line, quote: c.quote },
            ...(c.input ? [c.input] : []),
        ],
    }
    return fact
}
export function decisionDigest(row: Pick<CandidateRow, 'details' | 'suggestion' | 'suggestion_job_id'>) {
    return createHash('sha256')
        .update(JSON.stringify([row.details, row.suggestion, row.suggestion_job_id]))
        .digest('hex')
}

export async function classifyCandidates(
    sql: Sql,
    git: GitReader,
    raw: z.input<typeof Classifications>,
    actor: string,
    jobId: number | null = null,
    review?: Map<string, string>
) {
    const { domain_slug: slug, source_sha: sha, decisions } = Classifications.parse(raw)
    if (decisions.some((d) => d.disposition === 'public' && d.feature_flags?.length))
        throw new Error('Choose Feature flag for a restricted registration, or clear the flag names.')
    if (new Set(decisions.map((d) => d.key)).size !== decisions.length) throw new Error('Duplicate candidate')
    return sql.withTransaction(async (tx) => {
        await requireTracked(tx, [slug])
        const before = await progress(tx, slug)
        if (sha !== before.source_sha || sha !== (await boundVersion(tx)))
            throw new Error('Inventory changed. Scan again.')
        const { rows } = await tx.query<CandidateRow>(
            `select identity,details,disposition,rationale,suggestion,suggestion_job_id,f.code,f.public_name,decided_by
            from candidates c left join facts f on f.id=c.fact_id
            where domain_slug=$1 and identity=any($2) for update of c`,
            [slug, decisions.map((d) => d.key)]
        )
        await requireFrozenReview(
            tx,
            slug,
            sha,
            decisions.map((d) => d.key)
        )
        const byId = new Map(rows.map((r) => [r.identity, r]))
        for (const d of decisions) {
            const row = byId.get(d.key)
            if (!row || row.disposition !== 'pending') throw new Error('Unknown or already decided candidate ' + d.key)
            if (
                review &&
                (!row.suggestion_job_id ||
                    !row.suggestion ||
                    decisionDigest(row) !== review.get(d.key) ||
                    !isDeepStrictEqual(row.suggestion, d))
            )
                throw new Error('The suggestion changed. Review the new proposal before approving.')
        }
        const facts: SettleFactsInput['facts'] = []
        for (const d of decisions) {
            const fact = await prepareSurface(tx, slug, d, byId.get(d.key)!)
            if (fact) facts.push(fact)
        }
        const local: Sql = { ...sql, query: tx.query.bind(tx), withTransaction: (fn) => fn(tx) }
        if (facts.length)
            await verifyAndSettleFacts(local, git, { commit_sha: sha, facts }, actor, jobId, {
                slug,
                keys: decisions
                    .filter((d) => d.disposition !== 'excluded' && d.disposition !== 'pending')
                    .map((d) => d.key),
            })
        for (const d of decisions) {
            const { rows: changed } = await tx.query<{ fact_id: string | null }>(
                `update candidates set disposition=$3,
                rationale=$4,decided_by=$5,approved_job_id=case when $7::boolean then suggestion_job_id else null end,suggestion_job_id=null,suggestion=null,fact_id=coalesce((select id from facts where canonical_key=$6),fact_id)
                where domain_slug=$1 and identity=$2 returning fact_id`,
                [slug, d.key, d.disposition, d.rationale, actor, surfaceKey(slug, d.key), Boolean(review)]
            )
            const id = changed[0]?.fact_id
            if (id && d.disposition === 'excluded') await retire(tx, [id], actor)
        }
        return progress(tx, slug)
    })
}

export function discoveryTools(sql: Sql, git: GitReader): FactsTool<any, any>[] {
    return [
        {
            name: 'scan_scope',
            title: 'Inventory registrations',
            description:
                'Give a domain slug and structural roots. A root can be a file or directory. Select symbols, calls and fields if known. Issues and pending decisions block completion.',
            inputSchema: z.strictObject({ domain_slug: domain, scope: ScopeSchema }),
            execute: (i, ctx) => scanScope(sql, git, i.domain_slug, i.scope, ctx.actor),
        },
        {
            name: 'list_candidates',
            title: 'Inspect candidate evidence',
            description:
                'Page through all registrations with source quotes, access hints and prior decisions. Pass next_after as after.',
            inputSchema: z.strictObject({
                domain_slug: domain,
                after: z.string().optional(),
                limit: z.number().int().min(1).max(100).optional(),
                pending: z.boolean().optional(),
            }),
            execute: (i) => listCandidates(sql, i.domain_slug, i.after, i.limit, i.pending),
        },
        {
            name: 'classify_candidates',
            title: 'Record reachability',
            description:
                'Classify pending keys from one version. Prove the route to a user. Account for flags, plan and permissions. Explain exclusions. Use pending with a rationale to record what evidence is still missing.',
            inputSchema: Classifications,
            execute: (i, ctx) => classifyCandidates(sql, git, i, ctx.actor),
        },
    ]
}
