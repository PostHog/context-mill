import type { CatalogFactItem, DocChangeItem, ShellHeaderData, SidebarDomain } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'
import { escapeHtml, renderLayout, renderSidebar } from './layout.js'
import { renderStaleDocsNotice } from './catalog-tabs.js'

function formatDiff(patch: string) {
    const diffLines = patch.replace(/\r\n/g, '\n').split('\n')
    let adds = 0
    let dels = 0
    const renderedDiff = diffLines
        .map((line, idx) => {
            let cls = ''
            if (line.startsWith('+') && !line.startsWith('+++')) {
                adds += 1
                cls = 'add'
            } else if (line.startsWith('-') && !line.startsWith('---')) {
                dels += 1
                cls = 'del'
            }
            const span = cls ? `<span class="${cls}">${escapeHtml(line)}</span>` : escapeHtml(line)
            return `<div><span class="ln">${escapeHtml(idx + 1)}</span>${span}</div>`
        })
        .join('')

    return { renderedDiff, adds, dels }
}

export function renderDocFixPage(
    params: { domains: SidebarDomain[]; docChange: DocChangeItem; facts: CatalogFactItem[] },
    header: ShellHeaderData
): string {
    const { domains, docChange, facts } = params
    const displayName = formatDomainName(docChange.domain_slug)
    const { renderedDiff, adds, dels } = formatDiff(docChange.patch_diff)
    const canCopy =
        docChange.status === 'ready' &&
        !docChange.is_stale &&
        facts.length === docChange.fact_codes.length &&
        facts.every((f) => !f.is_stale && f.status === 'active' && f.exposure === 'public')

    const factCards = facts
        .map(
            (f) => `<div class="meta-box">
  <div class="mono"><strong>${escapeHtml(f.code)}</strong> · ${escapeHtml(f.public_name)}</div>
  <div class="muted" style="font-size:11.5px;margin-top:3px;">${escapeHtml(f.summary || f.internal_name)}</div>
</div>`
        )
        .join('')

    return renderLayout(
        `Docs fix · ${displayName}`,
        'catalog',
        header,
        `<div class="shell">
  ${renderSidebar(domains, docChange.domain_slug)}
  <main class="main">
    <div class="domain-head">
      <div>
        <div class="domain-title-row">
          <h1 class="domain-title">Docs fix · ${escapeHtml(displayName)}</h1>
          ${
              docChange.is_stale || docChange.status !== 'ready'
                  ? '<span class="pill pill-warn">Patch out of date</span>'
                  : `<span class="pill pill-tracked">&#10003; Local draft · ${escapeHtml(docChange.status)}</span>`
          }
        </div>
        <div class="domain-sub">${escapeHtml(docChange.fact_codes.join(' & '))} · ${escapeHtml(docChange.target_repo)}${docChange.target_sha ? ` @ ${escapeHtml(docChange.target_sha.slice(0, 7))}` : ''}</div>
      </div>
      <div class="actions">
        <a class="btn btn-subtle" href="/catalog/${encodeURIComponent(docChange.domain_slug)}?tab=fixes">All fixes</a>
        ${canCopy ? `<button class="btn btn-subtle" type="button" data-copy="${escapeHtml(docChange.patch_diff)}">Copy patch</button>` : '<span class="pill pill-warn">Recheck before copying</span>'}
        <span class="muted">Local draft only</span>
      </div>
    </div>
    ${renderStaleDocsNotice(header.docsBinding, `/catalog/${encodeURIComponent(docChange.domain_slug)}/fixes/${encodeURIComponent(String(docChange.id))}`)}
    ${
        docChange.is_stale
            ? `<div class="card card-pad" style="background:#fffdf6;border-color:#edd7a8;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
      <div>
        <span class="pill pill-warn">Patch stale</span>
        <span class="muted" style="margin-left:8px;">${escapeHtml(docChange.stale_reasons.join(' · '))}. Re-check the fact against the current docs before applying.</span>
      </div>
      <a class="btn btn-primary btn-sm" href="/catalog/${encodeURIComponent(docChange.domain_slug)}?fact=${encodeURIComponent(docChange.fact_codes[0] ?? '')}">Inspect fact</a>
    </div>`
            : ''
    }
    <div class="split">
      <div class="card card-pad">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="mono"><strong>${escapeHtml(docChange.target_repo)}</strong> · ${escapeHtml(docChange.target_path)}</span>
          <span class="pill pill-info">+${escapeHtml(adds)} &minus;${escapeHtml(dels)} lines</span>
        </div>
        <div class="codebox">${canCopy ? renderedDiff : 'Draft withheld until the evidence is current.'}</div>
      </div>
      <aside class="drawer">
        <strong>Driving Fact${docChange.fact_codes.length === 1 ? ' (1 miss)' : 's'}</strong>
        ${factCards || `<div class="muted">Driving codes: ${escapeHtml(docChange.fact_codes.join(', '))}</div>`}
        <div class="kv"><span class="muted">Private citations</span><span class="mono" style="color:var(--ok);">${facts.length}/${escapeHtml(docChange.fact_codes.length)} facts available</span></div>
      </aside>
    </div>
  </main>
</div>`
    )
}
