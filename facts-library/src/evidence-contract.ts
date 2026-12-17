import { z } from 'zod'

export class EvidenceError extends Error {
    constructor(
        message: string,
        readonly status: 404 | 422 = 422
    ) {
        super(message)
    }
}

const code = z.string().regex(/^(SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}$/)
export { code as factCodeSchema, inspect, request, list, claim, submit }
const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]{0,17}$/)])
const target = z.enum(['independently_reviewed', 'reproduced'])
const inspect = z.strictObject({ code, job_id: id.optional() })
const request = z.strictObject({ code, target: target.optional(), reason: z.string().trim().max(1000).default('') })
const list = z.strictObject({
    code: code.optional(),
    status: z.enum(['queued', 'claimed', 'completed', 'superseded']).optional(),
    after: id.optional(),
    limit: z.number().int().min(1).max(100).default(25),
})
const claim = z.strictObject({ id })
const text = z.string().trim().min(1).max(2000)
const submit = z.strictObject({
    id,
    lease: z.uuid(),
    verdict: z.enum(['confirmed', 'contradicted', 'inconclusive']),
    verifier: z.enum(['agent', 'human']),
    model: z.string().trim().min(1).max(120).optional(),
    method: text,
    evidence: z.string().trim().min(1).max(8000),
    constraints: text.optional(),
    setup: text.optional(),
    steps: z.array(text).min(1).max(30).optional(),
    expected: text.optional(),
    observed: text.optional(),
    resolution_note: text.optional(),
})

type Target = z.infer<typeof target>
export type EvidenceLevel = 'unproven' | 'code_supported' | Target
export type Report = Omit<z.infer<typeof submit>, 'id' | 'lease'>

export interface VerificationJob {
    id: number | string
    code: string
    target: Target
    status: 'queued' | 'claimed' | 'completed' | 'superseded'
    requested_at: string
    requested_by: string
    reason: string
    claimed_by: string | null
    lease_until: string | null
    revision: string
    report: Report | null
    submitted_at: string | null
}
