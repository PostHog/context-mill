import type { DomainCatalogData, ShellHeaderData } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'
import { escapeHtml, renderLayout, renderSidebar } from './layout.js'
import { renderGroupedView } from './surface-view.js'
import { renderReferenceTab, renderChangelogTab, renderRulesTab, renderFixesListTab } from './catalog-tabs.js'

function catalogActions(data: DomainCatalogData) {
    const domain = data.activeDomain!
    const name = escapeHtml(formatDomainName(domain.slug))
    const event = domain.tracked ? 'rescan' : 'track'
    const controls =
        domain.tracked && !data.referenceBlocked && data.sections.length > 0
            ? `<a class="btn btn-subtle" href="/api/domains/${domain.slug}/reference.md">Export .md</a>`
            : ''
    return `<div class="actions">${
        data.staleCount
            ? `<form method="post" action="/api/domains/${domain.slug}/recheck-stale">
            <button class="btn btn-subtle">Re-check stale (${data.staleCount})</button></form>`
            : ''
    }
        <form method="post" action="/api/domains/${domain.slug}/${event}">
        <button class="btn ${domain.tracked ? 'btn-subtle' : 'btn-primary'}">${domain.tracked ? 'Rescan' : 'Track'} ${name}</button></form>
        ${controls}</div>`
}

function catalogHeader(data: DomainCatalogData, header: ShellHeaderData) {
    const d = data.activeDomain!
    const pending = data.domainJobs.running + data.domainJobs.queued
    const counts = `${d.surfaceCount.toLocaleString('en-US')} surfaces · ${Math.max(0, d.totalFactCount - d.surfaceCount).toLocaleString('en-US')} fact${d.totalFactCount - d.surfaceCount === 1 ? '' : 's'}`
    const tabs = [
        ['surfaces', 'Surfaces &amp; Facts'],
        ['reference', 'Reference'],
        ['fixes', 'Fixes (' + data.docChanges.length + ')'],
        ['rules', 'Rules (' + data.rules.length + ')'],
        ['changelog', 'Changelog'],
    ]
    const base = '/catalog/' + d.slug
    return `<div class="domain-head">
        <div class="domain-title-row"><h1 class="domain-title">${escapeHtml(formatDomainName(d.slug))}</h1>
        <span class="pill ${d.tracked ? 'pill-tracked' : 'pill-untracked'}">${d.tracked ? 'Tracked' : 'Untracked'}</span>
        <span class="mono muted">${counts}</span>
        ${data.missCount ? `<span class="pill pill-miss">${data.missCount} docs gap${data.missCount === 1 ? '' : 's'}</span>` : ''}
        ${pending ? `<a class="muted" href="/queue?domain=${d.slug}">${data.domainJobs.paused ? 'Paused' : header.llmProvider ? 'Scanning' : 'No model configured'} · ${pending} jobs ↗</a>` : ''}
        </div>${catalogActions(data)}</div>
        <nav class="subtabs">${tabs.map(([tab, title]) => `<a class="subtab${data.tab === tab ? ' active' : ''}" href="${base}?tab=${tab}">${title}</a>`).join('')}</nav>`
}

function catalogBody(data: DomainCatalogData, header: ShellHeaderData) {
    switch (data.tab) {
        case 'rules':
            return renderRulesTab(data.rules)
        case 'reference':
            return renderReferenceTab(data)
        case 'changelog':
            return renderChangelogTab(data)
        case 'fixes':
            return renderFixesListTab(data.activeDomain!.slug, data.docChanges, header.docsBinding)
        default:
            return renderGroupedView(data)
    }
}

export function renderCatalogPage(data: DomainCatalogData, header: ShellHeaderData, examples: string[] = []) {
    const domain = data.activeDomain
    const body = domain
        ? catalogHeader(data, header) + catalogBody(data, header)
        : `<div class="card card-pad"><h1 class="domain-title">No mapped domains yet</h1>
        <p>Track a domain to start discovery. Review candidates in Proposals.</p>
        <div class="actions">${examples
            .map(
                (slug) => `<form method="post" action="/api/domains/${encodeURIComponent(slug)}/track">
            <button class="btn" type="submit">Track ${escapeHtml(formatDomainName(slug))}</button></form>`
            )
            .join('')}</div>
        <div><a href="/proposals" class="btn btn-primary">Open Proposals</a></div></div>`
    return renderLayout(
        'Catalog',
        'catalog',
        header,
        `<div class="shell">${renderSidebar(data.domains, domain?.slug)}<main class="main">${body}</main></div>`
    )
}
