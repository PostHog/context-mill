import { checkedReference } from './catalog-docs.js'
import { VerificationError } from './settlement-schema.js'
import { factsByCode, loadDomainFacts } from './catalog-facts.js'
import { buildSurfaceGroups } from './catalog-groups.js'
import { listDomainsSidebar } from './catalog-shell.js'
import { annotateDocChangesStaleness } from './catalog-staleness.js'
import type { CatalogFactItem, DomainCatalogData, DomainChangelogRow, SidebarDomain } from './catalog-types.js'
import type { Sql } from './db.js'
import { listDecisions } from './decisions.js'
import type { GitReader } from './git.js'
import type { DocChangeRow, DocSectionRow } from './verify.js'

type Options = {
    domainSlug?: string
    tab?: string
    group?: string
    filter?: string
    kind?: string
    q?: string
    selectedFactCode?: string
    sectionKey?: string
    page?: number
}

function domainFilters(options: Options) {
    const tabs = ['surfaces', 'reference', 'changelog', 'rules', 'fixes'] as const
    const filters = ['all', 'misses', 'uncovered', 'stale', 'internal'] as const
    const groupBy: DomainCatalogData['groupBy'] = options.group === 'procedure' ? 'procedure' : 'surface'
    return {
        tab: tabs.find((t) => t === options.tab) ?? tabs[0],
        groupBy,
        coverageFilter: filters.find((f) => f === options.filter) ?? filters[0],
        searchQuery: (options.q ?? '').trim(),
        kindFilter: options.kind?.trim() || undefined,
    }
}

function emptyCatalog(domains: SidebarDomain[], filters: ReturnType<typeof domainFilters>): DomainCatalogData {
    return {
        domains,
        activeDomain: null,
        ...filters,
        kindCounts: [],
        facts: [],
        surfaceGroups: [],
        missCount: 0,
        uncheckedSurfaceCount: 0,
        staleCount: 0,
        internalCount: 0,
        selectedFact: null,
        sections: [],
        selectedSection: null,
        sectionBackingFacts: [],
        focusedReferenceFact: null,
        changelog: [],
        rules: [],
        page: 1,
        pageCount: 1,
        domainJobs: { running: 0, queued: 0, paused: false },
        docChanges: [],
    }
}

async function changeHistory(sql: Sql, id: number) {
    const { rows } = await sql.query<DomainChangelogRow>(
        `with recent as materialized (
            select fc.id, fc.fact_id, fc.job_run_id, f.code as fact_code, f.public_name as fact_public_name,
                   fc.change_kind, fc.before_state, fc.after_state, fc.changed_by, fc.created_at
            from fact_changes fc
            join facts f on f.id = fc.fact_id
            join fact_labels fl on fl.fact_id=f.id and fl.label_id=$1
            left join facts parent on parent.id=f.parent_surface_id
            where f.exposure in ('public','flag_gated')
              and (parent.id is null or parent.exposure in ('public','flag_gated'))
              and coalesce(fc.before_state->>'exposure','public') in ('public','flag_gated')
              and coalesce(fc.after_state->>'exposure','public') in ('public','flag_gated')
            order by fc.id desc limit 60
        )
        select recent.*, fp.path as pin_path, fp.start_line as pin_line from recent
        left join lateral (
            select path, start_line from fact_pins where fact_id=recent.fact_id order by id limit 1
        ) fp on true order by recent.id desc`,
        [id]
    )
    return rows.map((c) => ({
        ...c,
        id: Number(c.id),
        job_run_id: c.job_run_id === null ? null : Number(c.job_run_id),
    }))
}

async function jobCounts(sql: Sql, slug: string) {
    const { rows } = await sql.query<DomainCatalogData['domainJobs']>(
        `select count(*) filter(where status='running')::int as running,
                count(*) filter(where status='queued')::int as queued,
                (select paused from worker_pool where id=1) as paused
          from job_runs where domain_slug=$1 and status in ('running','queued')`,
        [slug]
    )
    return rows[0]!
}

async function domainRules(sql: Sql, slug: string) {
    const rules = (await listDecisions(sql)).filter(
        (d) => d.apply.add_labels?.includes(slug) || d.triggers.labels?.includes(slug) || d.triggers.always
    )
    return { rules: rules.filter((d) => d.status === 'active') }
}

function focus(facts: CatalogFactItem[], code?: string) {
    return (
        facts.find((f) => f.code === code) ??
        facts.find((f) => f.docs_status === 'miss' || f.has_conflict) ??
        facts[0] ??
        null
    )
}

async function references(sql: Sql, domain: SidebarDomain, opts: Options, git?: GitReader) {
    let sections: DocSectionRow[] = []
    let referenceBlocked = false
    try {
        sections = (await checkedReference(sql, domain.slug, domain.id)).sections
    } catch (error) {
        if (!(error instanceof VerificationError)) throw error
        referenceBlocked = true
    }
    const selectedSection =
        sections.find((s) => s.section_key === opts.sectionKey) ??
        sections.find((s) => opts.selectedFactCode && s.fact_codes.includes(opts.selectedFactCode)) ??
        sections[0] ??
        null
    const sectionBackingFacts = await factsByCode(sql, selectedSection?.fact_codes ?? [], git)
    return {
        sections,
        referenceBlocked,
        selectedSection,
        sectionBackingFacts,
        focusedReferenceFact: focus(sectionBackingFacts, opts.selectedFactCode),
    }
}

async function drafts(sql: Sql, slug: string, git?: GitReader) {
    const { rows } = await sql.query<DocChangeRow>(
        'select * from doc_changes where domain_slug=$1 order by id desc limit 40',
        [slug]
    )
    return annotateDocChangesStaleness(sql, git, rows)
}

export async function getDomainCatalogData(sql: Sql, opts: Options = {}, git?: GitReader): Promise<DomainCatalogData> {
    const domains = await listDomainsSidebar(sql)
    const activeDomain = domains.find((d) => d.slug === opts.domainSlug) ?? domains[0]
    const filters = domainFilters(opts)
    if (!activeDomain) return emptyCatalog(domains, filters)
    const { id, slug } = activeDomain
    const [{ allFacts, kindCounts }, reference, changelog, rules, docChanges, domainJobs] = await Promise.all([
        loadDomainFacts(sql, activeDomain, filters.searchQuery, filters.kindFilter, git),
        references(sql, activeDomain, opts, git),
        filters.tab === 'changelog' ? changeHistory(sql, id) : [],
        domainRules(sql, slug),
        drafts(sql, slug, git),
        jobCounts(sql, slug),
    ])
    const view = buildSurfaceGroups(allFacts, filters.coverageFilter, filters.searchQuery)
    const selectedIndex = view.surfaceGroups.findIndex(
        (g) => g.surface.code === opts.selectedFactCode || g.items.some((f) => f.code === opts.selectedFactCode)
    )
    const size = 40
    const pageCount = Math.max(1, Math.ceil(view.surfaceGroups.length / size))
    const page =
        selectedIndex < 0
            ? Math.min(pageCount, Math.max(1, Math.trunc(opts.page || 1)))
            : 1 + Math.floor(selectedIndex / size)
    const surfaceGroups = view.surfaceGroups.slice((page - 1) * size, page * size)
    const visible = surfaceGroups.flatMap((g) => g.items)
    const selectedFact =
        surfaceGroups.find((g) => g.surface.code === opts.selectedFactCode)?.surface ??
        focus(visible, opts.selectedFactCode)
    return {
        domains,
        activeDomain,
        ...filters,
        kindCounts,
        ...view,
        surfaceGroups,
        page,
        pageCount,
        selectedFact,
        ...reference,
        changelog,
        ...rules,
        domainJobs,
        docChanges,
    }
}
