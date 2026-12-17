import { z } from 'zod'
import type { SqlTx } from './db.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO } from './git.js'
import { searchFields, sha } from './docs-search.js'

export const code = z.string().regex(/^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$/)
export const passage = z.strictObject({
    path: z.string().max(400).startsWith('contents/docs/'),
    line: z.number().int().positive(),
    end_line: z.number().int().positive().optional(),
    excerpt: z.string().trim().min(1).max(2000),
    verdict: z.enum(['supports', 'contradicts', 'unrelated']),
    rationale: z.string().trim().min(8).max(2000),
})
export const settleInput = z.strictObject({
    ...searchFields,
    code,
    source_sha: sha,
    bindings: z.array(passage).max(100),
    restart: z.boolean().optional(),
    miss_reason: z.string().trim().min(8).max(2000).optional(),
})

export type BindingInput = z.input<typeof settleInput>
export interface DocCheck {
    fact_id: string | number
    source_sha: string
    docs_sha: string
    query: string
    aliases: string[]
    hit_digest: string
    hit_count: number
    judged_count: number
    miss_reason: string | null
    checked_by: string
    checked_at: string | Date
}
export interface DocBinding extends z.output<typeof passage> {
    id: string | number
    fact_id: string | number
    end_line: number
    docs_sha: string
    source_sha: string
    checked_by: string
    checked_at: string | Date
}

export type Judgment = z.output<typeof settleInput>
export type Passage = z.output<typeof passage> & { end_line: number }

export async function getBindings(sql: SqlTx, factCode: string) {
    const { rows } = await sql.query<{ check: DocCheck; bindings: DocBinding[] }>(
        `select to_jsonb(c) as "check", coalesce((
            select jsonb_agg(b order by b.path, b.line, b.end_line) from doc_bindings b where b.fact_id=c.fact_id
         ), '[]') as bindings
         from doc_checks c join facts f on f.id=c.fact_id where f.code=$1`,
        [factCode]
    )
    return rows[0] ?? { check: null, bindings: [] as DocBinding[] }
}

// Compare both the claim and its parent. A source edit or new pins can
// invalidate a judgment even if the repository SHA and claim text are unchanged.
export async function currentFact(tx: SqlTx, input: Judgment, lock = false) {
    const { rows } = await tx.query<{ id: string; revision: string; author: string }>(
        `select f.id,
            coalesce((select coalesce(after_state->>'source_author',changed_by)
                      from fact_changes where fact_id=f.id
                      and (after_state ? 'summary' or after_state ? 'source_author' or change_kind='added')
                      order by id desc limit 1),f.updated_by) author,
            jsonb_build_array(f.updated_at,f.summary,f.public_name,f.exposure,parent.id,parent.updated_at,
                (select jsonb_agg(jsonb_build_array(p,r.bound_sha) order by p.id)
                 from fact_pins p join repositories r on r.slug=p.repo where p.fact_id in (f.id,parent.id)))::text revision
         from facts f join facts parent on parent.id=coalesce(f.parent_surface_id,f.id)
         join repositories src on src.slug=$3 and src.bound_sha=$2
         join repositories docs on docs.slug=$4 and docs.bound_sha=$5
         where f.code=$1 and f.status='active' and not f.needs_recheck and f.last_seen_sha=$2
           and parent.status='active' and not parent.needs_recheck and parent.last_seen_sha=$2
           and not exists (select 1 from fact_pins p join repositories r on p.repo=r.slug
                           where p.fact_id in (f.id,parent.id) and p.commit_sha is distinct from r.bound_sha)
         ${lock ? 'for update of f for share of parent,src,docs' : ''}`,
        [input.code, input.source_sha, DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO, input.docs_sha]
    )
    if (!rows[0]) throw new Error('Fact must be active and current at the bound source and docs commits')
    return rows[0]
}

// A new search cannot inherit old verdicts. Unfinished or disputed work
// requires an explicit restart before a reviewer can narrow the scope.
export async function prepareReview(
    tx: SqlTx,
    factId: string,
    input: Judgment,
    search: { digest: string; total: number },
    verified: Passage[],
    actor: string,
    author: string
) {
    const before = await getBindings(tx, input.code)
    const prior = before.check
    if (
        input.miss_reason &&
        !search.total &&
        [author, prior?.checked_by].some((name) => name?.trim().toLowerCase() === actor.trim().toLowerCase())
    ) {
        throw new Error('Zero hits require independent confirmation from a different reviewer')
    }
    if (!prior || prior.docs_sha !== input.docs_sha || prior.source_sha !== input.source_sha) return before
    const changed =
        prior.hit_digest !== search.digest ||
        prior.query !== input.query ||
        JSON.stringify(prior.aliases) !== JSON.stringify(input.aliases)
    const terms = new Set([input.query, ...input.aliases].map((t) => t.toLowerCase()))
    const narrowing =
        prior.judged_count < prior.hit_count && [prior.query, ...prior.aliases].some((t) => !terms.has(t.toLowerCase()))
    const replacesConflict = before.bindings.some(
        (b) =>
            b.verdict === 'contradicts' &&
            (changed ||
                verified.some(
                    (v) =>
                        v.path === b.path &&
                        v.line === b.line &&
                        v.end_line === b.end_line &&
                        v.verdict !== 'contradicts'
                ))
    )
    if (!input.restart && (narrowing || replacesConflict))
        throw new Error('Review unfinished or conflicting evidence before setting restart=true.')
    if (changed || input.restart) await tx.query('delete from doc_bindings where fact_id=$1', [factId])
    return before
}

export async function savePassages(
    tx: SqlTx,
    factId: string,
    input: Judgment,
    search: { total: number; digest: string },
    verified: Passage[],
    actor: string
) {
    const { total, digest } = search
    await tx.query(
        `insert into doc_checks (fact_id,source_sha,docs_sha,query,aliases,hit_digest,hit_count,judged_count,checked_by)
             values ($1,$2,$3,$4,$5,$6,$7,0,$8)
             on conflict (fact_id) do update set
                source_sha=$2,docs_sha=$3,query=$4,aliases=$5,hit_digest=$6,hit_count=$7,judged_count=0,
                checked_by=$8,checked_at=now()`,
        [factId, input.source_sha, input.docs_sha, input.query, input.aliases, digest, total, actor]
    )
    await tx.query('delete from doc_bindings where fact_id=$1 and (source_sha<>$2 or docs_sha<>$3)', [
        factId,
        input.source_sha,
        input.docs_sha,
    ])
    for (let i = 0; i < verified.length; i += 100) {
        await tx.query(
            `insert into doc_bindings (fact_id,path,line,end_line,excerpt,verdict,rationale,source_sha,docs_sha,checked_by)
         select $1,p.path,p.line,p.end_line,p.excerpt,p.verdict,p.rationale,$2,$3,$4
         from jsonb_to_recordset($5::jsonb) p(path text,line int,end_line int,excerpt text,verdict text,rationale text)
         on conflict (fact_id,path,line,end_line) do update set
            excerpt=excluded.excerpt, verdict=excluded.verdict, rationale=excluded.rationale,
            checked_by=excluded.checked_by, checked_at=now()`,
            [factId, input.source_sha, input.docs_sha, actor, JSON.stringify(verified.slice(i, i + 100))]
        )
    }
}

export async function saveStatus(
    tx: SqlTx,
    factId: string,
    input: Judgment,
    actor: string,
    judged: number,
    status: string,
    primary?: DocBinding
) {
    await tx.query('update doc_checks set judged_count=$2, miss_reason=$3 where fact_id=$1', [
        factId,
        judged,
        input.miss_reason ?? null,
    ])
    await tx.query(
        `update facts set docs_status=$2,docs_checked_sha=$3,docs_path=$4,docs_line=$5,docs_excerpt=$6,
             docs_stale=false,updated_at=now(),updated_by=$7 where id=$1`,
        [factId, status, input.docs_sha, primary?.path ?? null, primary?.line ?? null, primary?.excerpt ?? '', actor]
    )
}
