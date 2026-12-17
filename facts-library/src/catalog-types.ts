import type { DecisionRow } from './decisions.js'
import type { JobQueueName, JobRunRow, JobStatus, PoolState } from './jobs.js'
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
    needs_recheck?: boolean
    docs_stale?: boolean
    has_conflict?: boolean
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
    unchecked: boolean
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
    referenceBlocked?: boolean
    domains: SidebarDomain[]
    activeDomain: SidebarDomain | null
    tab: 'surfaces' | 'reference' | 'changelog' | 'rules' | 'fixes'
    groupBy: 'surface' | 'procedure'
    coverageFilter: 'all' | 'misses' | 'uncovered' | 'stale' | 'internal'
    kindFilter: string | undefined
    searchQuery: string
    kindCounts: Array<{ kind: string; count: number }>
    facts: CatalogFactItem[]
    surfaceGroups: SurfaceFactGroup[]
    missCount: number
    uncheckedSurfaceCount: number
    staleCount: number
    internalCount: number
    selectedFact: CatalogFactItem | null
    sections: DocSectionRow[]
    selectedSection: DocSectionRow | null
    sectionBackingFacts: CatalogFactItem[]
    focusedReferenceFact: CatalogFactItem | null
    changelog: DomainChangelogRow[]
    rules: DecisionRow[]
    page: number
    pageCount: number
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
