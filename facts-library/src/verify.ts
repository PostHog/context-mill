import { verifiedDraftIds } from './draft-origin.js'
import { verifyWorker } from './lineage.js'
import { requireTracked } from './tracking.js'
import { assertPublicText, checkPatch, draftTarget, publicDocsPath, publicFacts } from './publication.js'
import { z } from 'zod'
import type { Sql, SqlTx } from './db.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import { FACT_CODE_RE, SHA_RE, SLUG_RE, VerificationError } from './settlement-schema.js'

export { verifyAndSettleFacts } from './settlement.js'
export {
    FactPinInputSchema,
    SettleFactItemSchema,
    SettleFactsInputSchema,
    VerificationError,
    type SettleFactsInput,
    type SettleFactsResult,
} from './settlement-schema.js'

export const SettleDocSectionInputSchema = z.strictObject({
    domain_slug: z.string().regex(SLUG_RE),
    section_key: z.string().trim().min(1).max(120),
    section_kind: z.enum(['overview', 'prerequisites', 'procedures', 'facts']),
    position: z.number().int().min(0).max(1000),
    heading: z.string().trim().min(1).max(200),
    body_md: z.string().trim().min(1).max(60_000),
    fact_codes: z.array(z.string().regex(FACT_CODE_RE)).max(200).optional().default([]),
    source_sha: z.string().regex(SHA_RE),
})

export type SettleDocSectionInput = z.input<typeof SettleDocSectionInputSchema>

export const SettleDocChangeInputSchema = z.strictObject({
    domain_slug: z.string().regex(SLUG_RE),
    target_repo: z.literal(DEFAULT_DOCS_REPO).default(DEFAULT_DOCS_REPO),
    target_path: z.string().trim().min(1).max(400),
    target_sha: z.string().regex(SHA_RE, 'target_sha must be 40-hex').optional(),
    fact_codes: z.array(z.string().regex(FACT_CODE_RE)).min(1).max(4),
    patch_diff: z.string().min(1).max(40_000),
    pr_brief_md: z.string().trim().max(16_000).optional().default(''),
})

export type SettleDocChangeInput = z.input<typeof SettleDocChangeInputSchema>

export interface DocSectionRow {
    id: string | number
    label_id: string | number
    section_key: string
    section_kind: 'overview' | 'prerequisites' | 'procedures' | 'facts'
    position: number
    heading: string
    body_md: string
    fact_codes: string[]
    source_sha: string
    updated_at: string | Date
}

export interface DocChangeRow {
    id: string | number
    job_run_id: string | number | null
    domain_slug: string
    target_repo: string
    target_path: string
    target_sha: string | null
    fact_codes: string[]
    patch_diff: string
    pr_brief_md: string
    pr_url: string | null
    status: 'ready' | 'opened' | 'archived'
    created_by: string
    created_at: string | Date
}

const CITATION_COMMENT_RE = /<!--\s*(?:facts|prerequisites|procedures)\s*:\s*([^>]+?)-->/gi

export function extractFactCitations(text: string): string[] {
    const found = new Set<string>()
    for (const match of text.matchAll(CITATION_COMMENT_RE)) {
        const body = match[1] ?? ''
        for (const token of body.split(/[\s,]+/)) {
            const trimmed = token.trim()
            if (trimmed) found.add(trimmed)
        }
    }
    return [...found]
}

async function assertAllActiveFactCodes(sql: Sql, codes: string[], contextLabel: string): Promise<string[]> {
    const unique = [...new Set(codes)]
    if (unique.length === 0) {
        throw new VerificationError(`${contextLabel} must cite at least one active fact code`)
    }
    for (const c of unique) {
        if (!FACT_CODE_RE.test(c)) {
            throw new VerificationError(`Invalid fact code citation "${c}" in ${contextLabel}`)
        }
    }
    const { rows } = await sql.query<{ code: string }>(
        `select code from facts where code = any($1::text[]) and status = 'active'`,
        [unique]
    )
    const found = new Set(rows.map((r) => r.code))
    const missing = unique.filter((c) => !found.has(c))
    if (missing.length > 0) {
        throw new VerificationError(`${contextLabel} cites unknown or non-active fact codes: ${missing.join(', ')}`)
    }
    return unique
}

export async function verifyAndSettleDocSection(sql: Sql, rawInput: SettleDocSectionInput): Promise<DocSectionRow> {
    const input = SettleDocSectionInputSchema.parse(rawInput)
    await requireTracked(sql, [input.domain_slug])
    const commentCodes = extractFactCitations(input.body_md)
    const combinedCodes = [...new Set([...commentCodes, ...input.fact_codes])]

    if (commentCodes.length === 0) {
        throw new VerificationError(
            `Doc section "${input.section_key}" must include a <!-- facts: ... --> or <!-- prerequisites: ... --> citation comment`
        )
    }
    const verifiedCodes = await assertAllActiveFactCodes(sql, combinedCodes, `doc section "${input.section_key}"`)

    const backing = await publicFacts(sql, input.domain_slug, verifiedCodes)
    if (backing.some((f) => f.last_seen_sha !== input.source_sha))
        throw new VerificationError('Reference must use the current source commit')
    await assertPublicText(sql, input.heading + '\n' + input.body_md.replace(CITATION_COMMENT_RE, ''))
    const { rows: labelRows } = await sql.query<{ id: string | number }>(`select id from labels where slug = $1`, [
        input.domain_slug,
    ])
    if (!labelRows[0]) {
        throw new VerificationError(`Domain label "${input.domain_slug}" does not exist`)
    }
    const labelId = Number(labelRows[0].id)

    const { rows } = await sql.query<DocSectionRow>(
        `insert into doc_sections (label_id, section_key, section_kind, position, heading, body_md, fact_codes, source_sha, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now())
         on conflict (label_id, section_key) do update set
             section_kind = excluded.section_kind,
             position = excluded.position,
             heading = excluded.heading,
             body_md = excluded.body_md,
             fact_codes = excluded.fact_codes,
             source_sha = excluded.source_sha,
             updated_at = now()
         returning *`,
        [
            labelId,
            input.section_key,
            input.section_kind,
            input.position,
            input.heading,
            input.body_md,
            verifiedCodes,
            input.source_sha,
        ]
    )
    return rows[0]!
}

async function existingDraft(tx: SqlTx, input: z.output<typeof SettleDocChangeInputSchema>, declaredCodes: string[]) {
    const {
        rows: [prior],
    } = await tx.query<DocChangeRow>(
        `select * from doc_changes where target_repo=$1 and target_path=$2 and target_sha=$3
             and rtrim(replace(patch_diff,chr(13),''),chr(10))=$4 limit 1`,
        [
            input.target_repo,
            input.target_path,
            input.target_sha,
            input.patch_diff.replace(/\r/g, '').replace(/\n+$/, ''),
        ]
    )
    if (!prior) return null
    if (!(await verifiedDraftIds(tx, [prior])).has(String(prior.id)))
        throw new VerificationError('The prior patch has no matching completed worker job.')
    if (
        prior.status !== 'ready' ||
        prior.domain_slug !== input.domain_slug ||
        prior.fact_codes.length !== declaredCodes.length ||
        !prior.fact_codes.every((code) => declaredCodes.includes(code))
    ) {
        throw new VerificationError('An identical patch already exists with a different status or set of claims.')
    }
    await assertPublicText(tx, prior.patch_diff + '\n' + prior.pr_brief_md)
    return prior
}

export async function verifyAndSettleDocChange(
    sql: Sql,
    rawInput: SettleDocChangeInput,
    actor: string,
    jobRunId: number | null = null,
    git?: GitReader
): Promise<DocChangeRow> {
    const input = SettleDocChangeInputSchema.parse(rawInput)
    await requireTracked(sql, [input.domain_slug])
    const safeTargetPath = publicDocsPath(input.target_path)
    const targetRepo = input.target_repo
    const declaredCodes = await assertAllActiveFactCodes(sql, input.fact_codes, `doc_change (${safeTargetPath})`)
    if (!git || !input.target_sha) throw new VerificationError('Missing pinned target SHA or git reader')
    const targetSha = input.target_sha
    await checkPatch(git, targetSha, safeTargetPath, input.patch_diff)
    return sql.withTransaction(async (tx) => {
        // Serialize retries at the docs binding. Two simultaneous requests must
        // never create separate drafts for the same page and identical patch.
        const {
            rows: [bound],
        } = await tx.query<{ bound_sha: string }>('select bound_sha from repositories where slug=$1 for update', [
            targetRepo,
        ])
        if (bound?.bound_sha !== targetSha)
            throw new VerificationError('Target SHA no longer matches the bound docs commit')
        await tx.query('select id from facts where code=any($1::text[]) order by id for share', [declaredCodes])
        await draftTarget(tx, input.domain_slug, declaredCodes, safeTargetPath)
        await assertPublicText(tx, input.patch_diff + '\n' + input.pr_brief_md)
        if (jobRunId === null) throw new VerificationError('A running draft worker must generate the patch.')
        const job = await verifyWorker(tx, actor, jobRunId, 'draft_docs_fix')
        if (
            job.domain_slug !== input.domain_slug ||
            job.payload.target_path !== safeTargetPath ||
            job.payload.target_sha !== targetSha ||
            JSON.stringify(job.payload.fact_codes) !== JSON.stringify(declaredCodes)
        )
            throw new VerificationError('Draft does not match the scheduled target and evidence.')
        const prior = await existingDraft(tx, input, declaredCodes)
        if (prior) return prior
        const { rows } = await tx.query<DocChangeRow>(
            `insert into doc_changes (job_run_id, domain_slug, target_repo, target_path, target_sha, fact_codes,
                                       patch_diff, pr_brief_md, status, created_by)
             values ($1,$2,$3,$4,$5,$6,$7,$8,'ready',$9)
             returning *`,
            [
                jobRunId,
                input.domain_slug,
                targetRepo,
                safeTargetPath,
                targetSha,
                declaredCodes,
                input.patch_diff,
                input.pr_brief_md,
                actor,
            ]
        )
        return rows[0]!
    })
}
