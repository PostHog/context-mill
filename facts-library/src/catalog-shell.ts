import type { Sql } from './db.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import { resolveEnvLlmClient } from './model.js'
import type { ShellHeaderData, SidebarDomain } from './catalog-types.js'
import { getRepoBindingsStatus } from './catalog-repositories.js'

export function formatDomainName(slug: string): string {
    const special: Record<string, string> = {
        hogql: 'HogQL',
        'mcp-server': 'MCP server',
        'llm-analytics': 'LLM analytics',
        'posthog-ai': 'PostHog AI',
        'posthog-cli': 'PostHog CLI',
        'billing-org': 'Billing & org',
        cdp: 'CDP',
        rbac: 'RBAC',
    }
    if (special[slug]) return special[slug]!
    return slug
        .split('-')
        .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
        .join(' ')
}
export async function getShellHeaderData(sql: Sql, jobs: JobScheduler, git?: GitReader): Promise<ShellHeaderData> {
    const [pool, { rows: propRows }, { rows: contestedRows }, { rows: repoRows }, bindings] = await Promise.all([
        jobs.getPoolState(),
        sql.query<{ count: number }>(`select (select count(*) from decisions where status='proposed')::int +
            (select count(*) from candidates where disposition='pending')::int as count`),
        sql.query<{ count: number }>(`select count(*)::int as count from facts where status = 'contested'`),
        sql.query<{ slug: string; bound_sha: string | null; last_processed_sha: string | null }>(
            `select slug, bound_sha, last_processed_sha
             from repositories
             order by case when slug = $1 then 0 else 1 end, updated_at desc
             limit 1`,
            [DEFAULT_MAIN_REPO]
        ),
        getRepoBindingsStatus(sql, git, { checkRemote: true }),
    ])

    const repo = repoRows[0]
    const mainBinding = bindings.find((b) => b.slug === DEFAULT_MAIN_REPO)
    const docsBinding = bindings.find((b) => b.slug === DEFAULT_DOCS_REPO) ?? null
    const staleRepoCount = bindings.filter((b) => b.freshness === 'stale').length
    const activeSha = mainBinding?.boundSha ?? repo?.bound_sha ?? repo?.last_processed_sha ?? null

    return {
        pendingProposals: Number(propRows[0]?.count ?? 0) + Number(contestedRows[0]?.count ?? 0),
        runningCount: pool.runningCount,
        queuedCount: pool.queuedCount,
        paused: pool.paused,
        llmProvider: resolveEnvLlmClient()?.provider ?? null,
        repoSlug: repo?.slug ?? DEFAULT_MAIN_REPO,
        shortSha: activeSha ? activeSha.slice(0, 7) : 'unpinned',
        staleRepoCount,
        docsBinding,
    }
}

export async function listDomainsSidebar(sql: Sql): Promise<SidebarDomain[]> {
    const { rows } = await sql.query<{
        id: string | number
        slug: string
        tier: 'platform' | 'product' | 'misc' | 'category'
        description: string
        tracked: boolean
        surface_count: string | number
        total_fact_count: string | number
        miss_count: string | number
    }>(
        `select l.id, l.slug, l.tier, l.description, l.tracked,
                count(f.id) filter (where f.status in ('active', 'contested') and f.fact_type = 'surface' and f.exposure in ('public', 'flag_gated'))::int as surface_count,
                count(f.id) filter (where f.status in ('active', 'contested') and f.exposure in ('public', 'flag_gated'))::int as total_fact_count,
                count(f.id) filter (where f.status = 'active' and (f.docs_status = 'miss' or exists(select 1 from doc_bindings db where db.fact_id=f.id and db.verdict='contradicts')) and f.exposure in ('public', 'flag_gated'))::int as miss_count
         from labels l
         left join fact_labels fl on fl.label_id = l.id
         left join facts f on f.id = fl.fact_id
         group by l.id
         having l.tracked = true or l.tier in ('platform','product') or exists(select 1 from inventories i where i.domain_slug=l.slug) or count(f.id) filter (where f.status in ('active', 'contested')) > 0
         order by l.tracked desc,
                  case l.tier when 'platform' then 0 when 'product' then 1 when 'misc' then 2 else 3 end,
                  surface_count desc,
                  l.slug asc`
    )
    return rows.map((r) => ({
        id: Number(r.id),
        slug: r.slug,
        tier: r.tier,
        description: r.description,
        tracked: Boolean(r.tracked),
        surfaceCount: Number(r.surface_count),
        totalFactCount: Number(r.total_fact_count),
        missCount: Number(r.miss_count),
    }))
}
