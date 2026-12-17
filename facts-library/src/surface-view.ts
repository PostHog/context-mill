import { basename } from 'node:path'
import type { CatalogFactItem, DomainCatalogData, SurfaceFactGroup } from './catalog-types.js'
import { escapeHtml } from './layout.js'
import { renderGatesAndStage, coverageDotClass, coverageBadgeHtml, renderPerFactSidebar } from './fact-view.js'

function buildCatalogHref(
    domainSlug: string,
    opts: {
        tab?: string
        group?: string
        filter?: string
        kind?: string
        q?: string
        fact?: string
    }
): string {
    const qs = new URLSearchParams()
    if (opts.tab) qs.set('tab', opts.tab)
    if (opts.group && opts.group !== 'surface') qs.set('group', opts.group)
    if (opts.filter && opts.filter !== 'all') qs.set('filter', opts.filter)
    if (opts.kind) qs.set('kind', opts.kind)
    if (opts.q) qs.set('q', opts.q)
    if (opts.fact) qs.set('fact', opts.fact)
    const str = qs.toString()
    return `/catalog/${encodeURIComponent(domainSlug)}${str ? `?${str}` : ''}`
}

function factRow(data: DomainCatalogData, f: CatalogFactItem) {
    const selected = data.selectedFact?.code === f.code
    const href = buildCatalogHref(data.activeDomain!.slug, {
        tab: 'surfaces',
        group: data.groupBy,
        filter: data.coverageFilter,
        q: data.searchQuery,
        fact: f.code,
    })
    const claim = f.summary || (f.internal_name !== f.public_name ? f.internal_name : f.public_name)
    return `<a class="fact-row${selected ? ' selected' : ''}" href="${href}#evidence">
        <span class="${coverageDotClass(f)}"></span><span class="mono">${escapeHtml(f.code)}</span>
        <span class="fact-claim">${escapeHtml(claim)}</span>${coverageBadgeHtml(f)}</a>`
}

function surfaceCard(data: DomainCatalogData, g: SurfaceFactGroup) {
    const s = g.surface
    const name = escapeHtml(s.public_name)
    const pin = s.pin ? escapeHtml(basename(s.pin.path) + ':' + s.pin.start_line) : ''
    const controls = g.missCount
        ? `<span class="pill pill-miss">${g.missCount} ${g.missCount === 1 ? 'gap' : 'gaps'}</span>`
        : g.coveredCount
          ? `<span class="pill pill-covered">${g.coveredCount} covered</span>`
          : ''
    const children = g.items.filter((f) => f.code !== s.code)
    const showParent = s.summary || s.docs_status !== 'unknown' || s.is_stale || s.has_conflict
    const selected = data.selectedFact?.code === s.code
    const href = buildCatalogHref(data.activeDomain!.slug, {
        tab: 'surfaces',
        filter: data.coverageFilter,
        q: data.searchQuery,
        fact: s.code,
    })
    return `<section class="surf-card${g.missCount ? ' has-miss' : ''}">
        <div class="surf-head${selected && !showParent ? ' active-surface' : ''}">
        <a href="${href}#evidence" class="surf-head-left" title="Inspect ${name}">
        <span class="surface-id">${escapeHtml(s.code)}</span>
        <span class="surf-name">${name}</span> <span class="pill pill-unknown">${escapeHtml(s.kind)}</span>
        <span class="surf-pin">${pin}</span>${renderGatesAndStage(s)}</a>${controls}</div>
        ${showParent || children.length ? `<div class="fact-rows">${(showParent ? g.items : children).map((f) => factRow(data, f)).join('')}</div>` : ''}
        </section>`
}

function procedureGroups(data: DomainCatalogData) {
    const entries = data.surfaceGroups.flatMap((g) => g.items)
    const names = ['prerequisite', 'procedure', 'behavior', 'surface'] as const
    return names
        .map((type) => {
            const rows = entries.filter((f) => f.fact_type === type)
            if (!rows.length) return ''
            return `<section class="surf-card"><div class="surf-head"><strong>${type.charAt(0).toUpperCase() + type.slice(1)}s</strong>
            <span class="muted">${rows.length}</span></div>${rows.map((f) => factRow(data, f)).join('')}</section>`
        })
        .join('')
}

function groupNav(data: DomainCatalogData) {
    const slug = data.activeDomain!.slug
    const { page, pageCount } = data
    if (pageCount === 1) return ''
    const link = (n: number) =>
        buildCatalogHref(slug, {
            tab: 'surfaces',
            group: data.groupBy,
            filter: data.coverageFilter,
            q: data.searchQuery,
        }) +
        '&amp;page=' +
        n
    return `<div class="toolbar">${page > 1 ? `<a class="btn" href="${link(page - 1)}">Previous</a>` : ''}
        <span class="muted">Page ${page} of ${pageCount}</span>
        ${page < pageCount ? `<a class="btn" href="${link(page + 1)}">Next</a>` : ''}</div>`
}

export function renderGroupedView(data: DomainCatalogData): string {
    const domain = data.activeDomain!
    const currentPath = buildCatalogHref(domain.slug, {
        tab: 'surfaces',
        group: data.groupBy,
        filter: data.coverageFilter,
        q: data.searchQuery,
        fact: data.selectedFact?.code,
    })
    const cardsHtml =
        (data.groupBy === 'procedure'
            ? procedureGroups(data)
            : data.surfaceGroups.map((g) => surfaceCard(data, g)).join('')) ||
        '<div class="card empty">No matches in this domain.</div>'
    const baseHref = '/catalog/' + domain.slug
    return `<div class="split">
  <div class="surface-stack">
    <div class="card">
      <div class="toolbar">
        <div class="chips">
          <a class="chip${data.groupBy === 'surface' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: 'surface', filter: data.coverageFilter, q: data.searchQuery })}">By Surface</a>
          <a class="chip${data.groupBy === 'procedure' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: 'procedure', filter: data.coverageFilter, q: data.searchQuery })}">By Procedure</a>
          <span style="width:1px;height:16px;background:var(--border);margin:0 4px;"></span>
          <a class="chip${data.coverageFilter === 'all' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'all', q: data.searchQuery })}">All ${data.kindCounts.reduce((n, k) => n + k.count, 0)}</a>
          <a class="chip${data.coverageFilter === 'misses' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'misses', q: data.searchQuery })}">Gaps (${escapeHtml(data.missCount)})</a>
          <a class="chip${data.coverageFilter === 'uncovered' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'uncovered', q: data.searchQuery })}" title="Surfaces without a docs check on them or their facts">Unchecked (${escapeHtml(data.uncheckedSurfaceCount)})</a>
          ${data.staleCount > 0 || data.coverageFilter === 'stale' ? `<a class="chip${data.coverageFilter === 'stale' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'stale', q: data.searchQuery })}">Stale (${escapeHtml(data.staleCount)})</a>` : ''}
          ${data.internalCount > 0 || data.coverageFilter === 'internal' ? `<a class="chip${data.coverageFilter === 'internal' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'internal', q: data.searchQuery })}">Internal (${escapeHtml(data.internalCount)})</a>` : ''}
        </div>
        <div class="actions">
          <form class="inline-act" method="get" action="${baseHref}">
            <input type="hidden" name="tab" value="surfaces" />
            ${data.groupBy !== 'surface' ? `<input type="hidden" name="group" value="${escapeHtml(data.groupBy)}" />` : ''}
            ${data.coverageFilter !== 'all' ? `<input type="hidden" name="filter" value="${escapeHtml(data.coverageFilter)}" />` : ''}
            <input class="search-input" style="width:170px;padding:4px 8px;" type="search" name="q" value="${escapeHtml(data.searchQuery)}" placeholder="Filter surfaces or facts..." />
          </form>
        </div>
      </div>
    </div>
    ${cardsHtml}${groupNav(data)}
  </div>
  ${renderPerFactSidebar(data.selectedFact, domain.slug, currentPath)}
</div>`
}
