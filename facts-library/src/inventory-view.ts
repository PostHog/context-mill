import { decisionDigest } from './discovery.js'
import type { CandidateRow, listCandidates } from './discovery.js'
import { formatDomainName } from './catalog.js'
import { escapeHtml as h } from './render.js'
import type { Scope } from './inventory.js'

type Page = Awaited<ReturnType<typeof listCandidates>>
export type DomainSummary = {
    domain_slug: string
    source_sha: string
    total: number
    pending: number
    issues: string[]
}

function decisionForm(row: CandidateRow, slug: string, sha: string) {
    const proposed = row.suggestion
    return `${row.rationale ? `<div class="meta-box"><strong>Previous review note</strong><div>${h(row.rationale)}</div></div>` : ''}${
        proposed
            ? `<div class="suggestion"><strong>Suggestion · ${h(proposed.disposition)}</strong>
        <div>${h(proposed.rationale)}</div>${proposed.feature_flags?.length ? 'Flags · ' + h(proposed.feature_flags.join(', ')) : ''}
            <form method="post" action="/api/inventory/${h(slug)}/accept">
            <input type="hidden" name="key" value="${h(row.identity)}">
            <input type="hidden" name="sha" value="${h(sha)}">
            <input type="hidden" name="review" value="${decisionDigest(row)}">
            <button class="btn btn-primary" type="submit">${['public', 'flag_gated'].includes(proposed.disposition) ? 'Approve and check docs' : 'Approve suggestion'}</button>
            </form></div>`
            : ''
    }
        <form method="post" action="/api/inventory/${h(slug)}/decision">
        <input type="hidden" name="key" value="${h(row.identity)}"><input type="hidden" name="sha" value="${h(sha)}">
        <div class="review-fields">
        <label>Access<select class="select-input" name="disposition" required>
            <option value="">Choose who can use it</option>
            <option value="public">Public</option><option value="flag_gated">Feature flag</option>
            <option value="staff_only">Staff only</option><option value="internal">Internal</option>
            <option value="excluded">Exclude duplicate or wiring</option>
            <option value="pending">Keep pending · more evidence needed</option></select></label>
        <label>Display name<input class="search-input" name="public_name" value="${h(proposed?.public_name ?? row.details.name)}"></label>
        <label>Feature flags, if any<input name="flags" class="search-input" value="${h(proposed?.feature_flags?.join(', '))}"></label>
        </div>
        <div class="actions"><label><input type="checkbox" name="cloud" style="width:auto"> Cloud only</label>
        <label><input type="checkbox" name="plan" style="width:auto"> Plan required</label></div>
        <label>How do you know?<textarea name="rationale" minlength="8" required rows="2" class="search-input" placeholder="Describe the evidence or what still needs checking."></textarea></label>
        <div><button class="btn btn-primary">Save decision</button></div></form>`
}

type View = { filter: string; after: string; q: string; key: string }
const display = (slug: string) => h(formatDomainName(slug))
const count = (n: number) => n.toLocaleString('en-US')
const label = (s: string) =>
    ({
        pending: 'Review',
        flag_gated: 'Flag gated',
        public: 'Public',
        internal: 'Internal',
        staff_only: 'Staff only',
        excluded: 'Excluded',
    })[s] ?? s

function sidebar(domains: DomainSummary[], slug?: string) {
    const links = domains.map(
        (
            d
        ) => `<a class="side-item${slug === d.domain_slug ? ' active' : ''}" href="/proposals/surfaces/${h(d.domain_slug)}" data-domain-item="${display(d.domain_slug)}">
        <span class="side-left"><span class="${d.issues.length ? 'dot-err' : d.pending ? 'dot-warn' : 'dot-ok'}"></span>${display(d.domain_slug)}</span>
        <span class="side-count">${count(d.total)}</span></a>`
    )
    return `<aside class="sidebar">
        <a href="/proposals" class="side-item"><strong>← All proposals</strong></a>
        <input type="search" class="search-input" placeholder="Filter domains…" aria-label="Filter domains" data-domain-filter>
        <div><div class="tier-title">Surface proposals (${domains.length})</div>${links.join('')}</div>
        <a class="btn btn-sm btn-subtle" href="/proposals/surfaces">+ Map a domain</a>
        <a class="side-item muted" href="/reviews">Verification queue →</a>
    </aside>`
}

export function renderInventoryIndex(domains: DomainSummary[], examples: Record<string, Scope>) {
    const rows = Object.keys(examples).map((name) => {
        const saved = domains.find((d) => d.domain_slug === name)
        const action = saved
            ? `<a class="btn btn-sm" href="/proposals/surfaces/${h(name)}">Inspect →</a>`
            : `<form method="post" action="/api/inventory"><input type="hidden" name="example" value="${h(name)}">
              <button class="btn btn-sm" aria-label="Scan ${display(name)}">Scan</button></form>`
        return `<div class="scope-row"><strong>${display(name)}</strong>
            <span class="muted">${saved ? count(saved.total) + ' candidates' : examples[name]!.roots.length + ' sources'}</span>${action}</div>`
    })
    return `<div class="shell review-shell">${sidebar(domains)}<main class="main">
        <div><h1 class="domain-title">Map a domain</h1><div class="domain-sub">Choose where to look. Check each entry against its source before it appears in the catalog.</div></div>
        <div class="split">
        <section class="card"><div class="toolbar"><strong>Saved scopes</strong><span class="muted">${rows.length} available</span></div>
            ${rows.join('') || '<div class="empty">No saved scopes. Add a file or folder to start.</div>'}</section>
        <aside class="drawer"><strong>Start from source</strong>
            <form class="scope-form" method="post" action="/api/inventory">
            <label>Domain name<input name="domain" class="search-input" placeholder="My domain" required maxlength="80"></label>
            <label>File or folder paths<textarea name="paths" rows="3" class="search-input mono" placeholder="One repository path per line"></textarea></label>
            <details><summary>Advanced scope</summary>
            <p class="muted">A JSON scope replaces the paths above.</p>
            <textarea class="search-input mono" name="scope" rows="6" aria-label="Scope JSON" placeholder='{"roots":[{"path":"src/actions.ts","symbols":["ACTIONS"]}]}'></textarea></details>
            <button class="btn btn-primary">Find candidates</button></form></aside>
        </div></main></div>`
}

function inspector(row: CandidateRow, slug: string, sha: string, tracked: boolean) {
    const c = row.details
    const code = c.quote
        .split('\n')
        .map((l, i) => `<span class="ln">${i + c.start_line}</span>${h(l)}`)
        .join('\n')
    return `<aside class="drawer review-inspector" id="inspect">
        <div class="domain-title-row"><strong>${h(row.public_name ?? c.name)}</strong><span class="pill pill-unknown">${h(c.kind)}</span></div>
        <div class="muted mono">${h(c.path)}#${c.start_line}</div>
        <div class="meta-box"><div class="meta-title">Source · ${h(sha.slice(0, 8))}</div><pre class="codebox">${code}</pre></div>
        ${c.input ? `<div class="meta-box"><div class="meta-title">Generated from ${h(c.input.path)}#${c.input.start_line}</div><pre class="codebox">${h(c.input.quote)}</pre></div>` : ''}
        ${
            row.comparison
                ? `<div class="meta-box"><strong>Check this comparison</strong><p>${h(row.comparison)}</p>
            <a class="btn" href="/proposals/surfaces/${h(slug)}/comparison?key=${encodeURIComponent(row.identity)}">Review related suggestions</a></div>`
                : ''
        }
        ${c.hints.length ? `<div class="muted">${h(c.hints.join(' · '))}</div>` : ''}
        ${
            row.disposition === 'pending'
                ? tracked
                    ? decisionForm(row, slug, sha)
                    : '<p>Track this domain before saving access decisions.</p>'
                : `
            <div class="kv"><span class="muted">Access</span><strong>${h(label(row.disposition))}</strong></div>
            <div>${h(row.rationale)}</div>
            ${row.code ? `<div class="actions"><a class="btn" href="/proof/${h(row.code)}">Inspect evidence</a><a class="btn btn-subtle" href="/catalog/${h(slug)}?${['internal', 'staff_only'].includes(row.disposition) ? 'filter=internal&amp;' : ''}fact=${h(row.code)}">View in catalog</a></div>` : ''}`
        }
        <a class="mobile-back" href="#results">Back to registrations ↑</a></aside>`
}

function table(page: Page, slug: string, v: View) {
    const selected = page.items.find((r) => r.identity === v.key) ?? page.items[0]
    const href = (params: Partial<View>) =>
        '/proposals/surfaces/' + slug + '?' + h(new URLSearchParams({ ...v, key: '', ...params }).toString())
    const tabs = [
        ['', 'All ' + count(page.total)],
        ['pending', 'Pending ' + count(page.pending)],
        ['comparisons', 'Docs comparisons'],
        ['public', 'Public'],
        ['flag_gated', 'Gated'],
        ['hidden', 'Hidden ' + count(page.excluded)],
    ]
    const rows = page.items.map((r) => {
        const d = r.details,
            active = r === selected
        const tone =
            r.disposition === 'public'
                ? 'active'
                : r.disposition === 'pending'
                  ? 'warn'
                  : r.disposition === 'flag_gated'
                    ? 'info'
                    : 'unknown'
        return `<a class="inv-row${active ? ' current' : ''}" ${active ? 'aria-current="true"' : ''} href="${href({ key: r.identity })}#inspect">
          <div><strong>${h(r.public_name ?? d.name)}</strong>${r.public_name && r.public_name !== d.name ? `<div class="muted mono">${h(d.name)}</div>` : ''}</div>
          <span class="mono muted">${h(d.kind)}</span>
          <span class="mono inv-source">${h(d.path.split('/').at(-1))}:${d.start_line}</span>
          <span><span class="pill pill-${tone}">${h(r.suggestion ? 'Suggested' : label(r.disposition))}</span></span>
        </a>`
    })
    return `<div class="split"><section class="card" id="results">
        <div class="toolbar">
        <div class="chips">${tabs.map(([filter, title]) => `<a class="chip${filter === v.filter ? ' active' : ''}" href="${href({ filter, after: '' })}">${title}</a>`).join('')}</div>
        <form><input type="hidden" name="filter" value="${h(v.filter)}"><input type="search" name="q" aria-label="Search registrations" class="search-input" value="${h(v.q)}" placeholder="Filter names or paths…"></form>
        </div>
        <div class="inv-row inv-head"><span>Registration</span><span>Kind</span><span>Source</span><span>Access</span></div>
        ${rows.join('') || `<div class="empty">No matches. <a class="btn btn-sm" href="/proposals/surfaces/${h(slug)}">Show all</a></div>`}
        ${
            page.next_after || v.after
                ? `<div class="toolbar">
          <a href="${href({ after: '' })}">First page</a>${page.next_after ? `<a class="btn btn-sm" href="${href({ after: page.next_after })}">Next page →</a>` : ''}</div>`
                : ''
        }
        </section>${selected ? inspector(selected, slug, page.source_sha, page.tracked) : ''}</div>`
}

export function renderInventory(
    slug: string,
    page: Page,
    v: View,
    scope: Scope,
    provider: string | null,
    domains: DomainSummary[]
) {
    return `<div class="shell review-shell">${sidebar(domains, slug)}<main class="main">
        <div class="domain-head"><div>
            <div class="domain-title-row"><h1 class="domain-title">${display(slug)}</h1>
            <span class="pill pill-${page.incomplete ? 'warn' : 'active'}">${count(page.settled)} / ${count(page.total)} reviewed</span>
            ${page.pending ? `<span class="muted">${count(page.pending)} pending</span>` : ''}</div>
            <div class="domain-sub">Select a registration to check its access and source. Counts cover the configured sources.</div>
        </div><div class="actions">
        ${!page.tracked ? `<form method="post" action="/api/domains/${h(slug)}/track"><button class="btn btn-primary">Track ${display(slug)}</button></form>` : provider && page.pending ? `<form method="post" action="/api/inventory/${h(slug)}/suggest"><button class="btn">Suggest access</button></form>` : ''}
        ${
            page.tracked && provider && page.pending
                ? `<form method="post" action="/api/inventory/${h(slug)}/retry">
         <button class="btn btn-subtle">Retry rejected batches</button></form>`
                : ''
        }
        ${page.settled > page.excluded ? `<a href="/catalog/${h(slug)}" class="btn">View catalog ↗</a>` : ''}</div></div>
        <div class="subtabs"><a class="subtab active" href="/proposals/surfaces/${h(slug)}">Surface proposals</a>

            <details class="scope-editor"><summary>Sources (${scope.roots.length})</summary>
              <form class="scope-form card card-pad" method="post" action="/api/inventory"><input type="hidden" name="domain" value="${h(slug)}">
                <strong>Source files and selectors</strong>
                <textarea class="mono search-input" name="scope" rows="12" aria-label="Configured sources">${h(JSON.stringify(scope, null, 2))}</textarea>
                <div class="actions">
                    <button class="btn">Rescan sources</button>
                    <button class="btn btn-subtle" type="button" data-copy="Use find_sources and list_candidates via MCP to check for missing entry points in ${h(slug)}. Propose additional sources with evidence and leave uncertain access pending.">Copy discovery prompt</button>
                </div>
              </form></details>
        </div>
        ${page.issues.map((i) => `<div class="meta-box" style="color:var(--err)">${h(i)}</div>`).join('')}
        ${table(page, slug, v)}</main></div>`
}
