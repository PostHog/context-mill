import { readFileSync } from 'node:fs'
import type { ShellHeaderData, SidebarDomain } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'

export function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

export function renderInlineMarkdown(raw: string): string {
    return escapeHtml(raw)
        .replace(
            /`([^`\n]+)`/g,
            '<code class="mono" style="padding:1px 4px;border-radius:3px;background:rgba(0,0,0,0.06);">$1</code>'
        )
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
}

type NavTab = 'catalog' | 'proposals' | 'sync' | 'queue'

const SHARED_CSS = readFileSync(new URL('./ui.css', import.meta.url), 'utf8')

const CLIENT_SCRIPT = `
<script>
document.addEventListener('input', (e) => {
  const inp = e.target && e.target.closest ? e.target.closest('[data-domain-filter]') : null;
  if (!inp) return;
  const q = inp.value.trim().toLowerCase();
  document.querySelectorAll('[data-domain-item]').forEach((el) => {
    const label = (el.getAttribute('data-domain-item') || '').toLowerCase();
    el.style.display = !q || label.includes(q) ? '' : 'none';
  });
});
document.addEventListener('change', (e) => {
  const sel = e.target && e.target.closest ? e.target.closest('[data-auto-submit]') : null;
  if (sel && sel.form) sel.form.submit();
});
document.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest ? e.target.closest('[data-copy]') : null;
  if (!btn) return;
  const text = btn.getAttribute('data-copy') || '';
  if (navigator.clipboard && text) {
    navigator.clipboard.writeText(text.replaceAll('http://127.0.0.1:4321/mcp',location.origin+'/mcp')).then(() => {
      const prev = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = prev; }, 1200);
    }).catch(() => {});
  }
});
</script>
`

function renderTopbar(active: NavTab, header: ShellHeaderData): string {
    const pBadge =
        header.pendingProposals > 0 ? `<span class="badge-count">${escapeHtml(header.pendingProposals)}</span>` : ''
    const activeQueueCount = header.runningCount + header.queuedCount
    const qBadge = activeQueueCount > 0 ? `<span class="badge-queue">${escapeHtml(activeQueueCount)}</span>` : ''
    const hasStale = header.staleRepoCount > 0
    const rightAlert = hasStale
        ? `<a href="/sync" class="sync-pill" style="background:#fffdf6;border-color:#e8b384;color:var(--warn);"><span class="dot-warn"></span><span class="mono">${escapeHtml(header.staleRepoCount)} stale binding${header.staleRepoCount === 1 ? '' : 's'} · Update</span></a>`
        : header.paused
          ? `<a href="/queue" class="sync-pill" style="background:#fffdf6;border-color:#e8b384;color:var(--warn);"><span class="dot-warn"></span><span>Queue paused</span></a>`
          : ''

    return `<header class="topbar">
  <div class="top-left">
    <a class="brand" href="/catalog">HogRef</a>
    <nav class="nav">
      <a href="/catalog" class="tab${active === 'catalog' ? ' active' : ''}">Catalog</a>
      <a href="/proposals" class="tab${active === 'proposals' ? ' active' : ''}">Proposals ${pBadge}</a>
      <a href="/sync" class="tab${active === 'sync' ? ' active' : ''}">Sync</a>
      <a href="/queue" class="tab${active === 'queue' ? ' active' : ''}">Queue ${qBadge}</a>
    </nav>
  </div>
  ${rightAlert}
</header>`
}

export function renderLayout(title: string, active: NavTab, header: ShellHeaderData, bodyHtml: string): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} - HogRef</title>
<style>${SHARED_CSS}</style>
</head>
<body>
${renderTopbar(active, header)}
${bodyHtml}
${CLIENT_SCRIPT}
</body>
</html>`
}

export function renderSidebar(domains: SidebarDomain[], activeSlug?: string): string {
    const tracked = domains.filter((d) => d.tracked)
    const untracked = domains.filter((d) => !d.tracked)

    const renderItem = (d: SidebarDomain) => {
        const display = formatDomainName(d.slug)
        const dot = d.tracked ? 'dot-ok' : 'dot-idle'
        const rightMeta =
            d.tracked && d.missCount > 0
                ? `<span class="pill pill-miss" style="padding:1px 5px;font-size:10px;">${escapeHtml(d.missCount)} miss${d.missCount === 1 ? '' : 'es'}</span>`
                : `<span class="side-count">${escapeHtml(d.surfaceCount > 0 ? d.surfaceCount : d.totalFactCount)}</span>`
        return `<a href="/catalog/${encodeURIComponent(d.slug)}" class="side-item${d.slug === activeSlug ? ' active' : ''}" data-domain-item="${escapeHtml(`${display} ${d.slug}`)}">
  <span class="side-left"><span class="${dot}"></span>${escapeHtml(display)}</span>
  ${rightMeta}
</a>`
    }

    const groups: string[] = []
    if (tracked.length > 0) {
        groups.push(
            `<div><div class="tier-title">Tracked (${tracked.length})</div>${tracked.map(renderItem).join('')}</div>`
        )
    }
    const tiers: Array<{ key: SidebarDomain['tier']; label: string }> = [
        { key: 'platform', label: 'Platform-wide' },
        { key: 'product', label: 'Products' },
        { key: 'misc', label: 'Misc' },
    ]
    for (const t of tiers) {
        const items = untracked.filter((d) => d.tier === t.key || (t.key === 'misc' && d.tier === 'category'))
        if (items.length === 0) continue
        groups.push(
            `<div><div class="tier-title">${escapeHtml(t.label)} (${items.length})</div>${items.map(renderItem).join('')}</div>`
        )
    }

    return `<aside class="sidebar">
  <input class="search-input" type="search" placeholder="Filter domains..." aria-label="Filter domains" data-domain-filter />
  ${groups.join('') || '<div class="muted" style="padding:8px;">No mapped domains yet.</div>'}
</aside>`
}
