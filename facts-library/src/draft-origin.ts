import { createHash } from 'node:crypto'
import type { SqlTx } from './db.js'
import { WORKER } from './lineage.js'
import type { DocChangeRow } from './verify.js'

// Hash exactly what the writer can copy. Normalize only transport line endings.
export function draftDigest(draft: Pick<DocChangeRow, 'patch_diff' | 'pr_brief_md'>) {
    return createHash('sha256')
        .update(JSON.stringify([draft.patch_diff.replace(/\r\n/g, '\n'), draft.pr_brief_md]))
        .digest('hex')
}

export async function verifiedDraftIds(sql: SqlTx, drafts: DocChangeRow[]) {
    const active = drafts.filter((d) => d.status === 'ready' && d.created_by === WORKER && d.job_run_id != null)
    const ids = new Set<string>()
    if (!active.length) return ids
    const { rows } = await sql.query<{ id: string; digest: string }>(
        `select d.id, j.result->>'digest' as digest from doc_changes d join job_runs j on j.id=d.job_run_id
         where d.id=any($1::bigint[]) and d.created_by=$2 and j.status='completed'
           and j.queue='draft_docs_fix' and j.domain_slug=d.domain_slug
           and j.payload->>'domain_slug'=d.domain_slug
           and j.payload->>'target_path'=d.target_path and j.payload->>'target_sha'=d.target_sha
           and j.payload->'fact_codes'=to_jsonb(d.fact_codes) and j.result->>'doc_change_id'=d.id::text`,
        [active.map((d) => d.id), WORKER]
    )
    const digests = new Map(rows.map((r) => [String(r.id), r.digest]))
    for (const d of active) if (digests.get(String(d.id)) === draftDigest(d)) ids.add(String(d.id))
    return ids
}
