import { requireDependencies } from './peer-approval.js'
import { requireTracked } from './tracking.js'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import type { SqlTx } from './db.js'
import { VerificationError } from './settlement-schema.js'
import { verifiedLevels } from './evidence-store.js'
import { assertSafeRepoPath, type GitReader, DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO } from './git.js'

const run = promisify(execFile)

// This service produces local drafts. Nothing here is authorized to publish.
export function publicDocsPath(raw: string): string {
    const path = assertSafeRepoPath(raw)
    if (!/^contents\/docs\/[a-zA-Z0-9_./-]+\.mdx?$/.test(path))
        throw new VerificationError('Choose an existing Markdown file under contents/docs/')
    return path
}

const privatePatterns = [
    /\b(?:SRF|FCT|PRQ|PRC)-[A-Z0-9]+-\d+|<!--\s*(?:facts|prerequisites|procedures)/i,
    /\b(?:staff[_ -]only|internal[_ -]only)\b/i,
    /(?:^|[\s(])\/(?:Users|home)\//im,
    /(?:^|[^a-z0-9_])(?:posthog|frontend\/src|products)\/[\w/-]+\.(?:py|tsx?)\b/i,
    /\b(?:ph[xpc]|sk|ghp|gho)[_-]?[A-Za-z0-9_-]{18,}|\bBearer\s+[\w.-]{10,}/i,
]

const normalize = (value: string) =>
    value
        .normalize('NFKC')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .toLowerCase()

export async function assertPublicText(sql: SqlTx, text: string): Promise<void> {
    const lower = normalize(text)
    const plain = lower.replace(/[*~`_\u2060\u00ad]/g, '')
    if (privatePatterns.some((pattern) => pattern.test(lower) || pattern.test(plain))) {
        throw new VerificationError(
            'Public copy contains private identifiers or credentials. Keep citations in the review record.'
        )
    }
    const { rows } = await sql.query<{ term: string }>(`
        select distinct term from facts f cross join lateral unnest(
            f.feature_flags || case when f.exposure in ('staff_only','internal')
                then array[f.public_name, f.internal_name, f.canonical_key] else '{}'::text[] end
        ) as terms(term) where length(term) > 2`)
    for (const { term } of rows) {
        const token = normalize(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const match = (word: string, value: string) =>
            new RegExp('(?:^|[^a-z0-9_])' + word + '(?:$|[^a-z0-9_])').test(value)
        const simplified = token.replace(/_/g, '')
        if (match(token, lower) || (simplified.length > 2 && match(simplified, plain))) {
            throw new VerificationError('Review blocked. Public copy mentions an internal or restricted name.')
        }
    }
}

type EvidenceRequirement = {
    code: string
    evidence_note: string
    requires_reproduction: boolean
}

type PublicFact = EvidenceRequirement & {
    summary: string
    public_name: string
    docs_path: string | null
    docs_status: string
    has_conflict: boolean
    last_seen_sha: string
}

async function requireEvidence(sql: SqlTx, claims: EvidenceRequirement[]) {
    const checks = claims.filter((fact) => fact.requires_reproduction || !fact.evidence_note.trim())
    const levels = await verifiedLevels(
        sql,
        checks.map((fact) => fact.code)
    )
    for (const fact of checks) {
        const level = levels.get(fact.code)
        if (!level || (fact.requires_reproduction && level !== 'reproduced')) {
            throw new VerificationError('Insufficient evidence for ' + fact.code + '. Request verification first.')
        }
    }
}

export async function publicFacts(sql: SqlTx, domain: string, codes: string[]) {
    await requireTracked(sql, [domain])
    await requireDependencies(sql, domain, codes)
    const { rows } = await sql.query<PublicFact & { surface: EvidenceRequirement }>(
        `with eligible as not materialized (
            select f.* from facts f
            join repositories src on src.slug=$3 and src.bound_sha=f.last_seen_sha
            left join repositories docs on docs.slug=$4
            where f.status='active' and f.exposure='public' and cardinality(f.feature_flags)=0 and not f.needs_recheck and not f.docs_stale
              and (f.docs_checked_sha is null or f.docs_checked_sha=docs.bound_sha)
              and exists(select 1 from fact_pins where fact_id=f.id)
              and not exists(select 1 from fact_pins p join repositories r on r.slug=p.repo
                              where p.fact_id=f.id and (p.repo=$4 or p.commit_sha is distinct from r.bound_sha))
         )
         select f.code,f.summary,f.public_name,f.docs_path,f.docs_status,f.requires_reproduction,f.last_seen_sha,f.evidence_note,
                jsonb_build_object('code',s.code,'evidence_note',s.evidence_note,
                                   'requires_reproduction',s.requires_reproduction) as surface,
                exists(select 1 from doc_bindings b join doc_checks dc on dc.fact_id=b.fact_id
                        where b.fact_id=f.id and b.verdict='contradicts' and dc.hit_count=dc.judged_count) as has_conflict
           from eligible f join eligible s on s.id=coalesce(f.parent_surface_id,f.id) and s.fact_type='surface'
           join fact_labels fl on f.id=fl.fact_id join labels l on l.id=fl.label_id
          where l.slug=$1 and f.code=any($2::text[])`,
        [domain, codes, DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO]
    )
    if (!codes.length || rows.length !== new Set(codes).size)
        throw new VerificationError('All citations must be current, public and in the same domain')
    await requireEvidence(
        sql,
        rows.flatMap((row) => [row, row.surface])
    )
    return rows.map(({ surface, ...fact }) => fact)
}

// Only a completed search can justify a draft. An old docs_status flag alone is insufficient.
export async function draftTarget(sql: SqlTx, domain: string, codes: string[], path?: string) {
    const facts = await publicFacts(sql, domain, codes)
    const gaps = facts.filter((f) => f.docs_status === 'miss' || f.has_conflict)
    const gap = gaps[0]
    if (!gap || gaps.length !== 1)
        throw new VerificationError('Choose one confirmed documentation gap or contradiction.')
    const selected = path ?? gap.docs_path
    if (!selected) throw new VerificationError('Choose an existing Markdown page under contents/docs/.')
    const target_path = publicDocsPath(selected)
    const {
        rows: [checked],
    } = await sql.query<{ target_sha: string }>(
        `select r.bound_sha as target_sha
           from facts f join doc_checks dc on dc.fact_id=f.id
           join repositories r on r.slug=$2 and r.bound_sha=f.docs_checked_sha
           join repositories src on src.slug=$4 and src.bound_sha=f.last_seen_sha
          where f.code=$1 and dc.hit_count=dc.judged_count
            and ((f.docs_status='miss' and length(btrim(dc.miss_reason))>0)
                 or exists(select 1 from doc_bindings b where b.fact_id=f.id
                           and b.verdict='contradicts' and b.path=$3))`,
        [gap.code, DEFAULT_DOCS_REPO, target_path, DEFAULT_MAIN_REPO]
    )
    if (!checked) throw new VerificationError('Check docs at the current commit and choose the affected page.')
    await assertPublicText(sql, facts.map((f) => f.public_name + '\n' + f.summary).join('\n'))
    return { ...checked, target_path, facts }
}

export async function checkPatch(git: GitReader, sha: string, path: string, patch: string): Promise<void> {
    publicDocsPath(path)
    const diff = patch.replace(/\r\n/g, '\n')
    const lines = diff.split('\n')
    const header = lines.indexOf('--- a/' + path)
    if (
        header < 0 ||
        lines[header + 1] !== '+++ b/' + path ||
        !lines[header + 2]?.startsWith('@@ ') ||
        lines
            .slice(0, header)
            .some(
                (l) => l !== 'diff --git a/' + path + ' b/' + path && !/^index [\da-f]+\.\.[\da-f]+( 100644)?$/.test(l)
            ) ||
        lines
            .slice(header + 2)
            .some((l) => /^(?:--- |\+\+\+ |diff |Index: |new file |deleted file |rename |copy |GIT binary)/.test(l)) ||
        !lines.slice(header + 2).some((l) => /^[+-]/.test(l))
    ) {
        throw new VerificationError('Expected a single-file unified diff with exact target headers and a hunk')
    }
    const root = await mkdtemp(join(tmpdir(), 'facts-draft-'))
    try {
        const shaPath = sha + ':' + path
        const { stdout } = await run('git', ['show', shaPath], {
            cwd: git.resolveRepoDir(DEFAULT_DOCS_REPO),
            encoding: 'buffer',
            maxBuffer: 8 * 1024 * 1024,
        })
        await mkdir(dirname(join(root, path)), { recursive: true })
        await writeFile(join(root, path), stdout)
        const file = join(root, 'draft.patch')
        await writeFile(file, diff.endsWith('\n') ? diff : diff + '\n')
        await run('git', ['apply', '--check', '--whitespace=error', file], { cwd: root, timeout: 10_000 })
    } catch {
        throw new VerificationError(
            'git apply --check failed at the selected docs commit. Refresh the target file and try again.'
        )
    } finally {
        await rm(root, { recursive: true, force: true })
    }
}
