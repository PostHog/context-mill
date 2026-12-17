import { z } from 'zod'
import { EXPOSURE_LEVELS, FACT_KINDS, RELEASE_STAGES, type AppliedLabel } from './decisions.js'
import { DEFAULT_MAIN_REPO } from './git.js'

export const FACT_CODE_RE = /^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$/
export const SHA_RE = /^[0-9a-f]{40}$/
export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/
export const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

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
    evidence_note: z.string().trim().max(2000).optional(),
    requires_reproduction: z.boolean().optional(),
    pins: z.array(FactPinInputSchema).max(12),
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

export type Batch = z.output<typeof SettleFactsInputSchema>
export type Fact = z.output<typeof SettleFactItemSchema>
export type Pin = Required<z.output<typeof FactPinInputSchema>>
export type CheckedFact = Omit<Fact, 'pins'> & { pins: Pin[] }
export type ResolvedFact = CheckedFact & { appliedLabels: AppliedLabel[] }
