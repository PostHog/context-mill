import { restrictFamily } from './access-policy.js'
import { isDeepStrictEqual } from 'node:util'
import type { SqlTx } from './db.js'
import { DEFAULT_DOCS_REPO } from './git.js'
import { EXPOSURE_LEVELS, type AppliedLabel } from './decisions.js'
import { VerificationError, type ResolvedFact, type Pin } from './settlement-schema.js'

type Id = string | number
interface Settlement {
    tx: SqlTx
    actor: string
    jobRunId: number | null
    sha: string
    labels: Map<string, Id>
}

interface StoredFact {
    id: Id
    parent_surface_id: Id | null
    last_seen_sha: string
    evidence_note: string
    requires_reproduction: boolean
    anchors: string[][]
    code: string
    canonical_key: string
    status: string
    fact_type: string
    kind: string
    summary: string
    internal_name: string
    public_name: string
    exposure: ResolvedFact['exposure']
    release_stage: ResolvedFact['release_stage']
    is_plan_gated: boolean
    is_cloud_only: boolean
    feature_flags: string[]
}

async function getParent({ tx, sha }: Settlement, fact: ResolvedFact) {
    if (!fact.parent_surface_code) return null
    const { rows } = await tx.query<
        Pick<StoredFact, 'id' | 'status' | 'exposure'> & {
            needs_recheck: boolean
            current_source: boolean
        }
    >(
        `select f.id,f.status,f.exposure,f.needs_recheck,
                (f.last_seen_sha=$2 and p.repo<>$3 and p.commit_sha=r.bound_sha) as current_source
           from facts f join fact_pins p on p.fact_id=f.id join repositories r on r.slug=p.repo
          where f.code=$1 and f.fact_type='surface'
          order by r.slug for share of f,p,r`,
        [fact.parent_surface_code, sha, DEFAULT_DOCS_REPO]
    )
    const parent = rows[0]
    if (!parent || rows.some((pin) => !pin.current_source))
        throw new VerificationError(
            `Parent surface ${fact.parent_surface_code} needs current source evidence for ${fact.code}`
        )
    if (
        parent.status !== 'active' ||
        parent.needs_recheck ||
        EXPOSURE_LEVELS.indexOf(parent.exposure) > EXPOSURE_LEVELS.indexOf(fact.exposure)
    ) {
        throw new VerificationError('Child facts require an active surface and may not promote its exposure')
    }
    return parent.id
}

async function collision(tx: SqlTx, fact: ResolvedFact, owner: string): Promise<never> {
    const prefix = fact.code.slice(0, fact.code.lastIndexOf('-') + 1)
    const { rows } = await tx.query<{ next: string }>(
        `select (max(split_part(code,'-',3)::numeric)+1)::text as next from facts where code like $1`,
        [prefix + '%']
    )
    const hint = prefix + rows[0]!.next.padStart(4, '0')
    throw new VerificationError(
        `Code collision: ${fact.code} already belongs to canonical_key "${owner}" (attempted "${fact.canonical_key}"). Use ${hint} or higher.`
    )
}

async function existingFact(tx: SqlTx, fact: ResolvedFact, parent: Id | null): Promise<StoredFact | undefined> {
    const { rows } = await tx.query<StoredFact>(
        `select f.id, parent_surface_id, last_seen_sha, evidence_note, requires_reproduction, code,
                canonical_key, status, fact_type, kind, summary, internal_name, public_name,
                exposure, release_stage, is_plan_gated, is_cloud_only, feature_flags,
                coalesce((select jsonb_agg(jsonb_build_array(p.repo,p.path,p.symbol,p.quote))
                          from fact_pins p where p.fact_id=f.id), '[]') anchors
           from facts f where canonical_key=$1 or code=$2 order by f.id for update`,
        [fact.canonical_key, fact.code]
    )
    const owner = rows.find((r) => r.code === fact.code && r.canonical_key !== fact.canonical_key)
    if (owner) return collision(tx, fact, owner.canonical_key)
    const old = rows[0]
    if (!old) return undefined
    if (
        old.code !== fact.code ||
        old.fact_type !== fact.fact_type ||
        old.kind !== fact.kind ||
        old.parent_surface_id !== parent
    ) {
        throw new VerificationError('Fact identity and code are immutable. Use ' + old.code)
    }
    if (old.status === 'contested' && fact.status !== 'contested') {
        throw new VerificationError('A contested fact needs independent resolution.')
    }
    return old
}

function anchor(pin: Pin) {
    return JSON.stringify([pin.repo, pin.path, pin.symbol, pin.quote])
}

// Moving an unchanged quote is bookkeeping. Changing its contents, exposure, or claim
// requires fresh docs judgments, even if the source commit has not changed.
function changed(old: StoredFact, fact: ResolvedFact) {
    const fields = [
        'summary',
        'internal_name',
        'public_name',
        'exposure',
        'release_stage',
        'is_plan_gated',
        'is_cloud_only',
        'feature_flags',
    ] as const
    return (
        old.status === 'removed' ||
        fields.some((k) => !isDeepStrictEqual(old[k], fact[k])) ||
        !isDeepStrictEqual(old.anchors.map((row) => JSON.stringify(row)).sort(), fact.pins.map(anchor).sort())
    )
}

async function saveFact(c: Settlement, fact: ResolvedFact, parent: Id | null, old?: StoredFact) {
    if (old && c.jobRunId != null) {
        const lessRestricted = EXPOSURE_LEVELS.indexOf(old.exposure) > EXPOSURE_LEVELS.indexOf(fact.exposure)
        if (
            lessRestricted ||
            (old.is_cloud_only && !fact.is_cloud_only) ||
            (old.is_plan_gated && !fact.is_plan_gated) ||
            old.feature_flags.some((flag) => !fact.feature_flags.includes(flag)) ||
            (old.requires_reproduction && fact.requires_reproduction === false)
        ) {
            throw new VerificationError('A background job cannot relax access or reproduction requirements')
        }
    }
    const invalidate = !!old && changed(old, fact)
    const note = fact.evidence_note ?? (invalidate ? '' : (old?.evidence_note ?? ''))
    const { rows } = await c.tx.query<{ id: Id }>(
        `insert into facts as f (
            code,canonical_key,fact_type,parent_surface_id,kind,internal_name,public_name,
            summary,exposure,release_stage,is_cloud_only,is_plan_gated,feature_flags,
            status,first_seen_sha,last_seen_sha,updated_by,evidence_note,requires_reproduction
         ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17,$18)
         on conflict(canonical_key) do update set
            internal_name=excluded.internal_name,public_name=excluded.public_name,summary=excluded.summary,
            exposure=excluded.exposure,release_stage=excluded.release_stage,
            is_cloud_only=excluded.is_cloud_only,is_plan_gated=excluded.is_plan_gated,feature_flags=excluded.feature_flags,
            status=excluded.status,last_seen_sha=excluded.last_seen_sha,updated_by=excluded.updated_by,
            evidence_note=excluded.evidence_note,requires_reproduction=excluded.requires_reproduction,
            needs_recheck=false,updated_at=now(),removed_at=null
         where f.id=$19 returning id`,
        [
            fact.code,
            fact.canonical_key,
            fact.fact_type,
            parent,
            fact.kind,
            fact.internal_name,
            fact.public_name,
            fact.summary,
            fact.exposure,
            fact.release_stage,
            fact.is_cloud_only,
            fact.is_plan_gated,
            fact.feature_flags,
            fact.status,
            c.sha,
            c.actor,
            note,
            fact.requires_reproduction ?? old?.requires_reproduction ?? false,
            old?.id ?? null,
        ]
    )
    const id = rows[0]?.id
    if (!id) throw new VerificationError('Fact changed during settlement. Refresh and retry.')
    if (fact.fact_type === 'surface' && old && fact.exposure !== old.exposure && fact.exposure !== 'public') {
        await restrictFamily(c.tx, [String(id)], fact.exposure, c.actor)
    }
    if (invalidate) {
        await c.tx.query('delete from doc_sections where $1=any(fact_codes)', [fact.code])
        await c.tx.query("update doc_changes set status='archived' where status='ready' and $1=any(fact_codes)", [
            fact.code,
        ])
        // Replacing a binding batch at the same SHA must not merge old judgments.
        await c.tx.query('delete from doc_checks where fact_id=$1', [id])
        await c.tx.query(
            `update facts set docs_status='unknown',docs_path=null,docs_line=null,docs_excerpt='',
           docs_stale=(status<>'contested'),docs_checked_sha=null where id=$1`,
            [id]
        )
    }
    return id
}

async function replacePins(tx: SqlTx, id: Id, pins: Pin[]) {
    await tx.query('delete from fact_pins where fact_id=$1', [id])
    await tx.query(
        `insert into fact_pins(fact_id,repo,path,symbol,quote,start_line,end_line,commit_sha)
         select $1,repo,path,symbol,quote,start_line,end_line,commit_sha
           from jsonb_populate_recordset(null::fact_pins,$2::jsonb)`,
        [id, JSON.stringify(pins)]
    )
}

async function assign(c: Settlement, id: Id, slug: string, rule?: AppliedLabel) {
    const key = slug + '|' + (rule?.tier ?? '')
    let label = c.labels.get(key)
    if (!label) {
        const { rows } = await c.tx.query<{ id: Id }>(
            `insert into labels(slug,tier,updated_by) values($1,$2,$3)
             on conflict(slug) do update set ${rule ? 'tier=excluded.tier,updated_by=excluded.updated_by,updated_at=now()' : 'updated_at=labels.updated_at'}
             returning id`,
            [slug, rule?.tier ?? 'misc', c.actor]
        )
        label = rows[0]!.id
        c.labels.set(key, label)
    }
    const assigned = rule ? 'deterministic' : c.jobRunId !== null ? 'agent' : 'human'
    await c.tx.query(
        `insert into fact_labels(fact_id,label_id,assigned_by,decision_id,job_run_id)
         values($1,$2,$3,$4,$5)
         on conflict(fact_id,label_id) do update set assigned_by=excluded.assigned_by,decision_id=excluded.decision_id,
            job_run_id=excluded.job_run_id,assigned_at=now() where excluded.assigned_by='deterministic'`,
        [id, label, assigned, rule?.decision_id ?? null, c.jobRunId]
    )
}

async function refreshLabels(c: Settlement, id: Id, fact: ResolvedFact) {
    await c.tx.query("delete from fact_labels where fact_id=$1 and assigned_by='deterministic'", [id])
    const explicit = new Set(fact.labels)
    for (const rule of fact.appliedLabels) {
        await assign(c, id, rule.slug, rule)
        explicit.delete(rule.slug)
    }
    for (const slug of explicit) await assign(c, id, slug)
}

function state(fact: ResolvedFact | StoredFact, sha: string) {
    const { code, public_name, summary, exposure, release_stage, status } = fact
    return JSON.stringify({ code, public_name, summary, exposure, release_stage, status, sha })
}

export async function writeFact(c: Settlement, fact: ResolvedFact) {
    const parent = await getParent(c, fact)
    const old = await existingFact(c.tx, fact, parent)
    const id = await saveFact(c, fact, parent, old)
    await replacePins(c.tx, id, fact.pins)
    await refreshLabels(c, id, fact)
    const change = old ? 'updated' : 'added'
    await c.tx.query(
        `insert into fact_changes (job_run_id,fact_id,change_kind,before_state,after_state,changed_by)
         values($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
        [c.jobRunId, id, change, old ? state(old, old.last_seen_sha) : null, state(fact, c.sha), c.actor]
    )
    return change
}
