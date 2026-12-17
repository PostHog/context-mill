import { basename } from 'node:path'
import type { CatalogFactItem } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'
import { escapeHtml } from './layout.js'

export function renderGatesAndStage(fact: CatalogFactItem): string {
    const pills: string[] = []
    if (fact.release_stage !== 'ga') {
        pills.push(`<span class="pill pill-warn">${escapeHtml(fact.release_stage)}</span>`)
    }
    if (fact.exposure === 'flag_gated') {
        for (const flag of fact.feature_flags) {
            pills.push(`<span class="pill pill-warn">flag: ${escapeHtml(flag)}</span>`)
        }
    } else if (fact.exposure !== 'public') {
        pills.push(`<span class="pill pill-warn">${escapeHtml(fact.exposure)}</span>`)
    }
    if (fact.is_cloud_only) pills.push('<span class="pill pill-info">cloud</span>')
    if (fact.is_plan_gated) pills.push('<span class="pill pill-info">plan</span>')
    if (fact.status === 'contested') pills.push('<span class="pill pill-contested">contested</span>')
    return pills.join(' ')
}

function renderCodeboxFromQuote(quote: string, startLine: number, tone: 'hl' | 'del' = 'hl'): string {
    const lines = quote.replace(/\r\n/g, '\n').split('\n')
    const rendered = lines
        .map(
            (line, i) =>
                `<div><span class="ln">${escapeHtml(startLine + i)}</span><span class="${tone}">${escapeHtml(line)}</span></div>`
        )
        .join('')
    return `<div class="codebox">${rendered}</div>`
}

export function coverageDotClass(fact: CatalogFactItem): string {
    if (fact.status === 'contested' || fact.docs_status === 'miss' || fact.has_conflict) return 'dot-err'
    if (fact.is_stale) return 'dot-warn'
    if (fact.docs_status === 'covered') return 'dot-ok'
    return 'dot-idle'
}

export function coverageBadgeHtml(fact: CatalogFactItem): string {
    const stalePill = fact.is_stale
        ? '<span class="pill pill-warn" title="Out of date against current repo binding">stale</span>'
        : ''
    const primary =
        fact.status === 'contested'
            ? '<span class="pill pill-contested">contested</span>'
            : fact.has_conflict
              ? '<span class="pill pill-miss">contradiction</span>'
              : fact.docs_status === 'miss'
                ? '<span class="pill pill-miss">miss</span>'
                : fact.docs_status === 'covered'
                  ? ''
                  : '<span class="pill pill-unknown">unmapped</span>'
    if (!primary && !stalePill) return '<span></span>'
    return `<span style="display:inline-flex;gap:5px;align-items:center;justify-self:end;">${primary}${stalePill}</span>`
}

export function renderPerFactSidebar(fact: CatalogFactItem | null, domainSlug: string, redirectPath: string): string {
    if (!fact) {
        return `<aside class="drawer" id="evidence"><div class="empty">Select any fact row to inspect its code pin and docs status.</div></aside>`
    }
    const pin = fact.pin
    const pinHead = pin
        ? `Code Truth · ${basename(pin.path)}:${pin.start_line}${pin.end_line > pin.start_line ? `-${pin.end_line}` : ''} @ ${pin.commit_sha.slice(0, 7)}`
        : 'Code Truth · no source pin'
    const mcpPayload = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'query_facts', arguments: { q: fact.code } },
    })
    const mcpRef = `Inspect ${fact.code} ("${fact.public_name}", exposure: ${fact.exposure}) in HogRef MCP at http://127.0.0.1:4321/mcp via query_facts(q: "${fact.code}") or curl:\ncurl -s http://127.0.0.1:4321/mcp -H 'content-type: application/json' -d '${mcpPayload}'`

    const isInternal = fact.exposure === 'internal' || fact.exposure === 'staff_only'
    const statusBadge = fact.has_conflict
        ? '<span class="pill pill-miss">Contradiction</span>'
        : fact.status === 'contested'
          ? '<span class="pill pill-contested">Contested</span>'
          : isInternal
            ? `<span class="pill pill-warn">${escapeHtml(fact.exposure)} · hidden from docs</span>`
            : fact.docs_status === 'miss' || fact.has_conflict
              ? '<span class="pill pill-miss">Miss in posthog.com</span>'
              : fact.docs_status === 'covered'
                ? '<span class="pill pill-covered">Covered in posthog.com</span>'
                : `<span class="pill pill-untracked">${escapeHtml(fact.fact_type)}</span>`

    const parentRow = fact.parent_surface_code
        ? `<div class="kv"><span class="muted">Parent surface</span><span class="mono">${escapeHtml(fact.parent_surface_code)} · ${escapeHtml(fact.parent_surface_name ?? '')}</span></div>`
        : `<div class="kv"><span class="muted">Public name</span><span class="mono">${escapeHtml(fact.public_name)}</span></div>`

    const docsBox = isInternal
        ? ''
        : fact.docs_status === 'miss' || fact.has_conflict
          ? `<div class="meta-box" style="background:#fffaf7;border-color:#f0c2ab;">
  <div class="meta-title" style="color:var(--err);">Current posthog.com${fact.docs_path ? ` · ${escapeHtml(basename(fact.docs_path))}${fact.docs_line ? `:${escapeHtml(fact.docs_line)}` : ''}` : ''}</div>
  ${
      fact.docs_excerpt
          ? renderCodeboxFromQuote(fact.docs_excerpt, fact.docs_line ?? 1, 'del')
          : '<div class="muted" style="font-size:12px;">Not documented in posthog.com yet.</div>'
  }
</div>`
          : fact.docs_status === 'covered' && fact.docs_path
            ? `<div class="meta-box">
  <div class="meta-title" style="color:var(--ok);">Documented in posthog.com · ${escapeHtml(basename(fact.docs_path))}${fact.docs_line ? `:${escapeHtml(fact.docs_line)}` : ''}</div>
  ${fact.docs_excerpt ? `<div class="mono muted" style="font-size:11px;">${escapeHtml(fact.docs_excerpt)}</div>` : ''}
</div>`
            : ''

    const fixBtnLabel = fact.has_conflict
        ? 'Fix contradiction'
        : fact.docs_status === 'miss' || fact.has_conflict
          ? `Fix this miss (${fact.code})`
          : `Draft 1-miss fix (${fact.code})`
    const fixBtnCls =
        fact.docs_status === 'miss' || fact.has_conflict ? 'btn btn-primary btn-sm' : 'btn btn-subtle btn-sm'
    const fixFormHtml =
        isInternal || fact.exposure !== 'public' || (fact.docs_status !== 'miss' && !fact.has_conflict) || fact.is_stale
            ? ''
            : `<form class="inline-act" method="post" action="/api/doc-fixes">
      <input type="hidden" name="domain_slug" value="${escapeHtml(domainSlug)}" />
      <input type="hidden" name="fact_codes" value="${escapeHtml(fact.code)}" />
      ${fact.docs_path ? `<input type="hidden" name="target_path" value="${escapeHtml(fact.docs_path)}" />` : '<input required class="search-input" name="target_path" placeholder="contents/docs/…" aria-label="Target docs file" />'}
      <button class="${fixBtnCls}" type="submit">${escapeHtml(fixBtnLabel)}</button>
    </form>`

    const checkBehavior =
        fact.fact_type === 'surface' && !isInternal && fact.status === 'active' && !fact.is_stale
            ? `<form class="inline-act" method="post" action="/api/jobs">
          <input type="hidden" name="queue" value="crawl_behavior" />
          <input type="hidden" name="domain_slug" value="${escapeHtml(domainSlug)}" />
          <input type="hidden" name="surface_code" value="${escapeHtml(fact.code)}" />
          <button class="btn btn-sm" type="submit">Check behavior</button>
        </form>`
            : ''

    const staleBox = fact.is_stale
        ? `<div class="meta-box" style="background:#fffdf6;border-color:#edd7a8;">
  <div class="meta-title" style="color:var(--warn);">Out of date · Re-check needed</div>
  <div style="font-size:12px;color:#27272a;">${fact.stale_reasons.map((r) => `<div>&bull; ${escapeHtml(r)}</div>`).join('')}</div>
  ${
      pin
          ? `<div style="margin-top:8px;">
    <form class="inline-act" method="post" action="/api/jobs">
      <input type="hidden" name="queue" value="crawl_behavior" />
      <input type="hidden" name="domain_slug" value="${escapeHtml(domainSlug)}" />
      <input type="hidden" name="surface_code" value="${escapeHtml(fact.parent_surface_code ?? fact.code)}" />
      <input type="hidden" name="scope_label" value="${escapeHtml(`${formatDomainName(domainSlug)}: Re-check ${basename(pin.path)}`)}" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(redirectPath)}" />
      <button class="btn btn-primary btn-sm" type="submit">Re-check ${escapeHtml(basename(pin.path))}</button>
    </form>
  </div>`
          : ''
  }
</div>`
        : ''

    return `<aside class="drawer" id="evidence">
  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
    <strong class="mono" style="font-size:13px;">${escapeHtml(fact.code)}</strong>
    <span style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;">${statusBadge}${fact.is_stale ? '<span class="pill pill-warn">stale</span>' : ''}</span>
  </div>
  ${staleBox}
  ${parentRow}
  <div class="kv"><span class="muted">Fact type</span><span class="mono">${escapeHtml(fact.fact_type)}</span></div>
  ${fact.exposure !== 'public' ? `<div class="kv"><span class="muted">Exposure</span><span class="mono">${escapeHtml(fact.exposure)}</span></div>` : ''}
  ${fact.docs_checked_sha ? `<div class="kv"><span class="muted">Docs checked</span><span class="mono">${escapeHtml(fact.docs_checked_sha.slice(0, 7))}</span></div>` : ''}
  ${fact.summary ? `<div style="font-size:12px;color:#27272a;">${escapeHtml(fact.summary)}</div>` : ''}
  <div class="meta-box">
    <div class="meta-title">${escapeHtml(pinHead)}</div>
    ${pin ? renderCodeboxFromQuote(pin.quote, pin.start_line, 'hl') : '<div class="muted">No source quote pinned.</div>'}
  </div>
  ${docsBox}
  <div class="actions">
    <a class="btn btn-sm" href="/proof/${escapeHtml(fact.code)}">Inspect evidence</a>${fixFormHtml}${checkBehavior}
    <button class="btn btn-subtle btn-sm" type="button" data-copy="${escapeHtml(mcpRef)}">Copy /mcp ref</button>
  </div>
</aside>`
}
