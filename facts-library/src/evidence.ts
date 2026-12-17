import { isDeepStrictEqual } from 'node:util'
import type { z } from 'zod'
import type { Sql, SqlTx } from './db.js'
import {
    EvidenceError,
    inspect,
    request,
    claim,
    list,
    submit,
    type Report,
    type VerificationJob,
} from './evidence-contract.js'
import { confirmed, inspectEvidence, listVerifications, lockSubject, subject, type Subject } from './evidence-store.js'
import type { FactsTool } from './tools.js'

export { EvidenceError, factCodeSchema, type EvidenceLevel, type VerificationJob } from './evidence-contract.js'
export { getEvidence, listVerifications } from './evidence-store.js'

function checkAvailable(s: Subject) {
    if (!['active', 'contested'].includes(s.status) || s.needs_recheck) {
        throw new EvidenceError('Verification requires an active or contested fact with current source evidence')
    }
}

export async function requestVerification(sql: Sql, raw: z.input<typeof request>, actor: string) {
    const { code, target: requested, reason } = request.parse(raw)
    return sql.withTransaction(async (tx) => {
        const s = await lockSubject(tx, 'code', code)
        checkAvailable(s)
        const target = requested ?? (s.snapshot.claim.requires_reproduction ? 'reproduced' : 'independently_reviewed')
        if (s.status === 'contested' && s.snapshot.claim.requires_reproduction && target !== 'reproduced')
            throw new EvidenceError('Resolution requires a reproduction for this fact')
        const existing = s.history.find((j) => j.target === target && ['queued', 'claimed'].includes(j.status))
        if (existing) return existing
        const done = confirmed(s.history, s.revision)
        if (s.status === 'active' && done && (target === done.target || done.target === 'reproduced')) return done
        const { rows } = await tx.query<VerificationJob>(
            `insert into verification_jobs (fact_id, revision, snapshot, target, reason, requested_by)
             values ($1,$2,$3::jsonb,$4,$5,$6)
             returning id, $7::text as code, target, revision, reason, requested_by, requested_at,
                       claimed_by, lease_until, report, submitted_at, 'queued' as status`,
            [s.fact_id, s.revision, JSON.stringify(s.snapshot), target, reason, actor, code]
        )
        return rows[0]!
    })
}

function checkReviewer(s: Subject, actor: string) {
    checkAvailable(s)
    // A no-op save must not grant the original author review rights.
    const excluded = [
        s.snapshot.author,
        ...s.authors,
        ...s.history.filter((j) => j.revision === s.revision).map((j) => j.requested_by),
    ]
    if (s.snapshot.search) excluded.push(s.snapshot.search.checked_by)
    for (const b of s.snapshot.bindings) excluded.push(b.checked_by)
    if (s.status === 'contested' && s.snapshot.dispute) excluded.push(s.snapshot.dispute.actor)
    if (excluded.some((a) => a.trim().toLowerCase() === actor.trim().toLowerCase())) {
        throw new EvidenceError('Independent verification requires a different reviewer from the author and challenger')
    }
}

export async function claimVerification(sql: Sql, raw: z.input<typeof claim>, actor: string) {
    const { id } = claim.parse(raw)
    return sql.withTransaction(async (tx) => {
        const s = await lockSubject(tx, 'id', id)
        checkReviewer(s, actor)
        const job = s.history.find((j) => String(j.id) === String(id))!
        if (job.status === 'superseded') throw new EvidenceError('Evidence changed. Request a fresh verification.')
        const { rows } = await tx.query<{ lease: string; lease_until: string }>(
            `update verification_jobs set claimed_by=$2, lease=gen_random_uuid(),
                    lease_until=clock_timestamp()+interval '2 hours', snapshot=$3::jsonb
              where id=$1 and submitted_at is null and (lease_until is null or lease_until<=clock_timestamp())
              returning lease, lease_until`,
            [id, actor, JSON.stringify(s.snapshot)]
        )
        if (!rows[0]) throw new EvidenceError('Verification already claimed or completed')
        return { ...job, ...rows[0], status: 'claimed', claimed_by: actor, snapshot: s.snapshot }
    })
}

function validateReport(s: Subject, job: VerificationJob, report: Report) {
    if (report.verdict === 'confirmed') {
        if (!s.snapshot.pins.length) throw new EvidenceError('Confirmation requires current source pins')
        if (s.status === 'contested' && s.snapshot.claim.requires_reproduction && job.target !== 'reproduced')
            throw new EvidenceError('Resolution requires a reproduction for this fact')
        if (job.target === 'reproduced' && !(report.setup && report.steps && report.expected && report.observed)) {
            throw new EvidenceError('A reproduction requires setup, steps, expected and observed results')
        }
        if (s.status === 'contested' && !report.resolution_note) {
            throw new EvidenceError('Explain how your evidence resolves the contested claim in resolution_note')
        }
    }
}

async function settleDispute(tx: SqlTx, s: Subject, id: string | number, report: Report, actor: string) {
    const next = report.verdict === 'confirmed' ? 'active' : report.verdict === 'contradicted' ? 'contested' : s.status
    if (next !== s.status) {
        await tx.query('update facts set status=$2, updated_at=now() where id=$1', [s.fact_id, next])
        await tx.query(
            `insert into fact_changes (fact_id,change_kind,before_state,after_state,changed_by)
                 values ($1,'updated',$2::jsonb,$3::jsonb,$4)`,
            [
                s.fact_id,
                JSON.stringify({ status: s.status }),
                JSON.stringify({
                    status: next,
                    verification_id: id,
                    reason: report.resolution_note ?? report.evidence,
                }),
                actor,
            ]
        )
    }
}

export async function submitVerification(sql: Sql, raw: z.input<typeof submit>, actor: string) {
    const { id, lease, ...report } = submit.parse(raw)
    if (report.verifier === 'agent' && !report.model) throw new EvidenceError('An agent must identify its model')
    return sql.withTransaction(async (tx) => {
        const s = await lockSubject(tx, 'id', id)
        const job = s.history.find((j) => String(j.id) === String(id))!
        const { rows } = await tx.query('select id from verification_jobs where id=$1 and lease=$2 and claimed_by=$3', [
            id,
            lease,
            actor,
        ])
        if (!rows.length) throw new EvidenceError('Invalid verification lease or reviewer')
        if (job.report) {
            if (isDeepStrictEqual(job.report, report)) return job
            throw new EvidenceError('This verification has already been submitted')
        }
        if (job.status === 'superseded') throw new EvidenceError('Evidence changed. Request a fresh verification.')
        checkReviewer(s, actor)
        validateReport(s, job, report)
        const updated = await tx.query(
            `update verification_jobs set report=$2::jsonb, submitted_at=clock_timestamp()
              where id=$1 and lease_until>clock_timestamp() and submitted_at is null returning id`,
            [id, JSON.stringify(report)]
        )
        if (!updated.rows.length) throw new EvidenceError('Verification lease expired. Claim this job again.')
        await settleDispute(tx, s, id, report, actor)
        const history = (await subject(tx, job.code)).history
        return history.find((j) => String(j.id) === String(id))!
    })
}

export function evidenceTools(sql: Sql): FactsTool<any, any>[] {
    return [
        {
            name: 'inspect_evidence',
            title: 'Inspect evidence',
            description:
                'Read the fact, exact source pins, docs passages, evidence level, revision and prior reviews. Pass job_id for a historical snapshot. A quote by itself does not establish meaning.',
            inputSchema: inspect,
            execute: (input) => inspectEvidence(sql, input),
        },
        {
            name: 'request_verification',
            title: 'Request independent verification',
            description:
                'Request an independent review or reproducible test of one fact. Explain uncertainty in reason. This creates a local job only.',
            inputSchema: request,
            execute: (input, ctx) => requestVerification(sql, input, ctx.actor),
        },
        {
            name: 'list_verifications',
            title: 'List verification jobs',
            description:
                'Use status queued to find available work, including expired claims. Pass next_after as after until null. Superseded jobs refer to old evidence.',
            inputSchema: list,
            execute: (input) => listVerifications(sql, input),
        },
        {
            name: 'claim_verification',
            title: 'Claim verification job',
            description:
                'Claim a queued job for two hours. Verify the returned snapshot independently. Keep the lease for submission. Authors cannot review their own work.',
            inputSchema: claim,
            execute: (input, ctx) => claimVerification(sql, input, ctx.actor),
        },
        {
            name: 'submit_verification',
            title: 'Submit verification evidence',
            description:
                'Report the method, evidence, constraints, and agent model if applicable. To confirm a reproduction include setup, steps, expected and observed. Resolving a dispute needs resolution_note. Do not include secrets or personal data.',
            inputSchema: submit,
            execute: (input, ctx) => submitVerification(sql, input, ctx.actor),
        },
    ]
}
