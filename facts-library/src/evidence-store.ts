import type { z } from 'zod'
import type { SqlTx } from './db.js'
import { EvidenceError, inspect, list, type VerificationJob, type EvidenceLevel } from './evidence-contract.js'
import type { DocBinding, DocCheck } from './binding-store.js'
import type { Pin } from './settlement-schema.js'

interface Snapshot {
    claim: {
        code: string
        summary: string
        public_name: string
        exposure: string
        flags: string[]
        plan_gated: boolean
        cloud_only: boolean
        stage: string
        docs_status: string
        requires_reproduction: boolean
        evidence_note: string
    }
    pins: Pin[]
    bindings: (Omit<DocBinding, 'id' | 'fact_id' | 'checked_at'> & { checked_at: string })[]
    source_sha: string
    docs_sha: string | null
    search: (Omit<DocCheck, 'fact_id' | 'checked_at'> & { checked_at: string }) | null
    author: string
    dispute: { actor: string; reason: string } | null
}

export interface Subject {
    fact_id: string | number
    status: string
    needs_recheck: boolean
    revision: string
    snapshot: Snapshot
    authors: string[]
    history: VerificationJob[]
}

// Keep exact versions and line numbers in the receipt. A mechanical line move or an
// unrelated commit must not invalidate a review of unchanged quotes and judgments.
const subjects = `
with subjects as (
    select f.id fact_id, f.code, f.status, (f.needs_recheck or f.docs_stale
             or (f.parent_surface_id is not null and (
                 parent.fact_type is distinct from 'surface' or parent.status is distinct from 'active'
                 or parent.needs_recheck or parent.docs_stale
                 or not exists (select 1 from fact_pins where fact_id=parent.id)))
             or exists(select 1 from fact_pins fp join repositories r on r.slug=fp.repo
                where fp.fact_id in (f.id,parent.id) and r.bound_sha is distinct from fp.commit_sha)
             or exists(select 1 from repositories r where r.slug='PostHog/posthog.com'
                and (r.bound_sha<>f.docs_checked_sha or r.bound_sha<>parent.docs_checked_sha))
             or exists(select 1 from repositories r where r.slug='PostHog/posthog'
                and (r.bound_sha<>f.last_seen_sha or r.bound_sha<>parent.last_seen_sha))
           ) needs_recheck,
           jsonb_build_object(
               'code', f.code, 'key', f.canonical_key, 'type', f.fact_type,
               'kind', f.kind, 'parent', f.parent_surface_id, 'public_name', f.public_name,
               'internal_name', f.internal_name, 'summary', f.summary, 'evidence_note', f.evidence_note,
               'exposure', f.exposure, 'stage', f.release_stage, 'flags', f.feature_flags,
               'plan_gated', f.is_plan_gated, 'cloud_only', f.is_cloud_only,
               'requires_reproduction', f.requires_reproduction, 'docs_status', f.docs_status, 'docs_path', f.docs_path, 'docs_excerpt', f.docs_excerpt
           ) as claim,
           f.last_seen_sha source_sha, f.docs_checked_sha docs_sha,
           coalesce((select coalesce(after_state->>'source_author',changed_by)
                     from fact_changes where fact_id=f.id and (change_kind='added'
                        or after_state ? 'summary' or after_state ? 'source_author')
                     order by id desc limit 1), f.updated_by) author,
           array(select distinct writer from fact_changes fc
                 cross join lateral unnest(array[fc.changed_by,fc.after_state->>'source_author']) writer
                 where fc.fact_id in (f.id,parent.id) and writer is not null
                   and (fc.change_kind='added' or fc.after_state ?| array['summary','source_author','check']
                        or fc.after_state->>'status'='contested')) authors,
           (select jsonb_build_object('id', id, 'actor', changed_by, 'reason', after_state->>'reason')
              from fact_changes where fact_id=f.id and after_state->>'status'='contested' and nullif(btrim(after_state->>'reason'),'') is not null
             order by id desc limit 1) dispute,
           coalesce(p.spans, '[]') pins, p.proof source_proof,
           coalesce(d.spans, '[]') bindings, d.proof docs_proof,
           (select to_jsonb(c) - 'fact_id' from doc_checks c where c.fact_id=f.id) search
      from facts f left join facts parent on parent.id=f.parent_surface_id
      cross join lateral (
          select jsonb_agg(to_jsonb(p) - 'id' - 'fact_id' order by repo, path, start_line, end_line) spans,
                 jsonb_agg(jsonb_build_array(repo,path,symbol,quote) order by repo,path,symbol,quote) proof
            from fact_pins p where fact_id=f.id
      ) p
      cross join lateral (
          select jsonb_agg(to_jsonb(b) - 'id' - 'fact_id' order by path, line, end_line) spans,
                 jsonb_agg(jsonb_build_array(path,excerpt,verdict,rationale) order by path,excerpt,verdict,rationale) proof
            from doc_bindings b where fact_id=f.id
      ) d
), targets as (
    select s.*, encode(sha256(convert_to(
        jsonb_build_array(claim,source_proof,docs_proof,search - 'checked_at' - 'checked_by' - 'source_sha' - 'docs_sha',dispute)::text,'UTF8')), 'hex') revision
      from subjects s
)`

const jobStatus = `case
    when j.submitted_at is not null then 'completed'
    when j.revision <> t.revision or t.needs_recheck or t.status not in ('active','contested') then 'superseded'
    when j.lease_until > clock_timestamp() then 'claimed'
    else 'queued' end`

const jobFields = `j.id, t.code, j.target, j.revision, j.reason, j.requested_by, j.requested_at,
    j.claimed_by, j.lease_until, j.report, j.submitted_at, ${jobStatus} as status`

export async function subject(sql: SqlTx, factCode: string): Promise<Subject> {
    const { rows } = await sql.query<Subject>(
        `${subjects}
         select fact_id, status, needs_recheck, revision, authors,
                jsonb_build_object('claim',claim,'author',author,'dispute',dispute,'pins',pins,
                                   'bindings',bindings,'search',search,'source_sha',source_sha,'docs_sha',docs_sha) snapshot,
                coalesce((select jsonb_agg(to_jsonb(job) order by job.id desc)
                            from (select ${jobFields} from verification_jobs j where j.fact_id=t.fact_id) job), '[]') history
           from targets t where t.code=$1`,
        [factCode]
    )
    if (!rows[0]) throw new EvidenceError(`Unknown fact ${factCode}`, 404)
    return rows[0]
}

export function confirmed(history: VerificationJob[], revision: string): VerificationJob | null {
    const verified = history.filter(
        (j) => j.revision === revision && j.status === 'completed' && j.report?.verdict === 'confirmed'
    )
    return verified.find((j) => j.target === 'reproduced') ?? verified[0] ?? null
}

export async function getEvidence(sql: SqlTx, factCode: string) {
    const { status, revision, needs_recheck, history, snapshot } = await subject(sql, factCode)
    const current = status === 'active' && !needs_recheck ? confirmed(history, revision) : null
    const supported =
        status === 'active' && !needs_recheck && snapshot.pins.length > 0 && snapshot.claim.evidence_note.trim()
    const level: EvidenceLevel = current?.target ?? (supported ? 'code_supported' : 'unproven')
    return {
        code: factCode,
        level,
        status,
        revision,
        needs_recheck,
        evidence_note: snapshot.claim.evidence_note,
        ...snapshot,
        current,
        history,
    }
}

export async function listVerifications(sql: SqlTx, raw: z.input<typeof list> = {}) {
    const { code, status, after, limit } = list.parse(raw)
    const { rows } = await sql.query<VerificationJob>(
        `${subjects}
         select * from (select ${jobFields} from verification_jobs j join targets t on t.fact_id=j.fact_id
                         where j.id>$1 and ($2::text is null or t.code=$2)) q
          where ($3::text is null or status=$3)
          order by id limit $4`,
        [after ?? 0, code ?? null, status ?? null, limit + 1]
    )
    return { jobs: rows.slice(0, limit), next_after: rows.length > limit ? rows[limit - 1]!.id : null }
}

// Serialize writes on the fact, the same row locked by settlement. Expired claims
// stay in the same job, but a new random lease makes old agent submissions invalid.
export async function lockSubject(tx: SqlTx, where: 'code' | 'id', value: string | number) {
    const match = where === 'code' ? 'code=$1' : 'id=(select fact_id from verification_jobs where id=$1)'
    // A review may span both repositories and its parent surface. Freeze them
    // through the write so a concurrent replay cannot validate outdated proof.
    await tx.query('select slug from repositories order by slug for share')
    const { rows } = await tx.query<{ code: string }>(
        `select f.code from facts f join facts parent on parent.id=coalesce(f.parent_surface_id,f.id)
           where f.${match} for update of parent, f`,
        [value]
    )
    if (!rows[0]) throw new EvidenceError('Unknown fact or verification job', 404)
    return subject(tx, rows[0].code)
}

export async function inspectEvidence(sql: SqlTx, input: z.infer<typeof inspect>) {
    if (!input.job_id) return getEvidence(sql, input.code)
    const { rows } = await sql.query(
        `select j.id, j.revision, j.snapshot, j.report, j.claimed_by, j.submitted_at
         from verification_jobs j join facts f on f.id=j.fact_id where f.code=$1 and j.id=$2`,
        [input.code, input.job_id]
    )
    if (!rows[0]) throw new EvidenceError('No such review for this fact')
    return rows[0]
}

// Reference compilation only needs the strongest current result, never an entire
// timeline per fact. Keep the revision comparison identical to the detail view.
export async function verifiedLevels(sql: SqlTx, codes: string[]) {
    if (!codes.length) return new Map<string, string>()
    const { rows } = await sql.query<{ code: string; level: string }>(
        `${subjects}
        select t.code,case when bool_or(j.target='reproduced') then 'reproduced' else 'independently_reviewed' end as level
        from targets t join verification_jobs j on j.fact_id=t.fact_id and j.revision=t.revision
        where t.code=any($1::text[]) and t.status='active' and not t.needs_recheck
          and j.submitted_at is not null and j.report->>'verdict'='confirmed'
        group by t.code`,
        [codes]
    )
    return new Map(rows.map((r) => [r.code, r.level]))
}
