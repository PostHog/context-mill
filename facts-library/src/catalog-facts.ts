import { loadFactEvidence } from './catalog-staleness.js'
import type { CatalogFactItem, SidebarDomain } from './catalog-types.js'
import type { Sql } from './db.js'
import type { GitReader } from './git.js'

type FactRow = Omit<CatalogFactItem, 'id' | 'parent_surface_id' | 'is_stale' | 'stale_reasons' | 'pin'> & {
    id: string | number
    parent_surface_id: string | number | null
}

const columns = `
    f.id, f.code, f.canonical_key, f.fact_type, f.parent_surface_id,
    ps.code as parent_surface_code, ps.public_name as parent_surface_name,
    f.kind, f.internal_name, f.public_name, f.summary, f.exposure, f.release_stage,
    f.is_cloud_only, f.is_plan_gated, f.feature_flags, f.status, f.docs_status,
    f.docs_path, f.docs_line, f.docs_excerpt, f.docs_checked_sha, f.needs_recheck,
    f.docs_stale, f.last_seen_sha, exists(select 1 from doc_bindings b where b.fact_id=f.id and verdict='contradicts') as has_conflict`

async function hydrate(sql: Sql, rows: FactRow[], git?: GitReader): Promise<CatalogFactItem[]> {
    const facts = rows.map((row) => ({
        ...row,
        id: Number(row.id),
        parent_surface_id: row.parent_surface_id === null ? null : Number(row.parent_surface_id),
        is_stale: false,
        stale_reasons: [],
        pin: null,
    }))
    await loadFactEvidence(sql, facts, git)
    return facts
}

export async function factsByCode(sql: Sql, codes: string[], git?: GitReader) {
    if (!codes.length) return []
    const { rows } = await sql.query<FactRow>(
        `select ${columns}, null as decision_id, null as decision_title
         from facts f left join facts ps on ps.id=f.parent_surface_id
         where f.code=any($1::text[]) order by f.code`,
        [codes]
    )
    return hydrate(sql, rows, git)
}

const domainFacts = `
    from facts f join fact_labels fl on fl.fact_id=f.id
    left join facts ps on ps.id=f.parent_surface_id
    left join decisions d on d.id=fl.decision_id
    where fl.label_id=$1 and f.status in ('active','contested')
    and (ps.id is null or ps.status in ('active','contested'))`

export async function loadDomainFacts(sql: Sql, domain: SidebarDomain, q: string, kind?: string, git?: GitReader) {
    const args = [domain.id]
    const [{ rows: kindCounts }, { rows }] = await Promise.all([
        sql.query<{ kind: string; count: number }>(
            `select f.kind, count(*)::int as count ${domainFacts}
             and f.exposure in ('public','flag_gated') group by f.kind order by count desc,f.kind`,
            args
        ),
        sql.query<FactRow>(
            `select ${columns}, fl.decision_id, d.title as decision_title ${domainFacts}
             and ($2::text is null or f.kind=$2)
             order by f.fact_type, f.code`,
            [...args, kind ?? null]
        ),
    ])
    return { kindCounts, allFacts: await hydrate(sql, rows, git) }
}
