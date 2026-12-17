import { z } from 'zod'

export const MAX_ACTIVE_ALWAYS_DECISIONS = 5

export const FACT_KINDS = [
    'api',
    'ui',
    'settings',
    'mcp',
    'hogql',
    'ingest',
    'toolbar',
    'cdp',
    'cli',
    'rbac',
    'doc',
] as const

export const EXPOSURE_LEVELS = ['public', 'flag_gated', 'staff_only', 'internal'] as const
export const RELEASE_STAGES = ['alpha', 'beta', 'ga', 'deprecated'] as const
export const LABEL_TIERS = ['platform', 'product', 'misc', 'category'] as const
export const DECISION_KINDS = ['entrypoint', 'grouping', 'rule'] as const
export const DECISION_STATUSES = ['proposed', 'active', 'rejected', 'superseded'] as const

export type DecisionKind = (typeof DECISION_KINDS)[number]
export type DecisionStatus = (typeof DECISION_STATUSES)[number]

const GlobPatternSchema = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => (s.match(/\*/g)?.length ?? 0) <= 8, 'Pattern may contain at most 8 wildcard (*) characters')

const LabelSlugSchema = z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Label slug must match ^[a-z0-9][a-z0-9-]*$')

export const DecisionTriggersSchema = z.strictObject({
    match: z.enum(['any', 'all']).optional().default('any'),
    always: z.boolean().optional().default(false),
    id_patterns: z.array(GlobPatternSchema).max(32).optional(),
    kinds: z.array(z.enum(FACT_KINDS)).max(16).optional(),
    labels: z.array(LabelSlugSchema).max(32).optional(),
    paths: z.array(GlobPatternSchema).max(64).optional(),
    key_patterns: z.array(GlobPatternSchema).max(32).optional(),
})

export const DecisionApplySchema = z.strictObject({
    add_labels: z.array(LabelSlugSchema).max(16).optional(),
    label_tier: z.enum(LABEL_TIERS).optional(),
    set_exposure: z.enum(EXPOSURE_LEVELS).optional(),
    set_release_stage: z.enum(RELEASE_STAGES).optional(),
})

export const UpsertDecisionSchema = z.strictObject({
    id: z.string().regex(/^D-[0-9]{3,}$/, 'Decision ID must match D-001 format (^D-[0-9]{3,}$)'),
    title: z.string().trim().min(3).max(160),
    kind: z.enum(DECISION_KINDS),
    status: z.enum(DECISION_STATUSES).optional().default('proposed'),
    priority: z.number().int().min(0).max(1000).optional().default(50),
    scope_summary: z.string().trim().min(3).max(280),
    triggers: DecisionTriggersSchema.optional().default({ match: 'any', always: false }),
    apply: DecisionApplySchema.optional().default({}),
    body_md: z.string().max(16_000).optional().default(''),
})

export const DecisionTargetSchema = z.strictObject({
    code: z.string().trim().optional(),
    kind: z.enum(FACT_KINDS).optional(),
    canonical_key: z.string().trim().optional(),
    labels: z.array(z.string().trim()).optional().default([]),
    paths: z.array(z.string().trim()).optional().default([]),
})

export type DecisionTriggers = z.infer<typeof DecisionTriggersSchema>
export type DecisionApply = z.infer<typeof DecisionApplySchema>
export type UpsertDecisionInput = z.input<typeof UpsertDecisionSchema>
export type DecisionTarget = z.infer<typeof DecisionTargetSchema>

export interface DecisionRow {
    id: string
    title: string
    kind: DecisionKind
    status: DecisionStatus
    priority: number
    scope_summary: string
    triggers: DecisionTriggers
    apply: DecisionApply
    body_md: string
    updated_by: string
    updated_at: string | Date
}

export interface DecisionConflict {
    field: 'set_exposure' | 'set_release_stage'
    priority: number
    decisions: [string, string]
    values: [string, string]
}

export interface AppliedLabel {
    slug: string
    tier: (typeof LABEL_TIERS)[number]
    decision_id: string
}

export interface DecisionResolution {
    tier: 'matched' | 'cold_start_index'
    matched: Array<{
        id: string
        title: string
        kind: DecisionKind
        priority: number
        scope_summary: string
        apply: DecisionApply
        body_md: string
    }>
    applied: {
        labels: AppliedLabel[]
        exposure?: (typeof EXPOSURE_LEVELS)[number]
        release_stage?: (typeof RELEASE_STAGES)[number]
    }
    conflicts: DecisionConflict[]
    catalog: Array<{
        id: string
        kind: DecisionKind
        title: string
        scope_summary: string
    }>
}

export class DecisionValidationError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'DecisionValidationError'
    }
}
