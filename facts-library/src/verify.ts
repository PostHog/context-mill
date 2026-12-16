import { z } from 'zod'
import type { Sql } from './db.js'
import {
    EXPOSURE_LEVELS,
    FACT_KINDS,
    RELEASE_STAGES,
    evaluateDecisions,
    listDecisions,
} from './decisions.js'
import {
    DEFAULT_DOCS_REPO,
    DEFAULT_MAIN_REPO,
    type GitReader,
    assertSafeRepoPath,
    assertSafeRepoSlug,
    assertValidSha,
} from './git.js'

const FACT_CODE_RE = /^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$/
const SHA_RE = /^[0-9a-f]{40}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export class VerificationError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'VerificationError'
    }
}

export const FactPinInputSchema = z.strictObject({
    repo: z.string().regex(REPO_SLUG_RE, 'Repo must match owner/name').optional(),
    path: z.string().trim().min(1).max(400),
    symbol: z.string().trim().max(200).optional().default(''),
    quote: z.string().trim().min(1).max(4000),
    start_line: z.number().int().min(1),
    end_line: z.number().int().min(1),
    commit_sha: z.string().regex(SHA_RE, 'Pin commit_sha must be 40-hex').optional(),
})

export const SettleFactItemSchema = z.strictObject({
    code: z.string().regex(FACT_CODE_RE, 'Code must match SRF/FCT/PRQ/PRC-DOMAIN-0001 format'),
    canonical_key: z.string().trim().min(3).max(240),
    fact_type: z.enum(['surface', 'prerequisite', 'procedure', 'behavior']),
    parent_surface_code: z.string().regex(FACT_CODE_RE).optional(),
    kind: z.enum(FACT_KINDS),
    internal_name: z.string().trim().min(1).max(240),
    public_name: z.string().trim().min(1).max(240),
    summary: z.string().trim().max(2000).optional().default(''),
    exposure: z.enum(EXPOSURE_LEVELS).optional().default('public'),
    release_stage: z.enum(RELEASE_STAGES).optional().default('ga'),
    is_cloud_only: z.boolean().optional().default(false),
    is_plan_gated: z.boolean().optional().default(false),
    feature_flags: z.array(z.string().trim().min(1).max(120)).max(16).optional().default([]),
    status: z.enum(['proposed', 'active', 'contested', 'removed']).optional().default('active'),
    docs_status: z.enum(['unknown', 'covered', 'miss']).optional().default('unknown'),
    docs_path: z.string().trim().min(1).max(400).optional(),
    docs_line: z.number().int().min(1).optional(),
    docs_excerpt: z.string().trim().max(2000).optional().default(''),
    docs_checked_sha: z.string().regex(SHA_RE, 'docs_checked_sha must be 40-hex').optional(),
    labels: z.array(z.string().regex(SLUG_RE)).max(16).optional().default([]),
    pins: z.array(FactPinInputSchema).min(1).max(12),
})

export const SettleFactsInputSchema = z.strictObject({
    repo: z.string().regex(REPO_SLUG_RE).optional().default(DEFAULT_MAIN_REPO),
    commit_sha: z.string().regex(SHA_RE, 'commit_sha must be 40-hex'),
    docs_commit_sha: z.string().regex(SHA_RE, 'docs_commit_sha must be 40-hex').optional(),
    facts: z.array(SettleFactItemSchema).min(1).max(100),
})

export type SettleFactsInput = z.input<typeof SettleFactsInputSchema>

export interface SettleFactsResult {
    settled_count: number
    added: number
    updated: number
    removed: number
    codes: string[]
    applied_decisions: string[]
}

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
    target_repo: z.string().regex(REPO_SLUG_RE).optional().default(DEFAULT_DOCS_REPO),
    target_path: z.string().trim().min(1).max(400),
    target_sha: z.string().regex(SHA_RE, 'target_sha must be 40-hex').optional(),
    fact_codes: z.array(z.string().regex(FACT_CODE_RE)).min(1).max(4),
    patch_diff: z.string().trim().min(1).max(40_000),
    pr_brief_md: z.string().trim().max(16_000).optional().default(''),
    pr_url: z.string().url().optional(),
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

function normalizeNewlines(s: string): string {
    return s.replace(/\r\n/g, '\n')
}

interface ExistingFactRow {
    id: string | number
    code: string
    canonical_key: string
    fact_type: string
    kind: string
    internal_name: string
    public_name: string
    summary: string
    exposure: string
    release_stage: string
    is_cloud_only: boolean
    is_plan_gated: boolean
    feature_flags: string[]
    status: string
    last_seen_sha: string
}

export async function verifyAndSettleFacts(
    sql: Sql,
    git: GitReader,
    rawInput: SettleFactsInput,
    actor: string,
    jobRunId: number | null = null
): Promise<SettleFactsResult> {
    const input = SettleFactsInputSchema.parse(rawInput)
    const defaultRepo = assertSafeRepoSlug(input.repo)
    const defaultSha = assertValidSha(input.commit_sha)

    // 1. Verify every pin quote verbatim against git BEFORE touching Postgres.
    const verifiedPinsByCode = new Map<
        string,
        Array<{
            repo: string
            path: string
            symbol: string
            quote: string
            start_line: number
            end_line: number
            commit_sha: string
        }>
    >()

    for (const fact of input.facts) {
        const verifiedPins = []
        if (fact.docs_path) assertSafeRepoPath(fact.docs_path)
        for (const pin of fact.pins) {
            if (pin.end_line < pin.start_line) {
                throw new VerificationError(
                    `Pin for ${fact.code} has end_line (${pin.end_line}) < start_line (${pin.start_line})`
                )
            }
            const pinRepo = assertSafeRepoSlug(pin.repo ?? defaultRepo)
            const pinPath = assertSafeRepoPath(pin.path)
            const pinSha = assertValidSha(pin.commit_sha ?? defaultSha)

            let sliceText: string
            try {
                const slice = await git.readLinesAtSha(pinSha, pinPath, pin.start_line, pin.end_line, pinRepo)
                sliceText = normalizeNewlines(slice.text)
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                throw new VerificationError(
                    `Pin verification failed for ${fact.code} (${pinRepo}:${pinPath}:${pin.start_line}-${pin.end_line}): ${msg}`
                )
            }

            const expectedQuote = normalizeNewlines(pin.quote).trim()
            if (!sliceText.includes(expectedQuote)) {
                throw new VerificationError(
                    `Verbatim quote mismatch for ${fact.code} at ${pinPath}:${pin.start_line}-${pin.end_line} @ ${pinSha.slice(0, 7)}: expected quote not found in source lines`
                )
            }

            verifiedPins.push({
                repo: pinRepo,
                path: pinPath,
                symbol: pin.symbol,
                quote: expectedQuote,
                start_line: pin.start_line,
                end_line: pin.end_line,
                commit_sha: pinSha,
            })
        }
        verifiedPinsByCode.set(fact.code, verifiedPins)
    }

    // 2. Evaluate active Triggered Decisions and enforce accuracy invariants.
    const activeDecisions = await listDecisions(sql, { status: 'active' })
    const appliedDecisionIds = new Set<string>()

    const prepared = input.facts.map((fact) => {
        const pins = verifiedPinsByCode.get(fact.code)!
        const resolution = evaluateDecisions(
            {
                code: fact.code,
                kind: fact.kind,
                canonical_key: fact.canonical_key,
                labels: fact.labels,
                paths: pins.map((p) => p.path),
            },
            activeDecisions
        )

        if (resolution.conflicts.length > 0) {
            const first = resolution.conflicts[0]!
            throw new VerificationError(
                `Equal-priority decision conflict for ${fact.code} on ${first.field} at priority ${first.priority}: ${first.decisions.join(' vs ')} (${first.values.join(' vs ')})`
            )
        }

        const effectiveExposure = resolution.applied.exposure ?? fact.exposure
        const effectiveStage = resolution.applied.release_stage ?? fact.release_stage

        if (effectiveExposure === 'flag_gated' && fact.feature_flags.length === 0) {
            throw new VerificationError(
                `Fact ${fact.code} resolved to exposure=flag_gated without non-empty feature_flags`
            )
        }
        if (fact.fact_type !== 'surface' && !fact.parent_surface_code) {
            throw new VerificationError(
                `Non-surface fact ${fact.code} (${fact.fact_type}) requires parent_surface_code`
            )
        }
        if (fact.fact_type === 'surface' && fact.parent_surface_code) {
            throw new VerificationError(`Surface fact ${fact.code} must not set parent_surface_code`)
        }

        for (const m of resolution.matched) {
            appliedDecisionIds.add(m.id)
        }

        return {
            fact,
            safeDocsPath: fact.docs_path ? assertSafeRepoPath(fact.docs_path) : null,
            pins,
            exposure: effectiveExposure,
            release_stage: effectiveStage,
            appliedLabels: resolution.applied.labels,
        }
    })

    // Sort surfaces first so child facts in the same batch resolve parent_surface_code cleanly.
    prepared.sort((a, b) => {
        const aRank = a.fact.fact_type === 'surface' ? 0 : 1
        const bRank = b.fact.fact_type === 'surface' ? 0 : 1
        return aRank - bRank
    })

    // 3. Transactional settlement across repositories, labels, facts, fact_pins, fact_labels, fact_changes.
    return sql.withTransaction(async (tx) => {
        const repoSet = new Set<string>([defaultRepo])
        for (const item of prepared) {
            for (const pin of item.pins) repoSet.add(pin.repo)
        }
        for (const slug of repoSet) {
            await tx.query(
                `insert into repositories (slug, last_processed_sha, updated_at)
                 values ($1, $2, now())
                 on conflict (slug) do update set
                     last_processed_sha = coalesce(excluded.last_processed_sha, repositories.last_processed_sha),
                     updated_at = now()`,
                [slug, slug === defaultRepo ? defaultSha : null]
            )
        }

        // Cache label IDs for all applied + explicit labels.
        const labelIdBySlug = new Map<string, number>()
        const ensureLabel = async (slug: string, tier: string, explicitTier: boolean): Promise<number> => {
            const cached = labelIdBySlug.get(slug)
            if (cached) return cached
            const { rows } = await tx.query<{ id: string | number }>(
                explicitTier
                    ? `insert into labels (slug, tier, updated_by)
                       values ($1, $2, $3)
                       on conflict (slug) do update set tier = excluded.tier, updated_by = excluded.updated_by, updated_at = now()
                       returning id`
                    : `insert into labels (slug, tier, updated_by)
                       values ($1, $2, $3)
                       on conflict (slug) do update set updated_at = labels.updated_at
                       returning id`,
                [slug, tier, actor]
            )
            const id = Number(rows[0]!.id)
            labelIdBySlug.set(slug, id)
            return id
        }

        // Resolve current bound docs SHA once so checked facts auto-stamp docs_checked_sha when omitted.
        let fallbackDocsSha: string | null = input.docs_commit_sha ?? null
        if (!fallbackDocsSha) {
            const { rows: docsRepoRows } = await tx.query<{ bound_sha: string | null; bound_ref: string | null }>(
                `select bound_sha, bound_ref from repositories where slug = $1`,
                [DEFAULT_DOCS_REPO]
            )
            fallbackDocsSha = docsRepoRows[0]?.bound_sha ?? null
            if (!fallbackDocsSha && git.hasRepo(DEFAULT_DOCS_REPO)) {
                try {
                    const ref = docsRepoRows[0]?.bound_ref?.trim() || 'HEAD'
                    fallbackDocsSha = await git.resolveHeadSha(DEFAULT_DOCS_REPO, ref)
                } catch {
                    fallbackDocsSha = null
                }
            }
        }

        const settledIdByCode = new Map<string, number>()
        let added = 0
        let updated = 0
        let removed = 0
        const codes: string[] = []

        for (const item of prepared) {
            const { fact, safeDocsPath, pins, exposure, release_stage, appliedLabels } = item

            let parentSurfaceId: number | null = null
            if (fact.parent_surface_code) {
                const batchParent = settledIdByCode.get(fact.parent_surface_code)
                if (batchParent) {
                    parentSurfaceId = batchParent
                } else {
                    const { rows: parentRows } = await tx.query<{ id: string | number }>(
                        `select id from facts where code = $1 and fact_type = 'surface'`,
                        [fact.parent_surface_code]
                    )
                    if (!parentRows[0]) {
                        throw new VerificationError(
                            `Parent surface ${fact.parent_surface_code} not found for ${fact.code}`
                        )
                    }
                    parentSurfaceId = Number(parentRows[0].id)
                }
            }

            const { rows: byKeyRows } = await tx.query<ExistingFactRow>(
                `select id, code, canonical_key, fact_type, kind, internal_name, public_name, summary,
                        exposure, release_stage, is_cloud_only, is_plan_gated, feature_flags, status, last_seen_sha
                 from facts
                 where canonical_key = $1
                 limit 1`,
                [fact.canonical_key]
            )
            const existing = byKeyRows[0]

            // Never allow a new or different canonical_key to overwrite an existing fact's code.
            const { rows: byCodeRows } = await tx.query<{ id: string | number; code: string; canonical_key: string }>(
                `select id, code, canonical_key from facts where code = $1 limit 1`,
                [fact.code]
            )
            const codeOwner = byCodeRows[0]
            if (codeOwner && (!existing || Number(codeOwner.id) !== Number(existing.id))) {
                const prefixMatch = fact.code.match(/^((?:SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-)[0-9]+$/)
                let hint = ''
                if (prefixMatch) {
                    const prefix = prefixMatch[1]!
                    const { rows: samePrefix } = await tx.query<{ code: string }>(
                        `select code from facts where code like $1`,
                        [`${prefix}%`]
                    )
                    let maxNum = 0
                    for (const row of samePrefix) {
                        const n = Number(row.code.slice(prefix.length))
                        if (Number.isFinite(n) && n > maxNum) maxNum = n
                    }
                    const nextCode = `${prefix}${String(maxNum + 1).padStart(4, '0')}`
                    hint = ` Use ${nextCode} or higher.`
                }
                throw new VerificationError(
                    `Code collision: ${fact.code} already belongs to canonical_key "${codeOwner.canonical_key}" (attempted "${fact.canonical_key}").${hint}`
                )
            }

            const removedAtClause = fact.status === 'removed' ? new Date().toISOString() : null
            const docsCheckedSha =
                fact.docs_status === 'unknown'
                    ? null
                    : fact.docs_checked_sha ?? fallbackDocsSha

            let factId: number
            if (!existing) {
                const { rows: inserted } = await tx.query<{ id: string | number }>(
                    `insert into facts (
                         code, canonical_key, fact_type, parent_surface_id, kind,
                         internal_name, public_name, summary, exposure, release_stage,
                         is_cloud_only, is_plan_gated, feature_flags, status,
                         docs_status, docs_path, docs_line, docs_excerpt, docs_checked_sha,
                         first_seen_sha, last_seen_sha, removed_at, updated_by, updated_at
                     )
                     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $20, $21, $22, now())
                     returning id`,
                    [
                        fact.code,
                        fact.canonical_key,
                        fact.fact_type,
                        parentSurfaceId,
                        fact.kind,
                        fact.internal_name,
                        fact.public_name,
                        fact.summary,
                        exposure,
                        release_stage,
                        fact.is_cloud_only,
                        fact.is_plan_gated,
                        fact.feature_flags,
                        fact.status,
                        fact.docs_status,
                        safeDocsPath,
                        fact.docs_line ?? null,
                        fact.docs_excerpt,
                        docsCheckedSha,
                        defaultSha,
                        removedAtClause,
                        actor,
                    ]
                )
                factId = Number(inserted[0]!.id)
                added += 1
                await tx.query(
                    `insert into fact_changes (job_run_id, fact_id, change_kind, before_state, after_state, changed_by)
                     values ($1, $2, 'added', null, $3::jsonb, $4)`,
                    [
                        jobRunId,
                        factId,
                        JSON.stringify({
                            code: fact.code,
                            public_name: fact.public_name,
                            summary: fact.summary,
                            exposure,
                            release_stage,
                            status: fact.status,
                            sha: defaultSha,
                        }),
                        actor,
                    ]
                )
            } else {
                factId = Number(existing.id)
                await tx.query(
                    `update facts
                     set code = $2,
                         canonical_key = $3,
                         fact_type = $4,
                         parent_surface_id = $5,
                         kind = $6,
                         internal_name = $7,
                         public_name = $8,
                         summary = $9,
                         exposure = $10,
                         release_stage = $11,
                         is_cloud_only = $12,
                         is_plan_gated = $13,
                         feature_flags = $14,
                         status = $15,
                         docs_status = $16,
                         docs_path = $17,
                         docs_line = $18,
                         docs_excerpt = $19,
                         docs_checked_sha = $20,
                         last_seen_sha = $21,
                         removed_at = $22,
                         updated_by = $23,
                         updated_at = now()
                     where id = $1`,
                    [
                        factId,
                        fact.code,
                        fact.canonical_key,
                        fact.fact_type,
                        parentSurfaceId,
                        fact.kind,
                        fact.internal_name,
                        fact.public_name,
                        fact.summary,
                        exposure,
                        release_stage,
                        fact.is_cloud_only,
                        fact.is_plan_gated,
                        fact.feature_flags,
                        fact.status,
                        fact.docs_status,
                        safeDocsPath,
                        fact.docs_line ?? null,
                        fact.docs_excerpt,
                        docsCheckedSha,
                        defaultSha,
                        removedAtClause,
                        actor,
                    ]
                )
                const changeKind = fact.status === 'removed' ? 'removed' : 'updated'
                if (changeKind === 'removed') removed += 1
                else updated += 1
                await tx.query(
                    `insert into fact_changes (job_run_id, fact_id, change_kind, before_state, after_state, changed_by)
                     values ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
                    [
                        jobRunId,
                        factId,
                        changeKind,
                        JSON.stringify({
                            code: existing.code,
                            public_name: existing.public_name,
                            summary: existing.summary,
                            exposure: existing.exposure,
                            release_stage: existing.release_stage,
                            status: existing.status,
                            sha: existing.last_seen_sha,
                        }),
                        JSON.stringify({
                            code: fact.code,
                            public_name: fact.public_name,
                            summary: fact.summary,
                            exposure,
                            release_stage,
                            status: fact.status,
                            sha: defaultSha,
                        }),
                        actor,
                    ]
                )
            }

            settledIdByCode.set(fact.code, factId)
            codes.push(fact.code)

            // Sync verified pins for this fact cleanly within the transaction.
            await tx.query(`delete from fact_pins where fact_id = $1`, [factId])
            for (const pin of pins) {
                await tx.query(
                    `insert into fact_pins (fact_id, repo, path, symbol, quote, start_line, end_line, commit_sha)
                     values ($1, $2, $3, $4, $5, $6, $7, $8)
                     on conflict (fact_id, repo, path, start_line, end_line) do update set
                         symbol = excluded.symbol,
                         quote = excluded.quote,
                         commit_sha = excluded.commit_sha`,
                    [factId, pin.repo, pin.path, pin.symbol, pin.quote, pin.start_line, pin.end_line, pin.commit_sha]
                )
            }

            // Assign labels from active Triggered Decisions first (deterministic), then explicit labels.
            const assignedSlugs = new Set<string>()
            for (const lbl of appliedLabels) {
                const labelId = await ensureLabel(lbl.slug, lbl.tier, true)
                assignedSlugs.add(lbl.slug)
                await tx.query(
                    `insert into fact_labels (fact_id, label_id, assigned_by, decision_id, job_run_id)
                     values ($1, $2, 'deterministic', $3, $4)
                     on conflict (fact_id, label_id) do update set
                         assigned_by = excluded.assigned_by,
                         decision_id = excluded.decision_id,
                         job_run_id = excluded.job_run_id,
                         assigned_at = now()`,
                    [factId, labelId, lbl.decision_id, jobRunId]
                )
            }
            for (const slug of fact.labels) {
                if (assignedSlugs.has(slug)) continue
                const labelId = await ensureLabel(slug, 'misc', false)
                await tx.query(
                    `insert into fact_labels (fact_id, label_id, assigned_by, decision_id, job_run_id)
                     values ($1, $2, $3, null, $4)
                     on conflict (fact_id, label_id) do nothing`,
                    [factId, labelId, jobRunId ? 'agent' : 'human', jobRunId]
                )
            }
        }

        return {
            settled_count: codes.length,
            added,
            updated,
            removed,
            codes,
            applied_decisions: [...appliedDecisionIds].sort(),
        }
    })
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
        throw new VerificationError(
            `${contextLabel} cites unknown or non-active fact codes: ${missing.join(', ')}`
        )
    }
    return unique
}

export async function verifyAndSettleDocSection(
    sql: Sql,
    rawInput: SettleDocSectionInput
): Promise<DocSectionRow> {
    const input = SettleDocSectionInputSchema.parse(rawInput)
    const commentCodes = extractFactCitations(input.body_md)
    const combinedCodes = [...new Set([...commentCodes, ...input.fact_codes])]

    if (commentCodes.length === 0) {
        throw new VerificationError(
            `Doc section "${input.section_key}" must include a <!-- facts: ... --> or <!-- prerequisites: ... --> citation comment`
        )
    }
    const verifiedCodes = await assertAllActiveFactCodes(sql, combinedCodes, `doc section "${input.section_key}"`)

    const { rows: labelRows } = await sql.query<{ id: string | number }>(
        `select id from labels where slug = $1`,
        [input.domain_slug]
    )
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

export async function verifyAndSettleDocChange(
    sql: Sql,
    rawInput: SettleDocChangeInput,
    actor: string,
    jobRunId: number | null = null
): Promise<DocChangeRow> {
    const input = SettleDocChangeInputSchema.parse(rawInput)
    const safeTargetPath = assertSafeRepoPath(input.target_path)
    const targetRepo = assertSafeRepoSlug(input.target_repo)

    const declaredCodes = await assertAllActiveFactCodes(sql, input.fact_codes, `doc_change (${safeTargetPath})`)

    // Every citation comment inside patch_diff must also resolve to real active facts.
    const diffCitations = extractFactCitations(input.patch_diff)
    if (diffCitations.length > 0) {
        await assertAllActiveFactCodes(sql, diffCitations, `patch_diff (${safeTargetPath})`)
    }

    // Require every declared fact code to be cited explicitly in patch_diff.
    const uncited = declaredCodes.filter((code) => !input.patch_diff.includes(code))
    if (uncited.length > 0) {
        throw new VerificationError(
            `patch_diff for ${safeTargetPath} does not cite driving fact code(s): ${uncited.join(', ')}`
        )
    }

    let targetSha: string | null = input.target_sha ?? null
    if (!targetSha) {
        const { rows: targetRepoRows } = await sql.query<{ bound_sha: string | null }>(
            `select bound_sha from repositories where slug = $1`,
            [targetRepo]
        )
        targetSha = targetRepoRows[0]?.bound_sha ?? null
    }

    const { rows } = await sql.query<DocChangeRow>(
        `insert into doc_changes (job_run_id, domain_slug, target_repo, target_path, target_sha, fact_codes, patch_diff, pr_brief_md, pr_url, status, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ready', $10)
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
            input.pr_url ?? null,
            actor,
        ]
    )
    return rows[0]!
}
