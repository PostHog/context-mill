import { ruleSummary } from './rule-summary.js'
import { basename } from 'node:path'
import type { DocChangeItem, DomainCatalogData, RepoBindingStatus } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'
import type { DecisionRow } from './decisions.js'
import { escapeHtml, renderInlineMarkdown } from './layout.js'

export function renderReferenceTab(data: DomainCatalogData): string {
    const domain = data.activeDomain!
    if (data.referenceBlocked) {
        return '<div class="card empty">Reference paused. Recheck the source and access conditions, then compile again.</div>'
    }
    if (data.sections.length === 0) {
        return `<div class="card"><div class="empty">No compiled Reference sections yet. Wait for <span class="mono">Compile Reference</span> in <a href="/queue" style="text-decoration:underline;">Queue</a> or settle sections via <span class="mono">POST /mcp</span>.</div></div>`
    }

    const sectionsHtml = data.sections
        .map((s) => {
            const cleanBody = s.body_md.replace(/<!--[\s\S]*?-->\s*/g, '').trim()
            return `<section class="doc-sec">
  <div class="sec-head">
    <h2 class="sec-title">${escapeHtml(s.heading)}</h2>
    <span class="mono muted">${escapeHtml(s.fact_codes.length)} cited fact${s.fact_codes.length === 1 ? '' : 's'}</span>
  </div>
  <div class="sec-body">${renderInlineMarkdown(cleanBody)}</div>
</section>`
        })
        .join('')

    return `<div class="card">
  <div class="toolbar">
    <div><strong>Compiled Reference</strong> <span class="muted">· Clean read and export view assembled from verified facts</span></div>
    <a class="btn btn-subtle btn-sm" href="/api/domains/${encodeURIComponent(domain.slug)}/reference.md">Download .md</a>
  </div>
  ${sectionsHtml}
</div>`
}

export function renderChangelogTab(data: DomainCatalogData): string {
    const domain = data.activeDomain!
    const rowsHtml =
        data.changelog.length === 0
            ? `<tr><td colspan="5" class="empty">No fact changes recorded for ${escapeHtml(formatDomainName(domain.slug))} yet.</td></tr>`
            : data.changelog
                  .map((c) => {
                      const beforeSummary =
                          c.before_state && typeof c.before_state.summary === 'string' && c.before_state.summary
                              ? c.before_state.summary
                              : c.before_state && typeof c.before_state.status === 'string'
                                ? `status: ${c.before_state.status}`
                                : 'new'
                      const afterSummary =
                          c.after_state && typeof c.after_state.summary === 'string' && c.after_state.summary
                              ? c.after_state.summary
                              : c.after_state && typeof c.after_state.status === 'string'
                                ? `status: ${c.after_state.status}`
                                : c.fact_public_name
                      const pinText = c.pin_path ? `${basename(c.pin_path)}:${c.pin_line ?? 1}` : ''
                      const ts = new Date(c.created_at).toISOString().replace('T', ' ').slice(0, 16)
                      return `<tr>
  <td class="mono"><strong>${escapeHtml(c.fact_code)}</strong>${pinText ? `<div class="muted">${escapeHtml(pinText)}</div>` : ''}</td>
  <td><span class="pill pill-${escapeHtml(c.change_kind)}">${escapeHtml(c.change_kind)}</span></td>
  <td class="detail" style="font-size:12px;">${escapeHtml(c.change_kind === 'added' ? afterSummary : `${beforeSummary} -> ${afterSummary}`)}</td>
  <td class="mono muted pin">${escapeHtml(ts)}</td>
  <td class="pin">
    <a class="btn btn-sm" href="/proof/${escapeHtml(c.fact_code)}">Inspect evidence</a>
  </td>
</tr>`
                  })
                  .join('')

    return `<div class="card">
  <div class="toolbar">
    <div><strong>Fact Change History</strong></div>
    <span class="pill pill-info">${escapeHtml(data.changelog.length)} events</span>
  </div>
  <table>
    <thead><tr><th>Fact</th><th>Change</th><th>Before &rarr; After</th><th>Updated (UTC)</th><th>Action</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
}

export function renderRulesTab(rules: DecisionRow[]): string {
    const rowsHtml =
        rules.length === 0
            ? `<tr><td colspan="4" class="empty">No Decisions target this domain yet.</td></tr>`
            : rules
                  .map(
                      (d) => `<tr>
  <td class="mono"><strong>${escapeHtml(d.id)}</strong><div class="muted">p${escapeHtml(d.priority)} · ${escapeHtml(d.kind)}</div></td>
  <td><strong>${escapeHtml(d.title)}</strong><div class="muted">${escapeHtml(d.scope_summary)}</div></td>
  <td class="mono detail">${ruleSummary(d)}</td>
  <td><span class="pill pill-${escapeHtml(d.status)}">${escapeHtml(d.status)}</span></td>
</tr>`
                  )
                  .join('')

    return `<div class="card">
  <div class="toolbar">
    <strong>Triggered Decisions governing this domain</strong>
    <a class="btn btn-subtle btn-sm" href="/proposals">Open Proposals</a>
  </div>
  <table>
    <thead><tr><th>ID</th><th>Rule</th><th>Conditions and effects</th><th>Status</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
}

export function renderStaleDocsNotice(docsBinding: RepoBindingStatus | null, redirectPath: string): string {
    if (!docsBinding || docsBinding.freshness !== 'stale') return ''
    const shaLabel = docsBinding.boundSha ? docsBinding.boundSha.slice(0, 7) : 'unpinned'
    const reason = docsBinding.staleReasons[0] ?? 'Behind origin'
    return `<div class="card card-pad" style="background:#fffdf6;border-color:#edd7a8;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div>
    <span class="pill pill-warn">Docs binding stale</span>
    <span class="muted" style="margin-left:8px;"><span class="mono">${escapeHtml(docsBinding.slug)} @ ${escapeHtml(shaLabel)}</span> · ${escapeHtml(reason)}. Patches drafted before updating may target moved or outdated files.</span>
  </div>
  <div class="actions">
    <form class="inline-act" method="post" action="/api/repos/refresh">
      <input type="hidden" name="repo" value="${escapeHtml(docsBinding.slug)}" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(redirectPath)}" />
      <button class="btn btn-primary btn-sm" type="submit">Fetch &amp; bump docs</button>
    </form>
    <a class="btn btn-subtle btn-sm" href="/sync">Open Sync</a>
  </div>
</div>`
}

export function renderFixesListTab(
    domainSlug: string,
    fixes: DocChangeItem[],
    docsBinding: RepoBindingStatus | null
): string {
    const staleNotice = renderStaleDocsNotice(docsBinding, `/catalog/${encodeURIComponent(domainSlug)}?tab=fixes`)
    const rowsHtml =
        fixes.length === 0
            ? `<tr><td colspan="5" class="empty">No targeted posthog.com patches drafted yet. Click "Fix this miss" or "Fix this surface" on any gap in Surfaces &amp; Facts.</td></tr>`
            : fixes
                  .map(
                      (fx) => `<tr>
  <td class="mono">#${escapeHtml(fx.id)}</td>
  <td class="mono"><strong>${escapeHtml(fx.target_path)}</strong><div class="muted">${escapeHtml(fx.target_repo)}${fx.target_sha ? ` @ ${escapeHtml(fx.target_sha.slice(0, 7))}` : ''}</div>${fx.is_stale ? `<div style="color:var(--warn);font-size:11px;margin-top:2px;">${escapeHtml(fx.stale_reasons[0] ?? 'Out of date')}</div>` : ''}</td>
  <td class="mono">${escapeHtml(fx.fact_codes.join(', '))}</td>
  <td>${fx.is_stale ? '<span class="pill pill-warn">stale</span>' : `<span class="pill pill-tracked">${escapeHtml(fx.status)}</span>`}</td>
  <td class="pin"><a class="btn btn-subtle btn-sm" href="/catalog/${encodeURIComponent(domainSlug)}/fixes/${encodeURIComponent(String(fx.id))}">Inspect patch</a></td>
</tr>`
                  )
                  .join('')

    return `${staleNotice}<div class="card">
  <div class="toolbar">
    <strong>Local drafts</strong>
    <span class="muted mono">${escapeHtml(fixes.length)} patches</span>
  </div>
  <table>
    <thead><tr><th>ID</th><th>Target File</th><th>Driving Facts</th><th>Status</th><th>View</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
}
