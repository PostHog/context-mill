import { basename } from 'node:path'
import { resolveEnvLlmClient } from './agent.js'
import type { Sql } from './db.js'
import { type DecisionRow, listDecisions, setDecisionStatus } from './decisions.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader, assertSafeRepoSlug } from './git.js'
import type { JobQueueName, JobRunRow, JobScheduler, JobStatus, PoolState } from './jobs.js'
import type { DocChangeRow, DocSectionRow } from './verify.js'

export interface RepoBindingStatus {
    slug: string
    role: 'source' | 'docs'
    exists: boolean
    path: string | null
    isBare: boolean
    defaultBranch: string
    boundRef: string
    boundSha: string | null
    boundDate: string | null
    ageDays: number | null
    originSha: string | null
    originDate: string | null
    remoteSha: string | null
    remoteCheckedAt: string | null
    remoteError: string | null
    freshness: 'fresh' | 'stale' | 'missing'
    staleReasons: string[]
}

export interface ShellHeaderData {
    pendingProposals: number
    runningCount: number
    queuedCount: number
    paused: boolean
    llmProvider: string | null
    repoSlug: string
    shortSha: string
    staleRepoCount: number
    docsBinding: RepoBindingStatus | null
}

export interface SidebarDomain {
    id: number
    slug: string
    tier: 'platform' | 'product' | 'misc' | 'category'
    description: string
    tracked: boolean
    surfaceCount: number
    totalFactCount: number
    missCount: number
}

export interface CatalogFactItem {
    id: number
    code: string
    canonical_key: string
    fact_type: 'surface' | 'prerequisite' | 'procedure' | 'behavior'
    parent_surface_id: number | null
    parent_surface_code: string | null
    parent_surface_name: string | null
    kind: string
    internal_name: string
    public_name: string
    summary: string
    exposure: 'public' | 'flag_gated' | 'staff_only' | 'internal'
    release_stage: 'alpha' | 'beta' | 'ga' | 'deprecated'
    is_cloud_only: boolean
    is_plan_gated: boolean
    feature_flags: string[]
    status: string
    docs_status: 'unknown' | 'covered' | 'miss'
    docs_path: string | null
    docs_line: number | null
    docs_excerpt: string
    docs_checked_sha: string | null
    last_seen_sha: string
    is_stale: boolean
    stale_reasons: string[]
    decision_id: string | null
    decision_title: string | null
    pin: {
        repo: string
        path: string
        symbol: string
        quote: string
        start_line: number
        end_line: number
        commit_sha: string
    } | null
}

export type DocChangeItem = DocChangeRow & {
    is_stale: boolean
    stale_reasons: string[]
}

export interface SurfaceFactGroup {
    surface: CatalogFactItem
    items: CatalogFactItem[]
    missCount: number
    coveredCount: number
    staleCount: number
    isUndocumented: boolean
}

export interface DomainChangelogRow {
    id: number
    job_run_id: number | null
    fact_code: string
    fact_public_name: string
    change_kind: 'added' | 'updated' | 'removed'
    before_state: Record<string, unknown> | null
    after_state: Record<string, unknown> | null
    changed_by: string
    created_at: string | Date
    pin_path: string | null
    pin_line: number | null
}

export interface DomainCatalogData {
    domains: SidebarDomain[]
    activeDomain: SidebarDomain | null
    tab: 'surfaces' | 'reference' | 'proposals' | 'changelog' | 'rules' | 'fixes'
    groupBy: 'surface' | 'procedure'
    coverageFilter: 'all' | 'misses' | 'uncovered' | 'stale'
    kindFilter: string | undefined
    searchQuery: string
    kindCounts: Array<{ kind: string; count: number }>
    facts: CatalogFactItem[]
    surfaceGroups: SurfaceFactGroup[]
    missCount: number
    uncoveredSurfaceCount: number
    staleCount: number
    selectedFact: CatalogFactItem | null
    sections: DocSectionRow[]
    selectedSection: DocSectionRow | null
    sectionBackingFacts: CatalogFactItem[]
    focusedReferenceFact: CatalogFactItem | null
    changelog: DomainChangelogRow[]
    rules: DecisionRow[]
    pendingProposals: DecisionRow[]
    domainJobs: { running: number; queued: number; paused: boolean }
    docChanges: DocChangeItem[]
}

export interface SyncPageData {
    repoSlug: string
    defaultBranch: string
    lastSha: string | null
    updatedAt: string | Date | null
    repoBindings: RepoBindingStatus[]
    pool: PoolState
    activeTick: JobRunRow | null
    ticks: JobRunRow[]
    reconcileRunning: number
    reconcileQueued: number
    compileQueued: number
    pendingProposals: number
}

export interface WorkQueuePageData {
    pool: PoolState
    statusFilter: JobStatus | 'all'
    queueFilter: JobQueueName | undefined
    domainFilter: string | undefined
    searchQuery: string
    domains: SidebarDomain[]
    statusCounts: Record<JobStatus, number>
    jobs: JobRunRow[]
}

export interface ProposalsPageData {
    statusFilter: 'proposed' | 'active' | 'rejected' | 'superseded' | 'all'
    counts: { proposed: number; active: number; rejected: number; superseded: number }
    decisions: Array<{
        decision: DecisionRow
        matchingFactCount: number
        conflictCount: number
    }>
    contestedFacts: Array<{
        code: string
        public_name: string
        summary: string
        updated_by: string
        domain_slug: string | null
    }>
}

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

function ageDaysFromIso(iso: string | null): number | null {
    if (!iso) return null
    const ts = Date.parse(iso)
    if (!Number.isFinite(ts)) return null
    return Math.max(0, Math.floor((Date.now() - ts) / (24 * 60 * 60 * 1000)))
}

export async function getRepoBindingsStatus(
    sql: Sql,
    git?: GitReader,
    opts: { checkRemote?: boolean; forceRemote?: boolean } = {}
): Promise<RepoBindingStatus[]> {
    if (!git) return []

    const targets: Array<{ slug: string; role: 'source' | 'docs' }> = [
        { slug: DEFAULT_MAIN_REPO, role: 'source' },
        { slug: DEFAULT_DOCS_REPO, role: 'docs' },
    ]
    const { rows: repoRows } = await sql.query<{
        slug: string
        default_branch: string
        bound_ref: string | null
        bound_sha: string | null
    }>(
        `select slug, default_branch, bound_ref, bound_sha
         from repositories
         where slug = any($1::text[])`,
        [targets.map((t) => t.slug)]
    )
    const dbBySlug = new Map(repoRows.map((r) => [r.slug, r]))

    return Promise.all(
        targets.map(async ({ slug, role }) => {
            const dbRow = dbBySlug.get(slug)
            const inspection = await git.inspectRepoBinding(slug, {
                checkRemote: opts.checkRemote,
                forceRemote: opts.forceRemote,
            })
            const boundRef = dbRow?.bound_ref?.trim() || 'HEAD'

            if (!inspection.exists) {
                return {
                    slug,
                    role,
                    exists: false,
                    path: null,
                    isBare: false,
                    defaultBranch: dbRow?.default_branch || inspection.defaultBranch,
                    boundRef,
                    boundSha: dbRow?.bound_sha ?? null,
                    boundDate: null,
                    ageDays: null,
                    originSha: null,
                    originDate: null,
                    remoteSha: null,
                    remoteCheckedAt: null,
                    remoteError: null,
                    freshness: 'missing' as const,
                    staleReasons: ['Repository checkout not configured'],
                }
            }

            const usingOriginRef = Boolean(inspection.originRef && boundRef === inspection.originRef)
            const boundSha = usingOriginRef ? inspection.originSha : inspection.headSha
            const boundDate = usingOriginRef ? inspection.originDate : inspection.headDate
            const ageDays = ageDaysFromIso(boundDate)
            const staleReasons: string[] = []

            if (inspection.remoteSha && boundSha && inspection.remoteSha !== boundSha) {
                staleReasons.push(`Behind origin/${inspection.defaultBranch} (${inspection.remoteSha.slice(0, 7)})`)
            } else if (!inspection.remoteSha && inspection.originSha && boundSha && inspection.originSha !== boundSha) {
                staleReasons.push(
                    `Bound to ${boundRef}, behind local origin/${inspection.defaultBranch} (${inspection.originSha.slice(0, 7)})`
                )
            } else if (!inspection.remoteSha && ageDays !== null && ageDays >= 2) {
                staleReasons.push(`Commit is ${ageDays}d old (remote unchecked)`)
            }

            const freshness: RepoBindingStatus['freshness'] = staleReasons.length > 0 ? 'stale' : 'fresh'
            return {
                slug,
                role,
                exists: true,
                path: inspection.path,
                isBare: inspection.isBare,
                defaultBranch: inspection.defaultBranch,
                boundRef,
                boundSha,
                boundDate,
                ageDays,
                originSha: inspection.originSha,
                originDate: inspection.originDate,
                remoteSha: inspection.remoteSha,
                remoteCheckedAt: inspection.remoteCheckedAt,
                remoteError: inspection.remoteError,
                freshness,
                staleReasons,
            }
        })
    )
}

export async function refreshRepoBinding(
    sql: Sql,
    git: GitReader,
    repoSlug: string
): Promise<RepoBindingStatus> {
    const safeSlug = assertSafeRepoSlug(repoSlug)
    const fetched = await git.fetchRepoOrigin(safeSlug)
    await sql.query(
        `insert into repositories (slug, default_branch, bound_ref, bound_sha, updated_at)
         values ($1, $2, $3, $4, now())
         on conflict (slug) do update set
             default_branch = excluded.default_branch,
             bound_ref = excluded.bound_ref,
             bound_sha = excluded.bound_sha,
             updated_at = now()`,
        [safeSlug, fetched.defaultBranch, fetched.ref, fetched.sha]
    )
    const all = await getRepoBindingsStatus(sql, git, { checkRemote: true })
    const found = all.find((b) => b.slug === safeSlug)
    if (found) return found
    return {
        slug: safeSlug,
        role: safeSlug === DEFAULT_DOCS_REPO ? 'docs' : 'source',
        exists: true,
        path: fetched.inspection.path,
        isBare: fetched.inspection.isBare,
        defaultBranch: fetched.defaultBranch,
        boundRef: fetched.ref,
        boundSha: fetched.sha,
        boundDate: fetched.date,
        ageDays: ageDaysFromIso(fetched.date),
        originSha: fetched.inspection.originSha,
        originDate: fetched.inspection.originDate,
        remoteSha: fetched.inspection.remoteSha,
        remoteCheckedAt: fetched.inspection.remoteCheckedAt,
        remoteError: fetched.inspection.remoteError,
        freshness: 'fresh',
        staleReasons: [],
    }
}

export async function getShellHeaderData(
    sql: Sql,
    jobs: JobScheduler,
    git?: GitReader
): Promise<ShellHeaderData> {
    const [pool, { rows: propRows }, { rows: contestedRows }, { rows: repoRows }, bindings] = await Promise.all([
        jobs.getPoolState(),
        sql.query<{ count: number }>(`select count(*)::int as count from decisions where status = 'proposed'`),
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
                count(f.id) filter (where f.status in ('active', 'contested') and f.fact_type = 'surface')::int as surface_count,
                count(f.id) filter (where f.status in ('active', 'contested'))::int as total_fact_count,
                count(f.id) filter (where f.status = 'active' and f.docs_status = 'miss')::int as miss_count
         from labels l
         left join fact_labels fl on fl.label_id = l.id
         left join facts f on f.id = fl.fact_id
         group by l.id
         having l.tracked = true or count(f.id) filter (where f.status in ('active', 'contested')) > 0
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

async function hydrateFactsWithPins(sql: Sql, factIds: number[], labelId?: number): Promise<Map<number, CatalogFactItem['pin']>> {
    if (factIds.length === 0) return new Map()
    const { rows } = await sql.query<{
        fact_id: string | number
        repo: string
        path: string
        symbol: string
        quote: string
        start_line: number
        end_line: number
        commit_sha: string
    }>(
        `select distinct on (fact_id)
                fact_id, repo, path, symbol, quote, start_line, end_line, commit_sha
         from fact_pins
         where fact_id = any($1::bigint[])
         order by fact_id, id asc`,
        [factIds]
    )
    void labelId
    const map = new Map<number, CatalogFactItem['pin']>()
    for (const r of rows) {
        map.set(Number(r.fact_id), {
            repo: r.repo,
            path: r.path,
            symbol: r.symbol,
            quote: r.quote,
            start_line: r.start_line,
            end_line: r.end_line,
            commit_sha: r.commit_sha,
        })
    }
    return map
}

async function annotateFactsStaleness(
    sql: Sql,
    git: GitReader | undefined,
    facts: CatalogFactItem[]
): Promise<void> {
    if (!git || facts.length === 0) return
    const bindings = await getRepoBindingsStatus(sql, git, { checkRemote: false })
    const mainBinding = bindings.find((b) => b.slug === DEFAULT_MAIN_REPO && b.exists)
    const docsBinding = bindings.find((b) => b.slug === DEFAULT_DOCS_REPO && b.exists)
    const mainSha = mainBinding?.boundSha ?? null
    const docsSha = docsBinding?.boundSha ?? null
    const changedSetCache = new Map<string, Set<string>>()

    const getChangedSet = async (fromSha: string, toSha: string, repo: string): Promise<Set<string>> => {
        const key = `${repo}:${fromSha}..${toSha}`
        const cached = changedSetCache.get(key)
        if (cached) return cached
        const list = await git.listChangedPaths(fromSha, toSha, repo)
        const set = new Set(list)
        changedSetCache.set(key, set)
        return set
    }

    for (const fact of facts) {
        const reasons: string[] = []
        if (mainSha && fact.pin && fact.last_seen_sha !== mainSha) {
            const changed = await getChangedSet(fact.last_seen_sha, mainSha, DEFAULT_MAIN_REPO)
            if (changed.has(fact.pin.path)) {
                reasons.push(
                    `Code changed in ${basename(fact.pin.path)} (${fact.last_seen_sha.slice(0, 7)} -> ${mainSha.slice(0, 7)})`
                )
            }
        }

        if (docsSha && fact.docs_status !== 'unknown') {
            if (fact.docs_path) {
                const exists = await git.fileExistsAtSha(docsSha, fact.docs_path, DEFAULT_DOCS_REPO)
                if (!exists) {
                    reasons.push(
                        `Docs file moved or deleted (${fact.docs_path} missing at ${docsSha.slice(0, 7)})`
                    )
                } else if (!fact.docs_checked_sha) {
                    reasons.push(`Docs checked before SHA tracking (re-check at ${docsSha.slice(0, 7)})`)
                } else if (fact.docs_checked_sha !== docsSha) {
                    const changed = await getChangedSet(fact.docs_checked_sha, docsSha, DEFAULT_DOCS_REPO)
                    if (changed.has(fact.docs_path)) {
                        reasons.push(
                            `Docs updated in ${basename(fact.docs_path)} (${fact.docs_checked_sha.slice(0, 7)} -> ${docsSha.slice(0, 7)})`
                        )
                    }
                }
            } else if (!fact.docs_checked_sha) {
                reasons.push(`Docs coverage checked before SHA tracking (re-check at ${docsSha.slice(0, 7)})`)
            } else if (fact.docs_checked_sha !== docsSha) {
                const changed = await getChangedSet(fact.docs_checked_sha, docsSha, DEFAULT_DOCS_REPO)
                if ([...changed].some((p) => p.startsWith('contents/docs/'))) {
                    reasons.push(
                        `Docs updated since ${fact.docs_checked_sha.slice(0, 7)} (re-check at ${docsSha.slice(0, 7)})`
                    )
                }
            }
        }

        fact.stale_reasons = reasons
        fact.is_stale = reasons.length > 0
    }
}

async function annotateDocChangesStaleness(
    sql: Sql,
    git: GitReader | undefined,
    docChanges: DocChangeRow[]
): Promise<DocChangeItem[]> {
    if (!git || docChanges.length === 0) {
        return docChanges.map((d) => ({ ...d, is_stale: false, stale_reasons: [] }))
    }
    const bindings = await getRepoBindingsStatus(sql, git, { checkRemote: false })
    const docsBinding = bindings.find((b) => b.slug === DEFAULT_DOCS_REPO && b.exists)
    const docsSha = docsBinding?.boundSha ?? null

    return Promise.all(
        docChanges.map(async (d) => {
            const reasons: string[] = []
            if (docsSha && d.target_repo === DEFAULT_DOCS_REPO) {
                const exists = await git.fileExistsAtSha(docsSha, d.target_path, d.target_repo)
                if (!exists) {
                    reasons.push(
                        `Target file moved or deleted (${d.target_path} missing at ${docsSha.slice(0, 7)})`
                    )
                } else if (!d.target_sha) {
                    reasons.push(`Drafted before docs SHA tracking (verify against ${docsSha.slice(0, 7)})`)
                } else if (d.target_sha !== docsSha) {
                    const changed = await git.listChangedPaths(d.target_sha, docsSha, d.target_repo)
                    if (changed.includes(d.target_path)) {
                        reasons.push(
                            `Target file modified since ${d.target_sha.slice(0, 7)} (now ${docsSha.slice(0, 7)})`
                        )
                    }
                }
            }
            return { ...d, is_stale: reasons.length > 0, stale_reasons: reasons }
        })
    )
}

function buildSurfaceGroups(
    allFacts: CatalogFactItem[],
    coverageFilter: 'all' | 'misses' | 'uncovered' | 'stale',
    searchQuery: string
): { groups: SurfaceFactGroup[]; totalMisses: number; totalUncoveredSurfaces: number; totalStale: number } {
    const surfaces = allFacts.filter((f) => f.fact_type === 'surface')
    const byParent = new Map<number, CatalogFactItem[]>()
    for (const f of allFacts) {
        if (f.fact_type !== 'surface' && f.parent_surface_id !== null) {
            const list = byParent.get(f.parent_surface_id) ?? []
            list.push(f)
            byParent.set(f.parent_surface_id, list)
        }
    }

    const q = searchQuery.trim().toLowerCase()
    const rawGroups: SurfaceFactGroup[] = surfaces.map((surface) => {
        const children = byParent.get(surface.id) ?? []
        const items = [surface, ...children]
        const missCount = items.filter((i) => i.docs_status === 'miss').length
        const coveredCount = items.filter((i) => i.docs_status === 'covered').length
        const staleCount = items.filter((i) => i.is_stale).length
        const isUndocumented =
            surface.docs_status === 'miss' && children.every((c) => c.docs_status !== 'covered')
        return { surface, items, missCount, coveredCount, staleCount, isUndocumented }
    })

    const totalMisses = allFacts.filter((f) => f.docs_status === 'miss').length
    const totalUncoveredSurfaces = rawGroups.filter((g) => g.isUndocumented).length
    const totalStale = allFacts.filter((f) => f.is_stale).length

    const filtered = rawGroups
        .map((g) => {
            if (!q) return g
            const surfMatches =
                g.surface.code.toLowerCase().includes(q) ||
                g.surface.public_name.toLowerCase().includes(q) ||
                g.surface.internal_name.toLowerCase().includes(q) ||
                g.surface.summary.toLowerCase().includes(q) ||
                (g.surface.pin?.path.toLowerCase().includes(q) ?? false)
            if (surfMatches) return g
            const matchedItems = g.items.filter(
                (i) =>
                    i.code.toLowerCase().includes(q) ||
                    i.public_name.toLowerCase().includes(q) ||
                    i.summary.toLowerCase().includes(q)
            )
            return matchedItems.length > 0 ? { ...g, items: matchedItems } : null
        })
        .filter((g): g is SurfaceFactGroup => g !== null)
        .filter((g) => {
            if (coverageFilter === 'misses') return g.missCount > 0
            if (coverageFilter === 'uncovered') return g.isUndocumented
            if (coverageFilter === 'stale') return g.staleCount > 0
            return true
        })
        .sort((a, b) => {
            if (coverageFilter === 'stale' && b.staleCount !== a.staleCount) return b.staleCount - a.staleCount
            if (b.missCount !== a.missCount) return b.missCount - a.missCount
            if (Number(b.isUndocumented) !== Number(a.isUndocumented)) {
                return Number(b.isUndocumented) - Number(a.isUndocumented)
            }
            return a.surface.code.localeCompare(b.surface.code)
        })

    return { groups: filtered, totalMisses, totalUncoveredSurfaces, totalStale }
}

export async function getDomainCatalogData(
    sql: Sql,
    opts: {
        domainSlug?: string
        tab?: string
        group?: string
        filter?: string
        kind?: string
        q?: string
        selectedFactCode?: string
        sectionKey?: string
    } = {},
    git?: GitReader
): Promise<DomainCatalogData> {
    const domains = await listDomainsSidebar(sql)
    const activeDomain =
        (opts.domainSlug ? domains.find((d) => d.slug === opts.domainSlug) : undefined) ??
        domains[0] ??
        null

    const defaultTab: DomainCatalogData['tab'] = 'surfaces'
    const rawTab = opts.tab ?? defaultTab
    const tab: DomainCatalogData['tab'] =
        rawTab === 'reference' ||
        rawTab === 'surfaces' ||
        rawTab === 'proposals' ||
        rawTab === 'changelog' ||
        rawTab === 'rules' ||
        rawTab === 'fixes'
            ? rawTab
            : defaultTab

    const groupBy: DomainCatalogData['groupBy'] = opts.group === 'procedure' ? 'procedure' : 'surface'
    const coverageFilter: DomainCatalogData['coverageFilter'] =
        opts.filter === 'misses' || opts.filter === 'uncovered' || opts.filter === 'stale' ? opts.filter : 'all'
    const searchQuery = (opts.q ?? '').trim()
    const kindFilter = opts.kind?.trim() || undefined

    if (!activeDomain) {
        return {
            domains,
            activeDomain: null,
            tab,
            groupBy,
            coverageFilter,
            kindFilter,
            searchQuery,
            kindCounts: [],
            facts: [],
            surfaceGroups: [],
            missCount: 0,
            uncoveredSurfaceCount: 0,
            staleCount: 0,
            selectedFact: null,
            sections: [],
            selectedSection: null,
            sectionBackingFacts: [],
            focusedReferenceFact: null,
            changelog: [],
            rules: [],
            pendingProposals: [],
            domainJobs: { running: 0, queued: 0, paused: false },
            docChanges: [],
        }
    }

    const onlySurfaces = !activeDomain.tracked
    const baseClauses = [`fl.label_id = $1`, `f.status in ('active', 'contested')`]
    const baseParams: unknown[] = [activeDomain.id]
    if (onlySurfaces) {
        baseClauses.push(`f.fact_type = 'surface'`)
    }

    const { rows: kindCountRows } = await sql.query<{ kind: string; count: string | number }>(
        `select f.kind, count(*)::int as count
         from facts f
         join fact_labels fl on fl.fact_id = f.id
         where ${baseClauses.join(' and ')}
         group by f.kind
         order by count desc, f.kind asc`,
        baseParams
    )
    const kindCounts = kindCountRows.map((r) => ({ kind: r.kind, count: Number(r.count) }))

    const factClauses = [...baseClauses]
    const factParams = [...baseParams]
    if (kindFilter) {
        factParams.push(kindFilter)
        factClauses.push(`f.kind = $${factParams.length}`)
    }
    if (onlySurfaces && searchQuery) {
        factParams.push(searchQuery)
        factClauses.push(`(f.search_tsv @@ plainto_tsquery('simple', $${factParams.length}) or f.public_name ilike '%' || $${factParams.length} || '%' or f.code ilike '%' || $${factParams.length} || '%')`)
    }

    const { rows: rawFacts } = await sql.query<{
        id: string | number
        code: string
        canonical_key: string
        fact_type: CatalogFactItem['fact_type']
        parent_surface_id: string | number | null
        parent_surface_code: string | null
        parent_surface_name: string | null
        kind: string
        internal_name: string
        public_name: string
        summary: string
        exposure: CatalogFactItem['exposure']
        release_stage: CatalogFactItem['release_stage']
        is_cloud_only: boolean
        is_plan_gated: boolean
        feature_flags: string[]
        status: string
        docs_status: CatalogFactItem['docs_status']
        docs_path: string | null
        docs_line: number | null
        docs_excerpt: string
        docs_checked_sha: string | null
        last_seen_sha: string
        decision_id: string | null
        decision_title: string | null
    }>(
        `select f.id, f.code, f.canonical_key, f.fact_type, f.parent_surface_id,
                ps.code as parent_surface_code, ps.public_name as parent_surface_name,
                f.kind, f.internal_name, f.public_name,
                f.summary, f.exposure, f.release_stage, f.is_cloud_only, f.is_plan_gated,
                f.feature_flags, f.status, f.docs_status, f.docs_path, f.docs_line, f.docs_excerpt,
                f.docs_checked_sha, f.last_seen_sha, fl.decision_id, d.title as decision_title
         from facts f
         join fact_labels fl on fl.fact_id = f.id
         left join facts ps on ps.id = f.parent_surface_id
         left join decisions d on d.id = fl.decision_id
         where ${factClauses.join(' and ')}
         order by f.fact_type asc, f.code asc
         limit 1000`,
        factParams
    )

    const pinMap = await hydrateFactsWithPins(
        sql,
        rawFacts.map((r) => Number(r.id)),
        activeDomain.id
    )

    const facts: CatalogFactItem[] = rawFacts.map((r) => ({
        ...r,
        id: Number(r.id),
        parent_surface_id: r.parent_surface_id !== null ? Number(r.parent_surface_id) : null,
        is_stale: false,
        stale_reasons: [],
        pin: pinMap.get(Number(r.id)) ?? null,
    }))
    await annotateFactsStaleness(sql, git, facts)

    const {
        groups: surfaceGroups,
        totalMisses: missCount,
        totalUncoveredSurfaces: uncoveredSurfaceCount,
        totalStale: staleCount,
    } = buildSurfaceGroups(facts, coverageFilter, searchQuery)

    const visibleFacts =
        activeDomain.tracked && surfaceGroups.length > 0
            ? surfaceGroups.flatMap((g) => g.items)
            : facts

    const selectedFact =
        (opts.selectedFactCode ? facts.find((f) => f.code === opts.selectedFactCode) : undefined) ??
        visibleFacts.find((f) => f.docs_status === 'miss') ??
        visibleFacts[0] ??
        facts[0] ??
        null

    const [
        { rows: sections },
        { rows: changelogRows },
        allDecisions,
        { rows: docChanges },
        { rows: domJobRows },
        { rows: poolRows },
    ] = await Promise.all([
        sql.query<DocSectionRow>(
            `select * from doc_sections where label_id = $1 order by position asc, section_key asc`,
            [activeDomain.id]
        ),
        sql.query<DomainChangelogRow>(
            `select fc.id, fc.job_run_id, f.code as fact_code, f.public_name as fact_public_name,
                    fc.change_kind, fc.before_state, fc.after_state, fc.changed_by, fc.created_at,
                    fp.path as pin_path, fp.start_line as pin_line
             from fact_changes fc
             join facts f on f.id = fc.fact_id
             join fact_labels fl on fl.fact_id = f.id and fl.label_id = $1
             left join lateral (
                 select path, start_line from fact_pins where fact_id = f.id order by id asc limit 1
             ) fp on true
             order by fc.id desc
             limit 60`,
            [activeDomain.id]
        ),
        listDecisions(sql),
        sql.query<DocChangeRow>(
            `select * from doc_changes where domain_slug = $1 order by id desc limit 40`,
            [activeDomain.slug]
        ),
        sql.query<{ status: string; count: number }>(
            `select status, count(*)::int as count
             from job_runs
             where domain_slug = $1 and status in ('running', 'queued')
             group by status`,
            [activeDomain.slug]
        ),
        sql.query<{ paused: boolean }>(`select paused from worker_pool where id = 1`),
    ])

    const domainJobs = { running: 0, queued: 0, paused: Boolean(poolRows[0]?.paused ?? false) }
    for (const r of domJobRows) {
        if (r.status === 'running') domainJobs.running = Number(r.count)
        if (r.status === 'queued') domainJobs.queued = Number(r.count)
    }

    const rules = allDecisions.filter(
        (d) =>
            d.apply.add_labels?.includes(activeDomain.slug) ||
            d.triggers.labels?.includes(activeDomain.slug) ||
            d.triggers.always
    )
    const pendingProposals = rules.filter(
        (d) => d.status === 'proposed' && !d.triggers.always
    )

    const selectedSection =
        (opts.sectionKey ? sections.find((s) => s.section_key === opts.sectionKey) : undefined) ??
        (opts.selectedFactCode ? sections.find((s) => s.fact_codes.includes(opts.selectedFactCode!)) : undefined) ??
        sections[0] ??
        null

    let sectionBackingFacts: CatalogFactItem[] = []
    if (selectedSection && selectedSection.fact_codes.length > 0) {
        const { rows: secFacts } = await sql.query<{
            id: string | number
            code: string
            canonical_key: string
            fact_type: CatalogFactItem['fact_type']
            parent_surface_id: string | number | null
            parent_surface_code: string | null
            parent_surface_name: string | null
            kind: string
            internal_name: string
            public_name: string
            summary: string
            exposure: CatalogFactItem['exposure']
            release_stage: CatalogFactItem['release_stage']
            is_cloud_only: boolean
            is_plan_gated: boolean
            feature_flags: string[]
            status: string
            docs_status: CatalogFactItem['docs_status']
            docs_path: string | null
            docs_line: number | null
            docs_excerpt: string
            docs_checked_sha: string | null
            last_seen_sha: string
        }>(
            `select f.id, f.code, f.canonical_key, f.fact_type, f.parent_surface_id,
                    ps.code as parent_surface_code, ps.public_name as parent_surface_name,
                    f.kind, f.internal_name, f.public_name,
                    f.summary, f.exposure, f.release_stage, f.is_cloud_only, f.is_plan_gated,
                    f.feature_flags, f.status, f.docs_status, f.docs_path, f.docs_line, f.docs_excerpt,
                    f.docs_checked_sha, f.last_seen_sha
             from facts f
             left join facts ps on ps.id = f.parent_surface_id
             where f.code = any($1::text[])
             order by f.code asc`,
            [selectedSection.fact_codes]
        )
        const secPins = await hydrateFactsWithPins(
            sql,
            secFacts.map((r) => Number(r.id))
        )
        sectionBackingFacts = secFacts.map((r) => ({
            ...r,
            id: Number(r.id),
            parent_surface_id: r.parent_surface_id !== null ? Number(r.parent_surface_id) : null,
            is_stale: false,
            stale_reasons: [],
            decision_id: null,
            decision_title: null,
            pin: secPins.get(Number(r.id)) ?? null,
        }))
    }

    const annotatedDocChanges = await annotateDocChangesStaleness(sql, git, docChanges)

    const focusedReferenceFact =
        (opts.selectedFactCode
            ? sectionBackingFacts.find((f) => f.code === opts.selectedFactCode)
            : undefined) ??
        sectionBackingFacts.find((f) => f.docs_status === 'miss') ??
        sectionBackingFacts[0] ??
        null

    return {
        domains,
        activeDomain,
        tab,
        groupBy,
        coverageFilter,
        kindFilter,
        searchQuery,
        kindCounts,
        facts,
        surfaceGroups,
        missCount,
        uncoveredSurfaceCount,
        staleCount,
        selectedFact,
        sections,
        selectedSection,
        sectionBackingFacts,
        focusedReferenceFact,
        changelog: changelogRows.map((c) => ({
            ...c,
            id: Number(c.id),
            job_run_id: c.job_run_id !== null ? Number(c.job_run_id) : null,
        })),
        rules,
        pendingProposals,
        domainJobs,
        docChanges: annotatedDocChanges,
    }
}

export async function recheckStaleDomainFacts(
    sql: Sql,
    jobs: JobScheduler,
    git: GitReader,
    domainSlug: string,
    actor: string
): Promise<{ domain: string; staleFacts: number; enqueued: JobRunRow[] }> {
    const data = await getDomainCatalogData(sql, { domainSlug, filter: 'stale' }, git)
    if (!data.activeDomain || data.activeDomain.slug !== domainSlug) {
        throw new Error(`Domain "${domainSlug}" does not exist`)
    }
    const staleFacts = data.facts.filter((f) => f.is_stale)
    const stalePaths = [
        ...new Set(staleFacts.map((f) => f.pin?.path).filter((p): p is string => Boolean(p))),
    ].sort()

    const enqueued: JobRunRow[] = []
    for (const p of stalePaths) {
        const count = staleFacts.filter((f) => f.pin?.path === p).length
        enqueued.push(
            await jobs.enqueue(
                'crawl_behavior',
                { domain_slug: domainSlug, path: p, surface_count: count },
                actor,
                {
                    priority: 55,
                    domainSlug,
                    scopeLabel: `${formatDomainName(domainSlug)}: Re-check stale ${basename(p)} (${count} fact${count === 1 ? '' : 's'})`,
                }
            )
        )
    }
    if (enqueued.length > 0) {
        enqueued.push(
            await jobs.enqueue(
                'compile_reference',
                { domain_slug: domainSlug },
                actor,
                {
                    priority: 40,
                    domainSlug,
                    scopeLabel: `${formatDomainName(domainSlug)}: Compile Reference sections`,
                }
            )
        )
    }
    return { domain: domainSlug, staleFacts: staleFacts.length, enqueued }
}

export async function rescanDomainAndFanOut(
    sql: Sql,
    jobs: JobScheduler,
    domainSlug: string,
    actor: string
): Promise<{ domain: { slug: string; tracked: boolean }; enqueued: JobRunRow[] }> {
    const { rows: labelRows } = await sql.query<{ id: string | number; slug: string; tracked: boolean }>(
        `select id, slug, tracked from labels where slug = $1`,
        [domainSlug]
    )
    const label = labelRows[0]
    if (!label) {
        throw new Error(`Domain "${domainSlug}" does not exist`)
    }

    const activeEntrypoints = (await listDecisions(sql, { status: 'active', kind: 'entrypoint' })).filter(
        (d) => d.apply.add_labels?.includes(domainSlug) || d.triggers.labels?.includes(domainSlug)
    )
    const enqueued: JobRunRow[] = []

    for (const ep of activeEntrypoints) {
        const paths = ep.triggers.paths ?? []
        if (paths.length === 0) {
            enqueued.push(
                await jobs.enqueue(
                    'discover_surfaces',
                    { decision_id: ep.id, domain_slug: domainSlug },
                    actor,
                    { priority: 60, domainSlug, scopeLabel: `${ep.id}: ${ep.title}` }
                )
            )
        } else {
            for (const p of paths) {
                enqueued.push(
                    await jobs.enqueue(
                        'discover_surfaces',
                        { decision_id: ep.id, path: p, domain_slug: domainSlug },
                        actor,
                        { priority: 60, domainSlug, scopeLabel: `${ep.id}: ${p}` }
                    )
                )
            }
        }
    }

    if (label.tracked) {
        const trackedOut = await trackDomainAndFanOut(sql, jobs, domainSlug, actor)
        enqueued.push(...trackedOut.enqueued)
    } else if (enqueued.length === 0) {
        enqueued.push(
            await jobs.enqueue(
                'discover_surfaces',
                { domain_slug: domainSlug },
                actor,
                { priority: 60, domainSlug, scopeLabel: `${formatDomainName(domainSlug)}: Discover surfaces` }
            )
        )
    }

    return { domain: { slug: label.slug, tracked: Boolean(label.tracked) }, enqueued }
}

export async function trackDomainAndFanOut(
    sql: Sql,
    jobs: JobScheduler,
    domainSlug: string,
    actor: string
): Promise<{ domain: { slug: string; tracked: boolean }; enqueued: JobRunRow[] }> {
    const { rows: labelRows } = await sql.query<{ id: string | number; slug: string; tracked: boolean }>(
        `update labels set tracked = true, updated_by = $2, updated_at = now()
         where slug = $1
         returning id, slug, tracked`,
        [domainSlug, actor]
    )
    const label = labelRows[0]
    if (!label) {
        throw new Error(`Domain "${domainSlug}" does not exist`)
    }

    const { rows: fileGroups } = await sql.query<{ path: string; surface_count: string | number }>(
        `select fp.path, count(distinct f.id)::int as surface_count
         from facts f
         join fact_labels fl on fl.fact_id = f.id
         join fact_pins fp on fp.fact_id = f.id
         where fl.label_id = $1 and f.status = 'active' and f.fact_type = 'surface'
         group by fp.path
         order by surface_count desc, fp.path asc
         limit 25`,
        [label.id]
    )

    const enqueued: JobRunRow[] = []
    if (fileGroups.length === 0) {
        enqueued.push(
            await jobs.enqueue(
                'crawl_behavior',
                { domain_slug: domainSlug },
                actor,
                {
                    priority: 50,
                    domainSlug,
                    scopeLabel: `${formatDomainName(domainSlug)}: Crawl behavioral facts`,
                }
            )
        )
    } else {
        for (const group of fileGroups) {
            const count = Number(group.surface_count)
            enqueued.push(
                await jobs.enqueue(
                    'crawl_behavior',
                    { domain_slug: domainSlug, path: group.path, surface_count: count },
                    actor,
                    {
                        priority: 50,
                        domainSlug,
                        scopeLabel: `${formatDomainName(domainSlug)}: ${basename(group.path)} (${count} surface${count === 1 ? '' : 's'})`,
                    }
                )
            )
        }
    }

    enqueued.push(
        await jobs.enqueue(
            'compile_reference',
            { domain_slug: domainSlug },
            actor,
            {
                priority: 40,
                domainSlug,
                scopeLabel: `${formatDomainName(domainSlug)}: Compile Reference sections`,
            }
        )
    )

    return { domain: { slug: label.slug, tracked: Boolean(label.tracked) }, enqueued }
}

export async function approveDecisionAndQueue(
    sql: Sql,
    jobs: JobScheduler,
    decisionId: string,
    status: 'proposed' | 'active' | 'rejected' | 'superseded',
    actor: string,
    shouldEnqueue: boolean
): Promise<{ decision: DecisionRow; enqueued: JobRunRow[] }> {
    const decision = await setDecisionStatus(sql, decisionId, status, actor)
    const enqueued: JobRunRow[] = []

    if (shouldEnqueue && status === 'active' && decision.kind === 'entrypoint') {
        const domainSlug = decision.apply.add_labels?.[0] ?? null
        const paths = decision.triggers.paths ?? []
        if (paths.length === 0) {
            enqueued.push(
                await jobs.enqueue(
                    'discover_surfaces',
                    { decision_id: decision.id, ...(domainSlug ? { domain_slug: domainSlug } : {}) },
                    actor,
                    {
                        priority: 60,
                        domainSlug,
                        scopeLabel: `${decision.id}: ${decision.title}`,
                    }
                )
            )
        } else {
            for (const p of paths) {
                enqueued.push(
                    await jobs.enqueue(
                        'discover_surfaces',
                        { decision_id: decision.id, path: p, ...(domainSlug ? { domain_slug: domainSlug } : {}) },
                        actor,
                        {
                            priority: 60,
                            domainSlug,
                            scopeLabel: `${decision.id}: ${p}`,
                        }
                    )
                )
            }
        }
    }

    return { decision, enqueued }
}

export async function getProposalsPageData(
    sql: Sql,
    rawStatus?: string
): Promise<ProposalsPageData> {
    const statusFilter: ProposalsPageData['statusFilter'] =
        rawStatus === 'proposed' ||
        rawStatus === 'active' ||
        rawStatus === 'rejected' ||
        rawStatus === 'superseded' ||
        rawStatus === 'all'
            ? rawStatus
            : 'proposed'

    const [allDecisions, { rows: contestedRows }] = await Promise.all([
        listDecisions(sql),
        sql.query<{
            code: string
            public_name: string
            summary: string
            updated_by: string
            domain_slug: string | null
        }>(
            `select f.code, f.public_name, f.summary, f.updated_by,
                    (select l.slug from fact_labels fl join labels l on l.id = fl.label_id where fl.fact_id = f.id order by l.slug asc limit 1) as domain_slug
             from facts f
             where f.status = 'contested'
             order by f.updated_at desc
             limit 25`
        ),
    ])

    const counts = { proposed: 0, active: 0, rejected: 0, superseded: 0 }
    for (const d of allDecisions) {
        counts[d.status] += 1
    }

    const filtered = statusFilter === 'all' ? allDecisions : allDecisions.filter((d) => d.status === statusFilter)
    const activeDecisions = allDecisions.filter((d) => d.status === 'active')

    const enriched = await Promise.all(
        filtered.map(async (d) => {
            const labels = d.apply.add_labels ?? []
            let matchingFactCount = 0
            if (labels.length > 0) {
                const { rows } = await sql.query<{ count: number }>(
                    `select count(distinct fl.fact_id)::int as count
                     from fact_labels fl
                     join labels l on l.id = fl.label_id
                     where l.slug = any($1::text[])`,
                    [labels]
                )
                matchingFactCount = Number(rows[0]?.count ?? 0)
            }
            const conflictCount = activeDecisions.filter(
                (other) =>
                    other.id !== d.id &&
                    other.priority === d.priority &&
                    ((d.apply.set_exposure &&
                        other.apply.set_exposure &&
                        d.apply.set_exposure !== other.apply.set_exposure) ||
                        (d.apply.set_release_stage &&
                            other.apply.set_release_stage &&
                            d.apply.set_release_stage !== other.apply.set_release_stage))
            ).length
            return { decision: d, matchingFactCount, conflictCount }
        })
    )

    return {
        statusFilter,
        counts,
        decisions: enriched,
        contestedFacts: contestedRows,
    }
}

export async function getSyncPageData(
    sql: Sql,
    jobs: JobScheduler,
    git?: GitReader
): Promise<SyncPageData> {
    const [pool, { rows: repoRows }, allRecent, { rows: propRows }, repoBindings] = await Promise.all([
        jobs.getPoolState(),
        sql.query<{
            slug: string
            default_branch: string
            last_processed_sha: string | null
            updated_at: string | Date
        }>(
            `select slug, default_branch, last_processed_sha, updated_at
             from repositories
             order by case when slug = $1 then 0 else 1 end, updated_at desc
             limit 1`,
            [DEFAULT_MAIN_REPO]
        ),
        jobs.listRecent(100),
        sql.query<{ count: number }>(`select count(*)::int as count from decisions where status = 'proposed'`),
        getRepoBindingsStatus(sql, git, { checkRemote: true }),
    ])

    const repo = repoRows[0]
    const mainBinding = repoBindings.find((b) => b.slug === DEFAULT_MAIN_REPO)
    const ticks = allRecent.filter(
        (j) => j.queue === 'replay_diffs' || j.queue === 'propose_entrypoints'
    )
    const activeTick =
        ticks.find((j) => j.status === 'running') ??
        ticks.find((j) => j.status === 'queued') ??
        null

    const reconcileRunning = allRecent.filter(
        (j) =>
            j.status === 'running' &&
            (j.queue === 'discover_surfaces' || j.queue === 'crawl_behavior')
    ).length
    const reconcileQueued = allRecent.filter(
        (j) =>
            j.status === 'queued' &&
            (j.queue === 'discover_surfaces' || j.queue === 'crawl_behavior')
    ).length
    const compileQueued = allRecent.filter(
        (j) => (j.status === 'queued' || j.status === 'running') && j.queue === 'compile_reference'
    ).length

    return {
        repoSlug: repo?.slug ?? DEFAULT_MAIN_REPO,
        defaultBranch: mainBinding?.defaultBranch ?? repo?.default_branch ?? 'main',
        lastSha: repo?.last_processed_sha ?? null,
        updatedAt: repo?.updated_at ?? null,
        repoBindings,
        pool,
        activeTick,
        ticks: ticks.slice(0, 25),
        reconcileRunning,
        reconcileQueued,
        compileQueued,
        pendingProposals: Number(propRows[0]?.count ?? 0),
    }
}

export async function getWorkQueuePageData(
    sql: Sql,
    jobs: JobScheduler,
    opts: { status?: string; queue?: string; domain?: string; q?: string } = {}
): Promise<WorkQueuePageData> {
    const statusFilter: WorkQueuePageData['statusFilter'] =
        opts.status === 'queued' ||
        opts.status === 'running' ||
        opts.status === 'completed' ||
        opts.status === 'failed' ||
        opts.status === 'cancelled' ||
        opts.status === 'all'
            ? opts.status
            : 'queued'

    const queueFilter =
        opts.queue &&
        (
            [
                'propose_entrypoints',
                'discover_surfaces',
                'crawl_behavior',
                'compile_reference',
                'replay_diffs',
                'draft_docs_fix',
                'daily_dump',
            ] as const
        ).includes(opts.queue as JobQueueName)
            ? (opts.queue as JobQueueName)
            : undefined

    const searchQuery = (opts.q ?? '').trim()

    const [pool, domains, { rows: statusRows }, rawJobList] = await Promise.all([
        jobs.getPoolState(),
        listDomainsSidebar(sql),
        sql.query<{ status: JobStatus; count: number }>(
            `select status, count(*)::int as count from job_runs group by status`
        ),
        jobs.listRecent(100, {
            ...(queueFilter ? { queue: queueFilter } : {}),
            ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        }),
    ])

    const domainFilter =
        opts.domain && domains.some((d) => d.slug === opts.domain) ? opts.domain : undefined

    const qLower = searchQuery.toLowerCase()
    const jobList = rawJobList.filter((j) => {
        if (domainFilter && j.domain_slug !== domainFilter) return false
        if (!qLower) return true
        const hay = `${j.id} ${j.queue} ${j.domain_slug ?? ''} ${j.scope_label} ${j.requested_by}`.toLowerCase()
        return hay.includes(qLower)
    })

    const statusCounts: Record<JobStatus, number> = {
        queued: 0,
        running: 0,
        completed: 0,
        failed: 0,
        cancelled: 0,
    }
    for (const r of statusRows) {
        statusCounts[r.status] = Number(r.count)
    }

    return {
        pool,
        statusFilter,
        queueFilter,
        domainFilter,
        searchQuery,
        domains,
        statusCounts,
        jobs: jobList,
    }
}

export async function getDocChangeDetail(
    sql: Sql,
    domainSlug: string,
    fixId: number,
    git?: GitReader
): Promise<{
    domains: SidebarDomain[]
    docChange: DocChangeItem
    facts: CatalogFactItem[]
} | null> {
    const [domains, { rows }] = await Promise.all([
        listDomainsSidebar(sql),
        sql.query<DocChangeRow>(
            `select * from doc_changes where id = $1 and domain_slug = $2`,
            [fixId, domainSlug]
        ),
    ])
    const rawDocChange = rows[0]
    if (!rawDocChange) return null
    const [docChange] = await annotateDocChangesStaleness(sql, git, [rawDocChange])

    const { rows: rawFacts } = await sql.query<{
        id: string | number
        code: string
        canonical_key: string
        fact_type: CatalogFactItem['fact_type']
        parent_surface_id: string | number | null
        parent_surface_code: string | null
        parent_surface_name: string | null
        kind: string
        internal_name: string
        public_name: string
        summary: string
        exposure: CatalogFactItem['exposure']
        release_stage: CatalogFactItem['release_stage']
        is_cloud_only: boolean
        is_plan_gated: boolean
        feature_flags: string[]
        status: string
        docs_status: CatalogFactItem['docs_status']
        docs_path: string | null
        docs_line: number | null
        docs_excerpt: string
        docs_checked_sha: string | null
        last_seen_sha: string
    }>(
        `select f.id, f.code, f.canonical_key, f.fact_type, f.parent_surface_id,
                ps.code as parent_surface_code, ps.public_name as parent_surface_name,
                f.kind, f.internal_name, f.public_name,
                f.summary, f.exposure, f.release_stage, f.is_cloud_only, f.is_plan_gated,
                f.feature_flags, f.status, f.docs_status, f.docs_path, f.docs_line, f.docs_excerpt,
                f.docs_checked_sha, f.last_seen_sha
         from facts f
         left join facts ps on ps.id = f.parent_surface_id
         where f.code = any($1::text[])
         order by f.code asc`,
        [docChange!.fact_codes]
    )
    const pinMap = await hydrateFactsWithPins(
        sql,
        rawFacts.map((r) => Number(r.id))
    )
    const facts: CatalogFactItem[] = rawFacts.map((r) => ({
        ...r,
        id: Number(r.id),
        parent_surface_id: r.parent_surface_id !== null ? Number(r.parent_surface_id) : null,
        is_stale: false,
        stale_reasons: [],
        decision_id: null,
        decision_title: null,
        pin: pinMap.get(Number(r.id)) ?? null,
    }))
    await annotateFactsStaleness(sql, git, facts)

    return { domains, docChange: docChange!, facts }
}

export async function exportDomainReferenceMarkdown(sql: Sql, domainSlug: string): Promise<string | null> {
    const { rows: labelRows } = await sql.query<{ id: string | number; slug: string }>(
        `select id, slug from labels where slug = $1`,
        [domainSlug]
    )
    if (!labelRows[0]) return null
    const { rows: sections } = await sql.query<DocSectionRow>(
        `select * from doc_sections where label_id = $1 order by position asc, section_key asc`,
        [labelRows[0].id]
    )
    const header = `# ${formatDomainName(domainSlug)} Reference\n`
    if (sections.length === 0) {
        return `${header}\n_No compiled reference sections yet._\n`
    }
    const body = sections.map((s) => `## ${s.heading}\n\n${s.body_md.trim()}`).join('\n\n')
    return `${header}\n${body}\n`
}
