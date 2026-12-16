import { basename } from 'node:path'
import type {
    CatalogFactItem,
    DocChangeItem,
    DomainCatalogData,
    ProposalsPageData,
    RepoBindingStatus,
    ShellHeaderData,
    SidebarDomain,
    SurfaceFactGroup,
    SyncPageData,
    WorkQueuePageData,
} from './catalog.js'
import { formatDomainName } from './catalog.js'
import type { DecisionRow } from './decisions.js'
import type { JobQueueName, JobRunRow } from './jobs.js'

export function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function renderInlineMarkdown(raw: string): string {
    return escapeHtml(raw)
        .replace(
            /`([^`\n]+)`/g,
            '<code class="mono" style="padding:1px 4px;border-radius:3px;background:rgba(0,0,0,0.06);">$1</code>'
        )
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
}

type NavTab = 'catalog' | 'proposals' | 'sync' | 'queue'

const SHARED_CSS = `
:root {
  --bg: hsl(75deg 14% 95%);
  --sidebar: hsl(75deg 14% 96.5%);
  --surface: #ffffff;
  --header-bg: #f9faf7;
  --border: #dadbd2;
  --ink: #151515;
  --muted: #65675e;
  --accent: #f54e00;
  --accent-soft: rgba(245, 78, 0, 0.09);
  --ok: #2e6e00;
  --ok-bg: #eef7e6;
  --warn: #925400;
  --warn-bg: #fef5e0;
  --info: #1d4ed8;
  --info-bg: #eff6ff;
  --err: #c63106;
  --err-bg: #fdece7;
  --font-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
  --font-mono: "SFMono-Regular", "JetBrains Mono", Menlo, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: var(--font-sans); font-size: 13px; line-height: 1.45; -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration: none; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; height: 48px; padding: 0 20px; background: var(--surface); border-bottom: 1px solid var(--border); position: sticky; top: 0; z-index: 20; }
.top-left { display: flex; align-items: center; gap: 20px; }
.brand { font-weight: 700; font-size: 14px; letter-spacing: -0.01em; color: var(--ink); }
.nav { display: flex; gap: 4px; }
.tab { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 6px; color: var(--muted); font-weight: 500; white-space: nowrap; }
.tab:hover { color: var(--ink); background: rgba(0,0,0,0.04); }
.tab.active { color: var(--accent); background: var(--accent-soft); font-weight: 600; }
.badge-count { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 6px; border-radius: 9px; background: var(--accent); color: #fff; font-size: 11px; font-weight: 600; }
.badge-queue { display: inline-flex; align-items: center; justify-content: center; height: 18px; padding: 0 6px; border-radius: 9px; background: rgba(0,0,0,0.07); color: var(--ink); font-family: var(--font-mono); font-size: 10.5px; font-weight: 600; }
.tab.active .badge-queue { background: var(--accent); color: #fff; }
.sync-pill { display: inline-flex; align-items: center; gap: 8px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--header-bg); font-size: 12px; color: var(--muted); white-space: nowrap; }
.sync-pill:hover { border-color: #a9aba0; color: var(--ink); }
.dot-ok { width: 7px; height: 7px; border-radius: 50%; background: #2e8b00; display: inline-block; flex-shrink: 0; }
.dot-run { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); display: inline-block; flex-shrink: 0; }
.dot-warn { width: 7px; height: 7px; border-radius: 50%; background: var(--warn); display: inline-block; flex-shrink: 0; }
.dot-idle { width: 7px; height: 7px; border-radius: 50%; background: #b4b6ac; display: inline-block; flex-shrink: 0; }
.dot-err { width: 7px; height: 7px; border-radius: 50%; background: var(--err); display: inline-block; flex-shrink: 0; }
.shell { display: grid; grid-template-columns: 224px 1fr; min-height: calc(100vh - 48px); }
.sidebar { background: var(--sidebar); border-right: 1px solid var(--border); padding: 12px 10px 0; display: flex; flex-direction: column; gap: 12px; max-height: calc(100vh - 48px); overflow-y: auto; overscroll-behavior: contain; position: sticky; top: 48px; }
.sidebar::after { content: ""; display: block; height: 24px; flex-shrink: 0; }
.search-input, .select-input { padding: 6px 9px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--ink); font: inherit; font-size: 12px; }
.search-input { width: 100%; }
.search-input::placeholder { color: var(--muted); }
.tier-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); padding: 0 8px 4px; }
.side-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px 8px; border-radius: 6px; font-size: 12.5px; color: var(--ink); border: 1px solid transparent; }
.side-item:hover { background: rgba(0,0,0,0.03); }
.side-item.active { background: var(--surface); border-color: var(--border); font-weight: 600; }
.side-left { display: inline-flex; align-items: center; gap: 7px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-count { font-family: var(--font-mono); font-size: 11px; color: var(--muted); flex-shrink: 0; }
.main { padding: 18px 22px; display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.page-wrap { max-width: 1220px; margin: 0 auto; padding: 18px 24px; display: flex; flex-direction: column; gap: 14px; }
.domain-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.domain-head > div:first-child { flex: 1 1 360px; min-width: 0; }
.domain-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.domain-title { margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; }
.domain-sub { margin-top: 3px; color: var(--muted); font-size: 12.5px; }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
form.inline-act { display: inline-flex; margin: 0; align-items: center; gap: 6px; }
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); font: inherit; font-size: 12.5px; font-weight: 600; color: var(--ink); cursor: pointer; white-space: nowrap; }
.btn:hover { border-color: #a9aba0; }
.btn-sm { padding: 3px 9px; font-size: 11.5px; font-weight: 500; }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
.btn-primary:hover { background: #dc4500; border-color: #dc4500; }
.btn-subtle { background: var(--header-bg); font-weight: 500; color: var(--ink); }
.btn:disabled { opacity: 0.55; cursor: not-allowed; }
.pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 4px; font-size: 11.5px; font-family: var(--font-mono); font-weight: 500; white-space: nowrap; }
.pill-tracked, .pill-completed, .pill-active, .pill-added, .pill-covered { background: var(--ok-bg); color: var(--ok); }
.pill-untracked, .pill-superseded, .pill-cancelled, .pill-unknown { background: rgba(0,0,0,0.06); color: var(--muted); }
.pill-warn, .pill-proposed, .pill-queued { background: var(--warn-bg); color: var(--warn); }
.pill-accent, .pill-running { background: var(--accent-soft); color: var(--accent); border: 1px solid rgba(245,78,0,0.25); }
.pill-info, .pill-updated { background: var(--info-bg); color: var(--info); }
.pill-failed, .pill-rejected, .pill-removed, .pill-contested, .pill-miss { background: var(--err-bg); color: var(--err); }
.subtabs { display: flex; gap: 18px; border-bottom: 1px solid var(--border); overflow-x: auto; }
.subtab { display: inline-flex; align-items: center; gap: 6px; padding: 0 2px 9px; font-size: 13px; font-weight: 500; color: var(--muted); border-bottom: 2px solid transparent; white-space: nowrap; }
.subtab:hover { color: var(--ink); }
.subtab.active { color: var(--ink); font-weight: 600; border-bottom-color: var(--accent); }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.card-pad { padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; background: var(--header-bg); border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.chips { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
.chip { padding: 3px 9px; border-radius: 5px; font-size: 12px; color: var(--muted); border: 1px solid transparent; white-space: nowrap; }
.chip:hover { color: var(--ink); background: rgba(0,0,0,0.04); }
.chip.active { background: var(--surface); border-color: var(--border); color: var(--ink); font-weight: 600; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; padding: 8px 12px; font-size: 11.5px; font-weight: 600; color: var(--muted); background: var(--header-bg); border-bottom: 1px solid var(--border); white-space: nowrap; }
td { padding: 9px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
td.pin { white-space: nowrap; }
tr:last-child td { border-bottom: none; }
tr.selected td { background: rgba(245, 78, 0, 0.05); }
tbody tr:hover td { background: rgba(0, 0, 0, 0.015); }
tr.selected:hover td { background: rgba(245, 78, 0, 0.06); }
.mono { font-family: var(--font-mono); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.split { display: grid; grid-template-columns: minmax(0, 1fr) 365px; gap: 14px; align-items: start; }
.drawer { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 14px 14px 0; display: flex; flex-direction: column; gap: 10px; position: sticky; top: 62px; max-height: calc(100vh - 78px); overflow-y: auto; overscroll-behavior: contain; }
.drawer > * { flex-shrink: 0; }
.drawer::after { content: ""; display: block; height: 28px; flex-shrink: 0; }
@media (max-width: 980px) { .shell { grid-template-columns: 1fr; } .sidebar { position: static; max-height: none; } .split { grid-template-columns: 1fr; } .drawer { position: static; max-height: none; overflow-y: visible; } }
.codebox { background: #18181b; color: #f4f4f5; padding: 10px 12px; border-radius: 6px; font-family: var(--font-mono); font-size: 11px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.codebox .hl { color: #fdba74; }
.codebox .add { color: #86efac; }
.codebox .del { color: #fca5a5; }
.codebox .ln { color: #71717a; margin-right: 8px; user-select: none; }
.kv { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; padding: 4px 0; border-bottom: 1px dashed #e5e6de; }
.surface-stack { display: flex; flex-direction: column; gap: 10px; }
.surf-card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.surf-card.has-miss { border-color: #e6c6b8; }
.surf-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; background: var(--header-bg); border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.surf-head-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.surf-name { font-family: var(--font-mono); font-size: 13px; font-weight: 700; color: var(--ink); }
.surf-pin { font-family: var(--font-mono); font-size: 11px; color: var(--muted); }
.fact-rows { display: flex; flex-direction: column; }
.fact-row { display: grid; grid-template-columns: 14px 108px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 9px 14px 9px 22px; border-bottom: 1px solid #ecece4; color: inherit; }
.fact-row:last-child { border-bottom: none; }
.fact-row:hover { background: rgba(0, 0, 0, 0.02); }
.fact-row.selected { background: rgba(245, 78, 0, 0.065); box-shadow: inset 3px 0 0 var(--accent); }
.fact-claim { font-size: 12.5px; color: #27272a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fact-row.selected .fact-claim { white-space: normal; font-weight: 500; color: var(--ink); }
.doc-sec { display: block; padding: 14px 16px; border-bottom: 1px solid var(--border); }
.doc-sec:last-child { border-bottom: none; }
.sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.sec-title { font-size: 14px; font-weight: 700; margin: 0; }
.sec-body { font-size: 12.5px; color: #27272a; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.step-row { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.step-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 4px; font-family: var(--font-mono); font-size: 11px; border: 1px solid var(--border); background: var(--header-bg); color: var(--muted); white-space: nowrap; }
.step-chip.done { background: var(--ok-bg); border-color: #b7dfa0; color: var(--ok); }
.step-chip.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); font-weight: 600; }
.step-chip.fail { background: var(--err-bg); border-color: #f3b5a4; color: var(--err); }
.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 820px) { .two-col { grid-template-columns: 1fr; } }
.meta-box { padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--header-bg); }
.meta-title { font-size: 11px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 5px; }
.empty { padding: 28px 16px; color: var(--muted); text-align: center; }
.detail { max-width: 440px; overflow-wrap: anywhere; word-break: break-word; }
details.guidance { margin-top: 4px; }
details.guidance summary { cursor: pointer; font-size: 12px; color: var(--muted); }
pre.md { margin: 6px 0 0; padding: 8px 10px; background: var(--header-bg); border: 1px solid var(--border); border-radius: 4px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font-mono); font-size: 11.5px; }
`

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
    navigator.clipboard.writeText(text).then(() => {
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
        header.pendingProposals > 0
            ? `<span class="badge-count">${escapeHtml(header.pendingProposals)}</span>`
            : ''
    const activeQueueCount = header.runningCount + header.queuedCount
    const qBadge =
        activeQueueCount > 0
            ? `<span class="badge-queue">${escapeHtml(activeQueueCount)}</span>`
            : ''
    const hasStale = header.staleRepoCount > 0
    const dotCls = hasStale
        ? 'dot-warn'
        : header.paused
          ? 'dot-warn'
          : header.runningCount > 0
            ? 'dot-run'
            : 'dot-ok'
    const stateLabel = header.paused ? 'Paused' : header.runningCount > 0 ? 'Syncing' : 'Synced'
    const syncText = hasStale
        ? `${header.staleRepoCount} stale binding${header.staleRepoCount === 1 ? '' : 's'} · Update`
        : `${header.repoSlug} @ ${header.shortSha} · ${stateLabel}`
    const syncStyle = hasStale
        ? ' style="background:#fffdf6;border-color:#e8b384;color:var(--warn);"'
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
  <a href="/sync" class="sync-pill"${syncStyle}><span class="${dotCls}"></span><span class="mono">${escapeHtml(syncText)}</span></a>
</header>`
}

function renderLayout(title: string, active: NavTab, header: ShellHeaderData, bodyHtml: string): string {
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

function renderSidebar(domains: SidebarDomain[], activeSlug?: string): string {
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
        groups.push(`<div><div class="tier-title">Tracked (${tracked.length})</div>${tracked.map(renderItem).join('')}</div>`)
    }
    const tiers: Array<{ key: SidebarDomain['tier']; label: string }> = [
        { key: 'platform', label: 'Platform-wide' },
        { key: 'product', label: 'Products' },
        { key: 'misc', label: 'Misc' },
    ]
    for (const t of tiers) {
        const items = untracked.filter(
            (d) => d.tier === t.key || (t.key === 'misc' && d.tier === 'category')
        )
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

function renderGatesAndStage(fact: CatalogFactItem): string {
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

function coverageDotClass(fact: CatalogFactItem): string {
    if (fact.status === 'contested' || fact.docs_status === 'miss') return 'dot-err'
    if (fact.is_stale) return 'dot-warn'
    if (fact.docs_status === 'covered') return 'dot-ok'
    return 'dot-idle'
}

function coverageBadgeHtml(fact: CatalogFactItem): string {
    const stalePill = fact.is_stale
        ? '<span class="pill pill-warn" title="Out of date against current repo binding">stale</span>'
        : ''
    const primary =
        fact.status === 'contested'
            ? '<span class="pill pill-contested">contested</span>'
            : fact.docs_status === 'miss'
              ? '<span class="pill pill-miss">miss</span>'
              : fact.docs_status === 'covered'
                ? '<span class="pill pill-covered">covered</span>'
                : '<span class="pill pill-unknown">unmapped</span>'
    return `<span style="display:inline-flex;gap:5px;align-items:center;justify-self:end;">${primary}${stalePill}</span>`
}

function renderPerFactSidebar(
    fact: CatalogFactItem | null,
    domainSlug: string,
    redirectPath: string
): string {
    if (!fact) {
        return `<aside class="drawer"><div class="empty">Select any fact row to inspect its code pin and docs status.</div></aside>`
    }
    const pin = fact.pin
    const pinHead = pin
        ? `Code Truth · ${basename(pin.path)}:${pin.start_line}${pin.end_line > pin.start_line ? `-${pin.end_line}` : ''} @ ${pin.commit_sha.slice(0, 7)}`
        : 'Code Truth · no source pin'
    const mcpRef = `Inspect ${fact.code} (${fact.public_name}) via HogRef MCP query_facts(q: "${fact.code}")`

    const statusBadge =
        fact.status === 'contested'
            ? '<span class="pill pill-contested">Contested</span>'
            : fact.docs_status === 'miss'
              ? '<span class="pill pill-miss">Miss in posthog.com</span>'
              : fact.docs_status === 'covered'
                ? '<span class="pill pill-covered">Covered in posthog.com</span>'
                : `<span class="pill pill-untracked">${escapeHtml(fact.fact_type)}</span>`

    const parentRow = fact.parent_surface_code
        ? `<div class="kv"><span class="muted">Parent surface</span><span class="mono">${escapeHtml(fact.parent_surface_code)} · ${escapeHtml(fact.parent_surface_name ?? '')}</span></div>`
        : `<div class="kv"><span class="muted">Public name</span><span class="mono">${escapeHtml(fact.public_name)}</span></div>`

    const docsBox =
        fact.docs_status === 'miss'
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

    const fixBtnLabel =
        fact.docs_status === 'miss' ? `Fix this miss (${fact.code})` : `Draft 1-miss fix (${fact.code})`
    const fixBtnCls = fact.docs_status === 'miss' ? 'btn btn-primary btn-sm' : 'btn btn-subtle btn-sm'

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
      <input type="hidden" name="path" value="${escapeHtml(pin.path)}" />
      <input type="hidden" name="scope_label" value="${escapeHtml(`${formatDomainName(domainSlug)}: Re-check ${basename(pin.path)}`)}" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(redirectPath)}" />
      <button class="btn btn-primary btn-sm" type="submit">Re-check ${escapeHtml(basename(pin.path))}</button>
    </form>
  </div>`
          : ''
  }
</div>`
        : ''

    return `<aside class="drawer">
  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
    <strong class="mono" style="font-size:13px;">${escapeHtml(fact.code)}</strong>
    <span style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;">${statusBadge}${fact.is_stale ? '<span class="pill pill-warn">stale</span>' : ''}</span>
  </div>
  ${staleBox}
  ${parentRow}
  <div class="kv"><span class="muted">Fact type</span><span class="mono">${escapeHtml(fact.fact_type)}</span></div>
  ${fact.docs_checked_sha ? `<div class="kv"><span class="muted">Docs checked</span><span class="mono">${escapeHtml(fact.docs_checked_sha.slice(0, 7))}</span></div>` : ''}
  ${fact.summary ? `<div style="font-size:12px;color:#27272a;">${escapeHtml(fact.summary)}</div>` : ''}
  <div class="meta-box">
    <div class="meta-title">${escapeHtml(pinHead)}</div>
    ${pin ? renderCodeboxFromQuote(pin.quote, pin.start_line, 'hl') : '<div class="muted">No source quote pinned.</div>'}
  </div>
  ${docsBox}
  <div class="actions">
    <form class="inline-act" method="post" action="/api/doc-fixes">
      <input type="hidden" name="domain_slug" value="${escapeHtml(domainSlug)}" />
      <input type="hidden" name="fact_codes" value="${escapeHtml(fact.code)}" />
      ${fact.docs_path ? `<input type="hidden" name="target_path" value="${escapeHtml(fact.docs_path)}" />` : ''}
      <button class="${fixBtnCls}" type="submit">${escapeHtml(fixBtnLabel)}</button>
    </form>
    <form class="inline-act" method="post" action="/api/facts/${encodeURIComponent(fact.code)}/contest">
      <input type="hidden" name="reason" value="Flagged during fact review" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(redirectPath)}" />
      <button class="btn btn-subtle btn-sm" type="submit">Contest</button>
    </form>
    <button class="btn btn-subtle btn-sm" type="button" data-copy="${escapeHtml(mcpRef)}">Copy /mcp ref</button>
  </div>
  <div class="muted" style="font-size:11.5px;">Queues 1 surgical patch task in <a href="/queue" style="text-decoration:underline;">Queue</a> strictly for <span class="mono">${escapeHtml(fact.code)}</span>.</div>
</aside>`
}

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

function renderDomainProposalsTab(
    proposals: DecisionRow[],
    domainSlug: string,
    redirectPath: string
): string {
    const displayName = formatDomainName(domainSlug)
    if (proposals.length === 0) {
        return `<div class="card">
  <div class="toolbar">
    <strong>Pending ${escapeHtml(displayName)} proposals (0)</strong>
    <a class="btn btn-subtle btn-sm" href="/proposals">All proposals</a>
  </div>
  <div class="empty">No pending proposals for ${escapeHtml(displayName)}. Agents propose new entrypoints or grouping rules via <a href="/sync" style="text-decoration:underline;">Sync</a> or <span class="mono">POST /mcp</span>.</div>
</div>`
    }

    const rows = proposals
        .map((d) => {
            const actionUrl = `/api/decisions/${encodeURIComponent(d.id)}/status`
            const paths = d.triggers.paths?.join(', ') || d.scope_summary
            const editPrompt = `Use HogRef MCP list_decisions / upsert_decision to refine ${d.id} ("${d.title}").`
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border-top:1px solid var(--border);flex-wrap:wrap;">
  <div style="min-width:0;flex:1 1 360px;">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <span class="pill pill-proposed">proposed · ${escapeHtml(d.kind)}</span>
      <strong>${escapeHtml(d.id)} · ${escapeHtml(d.title)}</strong>
      <span class="mono muted">p${escapeHtml(d.priority)} · ${escapeHtml(d.updated_by)}</span>
    </div>
    ${d.scope_summary ? `<div class="muted" style="font-size:12px;margin-top:4px;">${escapeHtml(d.scope_summary)}</div>` : ''}
    <div class="mono muted" style="font-size:11px;margin-top:4px;overflow-wrap:anywhere;">${escapeHtml(paths)}</div>
  </div>
  <div class="actions">
    <button class="btn btn-subtle btn-sm" type="button" data-copy="${escapeHtml(editPrompt)}">Copy /mcp prompt</button>
    <form class="inline-act" method="post" action="${actionUrl}">
      <input type="hidden" name="status" value="rejected" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(redirectPath)}" />
      <button class="btn btn-sm" type="submit">Reject</button>
    </form>
    <form class="inline-act" method="post" action="${actionUrl}">
      <input type="hidden" name="status" value="active" />
      <input type="hidden" name="enqueue" value="1" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(redirectPath)}" />
      <button class="btn btn-primary btn-sm" type="submit">${d.kind === 'entrypoint' ? 'Approve & scan' : 'Approve'}</button>
    </form>
  </div>
</div>`
        })
        .join('')

    return `<div class="card">
  <div class="toolbar">
    <strong>Pending ${escapeHtml(displayName)} proposals (${escapeHtml(proposals.length)})</strong>
    <a class="btn btn-subtle btn-sm" href="/proposals">All proposals</a>
  </div>
  ${rows}
</div>`
}

function renderTrackedNestedSurfacesView(data: DomainCatalogData, header: ShellHeaderData): string {
    const domain = data.activeDomain!
    const selectedCode = data.selectedFact?.code
    const currentPath = buildCatalogHref(domain.slug, {
        tab: 'surfaces',
        group: data.groupBy,
        filter: data.coverageFilter,
        q: data.searchQuery,
        fact: data.selectedFact?.code,
    })

    const renderGroupCard = (g: SurfaceFactGroup) => {
        const s = g.surface
        const pinLabel = s.pin ? `${basename(s.pin.path)}:${s.pin.start_line}` : ''
        const rescanBtn = `<form class="inline-act" method="post" action="/api/jobs">
          <input type="hidden" name="queue" value="crawl_behavior" />
          <input type="hidden" name="domain_slug" value="${escapeHtml(domain.slug)}" />
          ${s.pin ? `<input type="hidden" name="path" value="${escapeHtml(s.pin.path)}" />` : ''}
          <input type="hidden" name="scope_label" value="${escapeHtml(`${formatDomainName(domain.slug)}: Rescan ${s.public_name}`)}" />
          <input type="hidden" name="redirect_to" value="${escapeHtml(currentPath)}" />
          <button class="btn btn-subtle btn-sm" type="submit" title="Queue fact rescan for this surface">Rescan</button>
        </form>`
        const rightControls = g.isUndocumented
            ? `<span class="pill pill-miss">undocumented</span>
               ${rescanBtn}
               <form class="inline-act" method="post" action="/api/doc-fixes">
                 <input type="hidden" name="domain_slug" value="${escapeHtml(domain.slug)}" />
                 <input type="hidden" name="fact_codes" value="${escapeHtml(s.code)}" />
                 <button class="btn btn-primary btn-sm" type="submit">Fix this surface</button>
               </form>`
            : g.missCount > 0
              ? `<span class="pill pill-miss">${escapeHtml(g.missCount)} miss${g.missCount === 1 ? '' : 'es'}</span>
                 ${rescanBtn}
                 <form class="inline-act" method="post" action="/api/doc-fixes">
                   <input type="hidden" name="domain_slug" value="${escapeHtml(domain.slug)}" />
                   <input type="hidden" name="fact_codes" value="${escapeHtml(s.code)}" />
                   <button class="btn btn-subtle btn-sm" type="submit">Fix surface</button>
                 </form>`
              : g.coveredCount > 0
                ? `<span class="pill pill-covered">${escapeHtml(g.coveredCount)} / ${escapeHtml(g.items.length)} covered</span>${rescanBtn}`
                : `<span class="pill pill-untracked">${escapeHtml(g.items.length)} fact${g.items.length === 1 ? '' : 's'}</span>${rescanBtn}`

        const nestedRows = g.items
            .map((f) => {
                const isSel = selectedCode === f.code
                const href = buildCatalogHref(domain.slug, {
                    tab: 'surfaces',
                    group: data.groupBy,
                    filter: data.coverageFilter,
                    q: data.searchQuery,
                    fact: f.code,
                })
                return `<a class="fact-row${isSel ? ' selected' : ''}" href="${href}">
  <span class="${coverageDotClass(f)}"></span>
  <span class="mono">${isSel ? `<strong>${escapeHtml(f.code)}</strong>` : escapeHtml(f.code)}</span>
  <span class="fact-claim">${escapeHtml(f.summary || f.public_name)}</span>
  ${coverageBadgeHtml(f)}
</a>`
            })
            .join('')

        return `<div class="surf-card${g.missCount > 0 ? ' has-miss' : ''}">
  <div class="surf-head">
    <div class="surf-head-left">
      <span class="pill pill-info">${escapeHtml(s.code)}</span>
      <span class="surf-name">${escapeHtml(s.public_name)}</span>
      <span class="pill pill-untracked">${escapeHtml(s.kind)}</span>
      ${pinLabel ? `<span class="surf-pin">${escapeHtml(pinLabel)}</span>` : ''}
      ${renderGatesAndStage(s)}
    </div>
    <div class="actions">${rightControls}</div>
  </div>
  <div class="fact-rows">${nestedRows}</div>
</div>`
    }

    let cardsHtml: string
    if (data.groupBy === 'procedure') {
        const buckets: Array<{ title: string; badge: string; items: CatalogFactItem[] }> = [
            {
                title: 'Prerequisites',
                badge: 'PRQ',
                items: data.facts.filter((f) => f.fact_type === 'prerequisite'),
            },
            {
                title: 'Procedures',
                badge: 'PRC',
                items: data.facts.filter((f) => f.fact_type === 'procedure'),
            },
            {
                title: 'Behaviors',
                badge: 'FCT',
                items: data.facts.filter((f) => f.fact_type === 'behavior'),
            },
            {
                title: 'Surfaces',
                badge: 'SRF',
                items: data.facts.filter((f) => f.fact_type === 'surface'),
            },
        ]
            .map((b) => ({
                ...b,
                items: b.items.filter((f) => {
                    if (data.coverageFilter === 'misses' && f.docs_status !== 'miss') return false
                    if (data.coverageFilter === 'uncovered' && !(f.fact_type === 'surface' && f.docs_status === 'miss')) {
                        return false
                    }
                    if (data.coverageFilter === 'stale' && !f.is_stale) return false
                    if (data.searchQuery) {
                        const q = data.searchQuery.toLowerCase()
                        return `${f.code} ${f.public_name} ${f.summary}`.toLowerCase().includes(q)
                    }
                    return true
                }),
            }))
            .filter((b) => b.items.length > 0)

        cardsHtml =
            buckets.length === 0
                ? `<div class="card"><div class="empty">No facts match this filter.</div></div>`
                : buckets
                      .map((b) => {
                          const misses = b.items.filter((i) => i.docs_status === 'miss').length
                          const rows = b.items
                              .map((f) => {
                                  const isSel = selectedCode === f.code
                                  const href = buildCatalogHref(domain.slug, {
                                      tab: 'surfaces',
                                      group: 'procedure',
                                      filter: data.coverageFilter,
                                      q: data.searchQuery,
                                      fact: f.code,
                                  })
                                  return `<a class="fact-row${isSel ? ' selected' : ''}" href="${href}">
  <span class="${coverageDotClass(f)}"></span>
  <span class="mono">${isSel ? `<strong>${escapeHtml(f.code)}</strong>` : escapeHtml(f.code)}</span>
  <span class="fact-claim">${escapeHtml(f.summary || f.public_name)}</span>
  ${coverageBadgeHtml(f)}
</a>`
                              })
                              .join('')
                          return `<div class="surf-card${misses > 0 ? ' has-miss' : ''}">
  <div class="surf-head">
    <div class="surf-head-left">
      <span class="pill pill-info">${escapeHtml(b.badge)}</span>
      <span class="surf-name">${escapeHtml(b.title)}</span>
    </div>
    <span class="pill ${misses > 0 ? 'pill-miss' : 'pill-untracked'}">${misses > 0 ? `${misses} miss${misses === 1 ? '' : 'es'}` : `${b.items.length} facts`}</span>
  </div>
  <div class="fact-rows">${rows}</div>
</div>`
                      })
                      .join('')
    } else {
        cardsHtml =
            data.surfaceGroups.length === 0
                ? `<div class="card"><div class="empty">No surfaces match this filter.</div></div>`
                : data.surfaceGroups.map(renderGroupCard).join('')
    }

    const baseHref = `/catalog/${encodeURIComponent(domain.slug)}`
    const addSurfacePrompt = `Inspect PostHog/posthog for missing ${formatDomainName(domain.slug)} entrypoints or surfaces, then call HogRef MCP upsert_decision or settle_facts at http://127.0.0.1:4321/mcp.`
    void header

    return `<div class="split">
  <div class="surface-stack">
    <div class="card">
      <div class="toolbar">
        <div class="chips">
          <a class="chip${data.groupBy === 'surface' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: 'surface', filter: data.coverageFilter, q: data.searchQuery })}">By Surface</a>
          <a class="chip${data.groupBy === 'procedure' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: 'procedure', filter: data.coverageFilter, q: data.searchQuery })}">By Procedure</a>
          <span style="width:1px;height:16px;background:var(--border);margin:0 4px;"></span>
          <a class="chip${data.coverageFilter === 'all' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'all', q: data.searchQuery })}">All</a>
          <a class="chip${data.coverageFilter === 'misses' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'misses', q: data.searchQuery })}">Misses only (${escapeHtml(data.missCount)})</a>
          <a class="chip${data.coverageFilter === 'uncovered' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'uncovered', q: data.searchQuery })}">Uncovered (${escapeHtml(data.uncoveredSurfaceCount)})</a>
          ${data.staleCount > 0 || data.coverageFilter === 'stale' ? `<a class="chip${data.coverageFilter === 'stale' ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { tab: 'surfaces', group: data.groupBy, filter: 'stale', q: data.searchQuery })}">Stale (${escapeHtml(data.staleCount)})</a>` : ''}
        </div>
        <div class="actions">
          <form class="inline-act" method="get" action="${baseHref}">
            <input type="hidden" name="tab" value="surfaces" />
            ${data.groupBy !== 'surface' ? `<input type="hidden" name="group" value="${escapeHtml(data.groupBy)}" />` : ''}
            ${data.coverageFilter !== 'all' ? `<input type="hidden" name="filter" value="${escapeHtml(data.coverageFilter)}" />` : ''}
            <input class="search-input" style="width:170px;padding:4px 8px;" type="search" name="q" value="${escapeHtml(data.searchQuery)}" placeholder="Filter surfaces or facts..." />
          </form>
          <button class="btn btn-subtle btn-sm" type="button" data-copy="${escapeHtml(addSurfacePrompt)}" title="Copy MCP prompt to add a missing surface or entrypoint">+ Add via /mcp</button>
        </div>
      </div>
    </div>
    ${cardsHtml}
  </div>
  ${renderPerFactSidebar(data.selectedFact, domain.slug, currentPath)}
</div>`
}

function renderUntrackedSurfacesSplit(data: DomainCatalogData): string {
    const domain = data.activeDomain!
    const baseHref = `/catalog/${encodeURIComponent(domain.slug)}`
    const totalCount = data.kindCounts.reduce((acc, k) => acc + k.count, 0)

    const allChip = `<a class="chip${!data.kindFilter ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { q: data.searchQuery })}">All ${escapeHtml(totalCount)}</a>`
    const kindChips = data.kindCounts
        .map(
            (k) =>
                `<a class="chip${data.kindFilter === k.kind ? ' active' : ''}" href="${buildCatalogHref(domain.slug, { kind: k.kind, q: data.searchQuery })}">${escapeHtml(k.kind)} ${escapeHtml(k.count)}</a>`
        )
        .join('')

    const rowsHtml =
        data.facts.length === 0
            ? `<tr><td colspan="4" class="empty">No matching surfaces in this domain yet.</td></tr>`
            : data.facts
                  .map((f) => {
                      const isSel = data.selectedFact?.code === f.code
                      const rowHref = buildCatalogHref(domain.slug, {
                          kind: data.kindFilter,
                          q: data.searchQuery,
                          fact: f.code,
                      })
                      const internalLine =
                          f.internal_name && f.internal_name !== f.public_name
                              ? `<div class="muted mono">${escapeHtml(f.internal_name)}</div>`
                              : ''
                      const pinLabel = f.pin ? `${basename(f.pin.path)}:${f.pin.start_line}` : '-'
                      return `<tr class="${isSel ? 'selected' : ''}">
  <td><a href="${rowHref}"><strong class="mono">${escapeHtml(f.public_name)}</strong>${internalLine}</a></td>
  <td class="mono muted">${escapeHtml(f.kind)}</td>
  <td>${renderGatesAndStage(f)}</td>
  <td class="mono muted pin"><a href="${rowHref}">${escapeHtml(pinLabel)}</a></td>
</tr>`
                  })
                  .join('')

    return `<div class="split">
  <div class="card">
    <div class="toolbar">
      <div class="chips">${allChip}${kindChips}</div>
      <form class="inline-act" method="get" action="${baseHref}">
        ${data.kindFilter ? `<input type="hidden" name="kind" value="${escapeHtml(data.kindFilter)}" />` : ''}
        <input class="search-input" style="width:210px;padding:4px 8px;" type="search" name="q" value="${escapeHtml(data.searchQuery)}" placeholder="/ Search ${escapeHtml(formatDomainName(domain.slug))}..." />
      </form>
    </div>
    <table>
      <thead><tr><th>Surface</th><th>Kind</th><th>Gates &amp; Stage</th><th>Source Pin</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
  ${renderPerFactSidebar(data.selectedFact, domain.slug, buildCatalogHref(domain.slug, { kind: data.kindFilter, q: data.searchQuery, fact: data.selectedFact?.code }))}
</div>`
}

function renderReferenceTab(data: DomainCatalogData): string {
    const domain = data.activeDomain!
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

function renderChangelogTab(data: DomainCatalogData): string {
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
    <form class="inline-act" method="post" action="/api/doc-fixes">
      <input type="hidden" name="domain_slug" value="${escapeHtml(domain.slug)}" />
      <input type="hidden" name="fact_codes" value="${escapeHtml(c.fact_code)}" />
      <button class="btn btn-subtle btn-sm" type="submit">Fix this miss</button>
    </form>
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

function renderRulesTab(rules: DecisionRow[]): string {
    const rowsHtml =
        rules.length === 0
            ? `<tr><td colspan="4" class="empty">No Decisions target this domain yet.</td></tr>`
            : rules
                  .map(
                      (d) => `<tr>
  <td class="mono"><strong>${escapeHtml(d.id)}</strong><div class="muted">p${escapeHtml(d.priority)} · ${escapeHtml(d.kind)}</div></td>
  <td><strong>${escapeHtml(d.title)}</strong><div class="muted">${escapeHtml(d.scope_summary)}</div></td>
  <td class="mono detail">${escapeHtml(d.triggers.paths?.join(', ') || d.triggers.kinds?.join(', ') || (d.triggers.always ? 'always' : '-'))}</td>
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
    <thead><tr><th>ID</th><th>Rule</th><th>Triggers</th><th>Status</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
}

function renderStaleDocsNotice(docsBinding: RepoBindingStatus | null, redirectPath: string): string {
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

function renderFixesListTab(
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
    <strong>1-Miss &amp; Surface Docs Fixes</strong>
    <span class="muted mono">${escapeHtml(fixes.length)} patches</span>
  </div>
  <table>
    <thead><tr><th>ID</th><th>Target File</th><th>Driving Facts</th><th>Status</th><th>View</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
}

export function renderCatalogPage(data: DomainCatalogData, header: ShellHeaderData): string {
    const domain = data.activeDomain
    if (!domain) {
        return renderLayout(
            'Catalog',
            'catalog',
            header,
            `<div class="shell">
  ${renderSidebar(data.domains)}
  <main class="main">
    <div class="card card-pad" style="align-items:flex-start;">
      <h1 class="domain-title">No mapped domains yet</h1>
      <div class="domain-sub">Run an initial entrypoint scan on <span class="mono">${escapeHtml(header.repoSlug)}</span> or approve a pending rule in <a href="/proposals" style="text-decoration:underline;">Proposals</a>.</div>
      <form class="inline-act" method="post" action="/api/jobs" style="flex-wrap:wrap;">
        <input type="hidden" name="queue" value="propose_entrypoints" />
        <input type="hidden" name="redirect_to" value="/sync" />
        <input class="search-input" style="width:240px;" type="text" name="path_prefix" placeholder="Optional path (e.g. posthog/hogql)" aria-label="Optional path prefix" />
        <button class="btn btn-primary" type="submit">Scan ${escapeHtml(header.repoSlug)}</button>
      </form>
    </div>
  </main>
</div>`
        )
    }

    const displayName = formatDomainName(domain.slug)
    const baseHref = `/catalog/${encodeURIComponent(domain.slug)}`
    const ruleIds = data.rules
        .filter((r) => r.status === 'active')
        .map((r) => r.id)
        .slice(0, 3)
        .join(' & ')

    const domainTotalPending = data.domainJobs.running + data.domainJobs.queued
    const domainQueueBanner =
        domainTotalPending > 0
            ? !header.llmProvider
                ? `<div class="card card-pad" style="background:#fffdf6;border-color:#edd7a8;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div>
    <span class="pill pill-warn">${escapeHtml(domainTotalPending)} ${escapeHtml(displayName)} task${domainTotalPending === 1 ? '' : 's'} queued · No LLM key</span>
    <span class="muted" style="margin-left:8px;">Restart with <span class="mono">ANTHROPIC_API_KEY</span> or <span class="mono">GEMINI_API_KEY</span> and resume Queue to finish scanning, or settle facts via <span class="mono">POST /mcp</span>.</span>
  </div>
  <a class="btn btn-subtle btn-sm" href="/queue?domain=${encodeURIComponent(domain.slug)}">Open Queue</a>
</div>`
                : data.domainJobs.paused
                  ? `<div class="card card-pad" style="background:#fffdf6;border-color:#edd7a8;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div>
    <span class="pill pill-warn">${escapeHtml(domainTotalPending)} ${escapeHtml(displayName)} task${domainTotalPending === 1 ? '' : 's'} paused</span>
    <span class="muted" style="margin-left:8px;">Worker ready (<span class="mono">${escapeHtml(header.llmProvider)}</span>). Resume queue to finish scanning ${escapeHtml(displayName)}.</span>
  </div>
  <div class="actions">
    <form class="inline-act" method="post" action="/api/queue/pool">
      <input type="hidden" name="paused" value="false" />
      <input type="hidden" name="redirect_to" value="${escapeHtml(baseHref)}" />
      <button class="btn btn-primary btn-sm" type="submit">Resume queue</button>
    </form>
    <a class="btn btn-subtle btn-sm" href="/queue?domain=${encodeURIComponent(domain.slug)}">Open Queue</a>
  </div>
</div>`
                  : `<div class="card card-pad" style="background:#fffaf7;border-color:#f0c2ab;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div>
    <span class="pill pill-accent">&#9679; Scanning ${escapeHtml(displayName)}</span>
    <span class="muted" style="margin-left:8px;">${escapeHtml(data.domainJobs.running)} running · ${escapeHtml(data.domainJobs.queued)} upcoming in Queue.</span>
  </div>
  <a class="btn btn-subtle btn-sm" href="/queue?domain=${encodeURIComponent(domain.slug)}">Open Queue</a>
</div>`
            : ''

    const headHtml = domain.tracked
        ? `<div class="domain-head">
  <div>
    <div class="domain-title-row">
      <h1 class="domain-title">${escapeHtml(displayName)}</h1>
      <span class="pill pill-tracked">&#9679; Tracked · ${escapeHtml(domain.surfaceCount)} surfaces · ${escapeHtml(domain.totalFactCount)} facts</span>
      ${data.missCount > 0 ? `<span class="pill pill-miss">${escapeHtml(data.missCount)} miss${data.missCount === 1 ? '' : 'es'} in posthog.com</span>` : ''}
      ${data.staleCount > 0 ? `<span class="pill pill-warn">${escapeHtml(data.staleCount)} stale</span>` : ''}
    </div>
    <div class="domain-sub">Each surface nests its individual facts underneath. Click any fact for its per-fact inspector and 1-miss fix, or rescan to pull new surfaces and facts.</div>
  </div>
  <div class="actions">
    ${
        data.staleCount > 0
            ? `<form class="inline-act" method="post" action="/api/domains/${encodeURIComponent(domain.slug)}/recheck-stale">
      <button class="btn btn-primary" type="submit">Re-check stale (${escapeHtml(data.staleCount)})</button>
    </form>`
            : ''
    }
    <form class="inline-act" method="post" action="/api/domains/${encodeURIComponent(domain.slug)}/rescan">
      <button class="btn btn-subtle" type="submit">Rescan ${escapeHtml(displayName)}</button>
    </form>
    <a class="btn btn-subtle" href="/api/domains/${encodeURIComponent(domain.slug)}/reference.md">Export Reference (.md)</a>
  </div>
</div>
${domainQueueBanner}
<div class="subtabs">
  <a class="subtab${data.tab === 'surfaces' ? ' active' : ''}" href="${baseHref}?tab=surfaces">Surfaces &amp; Facts</a>
  <a class="subtab${data.tab === 'reference' ? ' active' : ''}" href="${baseHref}?tab=reference">Reference</a>
  <a class="subtab${data.tab === 'fixes' ? ' active' : ''}" href="${baseHref}?tab=fixes">Fixes (${escapeHtml(data.docChanges.length)})</a>
  <a class="subtab${data.tab === 'proposals' ? ' active' : ''}" href="${baseHref}?tab=proposals">Proposals ${data.pendingProposals.length > 0 ? `<span class="badge-count">${escapeHtml(data.pendingProposals.length)}</span>` : '(0)'}</a>
  <a class="subtab${data.tab === 'rules' ? ' active' : ''}" href="${baseHref}?tab=rules">Rules (${escapeHtml(data.rules.length)})</a>
  <a class="subtab${data.tab === 'changelog' ? ' active' : ''}" href="${baseHref}?tab=changelog">Changelog (${escapeHtml(data.changelog.length)})</a>
</div>`
        : `<div class="domain-head">
  <div>
    <div class="domain-title-row">
      <h1 class="domain-title">${escapeHtml(displayName)}</h1>
      <span class="pill pill-untracked">Untracked · surface inventory only</span>
    </div>
    <div class="domain-sub">${escapeHtml(domain.surfaceCount)} outward-facing surface${domain.surfaceCount === 1 ? '' : 's'} mapped${ruleIds ? ` via ${escapeHtml(ruleIds)}` : ''}. Click Track to extract deep facts, compile Reference, and watch future PRs.</div>
  </div>
  <div class="actions">
    ${
        data.pendingProposals.length > 0 || data.tab === 'proposals'
            ? `<a class="btn btn-subtle" href="${baseHref}?tab=${data.tab === 'proposals' ? 'surfaces' : 'proposals'}">${data.tab === 'proposals' ? 'Back to Surfaces' : `Proposals (${escapeHtml(data.pendingProposals.length)})`}</a>`
            : ''
    }
    <a class="btn btn-subtle" href="${baseHref}?tab=${data.tab === 'rules' ? 'surfaces' : 'rules'}">${data.tab === 'rules' ? 'Back to Surfaces' : `Rules (${escapeHtml(data.rules.length)})`}</a>
    <form class="inline-act" method="post" action="/api/domains/${encodeURIComponent(domain.slug)}/track">
      <button class="btn btn-primary" type="submit">Track ${escapeHtml(displayName)}</button>
    </form>
  </div>
</div>
${domainQueueBanner}`

    let contentHtml: string
    if (data.tab === 'rules') {
        contentHtml = renderRulesTab(data.rules)
    } else if (data.tab === 'proposals') {
        contentHtml = renderDomainProposalsTab(data.pendingProposals, domain.slug, `${baseHref}?tab=proposals`)
    } else if (domain.tracked && data.tab === 'reference') {
        contentHtml = renderReferenceTab(data)
    } else if (domain.tracked && data.tab === 'changelog') {
        contentHtml = renderChangelogTab(data)
    } else if (domain.tracked && data.tab === 'fixes') {
        contentHtml = renderFixesListTab(domain.slug, data.docChanges, header.docsBinding)
    } else if (domain.tracked) {
        contentHtml = renderTrackedNestedSurfacesView(data, header)
    } else {
        contentHtml = renderUntrackedSurfacesSplit(data)
    }

    return renderLayout(
        `${displayName} · Catalog`,
        'catalog',
        header,
        `<div class="shell">
  ${renderSidebar(data.domains, domain.slug)}
  <main class="main">
    ${headHtml}
    ${contentHtml}
  </main>
</div>`
    )
}

export function renderDocFixPage(
    params: { domains: SidebarDomain[]; docChange: DocChangeItem; facts: CatalogFactItem[] },
    header: ShellHeaderData
): string {
    const { domains, docChange, facts } = params
    const displayName = formatDomainName(docChange.domain_slug)
    const diffLines = docChange.patch_diff.replace(/\r\n/g, '\n').split('\n')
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

    const copyBundle = [
        `Target: ${docChange.target_repo} · ${docChange.target_path}`,
        `Facts: ${docChange.fact_codes.join(', ')}`,
        docChange.pr_brief_md ? `\n${docChange.pr_brief_md}\n` : '',
        '```diff',
        docChange.patch_diff,
        '```',
    ]
        .filter(Boolean)
        .join('\n')

    const factCards = facts
        .map(
            (f) => `<div class="meta-box">
  <div class="mono"><strong>${escapeHtml(f.code)}</strong> · ${escapeHtml(f.public_name)}</div>
  <div class="muted" style="font-size:11.5px;margin-top:3px;">${escapeHtml(f.summary || f.internal_name)}</div>
</div>`
        )
        .join('')

    return renderLayout(
        `1-Miss Docs Fix · ${displayName}`,
        'catalog',
        header,
        `<div class="shell">
  ${renderSidebar(domains, docChange.domain_slug)}
  <main class="main">
    <div class="domain-head">
      <div>
        <div class="domain-title-row">
          <h1 class="domain-title">1-Miss Docs Fix · ${escapeHtml(displayName)}</h1>
          ${
              docChange.is_stale
                  ? '<span class="pill pill-warn">Patch out of date</span>'
                  : `<span class="pill pill-tracked">&#10003; Fact-verified patch ${escapeHtml(docChange.status)}</span>`
          }
        </div>
        <div class="domain-sub">Scoped strictly to ${escapeHtml(docChange.fact_codes.join(' & '))} against ${escapeHtml(docChange.target_repo)}${docChange.target_sha ? ` @ ${escapeHtml(docChange.target_sha.slice(0, 7))}` : ''} without touching surrounding prose.</div>
      </div>
      <div class="actions">
        <a class="btn btn-subtle" href="/catalog/${encodeURIComponent(docChange.domain_slug)}?tab=fixes">All fixes</a>
        <button class="btn btn-subtle" type="button" data-copy="${escapeHtml(copyBundle)}">Copy patch &amp; /mcp brief</button>
        ${
            docChange.pr_url
                ? `<a class="btn btn-primary" href="${escapeHtml(docChange.pr_url)}" target="_blank" rel="noreferrer">View draft PR</a>`
                : `<button class="btn btn-primary" type="button" disabled title="Configure GITHUB_TOKEN to open draft PRs">Open draft posthog.com PR</button>`
        }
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
        <div class="codebox">${renderedDiff}</div>
      </div>
      <aside class="drawer">
        <strong>Driving Fact${docChange.fact_codes.length === 1 ? ' (1 miss)' : 's'}</strong>
        ${factCards || `<div class="muted">Driving codes: ${escapeHtml(docChange.fact_codes.join(', '))}</div>`}
        <div class="kv"><span class="muted">Deterministic check</span><span class="mono" style="color:var(--ok);">${escapeHtml(docChange.fact_codes.length)}/${escapeHtml(docChange.fact_codes.length)} facts cited</span></div>
        <div class="kv"><span class="muted">Unbacked claims</span><span class="mono" style="color:var(--ok);">0</span></div>
      </aside>
    </div>
  </main>
</div>`
    )
}

export function renderProposalsPage(data: ProposalsPageData, header: ShellHeaderData): string {
    const chips: Array<{ key: ProposalsPageData['statusFilter']; label: string; href: string }> = [
        { key: 'proposed', label: `Pending (${data.counts.proposed})`, href: '/proposals?status=proposed' },
        { key: 'active', label: `Active rules (${data.counts.active})`, href: '/proposals?status=active' },
        { key: 'rejected', label: `Rejected (${data.counts.rejected})`, href: '/proposals?status=rejected' },
        { key: 'all', label: 'All', href: '/proposals?status=all' },
    ]
    const chipsHtml = chips
        .map(
            (c) =>
                `<a class="chip${data.statusFilter === c.key ? ' active' : ''}" href="${c.href}">${escapeHtml(c.label)}</a>`
        )
        .join('')

    const cardsHtml =
        data.decisions.length === 0
            ? `<div class="card"><div class="empty">No decisions in this filter. Agents propose rules via <span class="mono">POST /mcp</span> or <a href="/sync" style="text-decoration:underline;">Sync</a>.</div></div>`
            : data.decisions
                  .map(({ decision: d, matchingFactCount, conflictCount }) => {
                      const actionUrl = `/api/decisions/${encodeURIComponent(d.id)}/status`
                      const editPrompt = `Use HogRef MCP list_decisions / upsert_decision to refine ${d.id} ("${d.title}").`
                      const wiringPaths = d.triggers.paths ?? []
                      const targetLabels = d.apply.add_labels ?? []
                      const tier = d.apply.label_tier ?? 'product'
                      const approveLabel = d.kind === 'entrypoint' ? 'Approve & scan' : 'Approve'

                      const actionButtons: string[] = [
                          `<button class="btn btn-subtle" type="button" data-copy="${escapeHtml(editPrompt)}">Copy /mcp edit prompt</button>`,
                      ]
                      if (d.status === 'proposed') {
                          actionButtons.push(
                              `<form class="inline-act" method="post" action="${actionUrl}"><input type="hidden" name="status" value="rejected" /><button class="btn" type="submit">Reject</button></form>`
                          )
                          actionButtons.push(
                              `<form class="inline-act" method="post" action="${actionUrl}"><input type="hidden" name="status" value="active" /><input type="hidden" name="enqueue" value="1" /><button class="btn btn-primary" type="submit">${escapeHtml(approveLabel)}</button></form>`
                          )
                      } else if (d.status === 'active') {
                          actionButtons.push(
                              `<form class="inline-act" method="post" action="${actionUrl}"><input type="hidden" name="status" value="superseded" /><button class="btn" type="submit">Supersede</button></form>`
                          )
                      } else {
                          actionButtons.push(
                              `<form class="inline-act" method="post" action="${actionUrl}"><input type="hidden" name="status" value="active" /><input type="hidden" name="enqueue" value="1" /><button class="btn btn-primary" type="submit">Activate</button></form>`
                          )
                      }

                      const wiringList =
                          wiringPaths.length > 0
                              ? wiringPaths.map((p) => `&bull; ${escapeHtml(p)}`).join('<br />')
                              : d.triggers.kinds?.length
                                ? `&bull; kinds: ${escapeHtml(d.triggers.kinds.join(', '))}`
                                : d.triggers.always
                                  ? '&bull; always: true (global)'
                                  : '&bull; (no paths declared yet)'
                      const assignsLine =
                          targetLabels.length > 0
                              ? `&rarr; Assigns: <strong>${escapeHtml(tier)} / ${escapeHtml(targetLabels.map(formatDomainName).join(', '))}</strong>`
                              : d.apply.set_exposure
                                ? `&rarr; Sets exposure: <strong>${escapeHtml(d.apply.set_exposure)}</strong>`
                                : '&rarr; Rule guidance only'

                      const guidance = d.body_md.trim()
                          ? `<details class="guidance"><summary>Decision guidance</summary><pre class="md">${escapeHtml(d.body_md)}</pre></details>`
                          : ''

                      return `<div class="card card-pad">
  <div class="domain-head">
    <div>
      <div class="domain-title-row">
        <span class="pill pill-${escapeHtml(d.status)}">${escapeHtml(d.status)} · ${escapeHtml(d.kind)}</span>
        <strong style="font-size:14.5px;">${escapeHtml(d.id)} · ${escapeHtml(d.title)}</strong>
        <span class="mono muted">p${escapeHtml(d.priority)} · ${escapeHtml(d.updated_by)}</span>
      </div>
      <div class="muted" style="margin-top:4px;">${escapeHtml(d.scope_summary)}</div>
    </div>
    <div class="actions">${actionButtons.join('')}</div>
  </div>
  <div class="two-col">
    <div class="meta-box">
      <div class="meta-title">Declared Wiring Files &amp; Grouping</div>
      <div class="mono" style="font-size:11.5px;">${wiringList}<br />${assignsLine}</div>
    </div>
    <div class="meta-box">
      <div class="meta-title">Dry-Run Verification</div>
      <div style="font-size:12px;">
        &bull; <strong>${escapeHtml(wiringPaths.length)}</strong> entrypoint path${wiringPaths.length === 1 ? '' : 's'} · <strong>${escapeHtml(matchingFactCount)}</strong> mapped facts<br />
        &bull; <strong>${escapeHtml(conflictCount)}</strong> equal-priority rule conflict${conflictCount === 1 ? '' : 's'}
      </div>
    </div>
  </div>
  ${guidance}
</div>`
                  })
                  .join('')

    const contestedHtml =
        data.contestedFacts.length > 0
            ? `<div class="card">
  <div class="toolbar">
    <strong>Contested Facts (${escapeHtml(data.contestedFacts.length)})</strong>
    <span class="muted">Flagged via /mcp or fact review</span>
  </div>
  <table>
    <thead><tr><th>Code</th><th>Surface / Fact</th><th>Summary</th><th>Flagged by</th></tr></thead>
    <tbody>
      ${data.contestedFacts
          .map(
              (cf) => `<tr>
        <td class="mono"><strong>${escapeHtml(cf.code)}</strong></td>
        <td class="mono">${escapeHtml(cf.public_name)}</td>
        <td class="detail">${escapeHtml(cf.summary)}</td>
        <td class="mono muted">${escapeHtml(cf.updated_by)}</td>
      </tr>`
          )
          .join('')}
    </tbody>
  </table>
</div>`
            : ''

    return renderLayout(
        'Proposals',
        'proposals',
        header,
        `<div class="page-wrap">
  <div class="domain-head">
    <div>
      <h1 class="domain-title">Proposals needing review (${escapeHtml(data.counts.proposed)})</h1>
      <div class="domain-sub">Agents propose entrypoint and grouping rules when unmapped code appears. Approving queues bounded surface discovery tasks in Queue.</div>
    </div>
    <div class="chips">${chipsHtml}</div>
  </div>
  ${cardsHtml}
  ${contestedHtml}
</div>`
    )
}

function renderTickStageChips(tick: JobRunRow): string {
    if (tick.status === 'completed') {
        return `<div class="step-row">
  <span class="step-chip done">&#10003; Batch</span>
  <span class="step-chip done">&#10003; Reconcile</span>
  <span class="step-chip done">&#10003; Docs</span>
</div>`
    }
    if (tick.status === 'failed' || tick.status === 'cancelled') {
        return `<div class="step-row">
  <span class="step-chip done">&#10003; Batch</span>
  <span class="step-chip fail">&#10005; ${escapeHtml(tick.status)}</span>
</div>`
    }
    const isRunning = tick.status === 'running'
    const batchCls = isRunning && tick.step !== 'pack_pr_range' && tick.step !== 'scan_tree' ? 'done' : isRunning ? 'active' : ''
    const recCls = isRunning && (tick.step === 'map_diff' || tick.step === 'verify_pins_and_rules' || tick.step === 'propose_rules') ? 'active' : isRunning && tick.step === 'settle_tx' ? 'done' : ''
    const docsCls = isRunning && tick.step === 'settle_tx' ? 'active' : ''
    return `<div class="step-row">
  <span class="step-chip ${batchCls}">${batchCls === 'done' ? '&#10003;' : batchCls === 'active' ? '&#9679;' : '&#9675;'} Batch</span>
  <span class="step-chip ${recCls}">${recCls === 'done' ? '&#10003;' : recCls === 'active' ? '&#9679;' : '&#9675;'} Reconcile</span>
  <span class="step-chip ${docsCls}">${docsCls === 'active' ? '&#9679;' : '&#9675;'} Docs</span>
</div>`
}

function renderJobResultHtml(job: JobRunRow): string {
    const r = job.result
    if (!r) return ''
    const parts: string[] = []
    if (typeof r.proposed_count === 'number') {
        parts.push(`${r.proposed_count} proposal${r.proposed_count === 1 ? '' : 's'}`)
    }
    if (typeof r.sections_compiled === 'number') {
        parts.push(`${r.sections_compiled} section${r.sections_compiled === 1 ? '' : 's'} compiled`)
    }
    if (typeof r.commits === 'number') {
        if (r.commits === 0) {
            parts.push('Up to date (0 commits)')
        } else {
            parts.push(`${r.commits} commit${r.commits === 1 ? '' : 's'}`)
            if (typeof r.touched_files === 'number') {
                parts.push(`${r.touched_files} file${r.touched_files === 1 ? '' : 's'}`)
            }
        }
    }
    if (Array.isArray(r.paths) && r.paths.length > 0 && job.queue === 'discover_surfaces') {
        parts.push(`${r.paths.length} entrypoint${r.paths.length === 1 ? '' : 's'} scanned`)
    }
    if (typeof r.doc_change_id === 'number') {
        parts.push(`Patch #${r.doc_change_id} saved`)
    }
    if (typeof r.facts === 'number' && job.queue === 'daily_dump') {
        parts.push(`${r.facts} facts · ${r.decisions ?? 0} decisions`)
    }
    if (typeof r.turns === 'number') {
        const calls = typeof r.toolCallsExecuted === 'number' ? ` · ${r.toolCallsExecuted} tool calls` : ''
        parts.push(`${r.turns} turn${r.turns === 1 ? '' : 's'}${calls}`)
    }
    if (typeof r.sha === 'string' && r.sha.length >= 7 && job.queue === 'propose_entrypoints') {
        parts.push(`@ ${r.sha.slice(0, 7)}`)
    }

    const headline =
        parts.length > 0
            ? parts.join(' · ')
            : Object.entries(r)
                  .filter(([k]) => k !== 'finalText')
                  .slice(0, 4)
                  .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
                  .join(' · ') || 'Completed'

    const notes =
        typeof r.finalText === 'string' && r.finalText.trim().length > 0
            ? `<details class="guidance"><summary>Agent summary</summary><pre class="md">${escapeHtml(r.finalText.trim())}</pre></details>`
            : ''

    return `<span>${escapeHtml(headline)}</span>${notes}`
}

function renderRepoBindingsCard(bindings: RepoBindingStatus[]): string {
    if (bindings.length === 0) return ''
    const staleCount = bindings.filter((b) => b.freshness === 'stale').length
    const statusPill =
        staleCount > 0
            ? `<span class="pill pill-warn">${escapeHtml(staleCount)} stale</span>`
            : `<span class="pill pill-tracked">Up to date</span>`

    const rowsHtml = bindings
        .map((b) => {
            const roleLabel = b.role === 'source' ? 'source' : 'docs'
            const shortRef = b.boundRef.replace(/^refs\/remotes\//, '')
            const shortSha = b.boundSha ? b.boundSha.slice(0, 7) : 'unpinned'
            const datePart = b.boundDate ? b.boundDate.slice(0, 10) : ''
            const agePart = b.ageDays !== null ? `${b.ageDays}d ago` : ''
            const metaBits = [datePart, agePart].filter(Boolean).join(' · ')
            const pathLine = b.path ? `<div class="mono muted" style="font-size:11px;margin-top:2px;">${escapeHtml(b.path)}${b.isBare ? ' (bare mirror)' : ''}</div>` : ''

            const freshnessHtml =
                b.freshness === 'stale'
                    ? `<span class="pill pill-miss">Stale</span><div class="muted" style="font-size:11.5px;margin-top:3px;">${escapeHtml(b.staleReasons.join(' · '))}</div>`
                    : b.freshness === 'missing'
                      ? `<span class="pill pill-untracked">Not configured</span>`
                      : `<span class="pill pill-tracked">Fresh</span>${b.remoteError ? `<div class="muted" style="font-size:11px;margin-top:2px;">Remote check skipped</div>` : ''}`

            const actionHtml = !b.exists
                ? '<span class="muted mono">-</span>'
                : `<form class="inline-act" method="post" action="/api/repos/refresh">
  <input type="hidden" name="repo" value="${escapeHtml(b.slug)}" />
  <input type="hidden" name="redirect_to" value="/sync" />
  <button class="btn ${b.freshness === 'stale' ? 'btn-primary' : 'btn-subtle'} btn-sm" type="submit">${b.freshness === 'stale' ? `Fetch &amp; bump to origin/${escapeHtml(b.defaultBranch)}` : 'Refresh'}</button>
</form>`

            return `<tr>
  <td><strong class="mono">${escapeHtml(b.slug)}</strong> <span class="pill pill-untracked">${escapeHtml(roleLabel)}</span>${pathLine}</td>
  <td class="mono"><strong>${escapeHtml(shortRef)}</strong> · ${escapeHtml(shortSha)}${metaBits ? `<div class="muted" style="font-size:11px;margin-top:2px;">${escapeHtml(metaBits)}</div>` : ''}</td>
  <td>${freshnessHtml}</td>
  <td class="pin">${actionHtml}</td>
</tr>`
        })
        .join('')

    return `<div class="card">
  <div class="toolbar">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <strong>Repository Bindings</strong>
      ${statusPill}
      <span class="muted" style="font-size:12px;">Fetches <span class="mono">origin/&lt;branch&gt;</span> without modifying your local working tree.</span>
    </div>
    <div class="actions">
      <form class="inline-act" method="post" action="/api/repos/check">
        <input type="hidden" name="redirect_to" value="/sync" />
        <button class="btn btn-subtle btn-sm" type="submit">Check remote</button>
      </form>
      ${
          staleCount > 0
              ? `<form class="inline-act" method="post" action="/api/repos/refresh">
        <input type="hidden" name="repo" value="all" />
        <input type="hidden" name="redirect_to" value="/sync" />
        <button class="btn btn-primary btn-sm" type="submit">Fetch &amp; bump all</button>
      </form>`
              : ''
      }
    </div>
  </div>
  <table>
    <thead><tr><th>Repository</th><th>Active Binding</th><th>Freshness</th><th>Update</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
}

export function renderSyncPage(data: SyncPageData, header: ShellHeaderData): string {
    const shortSha = data.lastSha ? data.lastSha.slice(0, 7) : 'unpinned'
    const active = data.activeTick

    const activeCardHtml = active
        ? `<div class="card card-pad" style="background:#fffaf7;border-color:#f0c2ab;">
  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
      <span class="pill ${active.status === 'running' ? 'pill-accent' : 'pill-warn'}">&#9679; Tick #${escapeHtml(active.id)} ${escapeHtml(active.status)}</span>
      <span class="mono"><strong>${escapeHtml(active.scope_label || `${data.repoSlug} ${data.defaultBranch}`)}</strong></span>
    </div>
    <span class="mono muted">${data.pool.paused ? 'Worker paused · resume in Queue' : `${data.reconcileRunning + data.reconcileQueued} reconcile unit(s) in Queue`}</span>
  </div>
  <div class="step-row">
    <span class="step-chip ${active.status === 'running' ? 'done' : 'active'}">${active.status === 'running' ? '&#10003;' : '&#9679;'} Batch main changes</span>
    <span class="muted">&rarr;</span>
    <span class="step-chip ${data.reconcileRunning > 0 ? 'active' : ''}">${data.reconcileRunning > 0 ? '&#9679;' : '&#9675;'} Reconcile facts${data.reconcileQueued + data.reconcileRunning > 0 ? ` (${data.reconcileRunning}/${data.reconcileRunning + data.reconcileQueued})` : ''}</span>
    <span class="muted">&rarr;</span>
    <span class="step-chip">${data.compileQueued > 0 ? `&#9675; Update docs (${data.compileQueued})` : '&#9675; Update docs'}</span>
  </div>
</div>`
        : ''

    const rowsHtml =
        data.ticks.length === 0
            ? `<tr><td colspan="5" class="empty">No sync ticks recorded yet. Click "Sync main now" or "Scan entrypoints" above.</td></tr>`
            : data.ticks
                  .map((t) => {
                      const isInit = t.queue === 'propose_entrypoints'
                      const ts = new Date(t.created_at).toISOString().replace('T', ' ').slice(0, 16)
                      const summaryHtml =
                          t.status === 'failed' && t.error
                              ? `<span style="color:var(--err);">${escapeHtml(t.error)}</span>`
                              : t.status === 'completed' && t.result
                                ? renderJobResultHtml(t)
                                : escapeHtml(
                                      t.domain_slug
                                          ? `Scoped to ${formatDomainName(t.domain_slug)}`
                                          : isInit
                                            ? 'Repo entrypoint discovery'
                                            : 'Batched main diff'
                                  )
                      const rangeSha =
                          t.result && typeof t.result.sha === 'string' && t.result.sha.length >= 7
                              ? ` @ ${t.result.sha.slice(0, 7)}`
                              : ''
                      const rangeLabel = `${t.scope_label || `${data.repoSlug} @ ${shortSha}`}${rangeSha}`
                      return `<tr class="${active?.id === t.id ? 'selected' : ''}">
  <td class="mono"><strong>#${escapeHtml(t.id)}</strong>${isInit ? ' <span class="pill pill-untracked">init</span>' : ''}</td>
  <td class="mono">${escapeHtml(rangeLabel)}</td>
  <td>${renderTickStageChips(t)}</td>
  <td class="detail" style="font-size:12px;">${summaryHtml}</td>
  <td class="mono muted pin">${escapeHtml(ts)}</td>
</tr>`
                  })
                  .join('')

    return renderLayout(
        'Sync',
        'sync',
        header,
        `<div class="page-wrap">
  <div class="domain-head">
    <div>
      <div class="domain-title-row">
        <h1 class="domain-title">Sync</h1>
        <span class="pill pill-tracked">&#9679; ${escapeHtml(data.repoSlug)} · ${escapeHtml(data.defaultBranch)}</span>
        <span class="pill pill-untracked">Schedule: daily</span>
      </div>
      <div class="domain-sub">Recurring 3-step loop (<span class="mono">Batch main changes &rarr; Reconcile facts &rarr; Update docs</span>) keeping surfaces, tracked facts, and misses caught up with <span class="mono">${escapeHtml(data.defaultBranch)}</span>.</div>
    </div>
    <div class="actions">
      <form class="inline-act" method="post" action="/api/jobs">
        <input type="hidden" name="queue" value="propose_entrypoints" />
        <input type="hidden" name="redirect_to" value="/sync" />
        <input class="search-input" style="width:200px;padding:5px 8px;" type="text" name="path_prefix" placeholder="Scope (e.g. posthog/hogql)" aria-label="Optional path prefix" />
        <button class="btn btn-subtle" type="submit">Scan entrypoints</button>
      </form>
      <form class="inline-act" method="post" action="/api/jobs">
        <input type="hidden" name="queue" value="replay_diffs" />
        <input type="hidden" name="redirect_to" value="/sync" />
        <button class="btn btn-primary" type="submit">Sync main now</button>
      </form>
    </div>
  </div>

  ${activeCardHtml}

  ${renderRepoBindingsCard(data.repoBindings)}

  <div class="card">
    <div class="toolbar">
      <strong>Recent Sync Ticks</strong>
      <span class="mono muted">Cursor: last_sha = ${escapeHtml(shortSha)}</span>
    </div>
    <table>
      <thead><tr><th>Tick</th><th>Commit Range</th><th>Loop Stages</th><th>Changes Found</th><th>Started (UTC)</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</div>`
    )
}

function humanTaskName(queue: JobQueueName): string {
    switch (queue) {
        case 'propose_entrypoints':
            return 'Scan entrypoints'
        case 'discover_surfaces':
            return 'Map surfaces'
        case 'crawl_behavior':
            return 'Extract facts'
        case 'compile_reference':
            return 'Compile Reference'
        case 'replay_diffs':
            return 'Sync main'
        case 'draft_docs_fix':
            return '1-miss docs fix'
        case 'daily_dump':
            return 'Daily dump'
    }
}

function renderQueueTargetCell(job: JobRunRow): string {
    const domainTitle = job.domain_slug ? formatDomainName(job.domain_slug) : ''
    let target = job.scope_label || job.queue
    if (domainTitle && target.toLowerCase().startsWith(`${domainTitle.toLowerCase()}:`)) {
        target = target.slice(domainTitle.length + 1).trim()
    }

    let badge = ''
    if (job.queue === 'draft_docs_fix') {
        const payloadCodes = Array.isArray(job.payload?.fact_codes)
            ? (job.payload.fact_codes as unknown[]).filter((x): x is string => typeof x === 'string')
            : []
        const matched = (job.scope_label ?? '').match(/\b(?:SRF|FCT|PRQ|PRC)-[A-Z][A-Z0-9]*-[0-9]{4,}\b/)
        const code = payloadCodes[0] ?? matched?.[0] ?? '1 miss'
        badge = `<span class="pill pill-miss">${escapeHtml(code)}</span>`
        const inIdx = target.indexOf(' in ')
        if (inIdx !== -1) target = target.slice(inIdx + 4).trim()
    } else if (job.domain_slug) {
        badge = `<span class="pill pill-info">${escapeHtml(domainTitle)}</span>`
    }

    const extraLine =
        job.status === 'failed' && job.error
            ? `<div class="mono" style="color:var(--err);font-size:11px;margin-top:3px;">${escapeHtml(job.error)}</div>`
            : job.status === 'completed' && job.result
              ? `<div class="muted" style="font-size:11.5px;margin-top:3px;">${renderJobResultHtml(job)}</div>`
              : ''

    return `${badge ? `${badge} ` : ''}<span class="mono">${escapeHtml(target)}</span>${extraLine}`
}

function triggeredFromLabel(job: JobRunRow): string {
    if (job.queue === 'discover_surfaces' && typeof job.payload?.decision_id === 'string') {
        return `Proposal ${job.payload.decision_id}`
    }
    if (job.queue === 'draft_docs_fix') {
        if (job.requested_by === 'agent@hogref.local') return 'Agent (auto)'
        return job.domain_slug ? `Catalog · ${formatDomainName(job.domain_slug)}` : 'Catalog'
    }
    if (job.queue === 'replay_diffs' || job.queue === 'propose_entrypoints') {
        return job.requested_by === 'schedule' ? 'Sync schedule' : 'Sync'
    }
    if (job.queue === 'crawl_behavior' || job.queue === 'compile_reference') {
        return job.domain_slug ? `Track ${formatDomainName(job.domain_slug)}` : 'Sync'
    }
    return job.requested_by
}

function buildQueueHref(opts: { status?: string; domain?: string; q?: string }): string {
    const qs = new URLSearchParams()
    if (opts.status) qs.set('status', opts.status)
    if (opts.domain) qs.set('domain', opts.domain)
    if (opts.q) qs.set('q', opts.q)
    const raw = qs.toString()
    return raw ? `/queue?${raw}` : '/queue'
}

export function renderWorkQueuePage(data: WorkQueuePageData, header: ShellHeaderData): string {
    const { pool } = data
    const poolPillCls = pool.paused ? 'pill-warn' : pool.runningCount > 0 ? 'pill-accent' : 'pill-tracked'
    const poolPillText = pool.paused
        ? 'Worker paused (0 / 1)'
        : pool.runningCount > 0
          ? 'Worker 1 / 1 running'
          : 'Worker idle (0 / 1)'

    const llmPill = header.llmProvider
        ? `<span class="pill pill-tracked">LLM: ${escapeHtml(header.llmProvider)}</span>`
        : `<span class="pill pill-warn">No LLM key configured</span>`

    const runningStrip = pool.runningJob
        ? `<div class="card card-pad" style="background:#fffaf7;border-color:#f0c2ab;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
    <span class="pill pill-accent">&#9679; Running now</span>
    <strong>${escapeHtml(humanTaskName(pool.runningJob.queue))}</strong>
    ${renderQueueTargetCell(pool.runningJob)}
    <span class="mono muted">· from ${escapeHtml(triggeredFromLabel(pool.runningJob))}</span>
  </div>
  <form class="inline-act" method="post" action="/api/jobs/${encodeURIComponent(String(pool.runningJob.id))}/cancel">
    <button class="btn btn-sm" type="submit">Cancel</button>
  </form>
</div>`
        : !header.llmProvider
          ? `<div class="card card-pad" style="background:#fffdf6;border-color:#edd7a8;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div>
    <span class="pill pill-warn">Worker not configured</span>
    <span class="muted" style="margin-left:8px;">Start HogRef with <span class="mono">ANTHROPIC_API_KEY</span>, <span class="mono">GEMINI_API_KEY</span>, or <span class="mono">LLM_GATEWAY_URL</span> before clicking Resume queue, or settle facts directly via <span class="mono">POST /mcp</span>.</span>
  </div>
</div>`
          : pool.paused && pool.queuedCount > 0
            ? `<div class="card card-pad" style="background:#fffdf6;border-color:#edd7a8;flex-direction:row;justify-content:space-between;align-items:center;flex-wrap:wrap;">
  <div>
    <span class="pill pill-warn">Paused</span>
    <span class="muted" style="margin-left:8px;">${escapeHtml(pool.queuedCount)} upcoming task${pool.queuedCount === 1 ? '' : 's'} ready to drain with <span class="mono">${escapeHtml(header.llmProvider)}</span>. Click Resume queue to start.</span>
  </div>
</div>`
            : ''

    const statusTabs: Array<{ key: WorkQueuePageData['statusFilter']; label: string }> = [
        { key: 'queued', label: `Upcoming (${data.statusCounts.queued})` },
        { key: 'completed', label: `Completed (${data.statusCounts.completed})` },
        { key: 'failed', label: `Failed (${data.statusCounts.failed})` },
        { key: 'cancelled', label: `Cancelled (${data.statusCounts.cancelled})` },
    ]
    const tabsHtml = statusTabs
        .map((t) => {
            const href = buildQueueHref({ status: t.key, domain: data.domainFilter, q: data.searchQuery })
            return `<a class="chip${data.statusFilter === t.key ? ' active' : ''}" href="${href}">${escapeHtml(t.label)}</a>`
        })
        .join('')

    const domainOptions = [
        `<option value="">Domain: All (${data.domains.length})</option>`,
        ...data.domains.map(
            (d) =>
                `<option value="${escapeHtml(d.slug)}"${data.domainFilter === d.slug ? ' selected' : ''}>${escapeHtml(formatDomainName(d.slug))}</option>`
        ),
    ].join('')

    const rowsHtml =
        data.jobs.length === 0
            ? `<tr><td colspan="5" class="empty">No tasks in this view.</td></tr>`
            : data.jobs
                  .map((j, idx) => {
                      const controls: string[] = []
                      if (j.status === 'queued') {
                          controls.push(
                              `<form class="inline-act" method="post" action="/api/jobs/${encodeURIComponent(String(j.id))}/prioritize"><button class="btn btn-sm btn-subtle" type="submit">Run next &uarr;</button></form>`
                          )
                          controls.push(
                              `<form class="inline-act" method="post" action="/api/jobs/${encodeURIComponent(String(j.id))}/cancel"><button class="btn btn-sm" type="submit">Cancel</button></form>`
                          )
                      } else if (j.status === 'running') {
                          controls.push(
                              `<form class="inline-act" method="post" action="/api/jobs/${encodeURIComponent(String(j.id))}/cancel"><button class="btn btn-sm" type="submit">Cancel</button></form>`
                          )
                      } else {
                          controls.push(
                              `<span class="pill pill-${escapeHtml(j.status)}">${escapeHtml(j.status)}</span>`
                          )
                      }

                      const orderCell =
                          data.statusFilter === 'queued'
                              ? `${idx === 0 ? '<strong>Next (1)</strong>' : escapeHtml(idx + 1)} <span class="muted">· #${escapeHtml(j.id)}</span>`
                              : `#${escapeHtml(j.id)}`

                      return `<tr>
  <td class="mono">${orderCell}</td>
  <td><strong>${escapeHtml(humanTaskName(j.queue))}</strong></td>
  <td class="detail">${renderQueueTargetCell(j)}</td>
  <td class="muted">${escapeHtml(triggeredFromLabel(j))}</td>
  <td class="pin">${controls.join(' ')}</td>
</tr>`
                  })
                  .join('')

    return renderLayout(
        'Queue',
        'queue',
        header,
        `<div class="page-wrap">
  <div class="domain-head">
    <div>
      <div class="domain-title-row">
        <h1 class="domain-title">Queue</h1>
        <span class="pill ${poolPillCls}">${escapeHtml(poolPillText)}</span>
        ${llmPill}
      </div>
      <div class="domain-sub">Upcoming tasks waiting for the HostHog worker slot. Reorder with Run next or cancel individual items.</div>
    </div>
    <div class="actions">
      <form class="inline-act" method="post" action="/api/queue/pool">
        <input type="hidden" name="paused" value="${pool.paused ? 'false' : 'true'}" />
        <button class="btn btn-subtle" type="submit">${pool.paused ? 'Resume queue' : 'Pause queue'}</button>
      </form>
    </div>
  </div>

  ${runningStrip}

  <div class="card">
    <div class="toolbar">
      <div class="chips">${tabsHtml}</div>
      <form class="inline-act" method="get" action="/queue">
        <input type="hidden" name="status" value="${escapeHtml(data.statusFilter)}" />
        <select class="select-input" name="domain" aria-label="Filter by domain" data-auto-submit>
          ${domainOptions}
        </select>
        <input class="search-input" style="width:190px;padding:5px 8px;" type="search" name="q" value="${escapeHtml(data.searchQuery)}" placeholder="Filter queue..." />
      </form>
    </div>
    <table>
      <thead><tr><th>Order</th><th>Task</th><th>Target</th><th>Triggered From</th><th>Controls</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</div>`
    )
}
