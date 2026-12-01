/**
 * Render the standalone PostHog 3000 Derived Knowledge Leaderboard, Tool Drill-Down,
 * and plain raw Markdown Skills directory HTML.
 */
export function renderMockHtml(payload) {
    const jsonBlob = JSON.stringify(payload).replace(/</g, '\\u003c');
    return renderTemplate(jsonBlob);
}

/** Surface aliases shared by the browser client and the static-site shard builder. */
export const SURFACE_CODE_ALIAS = Object.freeze({
    ui: 'UI', api: 'API', mcp: 'MCP',
    'sdk:web': 'WEB', web: 'WEB',
    'sdk:ts': 'TS', ts: 'TS',
    'sdk:node': 'NODE', node: 'NODE',
    'sdk:python': 'PY', py: 'PY', python: 'PY',
    'sdk:rust': 'RS', rs: 'RS', rust: 'RS',
    'sdk:go': 'GO', go: 'GO',
    'sdk:ruby': 'RB', rb: 'RB', ruby: 'RB',
    'sdk:php': 'PHP', php: 'PHP',
    'sdk:dotnet': 'CS', cs: 'CS', dotnet: 'CS',
    'sdk:java': 'JAVA', java: 'JAVA',
    'sdk:kmp': 'KMP', kmp: 'KMP',
    'sdk:react-native': 'RN', rn: 'RN',
    'sdk:ios': 'IOS', ios: 'IOS',
    'sdk:android': 'AND', and: 'AND', android: 'AND',
    'sdk:flutter': 'FLT', flt: 'FLT', flutter: 'FLT',
    'sdk:elixir': 'EX', ex: 'EX', elixir: 'EX',
});

const DATA_PLACEHOLDER = '__DOCS_COVERAGE_DATA__';

/**
 * Split the single-file template into the cacheable app shell pieces the sharded static site serves:
 * page title, stylesheet, body markup, and the client script with the inline DATA line removed.
 */
export function renderAppParts() {
    const html = renderTemplate(DATA_PLACEHOLDER);
    const between = (start, end, from = 0) => {
        const i = html.indexOf(start, from);
        const j = i < 0 ? -1 : html.indexOf(end, i + start.length);
        if (i < 0 || j < 0) throw new Error(`renderAppParts: template marker ${start} is missing`);
        return html.slice(i + start.length, j);
    };
    const bodyStart = html.indexOf('<body>') + '<body>'.length;
    const openTag = '<' + 'script>';
    const closeTag = '</' + 'script>';
    const scriptStart = html.indexOf(openTag, bodyStart);
    const scriptEnd = scriptStart < 0 ? -1 : html.indexOf(closeTag, scriptStart + openTag.length);
    if (scriptStart < 0 || scriptEnd < 0) throw new Error('renderAppParts: template script marker is missing');
    const script = html.slice(scriptStart + openTag.length, scriptEnd);
    const dataLine = `const DATA = ${DATA_PLACEHOLDER};`;
    if (!script.includes(dataLine)) throw new Error('renderAppParts: the client DATA line is missing');
    return {
        title: between('<title>', '</title>'),
        css: between('<style>', '</style>'),
        bodyHtml: html.slice(bodyStart, scriptStart),
        clientJs: script.replace(dataLine, ''),
    };
}

function renderTemplate(jsonBlob) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PostHog Derived Knowledge: docs coverage and skills</title>
<style>
:root {
  --bg-primary: hsl(75deg 14% 95%);
  --bg-sidebar: hsl(75deg 14% 96.5%);
  --bg-surface: #ffffff;
  --bg-surface-secondary: hsl(70deg 16% 93%);
  --bg-table-header: #f9faf7;
  --bg-hover: rgba(0, 0, 0, 0.04);
  --bg-active: rgba(245, 78, 0, 0.09);
  --border-primary: #dadbd2;
  --border-bold: #c1c2b9;
  --text-primary: #111111;
  --text-secondary: rgba(17, 17, 17, 0.72);
  --text-tertiary: rgba(17, 17, 17, 0.56);
  --accent: #f54e00;
  --accent-soft: rgba(245, 78, 0, 0.10);
  --link: #1d4aff;
  --success: #2e6e00;
  --success-bar: #388600;
  --success-bg: #eef7e6;
  --success-border: #b6d89c;
  --warning: #925400;
  --warning-bar: #f7a501;
  --warning-bg: #fef5e0;
  --warning-border: #f0cf85;
  --danger: #c63106;
  --danger-bar: #db3707;
  --danger-bg: #fdece7;
  --danger-border: #f2b4a2;
  --info: #1d4ed8;
  --info-bg: #eff4ff;
  --info-border: #bfdbfe;
  --unbound-bar: #9ea39b;
  --excl-bar: #d5d7cf;
  --radius: 6px;
  --btn-bg: #ffffff;
  --btn-border: #cccac2;
  --btn-border-hover: #a5a399;
  --btn-frame: #e1dddd;
  --btn-primary-border: #b17816;
  --btn-primary-frame: #eb9d2a;
  --podium-1-fg: #9a5b00;
  --podium-1-bg: rgba(245, 158, 11, 0.13);
  --podium-1-border: rgba(217, 119, 6, 0.42);
  --podium-1-edge: #e59400;
  --podium-1-wash: rgba(245, 158, 11, 0.055);
  --podium-1-wash-hover: rgba(245, 158, 11, 0.10);
  --podium-2-fg: #1d4ed8;
  --podium-2-bg: rgba(37, 99, 235, 0.10);
  --podium-2-border: rgba(37, 99, 235, 0.34);
  --podium-2-edge: #3b82f6;
  --podium-2-wash: rgba(37, 99, 235, 0.045);
  --podium-2-wash-hover: rgba(37, 99, 235, 0.085);
  --podium-3-fg: #6d28d9;
  --podium-3-bg: rgba(124, 58, 237, 0.10);
  --podium-3-border: rgba(124, 58, 237, 0.34);
  --podium-3-edge: #8b5cf6;
  --podium-3-wash: rgba(124, 58, 237, 0.045);
  --podium-3-wash-hover: rgba(124, 58, 237, 0.085);
}

[data-theme="dark"] {
  --bg-primary: hsl(240deg 8% 8%);
  --bg-sidebar: hsl(240deg 8% 10%);
  --bg-surface: hsl(235deg 8% 15%);
  --bg-surface-secondary: #21242b;
  --bg-table-header: #232429;
  --bg-hover: rgba(255, 255, 255, 0.06);
  --bg-active: rgba(247, 165, 3, 0.14);
  --border-primary: hsl(230deg 8% 20%);
  --border-bold: hsl(230deg 8% 30%);
  --text-primary: #f3f4f6;
  --text-secondary: rgba(255, 255, 255, 0.74);
  --text-tertiary: rgba(255, 255, 255, 0.54);
  --accent: #f7a503;
  --accent-soft: rgba(247, 165, 3, 0.14);
  --link: #60a5fa;
  --success: #58d68d;
  --success-bar: #3fb950;
  --success-bg: rgba(56, 134, 0, 0.22);
  --success-border: rgba(88, 214, 141, 0.35);
  --warning: #fbbf24;
  --warning-bar: #f59e0b;
  --warning-bg: rgba(247, 165, 1, 0.16);
  --warning-border: rgba(251, 191, 36, 0.35);
  --danger: #f87171;
  --danger-bar: #ef4444;
  --danger-bg: rgba(219, 55, 7, 0.2);
  --danger-border: rgba(248, 113, 113, 0.35);
  --info: #93c5fd;
  --info-bg: rgba(59, 130, 246, 0.18);
  --info-border: rgba(147, 197, 253, 0.35);
  --unbound-bar: #6b7280;
  --excl-bar: #3f424a;
  --btn-bg: #1d1f27;
  --btn-border: #4a4c52;
  --btn-border-hover: #6c6f78;
  --btn-frame: #323232;
  --btn-primary-border: #b17816;
  --btn-primary-frame: #926826;
  --podium-1-fg: #f7a503;
  --podium-1-bg: rgba(247, 165, 3, 0.14);
  --podium-1-border: rgba(247, 165, 3, 0.42);
  --podium-1-edge: #f7a503;
  --podium-1-wash: rgba(247, 165, 3, 0.06);
  --podium-1-wash-hover: rgba(247, 165, 3, 0.11);
  --podium-2-fg: #60a5fa;
  --podium-2-bg: rgba(96, 165, 250, 0.13);
  --podium-2-border: rgba(96, 165, 250, 0.38);
  --podium-2-edge: #60a5fa;
  --podium-2-wash: rgba(96, 165, 250, 0.055);
  --podium-2-wash-hover: rgba(96, 165, 250, 0.10);
  --podium-3-fg: #c084fc;
  --podium-3-bg: rgba(192, 132, 252, 0.13);
  --podium-3-border: rgba(192, 132, 252, 0.38);
  --podium-3-edge: #a78bfa;
  --podium-3-wash: rgba(167, 139, 250, 0.055);
  --podium-3-wash-hover: rgba(167, 139, 250, 0.10);
}

* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: 14px/1.5 "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--link); text-decoration: none; }
a:hover { text-decoration: underline; }
button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible, tr[tabindex="0"]:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.app-shell { display: flex; min-height: 100vh; }

aside.sidebar {
  width: 244px;
  flex-shrink: 0;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border-primary);
  display: flex;
  flex-direction: column;
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
  padding: 12px 10px;
  gap: 14px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  font-weight: 700;
  font-size: 13px;
  letter-spacing: -0.015em;
  white-space: nowrap;
}

.side-group-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-tertiary);
  padding: 0 8px 4px;
}

.side-list { display: flex; flex-direction: column; gap: 2px; }

.side-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.side-item:hover:not(:disabled) { background: var(--bg-hover); }
.side-item.active {
  background: var(--bg-active);
  border-color: var(--accent-soft);
  font-weight: 600;
}
.side-item:disabled, .side-item[aria-disabled="true"] {
  opacity: 0.44;
  cursor: not-allowed;
  color: var(--text-secondary);
}
.side-item .right-meta {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}
.side-item.active .right-meta { color: var(--accent); font-weight: 600; }

.dot { width: 9px; height: 9px; border-radius: 999px; flex-shrink: 0; }
.dot.muted { background: var(--text-tertiary) !important; opacity: 0.45; }

.sidebar-footer {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--border-primary);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pin-box {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--text-tertiary);
  padding: 0 6px;
  line-height: 1.45;
}

.workspace { flex: 1; min-width: 0; display: flex; flex-direction: column; }

.topbar {
  height: 46px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border-primary);
  background: var(--bg-primary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  position: sticky;
  top: 0;
  z-index: 15;
}
.breadcrumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
  flex-wrap: wrap;
}
.crumb-btn {
  background: none;
  border: none;
  padding: 2px 4px;
  margin: -2px -4px;
  border-radius: 4px;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}
.crumb-btn:hover { color: var(--text-primary); background: var(--bg-hover); }
.crumb-current { color: var(--text-primary); font-weight: 600; }
.crumb-sep { color: var(--text-tertiary); }

.main-inner {
  max-width: 1280px;
  width: 100%;
  margin: 0 auto;
  padding: 20px 24px 56px;
}

.scene-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.scene-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
h1.scene-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
}
h2.panel-title { margin: 0 0 4px; font-size: 15px; font-weight: 700; }
.scene-sub { margin: 4px 0 0; color: var(--text-secondary); font-size: 13px; max-width: 72ch; }

.lemon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 33px;
  padding: 0 11px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  border-radius: var(--radius);
  border: 1px solid var(--btn-border);
  background: var(--btn-bg);
  color: var(--text-primary);
  box-shadow: 0 2px 0 0 var(--btn-frame);
  cursor: pointer;
  white-space: nowrap;
  text-decoration: none;
  transition: border-color 100ms ease, transform 80ms ease;
}
.lemon-btn:hover:not(:disabled) { border-color: var(--btn-border-hover); text-decoration: none; }
.lemon-btn:active:not(:disabled) { transform: translateY(1px); box-shadow: none; }
.lemon-btn:disabled { opacity: 0.45; cursor: not-allowed; box-shadow: none; }
.lemon-btn.sm { height: 27px; padding: 0 8px; font-size: 12px; }
.lemon-btn.primary { border-color: var(--btn-primary-border); box-shadow: 0 2px 0 0 var(--btn-primary-frame); }
[data-theme="dark"] .lemon-btn.primary { background: var(--accent); color: #111111; }

.kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}
.kpis.kpis-5 {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
.kpis.kpis-6 {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}
@media (max-width: 1260px) { .kpis.kpis-6 { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 1180px) { .kpis.kpis-5 { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 1020px) { .kpis, .kpis.kpis-5, .kpis.kpis-6 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 600px) { .kpis, .kpis.kpis-5, .kpis.kpis-6 { grid-template-columns: 1fr; } }

.card {
  background: var(--bg-surface);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius);
  padding: 14px 16px;
}
.kpi-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
}
.kpi-bar-wrap {
  margin-top: auto;
  padding-top: 10px;
}
.poc-disclaimer {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px;
  margin-bottom: 14px;
  border-radius: var(--radius);
  border: 1px solid var(--warning-border);
  border-left: 3px solid var(--warning-bar);
  background: var(--warning-bg);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.5;
}
.poc-disclaimer-badge {
  flex-shrink: 0;
  margin-top: 1px;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--warning-border);
  background: var(--bg-surface);
  color: var(--warning);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  line-height: 1.45;
}
.poc-disclaimer strong {
  color: var(--text-primary);
  font-weight: 600;
}
.kpi-label { font-size: 12px; font-weight: 600; color: var(--text-secondary); }
.kpi-val { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; margin-top: 4px; font-variant-numeric: tabular-nums; }
.kpi-note { font-size: 12px; color: var(--text-tertiary); margin-top: 4px; font-variant-numeric: tabular-nums; }

.lemon-table-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius);
  overflow: hidden;
}
.lemon-table-card.leaderboard-card {
  overflow: visible;
}
.table-toolbar {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-primary);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.toolbar-left, .toolbar-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.table-wrap { overflow-x: auto; }
.lemon-table-card.leaderboard-card > .table-wrap { overflow-x: visible; }
@media (max-width: 1240px) { .lemon-table-card.leaderboard-card > .table-wrap { overflow-x: auto; } }
table.lemon-table { width: 100%; border-collapse: collapse; font-size: 13px; }
table.lemon-table thead th {
  background: var(--bg-table-header);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  text-align: left;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-primary);
  white-space: nowrap;
}
table.lemon-table thead th.num, table.lemon-table tbody td.num { text-align: right; font-variant-numeric: tabular-nums; }
table.lemon-table tbody tr { border-bottom: 1px solid var(--border-primary); }
table.lemon-table tbody tr:last-child { border-bottom: none; }
table.lemon-table tbody td { padding: 10px 12px; vertical-align: middle; color: var(--text-secondary); }
table.lemon-table tbody tr.row-clickable { cursor: pointer; }
table.lemon-table tbody tr.row-clickable:hover { background: var(--bg-hover); }
table.lemon-table tbody tr.row-disabled { opacity: 0.48; cursor: not-allowed; }
table.lemon-table thead th.rank-col, table.lemon-table tbody td.rank-col {
  width: 48px;
  text-align: center;
  padding-left: 10px;
  padding-right: 6px;
}
table.lemon-table tbody tr.podium-1 { background: var(--podium-1-wash); }
table.lemon-table tbody tr.podium-1:hover { background: var(--podium-1-wash-hover); }
table.lemon-table tbody tr.podium-1 td:first-child { box-shadow: inset 2px 0 0 var(--podium-1-edge); }
table.lemon-table tbody tr.podium-2 { background: var(--podium-2-wash); }
table.lemon-table tbody tr.podium-2:hover { background: var(--podium-2-wash-hover); }
table.lemon-table tbody tr.podium-2 td:first-child { box-shadow: inset 2px 0 0 var(--podium-2-edge); }
table.lemon-table tbody tr.podium-3 { background: var(--podium-3-wash); }
table.lemon-table tbody tr.podium-3:hover { background: var(--podium-3-wash-hover); }
table.lemon-table tbody tr.podium-3 td:first-child { box-shadow: inset 2px 0 0 var(--podium-3-edge); }

.rank-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.rank-badge.rank-1 {
  background: var(--podium-1-bg);
  color: var(--podium-1-fg);
  border: 1px solid var(--podium-1-border);
}
.rank-badge.rank-2 {
  background: var(--podium-2-bg);
  color: var(--podium-2-fg);
  border: 1px solid var(--podium-2-border);
}
.rank-badge.rank-3 {
  background: var(--podium-3-bg);
  color: var(--podium-3-fg);
  border: 1px solid var(--podium-3-border);
}
.rank-badge.rank-rest {
  background: transparent;
  color: var(--text-tertiary);
  border: 1px solid transparent;
  font-weight: 600;
}

.status-cell { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
.status-behind {
  font-size: 11px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.status-behind.fresh { color: var(--success); }
.status-behind.warn { color: var(--warning); }

.prod-cell { display: flex; align-items: center; gap: 10px; }
.prod-name { color: var(--text-primary); font-weight: 600; }
.prod-meta { font-size: 11px; color: var(--text-tertiary); margin-top: 1px; }

.tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid var(--border-primary);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  text-decoration: none;
}
a.tag:hover { border-color: var(--border-bold); color: var(--text-primary); text-decoration: none; }
.tag.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.tag.success { color: var(--success); background: var(--success-bg); border-color: var(--success-border); }
.tag.warning { color: var(--warning); background: var(--warning-bg); border-color: var(--warning-border); }
.tag.danger { color: var(--danger); background: var(--danger-bg); border-color: var(--danger-border); }
.tag.info { color: var(--info); background: var(--info-bg); border-color: var(--info-border); }
.tag.accent { color: var(--accent); background: var(--accent-soft); border-color: transparent; }

.pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-primary);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
}
.pill-btn:hover { border-color: var(--border-bold); color: var(--text-primary); text-decoration: none; }
.pill-btn.active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }

.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.muted { color: var(--text-tertiary); }

.metric-stack { display: flex; flex-direction: column; gap: 5px; min-width: 140px; }
.metric-stack.surf-stack { min-width: 216px; }
.metric-stack.acc-stack { min-width: 176px; }
.metric-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.metric-headline { display: inline-flex; align-items: baseline; gap: 5px; white-space: nowrap; }
.metric-pct { font-weight: 700; color: var(--text-primary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.metric-sub { font-size: 11px; color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.metric-sub.nowrap { white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; }
.metric-breakdown { font-size: 11px; color: var(--text-tertiary); font-variant-numeric: tabular-nums; white-space: nowrap; line-height: 1.3; }
.contra-inline { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.contra-inline.zero { color: var(--success); }
.contra-inline.nonzero { color: var(--danger); }
.kpi-val-row { display: flex; align-items: baseline; gap: 7px; margin-top: 4px; flex-wrap: wrap; }
.kpi-val-row .kpi-val { margin-top: 0; }
.kpi-contra { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.kpi-contra.zero { color: var(--success); }
.kpi-contra.nonzero { color: var(--danger); }
.kpi-breakdown { font-size: 11px; color: var(--text-tertiary); margin-top: 3px; font-variant-numeric: tabular-nums; line-height: 1.35; }
.lb-helper-note { font-size: 12px; color: var(--text-tertiary); margin: -4px 0 10px; line-height: 1.4; }

.bar {
  display: flex;
  height: 7px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--bg-surface-secondary);
  width: 100%;
  min-width: 105px;
}
.b-fresh { background: var(--success-bar); }
.b-stale { background: var(--warning-bar); }
.b-contra { background: var(--danger-bar); }
.b-unbound { background: var(--unbound-bar); }
.b-unverified { background: var(--excl-bar); }
.b-excl { background: var(--excl-bar); }
.b-accent { background: var(--accent); }
.b-info { background: var(--info); }

.bar-sm { height: 5px; min-width: 72px; margin-top: 4px; }
.surf-breakdown-table th:nth-child(1), .surf-breakdown-table td:nth-child(1) { width: 150px; white-space: nowrap; }
.surf-breakdown-table th:nth-child(2), .surf-breakdown-table td:nth-child(2) { width: 220px; }
.surf-breakdown-table th:nth-child(3), .surf-breakdown-table td:nth-child(3) { width: 220px; }
.surf-breakdown-table td.uncov-examples { font-size: 12px; line-height: 1.45; word-break: break-word; }
.all-covered-label { color: var(--success); opacity: 0.85; font-size: 12.5px; font-weight: 500; }

.kpi-label-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
table.lemon-table thead th .th-inner { display: inline-flex; align-items: center; gap: 5px; }
table.lemon-table thead th.num .th-inner { justify-content: flex-end; }
table.lemon-table thead th .tip-btn { width: 15px; height: 15px; font-size: 10px; }
.tip-wrap { position: relative; display: inline-flex; align-items: center; vertical-align: middle; }
.tip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border-bold);
  background: var(--bg-surface-secondary);
  color: var(--text-tertiary);
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  text-transform: none;
  letter-spacing: normal;
  cursor: pointer;
  flex-shrink: 0;
}
.tip-btn:hover, .tip-wrap.open .tip-btn { color: var(--text-primary); border-color: var(--accent); }
.tip-pop {
  position: absolute;
  left: 50%;
  top: calc(100% + 8px);
  transform: translateX(-50%);
  width: max-content;
  max-width: 360px;
  padding: 8px 10px;
  border-radius: var(--radius);
  background: #17181c;
  color: #f3f4f6;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
  text-transform: none;
  letter-spacing: normal;
  white-space: normal;
  text-align: left;
  z-index: 40;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 140ms ease 180ms, visibility 0ms linear 320ms;
}
[data-theme="dark"] .tip-pop { background: #2c2f38; border-color: var(--border-bold); }
.tip-wrap.tip-right .tip-pop { left: auto; right: -4px; transform: none; }
.tip-wrap.tip-left .tip-pop { left: -4px; transform: none; }
.tip-wrap:hover .tip-pop, .tip-wrap:focus-within .tip-pop, .tip-wrap.open .tip-pop {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: opacity 140ms ease 180ms, visibility 0ms linear 180ms;
}
.tip-wrap.open .tip-pop { transition-delay: 0ms; }

.uc-list { display: flex; flex-direction: column; gap: 10px; }
.uc-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius);
  padding: 13px 15px;
}
.uc-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.uc-head-left { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.uc-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.uc-goal { color: var(--text-primary); font-weight: 700; font-size: 14px; }
.uc-head-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.uc-block { margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--border-primary); }
.uc-block-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-tertiary);
  margin-bottom: 6px;
}
.uc-chip-row { display: flex; flex-wrap: wrap; gap: 6px; }
.uc-item-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: var(--radius);
  border: 1px solid var(--border-primary);
  background: var(--bg-surface-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.uc-item-btn:hover { border-color: var(--accent); background: var(--bg-hover); }
.uc-item-text { color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 44ch; }
.uc-fact-dot { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; background: var(--unbound-bar); }
.uc-fact-dot.covered { background: var(--success-bar); }
.uc-fact-dot.none { background: var(--warning-bar); }

.drawer-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.42);
  z-index: 60;
  display: flex;
  justify-content: flex-end;
}
.drawer {
  width: min(680px, 96vw);
  height: 100vh;
  background: var(--bg-surface);
  border-left: 1px solid var(--border-primary);
  display: flex;
  flex-direction: column;
  box-shadow: -8px 0 32px rgba(0, 0, 0, 0.25);
}
.drawer-head {
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-primary);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.drawer-title { margin: 4px 0 0; font-size: 16px; font-weight: 700; color: var(--text-primary); }
.drawer-toolbar {
  padding: 10px 18px;
  border-bottom: 1px solid var(--border-primary);
  background: var(--bg-table-header);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.drawer-body { padding: 16px 18px 28px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 12px; }
.drawer-pre {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border-primary);
  background: var(--bg-surface-secondary);
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}
.drawer-meta-grid { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; }
.skill-md { font-size: 13px; line-height: 1.6; color: var(--text-primary); }
.skill-md h1 { font-size: 18px; margin: 0 0 12px; line-height: 1.3; }
.skill-md h2 { font-size: 15px; margin: 22px 0 8px; padding-bottom: 5px; border-bottom: 1px solid var(--border-primary); }
.skill-md h3 { font-size: 14px; margin: 18px 0 6px; scroll-margin-top: 12px; }
.skill-md h4 { font-size: 13px; margin: 14px 0 4px; scroll-margin-top: 12px; }
.skill-md p { margin: 6px 0 10px; color: var(--text-secondary); }
.skill-md ul, .skill-md ol { margin: 6px 0 12px; padding-left: 20px; }
.skill-md li { margin: 6px 0; }
.skill-md hr { border: none; border-top: 1px solid var(--border-primary); margin: 18px 0; }
.skill-md code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: var(--bg-surface-secondary); padding: 1px 5px; border-radius: 4px; }
.skill-md pre { margin: 8px 0 12px; padding: 10px 12px; border-radius: var(--radius); border: 1px solid var(--border-primary); background: var(--bg-surface-secondary); overflow-x: auto; font-size: 12px; line-height: 1.45; }
.skill-md pre code { background: none; padding: 0; }
.skill-md blockquote { margin: 10px 0 12px; padding: 10px 12px; border-radius: var(--radius); border: 1px solid var(--warning-border); border-left: 3px solid var(--warning-bar); background: var(--warning-bg); color: var(--text-primary); }
.skill-md blockquote p { margin: 0; color: var(--text-primary); }
.md-anchor { color: var(--link); font-weight: 600; text-decoration: none; cursor: pointer; }
.md-anchor:hover { text-decoration: underline; }
.anchor-flash { background: var(--accent-soft); border-radius: 4px; padding: 2px 6px; transition: background-color 900ms ease; }

body.live-docs-open { overflow: hidden; }
body.live-docs-open .app-shell { display: none; }
.live-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
}
.live-topbar {
  height: 48px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border-primary);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}
.live-split { display: flex; flex: 1; min-height: 0; }
.live-frame-wrap { flex: 1; min-width: 0; background: var(--bg-primary); border-right: 1px solid var(--border-primary); position: relative; display: flex; flex-direction: column; overflow: hidden; }
.live-doc-reader { flex: 1; min-height: 0; overflow-y: auto; padding: 24px 28px 64px; color: var(--text-primary); scroll-behavior: smooth; }
.live-doc-article { max-width: 840px; margin: 0 auto; background: var(--bg-surface); border: 1px solid var(--border-primary); border-radius: 8px; padding: 26px 32px 36px; color: var(--text-primary); font-size: 14px; line-height: 1.65; }
.ld-doc-header { margin-bottom: 18px; padding-bottom: 14px; border-bottom: 1px solid var(--border-primary); }
.ld-doc-path { font-size: 11.5px; color: var(--text-tertiary); margin-bottom: 6px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ld-h1 { margin: 0; font-size: 23px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.25; color: var(--text-primary); }
.ld-h2 { margin: 26px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border-primary); font-size: 18px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.3; color: var(--text-primary); }
.ld-h3 { margin: 20px 0 8px; font-size: 15px; font-weight: 700; line-height: 1.35; color: var(--text-primary); }
.ld-h4 { margin: 16px 0 6px; font-size: 13.5px; font-weight: 700; line-height: 1.4; color: var(--text-primary); }
[data-cm-sec-head] { cursor: pointer; border-radius: 4px; transition: background-color 120ms ease, outline-color 120ms ease; }
.ld-piece {
  position: relative;
  border-radius: 4px;
  padding-left: 11px;
  box-shadow: inset 3px 0 0 var(--excl-bar);
  cursor: pointer;
  transition: background-color 120ms ease, outline-color 120ms ease, box-shadow 120ms ease;
}
.ld-piece[data-cm-bind-state="fresh"] { box-shadow: inset 3px 0 0 var(--success-bar); }
.ld-piece[data-cm-bind-state="contradicted"] { box-shadow: inset 3px 0 0 var(--danger-bar); background: var(--danger-bg); padding-top: 4px; padding-bottom: 4px; padding-right: 8px; }
.ld-piece[data-cm-bind-state="stale"], .ld-piece[data-cm-bind-state="unbound"] { box-shadow: inset 3px 0 0 var(--warning-bar); background: var(--warning-bg); padding-top: 3px; padding-bottom: 3px; padding-right: 8px; }
.ld-piece[data-cm-bind-state="unverified"] { box-shadow: inset 3px 0 0 var(--unbound-bar); }
.ld-piece[data-cm-bind-state="structural"] { box-shadow: inset 2px 0 0 var(--excl-bar); }
.ld-p { margin: 9px 0; color: var(--text-primary); }
.ld-p code, .ld-li code, .ld-table code, .ld-callout code, .ld-h2 code, .ld-h3 code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  background: var(--bg-surface-secondary);
  border: 1px solid var(--border-primary);
  padding: 1px 5px;
  border-radius: 4px;
  color: var(--text-primary);
}
.ld-callout {
  margin: 12px 0;
  padding: 9px 12px 9px 13px;
  background: var(--bg-surface-secondary);
  border: 1px solid var(--border-primary);
  border-radius: 6px;
  color: var(--text-secondary);
  font-size: 13px;
}
.ld-list { margin: 8px 0 12px; padding-left: 0; list-style: none; display: flex; flex-direction: column; gap: 5px; }
.ld-li { padding: 3px 8px 3px 12px; display: flex; align-items: baseline; gap: 8px; color: var(--text-primary); }
.ld-li-marker { flex-shrink: 0; min-width: 16px; color: var(--text-tertiary); font-weight: 600; font-variant-numeric: tabular-nums; font-size: 12.5px; }
.ld-li-body { flex: 1; min-width: 0; }
.ld-table-wrap { margin: 12px 0 16px; overflow-x: auto; border: 1px solid var(--border-primary); border-radius: 6px; background: var(--bg-surface); }
table.ld-table { width: 100%; border-collapse: collapse; font-size: 13px; line-height: 1.5; }
table.ld-table thead th {
  background: var(--bg-table-header);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 700;
  text-align: left;
  padding: 8px 11px;
  border-bottom: 1px solid var(--border-primary);
}
table.ld-table tbody tr { border-bottom: 1px solid var(--border-primary); }
table.ld-table tbody tr:last-child { border-bottom: none; }
table.ld-table td { padding: 8px 11px; vertical-align: top; color: var(--text-primary); }
tr.ld-tr { box-shadow: none; padding-left: 0; }
tr.ld-tr > th:first-child, tr.ld-tr > td:first-child { padding-left: 13px; box-shadow: inset 3px 0 0 var(--excl-bar); }
tr.ld-tr[data-cm-bind-state="fresh"] > th:first-child, tr.ld-tr[data-cm-bind-state="fresh"] > td:first-child { box-shadow: inset 3px 0 0 var(--success-bar); }
tr.ld-tr[data-cm-bind-state="contradicted"] { background: var(--danger-bg); }
tr.ld-tr[data-cm-bind-state="contradicted"] > th:first-child, tr.ld-tr[data-cm-bind-state="contradicted"] > td:first-child { box-shadow: inset 3px 0 0 var(--danger-bar); }
tr.ld-tr[data-cm-bind-state="stale"], tr.ld-tr[data-cm-bind-state="unbound"] { background: var(--warning-bg); }
tr.ld-tr[data-cm-bind-state="stale"] > th:first-child, tr.ld-tr[data-cm-bind-state="stale"] > td:first-child,
tr.ld-tr[data-cm-bind-state="unbound"] > th:first-child, tr.ld-tr[data-cm-bind-state="unbound"] > td:first-child { box-shadow: inset 3px 0 0 var(--warning-bar); }
tr.ld-tr[data-cm-bind-state="unverified"] > th:first-child, tr.ld-tr[data-cm-bind-state="unverified"] > td:first-child { box-shadow: inset 3px 0 0 var(--unbound-bar); }
.ld-code-block { margin: 10px 0 14px; padding: 0 0 0 3px; border-radius: 6px; overflow: hidden; border: 1px solid var(--border-primary); background: var(--bg-surface-secondary); }
.ld-code-head { display: flex; align-items: center; justify-content: space-between; padding: 5px 11px; border-bottom: 1px solid var(--border-primary); background: var(--bg-table-header); font-size: 11px; color: var(--text-tertiary); }
.ld-pre { margin: 0; padding: 11px 13px; overflow-x: auto; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text-primary); background: transparent; }
.ld-pre code { background: none; border: none; padding: 0; font: inherit; color: inherit; }
.ld-step-head { margin: 18px 0 8px; padding: 6px 10px 6px 13px; background: var(--bg-surface-secondary); border: 1px solid var(--border-primary); border-radius: 6px; }
.ld-step-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ld-step-num { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 6px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; }
.ld-step-title { margin: 0; font-size: 14.5px; font-weight: 700; color: var(--text-primary); }
.ld-step-sub { font-size: 12.5px; color: var(--text-secondary); margin-top: 2px; }
.ld-media-card, .ld-snippet-card {
  margin: 10px 0;
  padding: 9px 12px 9px 13px;
  border: 1px dashed var(--border-bold);
  border-radius: 6px;
  background: var(--bg-surface-secondary);
  color: var(--text-secondary);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ld-media-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 4px; border: 1px dashed var(--border-bold); background: var(--bg-surface-secondary); color: var(--text-secondary); font-size: 11.5px; }
.ld-cta { margin: 10px 0; padding: 6px 10px 6px 13px; display: flex; align-items: center; gap: 8px; }
.ld-struct-tag { height: 0; margin: 0; padding: 0; box-shadow: none !important; opacity: 0; overflow: hidden; display: flex; align-items: center; pointer-events: none; }
.ld-struct-label { display: none; font-size: 10.5px; color: var(--text-tertiary); }
.ld-struct-tag.cm-sel-active, .ld-struct-tag.cm-hover-target, .ld-struct-tag.cm-sec-hover-structural { height: auto; min-height: 20px; margin: 3px 0; padding: 2px 8px 2px 11px; opacity: 1; pointer-events: auto; background: var(--bg-surface-secondary); box-shadow: inset 2px 0 0 var(--excl-bar) !important; }
.ld-struct-tag.cm-sel-active .ld-struct-label, .ld-struct-tag.cm-hover-target .ld-struct-label, .ld-struct-tag.cm-sec-hover-structural .ld-struct-label { display: inline; }
.cm-sec-hover-head { background: var(--warning-bg) !important; outline: 2px dashed var(--warning-bar) !important; outline-offset: 2px; }
.cm-sec-hover-member { background: var(--bg-hover) !important; }
.cm-sec-hover-fresh { outline: 2px solid var(--success-bar) !important; outline-offset: 1px; background: var(--success-bg) !important; }
.cm-sec-hover-contradicted { outline: 2px solid var(--danger-bar) !important; outline-offset: 1px; background: var(--danger-bg) !important; }
.cm-sec-hover-stale, .cm-sec-hover-unbound { outline: 2px solid var(--warning-bar) !important; outline-offset: 1px; background: var(--warning-bg) !important; }
.cm-sec-hover-unverified { outline: 2px solid var(--unbound-bar) !important; outline-offset: 1px; background: var(--bg-hover) !important; }
.cm-sec-hover-structural { outline: 1.5px dashed var(--border-bold) !important; outline-offset: 1px; }
.cm-hover-target { outline: 2px dashed var(--warning-bar) !important; outline-offset: 2px; background: var(--bg-hover) !important; }
.cm-sec-sel-head, .cm-sel-active { outline: 2.5px solid var(--accent) !important; outline-offset: 2px; background: var(--bg-active) !important; }
.cm-sec-sel-member { background: var(--bg-active) !important; }
.live-hover-pill {
  position: fixed;
  z-index: 95;
  pointer-events: none;
  background: #17181c;
  color: #f3f4f6;
  border: 1px solid rgba(255, 255, 255, 0.14);
  font: 600 11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
  padding: 4px 9px;
  border-radius: 6px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
  display: none;
  white-space: nowrap;
}
.live-panel {
  width: 420px;
  max-width: 44vw;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-sidebar);
}
.live-panel-head { padding: 10px 12px; border-bottom: 1px solid var(--border-primary); display: flex; flex-direction: column; gap: 8px; }
.live-panel-list { flex: 1; overflow-y: auto; padding: 10px 12px 24px; display: flex; flex-direction: column; gap: 8px; }
.live-bind-card {
  border: 1px solid var(--border-primary);
  border-left: 3px solid var(--unbound-bar);
  border-radius: var(--radius);
  background: var(--bg-surface);
  padding: 9px 10px;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: var(--text-primary);
  transition: border-color 120ms ease, background-color 120ms ease;
}
.live-bind-card.fresh { border-left-color: var(--success-bar); }
.live-bind-card.contradicted { border-left-color: var(--danger-bar); }
.live-bind-card.unbound, .live-bind-card.stale { border-left-color: var(--warning-bar); }
.live-bind-card.unverified { border-left-color: var(--unbound-bar); opacity: 0.9; }
.live-bind-card.structural { border-left-color: var(--excl-bar); opacity: 0.78; }
.live-bind-card.active-view { outline: 2px solid var(--accent); outline-offset: -1px; background: var(--bg-active); }
.live-bind-card.hover-match { outline: 2px dashed var(--warning-bar); outline-offset: -1px; background: var(--bg-hover); }
.live-bind-card:hover { border-color: var(--border-bold); }
.live-bind-text { font-size: 12px; color: var(--text-primary); margin-top: 5px; line-height: 1.45; }
.live-bind-why { font-size: 11px; color: var(--text-tertiary); margin-top: 4px; }
.live-bind-quote { margin: 5px 0 0; padding: 5px 7px; border-radius: 4px; background: var(--bg-sidebar); border: 1px solid var(--border-primary); font: 11px/1.35 var(--font-mono); color: var(--text-secondary); white-space: pre-wrap; word-break: break-word; overflow-x: auto; }
.live-sec-chip { cursor: pointer; border: 1px solid transparent; }
.live-sec-chip:hover, .live-sec-chip.active { border-color: var(--accent); background: var(--bg-active); }
.live-bind-card.not-anchored { opacity: 0.72; }
.live-active-banner { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 9px; border-radius: var(--radius); background: var(--bg-active); border: 1px solid var(--accent); font-size: 11.5px; color: var(--text-primary); }
.live-active-banner.hover { border-style: dashed; border-color: var(--warning-bar); }
.live-fact-list { display: flex; flex-direction: column; gap: 4px; margin-top: 7px; padding-top: 6px; border-top: 1px dashed var(--border-primary); }
.live-fact-chip { display: block; width: 100%; text-align: left; padding: 4px 7px; border-radius: 5px; border: 1px solid var(--border-primary); background: var(--bg-sidebar); color: var(--text-primary); font-size: 11px; line-height: 1.35; cursor: pointer; }
.live-fact-chip:hover { border-color: var(--accent); }
.live-fact-chip.active { border-color: var(--accent); background: var(--bg-active); font-weight: 600; }
.live-fact-claim { color: var(--text-secondary); font-weight: 400; }
.ov-cnt { display: inline-block; padding: 0 4px; border-radius: 99px; background: var(--accent); color: #fff; font-size: 10px; font-weight: 700; margin-left: 2px; }

.lemon-tabs {
  display: flex;
  gap: 18px;
  border-bottom: 1px solid var(--border-primary);
  margin-bottom: 16px;
  overflow-x: auto;
}
.lemon-tab {
  position: relative;
  padding: 10px 2px;
  border: none;
  background: none;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-tertiary);
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.lemon-tab:hover { color: var(--text-primary); }
.lemon-tab[aria-selected="true"] { color: var(--text-primary); }
.lemon-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: var(--accent);
}

input[type="search"], select.lemon-select {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}
input[type="search"] { min-width: 220px; }

details.lemon-acc {
  background: var(--bg-surface);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius);
  padding: 10px 14px;
  margin-bottom: 8px;
}
details.lemon-acc > summary {
  cursor: pointer;
  font-weight: 600;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.finding {
  border-left: 3px solid var(--border-bold);
  padding: 8px 12px;
  margin: 8px 0;
  background: var(--bg-surface-secondary);
  border-radius: 0 var(--radius) var(--radius) 0;
}
.finding.contradiction { border-left-color: var(--danger-bar); }
.finding.gap { border-left-color: var(--warning-bar); }
.finding.needs-review { border-left-color: var(--info); }

.ref-list { margin: 8px 0 0; padding-left: 18px; font-size: 12px; }
.ref-list li { margin: 3px 0; }
.inline-link-btn {
  background: none;
  border: none;
  padding: 0;
  color: var(--link);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.inline-link-btn:hover { text-decoration: underline; }

@media (max-width: 900px) {
  .app-shell { flex-direction: column; }
  aside.sidebar {
    width: 100%;
    height: auto;
    position: static;
    border-right: none;
    border-bottom: 1px solid var(--border-primary);
  }
  .sidebar-tools { display: none; }
}

.skel {
  background: linear-gradient(90deg, var(--bg-surface-secondary) 25%, var(--bg-hover) 50%, var(--bg-surface-secondary) 75%);
  background-size: 300% 100%;
  animation: skel-shimmer 1.3s ease-in-out infinite;
  border-radius: 6px;
}
.skel-line { height: 12px; margin: 10px 0; }
@keyframes skel-shimmer { 0% { background-position: 100% 0; } 100% { background-position: 0 0; } }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}
</style>
</head>
<body>
<div class="app-shell">
  <aside class="sidebar" aria-label="Primary navigation">
    <div class="brand">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" fill="#F54E00"/>
        <path d="M6.5 15.5L9.5 8.5L12 11.5L14.5 8.5L17.5 15.5H6.5Z" fill="#FFFFFF"/>
        <circle cx="9.8" cy="13.2" r="1" fill="#111111"/>
        <circle cx="14.2" cy="13.2" r="1" fill="#111111"/>
      </svg>
      <span>PostHog Derived Knowledge</span>
    </div>

    <div>
      <div class="side-group-label"><span>Workspace</span></div>
      <div class="side-list">
        <button class="side-item" id="nav-leaderboard" data-nav="#leaderboard">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7"/><rect x="12" y="6" width="3" height="11"/><rect x="17" y="13" width="3" height="4"/></svg>
          <span>Leaderboard</span>
        </button>
        <button class="side-item" id="nav-skills" data-nav="#skills/by-tag">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="14" y2="17"/></svg>
          <span>Skills</span>
        </button>
      </div>
    </div>

    <div class="sidebar-tools">
      <div class="side-group-label"><span>Tools</span><span id="sidebar-indexed-count"></span></div>
      <div class="side-list" id="sidebar-tools"></div>
    </div>

    <div class="sidebar-footer">
      <div class="pin-box" id="pin-meta"></div>
      <button class="lemon-btn sm" id="theme-toggle" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>
        <span id="theme-label">Dark theme</span>
      </button>
    </div>
  </aside>

  <div class="workspace">
    <div class="topbar">
      <div class="breadcrumbs" id="breadcrumbs"></div>
    </div>
    <main class="main-inner" id="app"></main>
  </div>
</div>
<div id="drawer-root"></div>
<div id="live-doc-root"></div>

<script>
const DATA = ${jsonBlob};

// Sharded static site: DATA is the small manifest, and each tool's data arrives in lazy JSON shards
// (summary.json for the tool header and tabs, graph.json for the fact graph and skills, pages/<id>.json per live page).
const SHARDED = Boolean(DATA.shards);
const SHARD_CACHE = {};
const SHARD_LOG = [];
const PAGE_FACTS = {};
let renderSeq = 0;
function fetchShard(url) {
  if (!SHARD_CACHE[url]) {
    SHARD_LOG.push(url);
    SHARD_CACHE[url] = fetch(url, { credentials: 'same-origin' }).then(function(r) {
      if (!r.ok) throw new Error('Could not load ' + url + ' (HTTP ' + r.status + ')');
      return r.json();
    }).catch(function(err) {
      delete SHARD_CACHE[url];
      throw err;
    });
  }
  return SHARD_CACHE[url];
}
function shardedToolBundles() {
  const map = {};
  Object.keys(DATA.tools || {}).forEach(function(slug) {
    const t = DATA.tools[slug];
    map[slug] = { shard: t, loaded: {}, toolFacts: { tool: t.tool, repos: t.repos || {} }, stats: t.stats || null, coverage: null, clean: null };
  });
  return map;
}

const DEFAULT_TOOL_SLUG = DATA.defaultToolSlug || (DATA.toolFacts && DATA.toolFacts.tool && DATA.toolFacts.tool.slug) || 'surveys';
const TOOL_BUNDLES = SHARDED ? shardedToolBundles() : (DATA.toolsBySlug || (function() {
  const map = {};
  map[DEFAULT_TOOL_SLUG] = {
    toolFacts: DATA.toolFacts,
    stats: DATA.surveysStats,
    coverage: DATA.coverage,
    clean: DATA.clean
  };
  return map;
})());

const INDEX_BY_TOOL = {};
const GLOBAL_FACT_BY_CODE = {};
const GLOBAL_FACT_BY_ID = {};
const GLOBAL_PROC_BY_CODE = {};
const VALID_TOOL_TABS = ['surfaces', 'docs', 'graph', 'use-cases'];
const SURFACE_NAMES = {
  UI: 'PostHog web app',
  API: 'REST API',
  MCP: 'PostHog MCP',
  WEB: 'JavaScript Web SDK',
  TS: 'TypeScript SDK',
  NODE: 'Node.js SDK',
  PY: 'Python SDK',
  RS: 'Rust SDK',
  GO: 'Go SDK',
  RB: 'Ruby SDK',
  PHP: 'PHP SDK',
  CS: '.NET SDK',
  JAVA: 'Java SDK',
  KMP: 'Kotlin Multiplatform SDK',
  RN: 'React Native SDK',
  IOS: 'iOS SDK',
  AND: 'Android SDK',
  FLT: 'Flutter SDK',
  EX: 'Elixir SDK'
};
const SURFACE_CODE_ALIAS = ${JSON.stringify(SURFACE_CODE_ALIAS)};
function procSurfaceCode(pr) {
  if (!pr) return '';
  if (pr.surface_code) return String(pr.surface_code).trim().toUpperCase();
  const raw = String(pr.surface || '').trim();
  if (!raw) return '';
  return SURFACE_CODE_ALIAS[raw.toLowerCase()] || raw.toUpperCase();
}
function defaultSkillSurface(details) {
  if (details && details.procSurfaces && details.procSurfaces.length) return details.procSurfaces[0];
  if (details && details.surfaces && details.surfaces.length) return details.surfaces[0];
  return 'all';
}

function indexTool(slug) {
  const bundle = TOOL_BUNDLES[slug];
  const tf = bundle.toolFacts || {};
  if (SHARDED && !(bundle.loaded && bundle.loaded.graph)) {
    // Lite index from summary.json: section metadata and use-case previews, no facts or procedures yet.
    const liteSections = (bundle.liteSections || []).map(function(s) { return Object.assign({ refs: [], procedures: [] }, s); });
    const liteByKey = {};
    const liteByCode = {};
    liteSections.forEach(function(s) { liteByKey[s.key] = s; liteByCode[s.code] = s; });
    INDEX_BY_TOOL[slug] = {
      lite: true,
      sections: liteSections,
      sectionByKey: liteByKey,
      sectionByCode: liteByCode,
      factByCode: {},
      factById: {},
      procByCode: {},
      procedures: liteSections.filter(function(s) { return s.kind === 'action'; }),
      useCases: bundle.liteUseCases || []
    };
    return;
  }
  const sections = [];
  const sectionByKey = {};
  const sectionByCode = {};
  const factByCode = {};
  const factById = {};
  const procByCode = {};
  (tf.chapters || []).forEach(function(ch) {
    (ch.sections || []).forEach(function(sec) {
      const item = Object.assign({}, sec, { chapterCode: ch.code, chapterTitle: ch.title });
      sections.push(item);
      sectionByKey[item.key] = item;
      sectionByCode[item.code] = item;
      (sec.refs || []).forEach(function(r) {
        const enriched = Object.assign({}, r, {
          toolSlug: slug,
          sectionKey: item.key,
          sectionCode: item.code,
          sectionTitle: item.title,
          chapterTitle: ch.title
        });
        if (r.id) {
          factById[r.id] = enriched;
          if (!GLOBAL_FACT_BY_ID[r.id]) GLOBAL_FACT_BY_ID[r.id] = enriched;
        }
        if (r.code) {
          factByCode[r.code] = enriched;
          GLOBAL_FACT_BY_CODE[r.code] = enriched;
        }
      });
      (sec.procedures || []).forEach(function(pr) {
        if (pr && pr.code) {
          const enrichedPr = Object.assign({}, pr, {
            toolSlug: slug,
            sectionKey: item.key,
            sectionCode: item.code,
            sectionTitle: item.title
          });
          procByCode[pr.code] = enrichedPr;
          GLOBAL_PROC_BY_CODE[pr.code] = enrichedPr;
        }
      });
    });
  });
  INDEX_BY_TOOL[slug] = {
    sections: sections,
    sectionByKey: sectionByKey,
    sectionByCode: sectionByCode,
    factByCode: factByCode,
    factById: factById,
    procByCode: procByCode,
    procedures: sections.filter(function(s) { return s.kind === 'action'; }),
    useCases: tf.use_cases || []
  };
}
Object.keys(TOOL_BUNDLES).forEach(indexTool);

function toolHas(slug, tier) {
  if (!SHARDED) return true;
  const b = TOOL_BUNDLES[slug];
  return Boolean(b && b.loaded && b.loaded[tier]);
}

// graph.json stores each distinct fact once in "facts"; a section ref is { f: <index>, id, docs, docsPieces }.
function decodeGraphChapters(g) {
  const facts = g.facts || [];
  return (g.chapters || []).map(function(ch) {
    return Object.assign({}, ch, {
      sections: (ch.sections || []).map(function(sec) {
        return Object.assign({}, sec, {
          refs: (sec.refs || []).map(function(r) {
            const out = Object.assign({}, facts[r.f]);
            Object.keys(r).forEach(function(k) { if (k !== 'f') out[k] = r[k]; });
            return out;
          })
        });
      })
    });
  });
}

function ensureTool(slug, tiers) {
  const b = TOOL_BUNDLES[slug];
  if (!SHARDED || !b) return Promise.resolve(b);
  return Promise.all((tiers || ['summary']).map(function(tier) {
    if (b.loaded[tier]) return null;
    const url = tier === 'graph' ? b.shard.graph : b.shard.summary;
    return fetchShard(url).then(function(data) {
      if (b.loaded[tier]) return;
      if (tier === 'graph') {
        b.toolFacts = Object.assign({}, b.toolFacts, { chapters: decodeGraphChapters(data), use_cases: data.use_cases || [] });
      } else {
        b.toolFacts = Object.assign({}, b.toolFacts, data.toolFacts || {});
        b.stats = data.stats;
        b.coverage = data.coverage;
        b.clean = data.clean;
        b.liteSections = data.sections || [];
        b.liteUseCases = data.useCases || [];
      }
      b.loaded[tier] = true;
      indexTool(slug);
    });
  })).then(function() { return b; });
}

function ensurePage(slug, p) {
  if (!SHARDED || !p || p.loaded) return Promise.resolve(p);
  const b = TOOL_BUNDLES[slug];
  return fetchShard(b.shard.pagesBase + p.id + '.json').then(function(data) {
    if (!p.loaded) {
      p.docPieces = data.docPieces || [];
      p.bindings = data.bindings || [];
      p.findings = data.findings || [];
      p.groups = data.groups || [];
      // Facts this page's claims bind to, resolved at build time (cross-tool seam facts included).
      PAGE_FACTS[slug] = Object.assign(PAGE_FACTS[slug] || {}, data.facts || {});
      p.loaded = true;
    }
    return p;
  });
}

function pageFact(key) {
  const m = PAGE_FACTS[activeSlug()];
  if (!m || !key) return null;
  if (m[key]) return m[key];
  const ks = Object.keys(m);
  for (let i = 0; i < ks.length; i++) if (m[ks[i]] && m[ks[i]].code === key) return m[ks[i]];
  return null;
}

function pageFindingsCount(p) { return p.findings ? p.findings.length : (p.findingsCount || 0); }
function pageGroupsCount(p) { return p.groups ? p.groups.length : (p.groupsCount || 0); }

function skelLines(widths) {
  return widths.map(function(w) { return '<div class="skel skel-line" style="width:' + w + '%"></div>'; }).join('');
}
function renderToolSkeleton(slug, missing) {
  const b = TOOL_BUNDLES[slug];
  const name = (b && b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.name) || slug;
  return '<div class="scene-header" data-loading="' + esc(missing.join(' ')) + '"><div class="scene-title-row">' +
      '<button type="button" class="lemon-btn sm" data-nav="#leaderboard">&larr; Leaderboard</button>' +
      '<h1 class="scene-title">' + esc(name) + '</h1>' +
      '<span class="tag">Loading ' + esc(missing.join(' and ')) + '...</span>' +
    '</div></div>' +
    '<div class="kpis">' + [0, 1, 2, 3].map(function() { return '<div class="kpi-card">' + skelLines([40, 60, 80]) + '</div>'; }).join('') + '</div>' +
    '<div class="card">' + skelLines([90, 75, 85, 60, 70]) + '</div>';
}
function shardErrorCard(err) {
  return '<div class="card" data-shard-error>Could not load this view. ' + esc(err && err.message ? err.message : String(err)) + '</div>';
}

if (SHARDED && typeof window !== 'undefined') {
  window.__docsCoverageDebug = {
    shardLog: function() { return SHARD_LOG.slice(); },
    drawer: function() { return drawerState; },
    state: function() { return state; },
    liveDoc: function() { return liveDocState; }
  };
}

let drawerState = null;
let liveDocState = null;

let state = {
  view: 'leaderboard',
  activeTool: DEFAULT_TOOL_SLUG,
  toolTab: 'surfaces',
  skillsTab: 'tag',
  skillsQuery: '',
  leaderboardFilter: '',
  leaderboardShowUnindexed: true,
  leaderboardSort: 'default',
  uncoveredSurface: 'all',
  uncoveredQuery: '',
  uncoveredFileSurface: 'all',
  uncoveredFileQuery: '',
  docsFilterKind: 'all',
  docsQuery: '',
  graphSurface: null,
  graphTag: null,
  graphKind: 'all',
  graphQuery: '',
  ucQuery: '',
  ucSource: 'all',
  ucExpanded: {}
};

function activeSlug() {
  return (state.activeTool && TOOL_BUNDLES[state.activeTool]) ? state.activeTool : DEFAULT_TOOL_SLUG;
}
function curBundle() {
  return TOOL_BUNDLES[activeSlug()];
}
function curIndex() {
  return INDEX_BY_TOOL[activeSlug()];
}
function resetToolFilters() {
  state.uncoveredSurface = 'all';
  state.uncoveredQuery = '';
  state.uncoveredFileSurface = 'all';
  state.uncoveredFileQuery = '';
  state.docsFilterKind = 'all';
  state.docsQuery = '';
  state.graphSurface = null;
  state.graphTag = null;
  state.graphKind = 'all';
  state.graphQuery = '';
  state.ucQuery = '';
  state.ucSource = 'all';
}

function esc(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function(c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function infoTip(text, align) {
  if (!text) return '';
  const cls = align === 'right' ? ' tip-right' : align === 'left' ? ' tip-left' : '';
  return '<span class="tip-wrap' + cls + '">' +
    '<button type="button" class="tip-btn" aria-label="Info">?</button>' +
    '<span class="tip-pop" role="tooltip">' + esc(text) + '</span>' +
  '</span>';
}

function thTip(label, tip, cls, align) {
  const c = cls ? ' class="' + cls + '"' : '';
  if (!tip) return '<th' + c + '>' + esc(label) + '</th>';
  return '<th' + c + ' title="' + esc(tip) + '"><span class="th-inner"><span>' + esc(label) + '</span>' + infoTip(tip, align || 'left') + '</span></th>';
}

function repoBlobUrl(ref) {
  const b = (ref && ref.toolSlug && TOOL_BUNDLES[ref.toolSlug]) ? TOOL_BUNDLES[ref.toolSlug] : curBundle();
  const meta = ((b && b.toolFacts && b.toolFacts.repos) || (DATA.toolFacts && DATA.toolFacts.repos) || {})[ref.repo];
  if (!meta || !meta.repo || !meta.commit || !ref.path) return null;
  let line = '';
  if (Array.isArray(ref.lines) && ref.lines[0]) line = '#L' + ref.lines[0] + (ref.lines[1] ? '-L' + ref.lines[1] : '');
  else if (typeof ref.lines === 'string' && /^\\d+(-\\d+)?$/.test(ref.lines)) {
    const p = ref.lines.split('-');
    line = '#L' + p[0] + (p[1] ? '-L' + p[1] : '');
  }
  return 'https://github.com/' + meta.repo + '/blob/' + meta.commit + '/' + ref.path + line;
}

function stateBar(byState, total, includeExcluded) {
  const denom = total || 1;
  const parts = [
    ['fresh', 'b-fresh'],
    ['stale', 'b-stale'],
    ['contradicted', 'b-contra'],
    ['unbound', 'b-unbound']
  ];
  if (includeExcluded) {
    parts.push(['unverified', 'b-unverified']);
    parts.push(['excluded', 'b-excl']);
  }
  return '<div class="bar">' + parts.map(function(pair) {
    const k = pair[0], cls = pair[1];
    const v = (byState && byState[k]) || 0;
    return v ? '<span class="' + cls + '" style="width:' + ((v / denom) * 100).toFixed(2) + '%" title="' + k + ': ' + v + '"></span>' : '';
  }).join('') + '</div>';
}

function progressBar(num, denom) {
  const pct = denom ? Math.min(100, Math.round((num / denom) * 100)) : 0;
  return '<div class="bar"><span class="b-accent" style="width:' + pct + '%"></span></div>';
}

function sectionGraphHref(secKeyOrCode) {
  const slug = activeSlug();
  const idx = curIndex();
  const sec = idx.sectionByKey[secKeyOrCode] || idx.sectionByCode[secKeyOrCode];
  if (!sec) return '#tool/' + encodeURIComponent(slug) + '?tab=graph';
  return '#tool/' + encodeURIComponent(slug) + '?tab=graph&q=' + encodeURIComponent(sec.code);
}

function navigate(hash) {
  if (window.location.hash === hash) {
    applyHash();
  } else {
    window.location.hash = hash;
  }
}

function parseHash() {
  const raw = (window.location.hash || '#leaderboard').replace(/^#/, '');
  const parts = raw.split('?');
  const pathPart = parts[0] || 'leaderboard';
  const query = new URLSearchParams(parts[1] || '');
  const segs = pathPart.split('/').filter(Boolean);
  return { segs: segs, query: query };
}

function resolveFactByKey(key) {
  if (!key) return null;
  const idx = curIndex();
  if (idx.factByCode[key]) return idx.factByCode[key];
  if (idx.factById[key]) return idx.factById[key];
  if (GLOBAL_FACT_BY_CODE[key]) return GLOBAL_FACT_BY_CODE[key];
  if (GLOBAL_FACT_BY_ID[key]) return GLOBAL_FACT_BY_ID[key];
  const upper = String(key).toUpperCase();
  return idx.factByCode[upper] || GLOBAL_FACT_BY_CODE[upper] || null;
}

function resolveProcByKey(key) {
  if (!key) return null;
  const idx = curIndex();
  if (idx.procByCode && idx.procByCode[key]) return idx.procByCode[key];
  if (GLOBAL_PROC_BY_CODE[key]) return GLOBAL_PROC_BY_CODE[key];
  const upper = String(key).toUpperCase();
  return (idx.procByCode && idx.procByCode[upper]) || GLOBAL_PROC_BY_CODE[upper] || null;
}

function applyHash() {
  const parsed = parseHash();
  const segs = parsed.segs;
  const q = parsed.query;
  let deepFactKey = null;
  let deepProcKey = null;
  let deepLivePage = null;

  if ((segs[0] === 'fact' || segs[0] === 'proc') && segs[1] && SHARDED) {
    // Route #fact/<CODE> and #proc/<CODE> by code prefix (SV -> surveys, WF -> workflows), then load only that tool's summary and graph.
    const itemKey = decodeURIComponent(segs.slice(1).join('/'));
    const prefix = String(itemKey).split('-')[0].toUpperCase();
    const targetSlug = (DATA.codePrefixToSlug || {})[prefix];
    if (targetSlug && TOOL_BUNDLES[targetSlug]) {
      if (targetSlug !== state.activeTool) {
        state.activeTool = targetSlug;
        resetToolFilters();
        liveDocState = null;
      }
      drawerState = null;
      state.view = 'tool';
      state.toolTab = 'graph';
      state.graphQuery = itemKey;
      render();
      ensureTool(targetSlug, ['summary', 'graph']).then(function() {
        if (state.activeTool !== targetSlug || state.view !== 'tool') return;
        const pr = resolveProcByKey(itemKey);
        const f = segs[0] === 'proc' ? null : resolveFactByKey(itemKey);
        if (f && f.sectionCode) state.graphQuery = f.sectionCode;
        else if (pr && pr.sectionCode) state.graphQuery = pr.sectionCode;
        render();
        if (f) {
          drawerState = { kind: 'fact', key: f.code || f.id, backProc: null };
          renderDrawer();
        } else if (pr) {
          drawerState = { kind: 'proc', code: pr.code };
          renderDrawer();
        }
      }).catch(function(err) {
        document.getElementById('app').innerHTML = shardErrorCard(err);
      });
      return;
    }
    state.view = 'leaderboard';
  } else if ((segs[0] === 'fact' || segs[0] === 'proc') && segs[1]) {
    const itemKey = decodeURIComponent(segs.slice(1).join('/'));
    const pr = resolveProcByKey(itemKey);
    const f = segs[0] === 'proc' ? null : resolveFactByKey(itemKey);
    const owner = f || pr;
    if (owner && owner.toolSlug && TOOL_BUNDLES[owner.toolSlug] && owner.toolSlug !== state.activeTool) {
      state.activeTool = owner.toolSlug;
      resetToolFilters();
    }
    state.view = 'tool';
    state.toolTab = 'graph';
    if (owner && owner.sectionCode) state.graphQuery = owner.sectionCode;
    else state.graphQuery = itemKey;
    if (f) deepFactKey = itemKey;
    else if (pr) deepProcKey = pr.code;
  } else if (segs[0] === 'tool' && segs[1] && TOOL_BUNDLES[segs[1]]) {
    const nextSlug = segs[1];
    if (nextSlug !== state.activeTool) {
      state.activeTool = nextSlug;
      resetToolFilters();
      liveDocState = null;
      drawerState = null;
    }
    state.view = 'tool';
    const rawTab = q.get('tab');
    if (rawTab) state.toolTab = VALID_TOOL_TABS.indexOf(rawTab) >= 0 ? rawTab : 'surfaces';
    else state.toolTab = VALID_TOOL_TABS.indexOf(state.toolTab) >= 0 ? state.toolTab : 'surfaces';
    if (q.has('surface')) state.graphSurface = q.get('surface') || null;
    if (q.has('tag')) state.graphTag = q.get('tag') || null;
    if (q.has('q')) {
      if (state.toolTab === 'docs') state.docsQuery = q.get('q') || '';
      else if (state.toolTab === 'use-cases') state.ucQuery = q.get('q') || '';
      else state.graphQuery = q.get('q') || '';
    }
    if (q.get('fact')) deepFactKey = q.get('fact');
    if (q.get('proc')) deepProcKey = q.get('proc');
    if (q.get('live')) deepLivePage = q.get('live');
  } else if (segs[0] === 'skills' && !CLEAN) {
    state.view = 'skills';
    const tabMap = { 'by-tag': 'tag', 'by-use-case': 'use-case', 'by-procedure': 'procedure', 'by-tool': 'tool' };
    state.skillsTab = tabMap[segs[1]] || state.skillsTab || 'tag';
    if (q.has('q')) state.skillsQuery = q.get('q') || '';
  } else {
    state.view = 'leaderboard';
  }

  render();
  if (deepLivePage && CLEAN) {
    liveDocState = { page: deepLivePage, filter: 'all' };
    renderLiveDocsOverlay();
  }
  if (deepFactKey) {
    const f = resolveFactByKey(deepFactKey);
    if (f) {
      drawerState = { kind: 'fact', key: f.code || f.id, backProc: null };
      renderDrawer();
    } else {
      const prFallback = resolveProcByKey(deepFactKey);
      if (prFallback) {
        drawerState = { kind: 'proc', code: prFallback.code };
        renderDrawer();
      }
    }
  } else if (deepProcKey) {
    const pr = resolveProcByKey(deepProcKey);
    if (pr) {
      drawerState = { kind: 'proc', code: pr.code };
      renderDrawer();
    }
  }
}

function initTheme() {
  const saved = window.localStorage ? window.localStorage.getItem('ph-facts-theme') : null;
  const dark = saved ? saved === 'dark' : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  updateThemeButton();
}

function updateThemeButton() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const label = document.getElementById('theme-label');
  if (label) label.textContent = isDark ? 'Light theme' : 'Dark theme';
}

function renderSidebar() {
  document.getElementById('nav-leaderboard').classList.toggle('active', state.view === 'leaderboard');
  document.getElementById('nav-skills').classList.toggle('active', state.view === 'skills');

  const activeCount = DATA.toolCatalog.filter(function(p) { return p.active; }).length;
  document.getElementById('sidebar-indexed-count').textContent = activeCount + ' / ' + DATA.toolCatalog.length;

  document.getElementById('sidebar-tools').innerHTML = DATA.toolCatalog.map(function(p) {
    if (!p.active) {
      return '<button type="button" class="side-item" disabled aria-disabled="true" title="Not indexed yet">' +
        '<span class="dot muted"></span><span>' + esc(p.name) + '</span><span class="right-meta">-</span></button>';
    }
    const isActive = state.view === 'tool' && activeSlug() === p.slug;
    const b = TOOL_BUNDLES[p.slug];
    const pct = p.coveragePct !== undefined ? p.coveragePct : (b && b.stats ? b.stats.coveragePct : DATA.surveysStats.coveragePct);
    return '<button type="button" class="side-item ' + (isActive ? 'active' : '') + '" data-nav="#tool/' + esc(p.slug) + '?tab=surfaces">' +
      '<span class="dot" style="background:var(--accent)"></span><span>' + esc(p.name) + '</span>' +
      '<span class="right-meta">' + (pct === null || pct === undefined ? '-' : pct + '%') + '</span></button>';
  }).join('');

  document.getElementById('nav-skills').style.display = CLEAN ? 'none' : '';
  const b = curBundle();
  const pinMeta = (b && b.clean && b.clean.pinMeta) || (b && b.shard && b.shard.pinMeta) || '';
  document.getElementById('pin-meta').textContent = CLEAN ? pinMeta :
    'posthog@' + DATA.toolFacts.repos.posthog.commit.slice(0, 8) + ' | docs@' + DATA.coverage.pin;
}

function renderBreadcrumbs() {
  const items = [['Derived Knowledge', '#leaderboard']];
  if (state.view === 'leaderboard') {
    items.push(['Leaderboard', null]);
  } else if (state.view === 'tool') {
    const b = curBundle();
    const label = (b && b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.name) || 'Surveys';
    items.push(['Leaderboard', '#leaderboard']);
    items.push([label, null]);
  } else if (state.view === 'skills') {
    items.push(['Skills', '#skills/by-tag']);
    const tabLabels = { tag: 'By tag', 'use-case': 'By use case', procedure: 'By procedure', tool: 'By tool' };
    items.push([tabLabels[state.skillsTab] || 'By tag', null]);
  }

  document.getElementById('breadcrumbs').innerHTML = items.map(function(pair, i) {
    const label = pair[0], href = pair[1];
    const sep = i > 0 ? '<span class="crumb-sep">/</span>' : '';
    if (!href) return sep + '<span class="crumb-current">' + esc(label) + '</span>';
    return sep + '<button type="button" class="crumb-btn" data-nav="' + esc(href) + '">' + esc(label) + '</button>';
  }).join('');
}

function pctText(m) {
  return m && m.pct !== null && m.pct !== undefined ? m.pct + '%' : 'n/a';
}

function metricCell(m, subText, extraHtml) {
  return '<td><div class="metric-stack"><div class="metric-top"><span class="metric-pct">' + pctText(m) + '</span>' +
    '<span class="metric-sub">' + subText + '</span></div>' + (extraHtml || progressBar(m.covered, m.total)) + '</div></td>';
}

const NOT_COMPUTED = '<span class="muted">Not computed yet</span>';
const CLEAN = DATA.mode === 'clean';
const NOT_MAPPED = '<span class="muted">docs not mapped yet</span>';

// Clean-run mode: the cards come ready-made from the docmap root, and a banner names every file that is missing.
function kpiCardBar(c) {
  if (c.byState && typeof c.checkable === 'number' && c.checkable > 0) {
    return '<div class="kpi-bar-wrap">' + stateBar(c.byState, c.checkable, false) + '</div>';
  }
  if (typeof c.covered === 'number' && typeof c.total === 'number' && c.total > 0) {
    return '<div class="kpi-bar-wrap">' + progressBar(c.covered, c.total) + '</div>';
  }
  return '';
}

const PUBLIC_SURFACES_HELP = 'Public surfaces = API endpoints, MCP tools, public SDK methods, and top-level UI scenes/settings';
const DOCS_ACCURACY_TIP = '% of checkable doc claims verified fresh against code (excludes screenshots and 3P guides). Example: "Logs retain data for 30 days" -> fresh or contradicted.';
const PUBLIC_SURFACES_TIP = '% of user-facing entry points covered by at least one live doc claim. Examples: POST /api/projects/:id/surveys/, logs-query MCP tool, capture_ai() SDK method, LogsScene UI page.';
const UNIT_COVERAGE_TIP = '% of indexed code units (functions, classes, ViewSet actions, React components, YAML tools) backed by a doc claim, same-file sibling, or 1-hop import/port link. Examples: SurveyViewSet.create(), PostHogSpanProcessor.';
const OPEN_FINDINGS_TIP = 'Checkable doc claims that are contradicted, stale, or unbound. Example: doc names column solo_pct when code uses single_pct.';
// Display labels for finding kinds. Payloads keep the old 'ia-gap' key, so older bundles still load.
const FINDING_KIND_LABELS = { 'ia-gap': 'doc-gap' };
function findingKindLabel(kind) { return FINDING_KIND_LABELS[kind] || kind; }
const TOOLS_INDEXED_TIP = 'Public PostHog tools indexed so far out of the catalog. Click any indexed tool row to inspect surfaces, live docs, fact graph, and use cases.';
const STATUS_TIP = 'Index status and product-scoped commits behind origin HEAD. Example: "8 commits behind" means 8 new commits touched code or docs for this tool since indexing.';
const SURFACE_COL_TIP = 'Where users call or open this tool. Examples: ui, api, mcp, sdk:typescript, sdk:python.';
const UNCOVERED_EXAMPLES_TIP = 'Sample entry points on this surface with no live doc claim yet, or All covered when 100% documented.';
const SURFACE_CAT_ORDER = ['API', 'MCP', 'UI', 'SDK'];

function formatSurfaceBreakdown(byCategory) {
  if (!byCategory || typeof byCategory !== 'object') return '';
  return SURFACE_CAT_ORDER.filter(function(k) {
    return byCategory[k] && byCategory[k].total > 0;
  }).map(function(k) {
    return k + ' ' + byCategory[k].covered + '/' + byCategory[k].total;
  }).join(' · ');
}

function renderBreakdownChips(raw) {
  if (!raw) return '';
  return String(raw).split(' · ').map(function(part) {
    return '<span style="white-space:nowrap">' + esc(part) + '</span>';
  }).join(' &middot; ');
}

function cleanCards(cardsList) {
  const list = cardsList || curBundle().clean.cards;
  return list.map(function(c, idx) {
    const tip = (c.notes || []).join(' ');
    const sub = c.compact || ((c.notes || [])[0] || '');
    const align = idx >= list.length - 2 ? 'right' : 'left';
    const valHtml = (typeof c.contra === 'number' && !c.small)
      ? '<div class="kpi-val-row"><div class="kpi-val">' + esc(c.val) + '</div><span class="kpi-contra ' + (c.contra === 0 ? 'zero' : 'nonzero') + '">&middot; ' + c.contra.toLocaleString() + ' contra</span></div>'
      : '<div class="kpi-val"' + (c.small ? ' style="font-size:18px;line-height:34px"' : '') + '>' + esc(c.val) + '</div>';
    return '<div class="kpi-card" data-card="' + esc(c.id) + '">' +
      '<div class="kpi-label-row"><span class="kpi-label">' + esc(c.label) + '</span>' + (tip ? infoTip(tip, align) : '') + '</div>' +
      valHtml +
      (sub ? '<div class="kpi-note">' + esc(sub) + '</div>' : '') +
      (c.breakdown ? '<div class="kpi-breakdown">' + renderBreakdownChips(c.breakdown) + '</div>' : '') +
      kpiCardBar(c) +
    '</div>';
  }).join('');
}

function pocDisclaimerBanner() {
  return '<div class="poc-disclaimer" role="note" data-poc-disclaimer="1">' +
    '<span class="poc-disclaimer-badge">PoC</span>' +
    '<div><strong>PoC / directional results only:</strong> These numbers are not final and test whether this concept is useful. Before trusting them at face value, we still need (1) all SDKs and intersecting services indexed, (2) remaining crawler and mapping bugs fixed, and (3) further retrieval and scoring optimization.</div>' +
  '</div>';
}

function cleanBanner(problemsList) {
  const items = problemsList || curBundle().clean.problems;
  if (!items.length) return '';
  return '<div class="card" data-clean-notice style="margin-bottom:12px"><strong>This run is not finished.</strong><ul class="ref-list">' +
    items.map(function(p) { return '<li><span class="mono">' + esc(p.file) + '</span>: ' + esc(p.why) + '</li>'; }).join('') + '</ul></div>';
}

function formatSurfaceTip(sc) {
  if (!sc || typeof sc.total !== 'number') return '';
  const parts = [PUBLIC_SURFACES_HELP];
  const breakdown = formatSurfaceBreakdown(sc.byCategory);
  if (breakdown) parts.push(breakdown);
  const uncovCount = Math.max(0, sc.total - (sc.covered || 0));
  const sample = (sc.uncoveredSample && sc.uncoveredSample.length) ? sc.uncoveredSample : (sc.uncoveredSurfaces || []).slice(0, 8);
  if (uncovCount === 0) {
    parts.push('All ' + sc.total + ' public surfaces covered');
  } else if (sample.length) {
    const more = uncovCount > sample.length ? ' (+' + (uncovCount - sample.length) + ' more)' : '';
    parts.push('Uncovered (' + uncovCount + '): ' + sample.join(', ') + more);
  }
  return parts.join(' · ');
}

function surfaceCoverageCell(sc) {
  if (!sc) return '<td>' + NOT_COMPUTED + '</td>';
  const tip = formatSurfaceTip(sc);
  const breakdown = formatSurfaceBreakdown(sc.byCategory);
  const sub = '(' + sc.covered.toLocaleString() + ' / ' + sc.total.toLocaleString() + ')' + (tip ? ' ' + infoTip(tip, 'left') : '');
  return '<td' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
    '<div class="metric-stack surf-stack"><div class="metric-top"><span class="metric-pct">' + pctText(sc) + '</span>' +
    '<span class="metric-sub nowrap">' + sub + '</span></div>' +
    progressBar(sc.covered, sc.total) +
    (breakdown ? '<div class="metric-breakdown">' + esc(breakdown) + '</div>' : '') +
    '</div></td>';
}

function docsAccuracyCell(acc, rowFindings) {
  if (!acc) return '<td>' + NOT_COMPUTED + '</td>';
  const contra = (acc.byState && typeof acc.byState.contradicted === 'number')
    ? acc.byState.contradicted
    : (rowFindings && typeof rowFindings.contradictions === 'number' ? rowFindings.contradictions : 0);
  const contraCls = contra === 0 ? 'zero' : 'nonzero';
  const unv = (acc.byState && acc.byState.unverified) ? acc.byState.unverified : 0;
  const tip = acc.fresh.toLocaleString() + ' / ' + acc.checkable.toLocaleString() + ' checkable pieces fresh · ' + contra.toLocaleString() + ' contradicted' +
    (unv ? ' · ' + unv.toLocaleString() + ' unverified (excluded)' : '');
  return '<td title="' + esc(tip) + '">' +
    '<div class="metric-stack acc-stack"><div class="metric-top">' +
      '<span class="metric-headline"><span class="metric-pct">' + pctText(acc) + '</span><span class="contra-inline ' + contraCls + '">&middot; ' + contra.toLocaleString() + ' contra</span></span>' +
      '<span class="metric-sub nowrap">(' + acc.fresh.toLocaleString() + ' / ' + acc.checkable.toLocaleString() + ')</span>' +
    '</div>' +
    stateBar(acc.byState, acc.checkable || acc.statements, false) +
    '</div></td>';
}

function unitCoverageCell(uc) {
  if (!uc) return '<td>' + NOT_COMPUTED + '</td>';
  const sub = '(' + uc.covered.toLocaleString() + ' / ' + uc.total.toLocaleString() + ')';
  const tip = uc.covered.toLocaleString() + ' / ' + uc.total.toLocaleString() + ' in-scope code units covered by live docs';
  return '<td title="' + esc(tip) + '">' +
    '<div class="metric-stack"><div class="metric-top"><span class="metric-pct">' + pctText(uc) + '</span>' +
    '<span class="metric-sub nowrap">' + sub + '</span></div>' +
    progressBar(uc.covered, uc.total) + '</div></td>';
}

function sumMetric(rows, key) {
  const have = rows.filter(function(r) { return r[key]; });
  if (!have.length) return null;
  const covered = have.reduce(function(s, r) { return s + r[key].covered; }, 0);
  const total = have.reduce(function(s, r) { return s + r[key].total; }, 0);
  return { covered: covered, total: total, pct: total ? Math.round((covered / total) * 100) : null };
}

function sumSurfaceCategories(rows) {
  const have = rows.filter(function(r) { return r.surfaceCoverage && r.surfaceCoverage.byCategory; });
  if (!have.length) return null;
  const out = {};
  SURFACE_CAT_ORDER.forEach(function(cat) {
    out[cat] = {
      covered: have.reduce(function(s, r) { return s + ((r.surfaceCoverage.byCategory[cat] && r.surfaceCoverage.byCategory[cat].covered) || 0); }, 0),
      total: have.reduce(function(s, r) { return s + ((r.surfaceCoverage.byCategory[cat] && r.surfaceCoverage.byCategory[cat].total) || 0); }, 0)
    };
  });
  return out;
}

// Docs accuracy, Public surfaces & Unit coverage cards for non-clean mock mode, shared by leaderboard and tool view.
function reachCards(indexed, accuracyCardHtml, findingsCardHtml) {
  const surfAgg = sumMetric(indexed, 'surfaceCoverage');
  const surfByCat = sumSurfaceCategories(indexed);
  const surfBreakdown = formatSurfaceBreakdown(surfByCat);
  const unitAgg = sumMetric(indexed, 'docsCoverageByUnit');
  const kpiVal = function(m) { return m && m.pct !== null ? m.pct + '%' : (m ? 'n/a' : 'Not computed yet'); };
  const surfNote = surfAgg
    ? '(' + surfAgg.covered.toLocaleString() + ' / ' + surfAgg.total.toLocaleString() + ')'
    : 'Public surface coverage has not been computed yet';
  const unitNote = unitAgg
    ? '(' + unitAgg.covered.toLocaleString() + ' / ' + unitAgg.total.toLocaleString() + ')'
    : 'Unit coverage has not been computed yet';
  return (accuracyCardHtml || '') +
    '<div class="kpi-card" data-card="surface">' +
      '<div class="kpi-label-row"><span class="kpi-label">Public surfaces</span>' + infoTip(PUBLIC_SURFACES_TIP, 'left') + '</div>' +
      '<div class="kpi-val">' + kpiVal(surfAgg) + '</div>' +
      '<div class="kpi-note">' + esc(surfNote) + '</div>' +
      (surfBreakdown ? '<div class="kpi-breakdown">' + esc(surfBreakdown) + '</div>' : '') +
      (surfAgg && surfAgg.total > 0 ? '<div class="kpi-bar-wrap">' + progressBar(surfAgg.covered, surfAgg.total) + '</div>' : '') +
    '</div>' +
    '<div class="kpi-card" data-card="unit">' +
      '<div class="kpi-label-row"><span class="kpi-label">Unit coverage</span>' + infoTip(UNIT_COVERAGE_TIP, 'right') + '</div>' +
      '<div class="kpi-val">' + kpiVal(unitAgg) + '</div>' +
      '<div class="kpi-note">' + esc(unitNote) + '</div>' +
      (unitAgg && unitAgg.total > 0 ? '<div class="kpi-bar-wrap">' + progressBar(unitAgg.covered, unitAgg.total) + '</div>' : '') +
    '</div>' +
    (findingsCardHtml || '');
}

function renderLeaderboardView() {
  const cov = DATA.coverage;
  const checkable = CLEAN ? 0 : cov.totals.statements - (cov.totals.byState.excluded || 0);
  const activeCount = DATA.leaderboard.filter(function(p) { return p.hasData; }).length;
  const totalCount = DATA.leaderboard.length;

  // DATA.leaderboard arrives ranked by Docs accuracy (fresh / checkable), then Public surfaces, then Unit coverage.
  let rows = DATA.leaderboard.slice();

  const q = state.leaderboardFilter.trim().toLowerCase();
  rows = rows.filter(function(r) {
    if (!state.leaderboardShowUnindexed && !r.hasData) return false;
    if (q && (r.name + ' ' + (r.code || '') + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
    return true;
  });

  const num = function(v) { return v === null || v === undefined ? -1 : v; };
  const keyed = function(fn) {
    rows.sort(function(a, b) {
      if (a.hasData !== b.hasData) return a.hasData ? -1 : 1;
      return fn(b) - fn(a) || a.name.localeCompare(b.name);
    });
  };
  if (state.leaderboardSort === 'accuracy') keyed(function(r) { return r.hasData && r.accuracy ? num(r.accuracy.pct) : -1; });
  else if (state.leaderboardSort === 'surface') keyed(function(r) { return r.hasData && r.surfaceCoverage ? num(r.surfaceCoverage.pct) : -1; });
  else if (state.leaderboardSort === 'unit') keyed(function(r) { return r.hasData && r.docsCoverageByUnit ? num(r.docsCoverageByUnit.pct) : -1; });
  else if (state.leaderboardSort === 'findings') keyed(function(r) { return r.hasData && r.findings ? r.findings.total : -1; });

  const mockContra = CLEAN ? 0 : ((cov.totals.findingsByKind && cov.totals.findingsByKind.contradiction) || cov.totals.byState.contradicted || 0);
  const mockAccCard = CLEAN ? '' : '<div class="kpi-card" data-card="accuracy"><div class="kpi-label-row"><span class="kpi-label">Docs accuracy</span>' + infoTip(DOCS_ACCURACY_TIP, 'left') + '</div><div class="kpi-val-row"><div class="kpi-val">' + cov.totals.accuracyPct + '%</div><span class="kpi-contra ' + (mockContra === 0 ? 'zero' : 'nonzero') + '">&middot; ' + mockContra + ' contra</span></div><div class="kpi-note">(' + (cov.totals.byState.fresh || 0) + ' / ' + checkable + ') fresh</div></div>';
  const mockFindingsCard = CLEAN ? '' : '<div class="kpi-card" data-card="findings"><div class="kpi-label-row"><span class="kpi-label">Open findings</span>' + infoTip(OPEN_FINDINGS_TIP, 'right') + '</div><div class="kpi-val">' + cov.totals.findingsTotal.toLocaleString() + '</div><div class="kpi-note">' + mockContra + ' contra &middot; ' + cov.totals.livePageCount + ' live pages</div></div>';
  const cards = CLEAN
    ? cleanCards(DATA.leaderboardCards || DATA.clean.cards)
    : reachCards(DATA.leaderboard.filter(function(r) { return r.hasData; }), mockAccCard, mockFindingsCard);

  const lbHelp = 'Tools rank by Docs accuracy, then Public surfaces and Unit coverage. Click any indexed row to inspect surfaces, live docs, fact graph, and use cases.';

  return '<div class="scene-header">' +
      '<div class="scene-title-row">' +
        '<h1 class="scene-title">Docs leaderboard</h1>' +
        infoTip(lbHelp, 'left') +
      '</div>' +
      (CLEAN ? '' : '<button type="button" class="lemon-btn primary" data-nav="#skills/by-tag">Browse skills &rarr;</button>') +
    '</div>' +
    pocDisclaimerBanner() +
    (CLEAN ? cleanBanner(DATA.problems || (DATA.clean && DATA.clean.problems) || []) : '') +
    '<div class="kpis kpis-5">' +
      '<div class="kpi-card" data-card="tools"><div class="kpi-label-row"><span class="kpi-label">Tools indexed</span>' + infoTip(TOOLS_INDEXED_TIP, 'left') + '</div><div class="kpi-val">' + activeCount + ' / ' + totalCount + '</div><div class="kpi-note">' + (totalCount - activeCount) + ' not indexed yet</div></div>' +
      cards +
    '</div>' +
    '<div class="lb-helper-note">' + esc(PUBLIC_SURFACES_HELP) + '</div>' +
    '<div class="lemon-table-card leaderboard-card">' +
      '<div class="table-toolbar">' +
        '<div class="toolbar-left">' +
          '<input type="search" id="lb-search" placeholder="Filter tools..." value="' + esc(state.leaderboardFilter) + '" aria-label="Filter tools">' +
          '<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--text-secondary);cursor:pointer">' +
            '<input type="checkbox" id="lb-show-grey" ' + (state.leaderboardShowUnindexed ? 'checked' : '') + '> Show unindexed tools (' + (totalCount - activeCount) + ')' +
          '</label>' +
        '</div>' +
        '<div class="toolbar-right">' +
          '<label class="muted" for="lb-sort" style="font-size:12px;">Sort</label>' +
          '<select class="lemon-select" id="lb-sort">' +
            '<option value="default" ' + (state.leaderboardSort === 'default' ? 'selected' : '') + '>Ranked: docs accuracy, then public surfaces &amp; unit coverage</option>' +
            '<option value="accuracy" ' + (state.leaderboardSort === 'accuracy' ? 'selected' : '') + '>Docs accuracy</option>' +
            '<option value="surface" ' + (state.leaderboardSort === 'surface' ? 'selected' : '') + '>Public surfaces</option>' +
            '<option value="unit" ' + (state.leaderboardSort === 'unit' ? 'selected' : '') + '>Unit coverage</option>' +
            '<option value="findings" ' + (state.leaderboardSort === 'findings' ? 'selected' : '') + '>Open findings</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="table-wrap"><table class="lemon-table"><thead><tr>' +
        '<th class="rank-col" title="Rank among indexed tools, sorted by Docs accuracy, then Public surfaces and Unit coverage.">#</th>' +
        '<th title="PostHog product or SDK tool, its docs path, and extracted outline size.">Tool</th>' +
        thTip('Docs accuracy', DOCS_ACCURACY_TIP, '', 'left') +
        thTip('Public surfaces', PUBLIC_SURFACES_TIP, '', 'left') +
        thTip('Unit coverage', UNIT_COVERAGE_TIP, '', 'right') +
        thTip('Findings', OPEN_FINDINGS_TIP, 'num', 'right') +
        thTip('Status', STATUS_TIP, '', 'right') +
      '</tr></thead><tbody>' +
      (function() {
        let rankSeq = 0;
        const formatFreshnessTitle = function(fr) {
          if (!fr || !Array.isArray(fr.byRepo) || !fr.byRepo.length) return '';
          return fr.byRepo.map(function(x) {
            return x.repo + ': ' + x.behind + ' behind' + (x.pinned ? ' (pinned ' + String(x.pinned).slice(0, 7) + ')' : '');
          }).join(' · ');
        };
        const renderStatusCell = function(r) {
          const fr = r.freshness;
          if (!fr || typeof fr.commitsBehind !== 'number') {
            return '<td><span class="tag success">Indexed</span></td>';
          }
          const n = fr.commitsBehind;
          const label = n === 0 ? 'Up to date' : (n.toLocaleString() + (n === 1 ? ' commit behind' : ' commits behind'));
          const cls = n === 0 ? ' fresh' : (n >= 10 ? ' warn' : '');
          const tip = formatFreshnessTitle(fr);
          return '<td><div class="status-cell">' +
            '<span class="tag success">Indexed</span>' +
            '<span class="status-behind' + cls + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + esc(label) + '</span>' +
          '</div></td>';
        };
        return rows.map(function(r) {
          const codeTag = r.code ? ' <span class="tag mono">' + esc(r.code) + '</span>' : '';
          if (!r.hasData) {
            return '<tr class="row-disabled" data-tool-row="' + esc(r.slug) + '" aria-disabled="true">' +
              '<td class="rank-col"><span class="muted">-</span></td>' +
              '<td><div class="prod-cell"><span class="dot muted"></span><div><div class="prod-name">' + esc(r.name) + codeTag + '</div><div class="prod-meta">' + esc(r.docs_path || 'no docs path') + '</div></div></div></td>' +
              '<td><span class="muted">Not indexed yet</span></td>' +
              '<td><span class="muted">Not indexed yet</span></td>' +
              '<td><span class="muted">Not indexed yet</span></td>' +
              '<td class="num muted">-</td>' +
              '<td><span class="tag">Not indexed yet</span></td>' +
            '</tr>';
          }
          const rank = ++rankSeq;
          const podiumCls = rank <= 3 ? (' podium-' + rank) : '';
          const badgeCls = rank <= 3 ? ('rank-' + rank) : 'rank-rest';
          const dotStyle = rank <= 3 ? ('background:var(--podium-' + rank + '-edge)') : 'background:var(--accent)';
          const rankLabel = rank <= 3 ? ('#' + rank) : String(rank);
          const pagesMeta = r.livePages !== null && r.livePages !== undefined ? (' · ' + r.livePages + ' pages') : '';
          return '<tr class="row-clickable' + podiumCls + '" data-tool-row="' + esc(r.slug) + '" data-rank="' + rank + '" data-open-tool="' + esc(r.slug) + '" tabindex="0">' +
            '<td class="rank-col"><span class="rank-badge ' + badgeCls + '" aria-label="Rank ' + rank + '">' + rankLabel + '</span></td>' +
            '<td><div class="prod-cell"><span class="dot" style="' + dotStyle + '"></span><div><div class="prod-name">' + esc(r.name) + codeTag + '</div><div class="prod-meta">' + esc(r.docs_path || '') + pagesMeta + ' · ' + r.units.sections + ' sections · ' + r.units.useCases + ' use cases</div></div></div></td>' +
            (CLEAN && r.docsNotMapped ? '<td>' + NOT_MAPPED + '</td><td>' + NOT_MAPPED + '</td><td>' + NOT_MAPPED + '</td>' : (
            docsAccuracyCell(r.accuracy, r.findings) +
            surfaceCoverageCell(r.surfaceCoverage) +
            unitCoverageCell(r.docsCoverageByUnit))) +
            (r.findings ? '<td class="num"><strong style="color:var(--text-primary)">' + r.findings.total.toLocaleString() + '</strong><div class="prod-meta" style="white-space:nowrap">' + r.findings.contradictions + ' contra &middot; ' + r.findings.gaps.toLocaleString() + ' ' + (CLEAN ? 'other' : 'gaps') + '</div></td>' : '<td class="num muted">-</td>') +
            renderStatusCell(r) +
          '</tr>';
        }).join('');
      })() +
      '</tbody></table></div>' +
    '</div>';
}

function surfBreakdownMetricCell(m) {
  if (!m || !m.total) return '<td><span class="muted">No entry points</span></td>';
  return '<td><div class="metric-stack" style="max-width:200px"><div class="metric-top">' +
    '<span class="metric-pct">' + pctText(m) + '</span>' +
    '<span class="metric-sub nowrap">' + m.covered.toLocaleString() + ' / ' + m.total.toLocaleString() + '</span>' +
  '</div>' + progressBar(m.covered, m.total) + '</div></td>';
}

function surfBreakdownExamplesCell(ex) {
  if (!ex) return '<td class="uncov-examples"><span class="muted">-</span></td>';
  if (ex.allCovered) return '<td class="uncov-examples"><span class="all-covered-label">All covered</span></td>';
  if (!ex.items || !ex.items.length) return '<td class="uncov-examples"><span class="muted">-</span></td>';
  const more = ex.totalUncovered > ex.items.length
    ? ' <span class="muted" style="font-size:11px">+' + (ex.totalUncovered - ex.items.length).toLocaleString() + ' more</span>'
    : '';
  const tip = (ex.fullSample && ex.fullSample.length ? ex.fullSample : ex.items).join(', ');
  return '<td class="uncov-examples" title="' + esc(tip) + '"><span class="mono">' + esc(ex.items.join(', ')) + '</span>' + more + '</td>';
}

function renderToolSurfacesTab() {
  const b = curBundle();
  const slug = activeSlug();
  const toolName = (b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.name) || 'Surveys';
  if (CLEAN && !b.clean.hasReach) return '<div class="card">The By surface tab needs data/' + esc(slug) + '.reach.json, which is not written yet.</div>';
  const cov = b.coverage;
  const surfHelp = 'Public surfaces and Unit coverage broken down by UI, REST API, MCP, and each SDK for this tool.';

  return '<div class="lemon-table-card">' +
      '<div class="table-toolbar">' +
        '<div class="toolbar-left"><h2 class="panel-title" style="margin:0">' + esc(toolName) + ' breakdown by surface</h2>' + infoTip(surfHelp, 'left') + '</div>' +
      '</div>' +
      '<div class="table-wrap"><table class="lemon-table surf-breakdown-table"><thead><tr>' +
        thTip('Surface', SURFACE_COL_TIP, '', 'left') +
        thTip('Public surfaces', PUBLIC_SURFACES_TIP, '', 'left') +
        thTip('Unit coverage', UNIT_COVERAGE_TIP, '', 'left') +
        thTip('Uncovered examples', UNCOVERED_EXAMPLES_TIP, '', 'right') +
      '</tr></thead><tbody>' +
      cov.bySurface.map(function(s) {
        if (CLEAN && !b.clean.docsMapped) {
          return '<tr>' +
            '<td><span class="tag mono">' + esc(s.surface) + '</span></td>' +
            '<td>' + NOT_MAPPED + '</td>' +
            '<td>' + NOT_MAPPED + '</td>' +
            '<td class="uncov-examples">' + NOT_MAPPED + '</td>' +
          '</tr>';
        }
        const uc = s.unitCoverage || (s.units && s.units.total
          ? (function() {
              const tot = s.units.total;
              const c = Math.min(tot, (s.units.covered || 0) + (s.units.nearby || 0));
              return { covered: c, total: tot, pct: Math.round((c / tot) * 100) };
            })()
          : null);
        return '<tr>' +
          '<td><span class="tag mono">' + esc(s.surface) + '</span></td>' +
          surfBreakdownMetricCell(s.publicSurfaces) +
          (uc && uc.total ? surfBreakdownMetricCell(uc) : '<td><span class="muted">-</span></td>') +
          surfBreakdownExamplesCell(s.uncoveredExamples) +
        '</tr>';
      }).join('') +
      '</tbody></table></div>' +
    '</div>' +
    (function() {
      const fg = b.stats && b.stats.surfaceCoverage && b.stats.surfaceCoverage.flagGated;
      if (!fg || !fg.surfaces || !fg.surfaces.length) return '';
      return '<div class="lemon-table-card" data-flag-gated-surfaces style="margin-top:12px">' +
        '<div class="table-toolbar">' +
          '<div class="toolbar-left"><h2 class="panel-title" style="margin:0">Flag-gated surfaces (' + fg.total.toLocaleString() + ')</h2>' +
            '<span class="muted" style="font-size:12px">Excluded from GA Public surfaces denominator; shown for rollout inspection</span>' +
          '</div>' +
        '</div>' +
        '<div class="table-wrap"><table class="lemon-table"><thead><tr>' +
          '<th>Surface</th><th>Entry point</th><th>Feature flag</th><th>Docs</th>' +
        '</tr></thead><tbody>' +
        fg.surfaces.map(function(item) {
          return '<tr>' +
            '<td><span class="tag mono">' + esc(item.surface || item.category || '') + '</span></td>' +
            '<td class="mono">' + esc(item.label) + '</td>' +
            '<td><span class="tag warning mono">' + esc(item.featureFlag) + '</span></td>' +
            '<td>' + (item.covered ? '<span class="tag success">covered</span>' : '<span class="tag">unreleased</span>') + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>' +
      '</div>';
    })();
}

// One group of a live page: use case or procedure, its bound pieces, then the groups inside it.
function renderDocsGroup(g) {
  return '<div class="finding" data-group="' + esc(g.id) + '" data-level="' + esc(g.level) + '" style="margin:6px 0 6px ' + (g.level === 'procedure' ? '14' : '0') + 'px">' +
    '<div><span class="tag ' + (g.level === 'use-case' ? 'info' : '') + '">' + (g.level === 'use-case' ? 'use case' : 'procedure') + '</span> <span class="mono">' + esc(g.target) + '</span> <span class="muted">' + g.pieces.length + ' bound</span></div>' +
    g.pieces.map(function(x) { return '<div style="margin-top:3px;font-size:12px"><span class="mono muted">' + esc(x.id) + '</span> <span class="tag ' + (x.state === 'contradicted' ? 'danger' : '') + '">' + esc(x.state) + '</span> ' + esc(x.text) + '</div>'; }).join('') +
    g.children.map(renderDocsGroup).join('') +
  '</div>';
}

function renderCleanDocsTab() {
  const b = curBundle();
  const slug = activeSlug();
  const pagesAll = b.clean.docsPages;
  if (!b.clean.docsKnown && !pagesAll.length) return '<div class="card">The Live docs tab needs data/' + esc(slug) + '.docsmap.json, which is not written yet.</div>';
  const q = state.docsQuery.trim().toLowerCase();
  const pages = pagesAll.filter(function(p) {
    if (state.docsFilterKind === 'contradiction' && p.contradicted === 0) return false;
    if (state.docsFilterKind === 'unbound' && p.unbound === 0) return false;
    if (q) {
      const hay = [p.page, (p.findings || []).map(function(f) { return f.text + ' ' + f.why; }).join(' ')].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  });
  return '<div class="card" style="margin-bottom:12px">' +
      '<div class="toolbar-left">' +
        '<input type="search" id="docs-search" placeholder="Filter page URL, piece text, or reason..." value="' + esc(state.docsQuery) + '">' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'all' ? 'active' : '') + '" data-dk="all">All (' + pagesAll.length + ')</button>' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'contradiction' ? 'active' : '') + '" data-dk="contradiction">Contradictions</button>' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'unbound' ? 'active' : '') + '" data-dk="unbound">Unbound pieces</button>' +
        (state.docsQuery ? '<button type="button" class="pill-btn" id="docs-clear">Clear</button>' : '') +
      '</div>' +
      '<div class="muted" style="font-size:12px;margin-top:8px">Showing ' + pages.length + ' of ' + pagesAll.length + ' live pages.</div>' +
    '</div>' +
    '<div class="lemon-table-card" style="margin-bottom:12px"><div class="table-wrap"><table class="lemon-table" data-live-docs><thead><tr>' +
      '<th title="Live posthog.com docs path audited for this tool. Example: /docs/logs/installation.">Page</th>' +
      thTip('Pieces', 'Discrete checkable and structural blocks sliced from the MDX page.', 'num', 'left') +
      thTip('Bound', 'Doc claims matched to code facts (fresh, stale, or contradicted).', 'num', 'left') +
      thTip('Fresh', 'Checkable doc claims verified accurate against code. Example: "Max 400 characters" matches model max_length=400.', 'num', 'left') +
      thTip('Contradicted', 'Doc claims that conflict with code. Example: doc says 30 days when code sets 7 days.', 'num', 'right') +
      thTip('Unbound', 'Checkable doc claims with no matching code fact found yet.', 'num', 'right') +
      thTip('Findings', OPEN_FINDINGS_TIP, 'num', 'right') +
      '<th class="num" title="Open the side-by-side live posthog.com page inspector.">Live</th>' +
    '</tr></thead><tbody>' +
    pages.map(function(p) {
      return '<tr data-page="' + esc(p.page) + '"><td class="mono">' + esc(p.page) + '</td><td class="num">' + p.pieces + '</td><td class="num">' + p.bound + '</td><td class="num">' + p.fresh + '</td><td class="num">' + p.contradicted + '</td><td class="num">' + p.unbound + '</td><td class="num">' + pageFindingsCount(p) + '</td><td class="num"><button type="button" class="lemon-btn sm" data-open-live-doc="' + esc(p.page) + '">Inspect live &rarr;</button></td></tr>';
    }).join('') +
    '</tbody></table></div></div>' +
    (b.clean.forcedStructural !== null && b.clean.forcedStructural !== undefined ? '<div class="muted" style="font-size:12px;margin:0 0 12px" data-forced-structural>' + b.clean.forcedStructural.toLocaleString() + ' pieces were marked structural by force (no rule said they could be).</div>' : '') +
    pages.filter(function(p) { return pageFindingsCount(p) || pageGroupsCount(p); }).map(function(p) {
      // Sharded pages keep findings and groups in pages/<id>.json, so the accordion fills in when opened.
      if (!p.findings) {
        return '<details class="lemon-acc" data-lazy-page="' + esc(p.page) + '" ' + (pages.length === 1 ? 'open' : '') + '>' +
          '<summary><span class="mono">' + esc(p.page) + '</span><span><span class="tag">' + pageFindingsCount(p) + ' findings</span></span></summary>' +
          '<div class="lazy-findings">' + skelLines([80, 65, 72]) + '</div>' +
        '</details>';
      }
      return '<details class="lemon-acc" ' + (pages.length === 1 ? 'open' : '') + '>' +
        '<summary><span class="mono">' + esc(p.page) + '</span><span><span class="tag">' + p.findings.length + ' findings</span></span></summary>' +
        renderPageFindingsBody(p) +
      '</details>';
    }).join('');
}

function renderPageFindingsBody(p) {
  return (p.groups && p.groups.length ? '<div data-groups>' + p.groups.map(renderDocsGroup).join('') + '</div>' : '') +
        p.findings.map(function(f) {
          return '<div class="finding ' + esc(f.kind) + '"><div><span class="tag ' + (f.kind === 'contradiction' ? 'danger' : f.kind === 'ia-gap' ? 'warning' : 'info') + '">' + esc(findingKindLabel(f.kind)) + '</span> <span class="mono muted">' + esc(f.piece) + '</span></div>' +
            '<div style="margin-top:4px">' + esc(f.text) + '</div>' +
            '<div class="muted" style="font-size:12px;margin-top:3px">Why: ' + esc(f.why) + '</div>' +
            (f.facts.length ? '<div class="mono muted" style="margin-top:4px">Facts: ' + esc(f.facts.join(', ')) + '</div>' : '') +
            (f.searched && f.searched.length ? '<div class="muted" style="font-size:12px;margin-top:3px" data-searched>Searched: ' + f.searched.map(function(q) { return '<span class="mono">' + esc(q) + '</span>'; }).join(', ') + '</div>' : '') +
            (f.candidates && f.candidates.length ? '<div class="mono muted" style="margin-top:3px" data-candidates>Candidate facts: ' + esc(f.candidates.join(', ')) + '</div>' : '') +
            (f.tool ? '<div class="muted" style="font-size:12px;margin-top:3px" data-tool>Tool: <span class="tag mono">' + esc(f.tool) + '</span></div>' : '') +
          '</div>';
        }).join('');
}

function renderToolDocsTab() {
  if (CLEAN) return renderCleanDocsTab();
  const cov = DATA.coverage;
  const q = state.docsQuery.trim().toLowerCase();
  const pages = cov.pages.filter(function(p) {
    if (state.docsFilterKind === 'contradiction' && p.countsByKind.contradiction === 0) return false;
    if (state.docsFilterKind === 'gap' && p.countsByKind.gap === 0) return false;
    if (state.docsFilterKind === 'matched' && p.matchedMentions.length === 0) return false;
    if (q) {
      const hay = [p.page, p.title, p.linkedSectionCodes.join(' '), p.findings.map(function(f) { return f.claim; }).join(' ')].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  });

  const openSingle = pages.length === 1;
  return '<div class="card" style="margin-bottom:12px">' +
      '<div class="toolbar-left">' +
        '<input type="search" id="docs-search" placeholder="Filter page URL, title, SV code, or claim..." value="' + esc(state.docsQuery) + '">' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'all' ? 'active' : '') + '" data-dk="all">All (' + cov.totals.livePageCount + ')</button>' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'contradiction' ? 'active' : '') + '" data-dk="contradiction">Contradictions</button>' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'gap' ? 'active' : '') + '" data-dk="gap">Gaps</button>' +
        '<button type="button" class="pill-btn ' + (state.docsFilterKind === 'matched' ? 'active' : '') + '" data-dk="matched">Symbol cites</button>' +
        (state.docsQuery ? '<button type="button" class="pill-btn" id="docs-clear">Clear</button>' : '') +
      '</div>' +
      '<div class="muted" style="font-size:12px;margin-top:8px">Showing ' + pages.length + ' of ' + cov.totals.livePageCount + ' live pages · ' + cov.nonPageSummary.redirects.length + ' redirects and ' + cov.nonPageSummary.orphanSnippets.length + ' unimported snippets also tracked.</div>' +
    '</div>' +
    pages.map(function(p) {
      return '<details class="lemon-acc" ' + (openSingle ? 'open' : '') + '>' +
        '<summary><span><span class="mono">' + esc(p.page) + '</span> ' + esc(p.title) + '</span>' +
          '<span>' +
            (p.accuracyPct === null ? '<span class="tag">No checkable claims</span> ' : '<span class="tag success">' + p.accuracyPct + '% fresh</span> ') +
            (p.countsByKind.contradiction ? '<span class="tag danger">' + p.countsByKind.contradiction + ' contra</span> ' : '') +
            (p.countsByKind.gap ? '<span class="tag warning">' + p.countsByKind.gap + ' gaps</span> ' : '') +
            '<span class="tag">' + (p.linkedSectionCodes || []).length + ' sections</span>' +
          '</span>' +
        '</summary>' +
        '<div style="margin:10px 0">' + stateBar(p.byState, p.totalStatements, true) +
          '<div class="muted" style="font-size:12px;margin-top:4px">' + p.totalStatements + ' statements: ' + (p.byState.fresh || 0) + ' fresh, ' + (p.byState.stale || 0) + ' stale, ' + (p.byState.contradicted || 0) + ' contradicted, ' + (p.byState.unbound || 0) + ' unbound, ' + (p.byState.excluded || 0) + ' excluded</div>' +
        '</div>' +
        ((p.linkedSectionCodes || []).length ? '<div style="margin:8px 0"><strong>Linked fact sections:</strong> ' + p.linkedSectionCodes.map(function(c) {
          return '<button type="button" class="pill-btn" data-nav="' + esc(sectionGraphHref(c)) + '">' + esc(c) + '</button>';
        }).join(' ') + '</div>' : '') +
        (p.matchedMentions.length ? '<div style="margin:8px 0"><strong>MDX code cites (' + p.matchedMentions.length + '):</strong><ul class="ref-list">' + p.matchedMentions.map(function(m) {
          return '<li class="mono">' + esc(m.mention) + ' -> <button type="button" class="inline-link-btn" data-nav="' + esc(sectionGraphHref(m.sectionCode)) + '">' + esc(m.sectionCode) + '</button> ' + esc(m.repo) + ':' + esc(m.path) + ' (' + esc(m.symbol) + ')</li>';
        }).join('') + '</ul></div>' : '') +
        '<p class="muted" style="font-size:12px"><strong>MDX sections (' + p.headingSlices.length + '):</strong> ' + esc(p.headingSlices.map(function(h) { return h.title + ' [L' + h.startLine + '-' + h.endLine + ']'; }).join(', ')) + '</p>' +
        (p.findings.length ? p.findings.map(function(f) {
          return '<div class="finding ' + esc(f.kind) + '"><div><span class="tag ' + (f.kind === 'contradiction' ? 'danger' : f.kind === 'gap' ? 'warning' : 'info') + '">' + esc(f.kind) + '</span> <strong>' + esc(f.heading) + '</strong></div>' +
            '<div style="margin-top:4px">' + esc(f.claim) + '</div>' +
            (f.evidence.length ? '<div class="mono muted" style="margin-top:4px">Code: ' + esc(f.evidence.join(', ')) + '</div>' : '') +
            (f.repair ? '<div class="muted" style="font-size:12px;margin-top:3px">Repair: ' + esc(f.repair) + '</div>' : '') +
          '</div>';
        }).join('') : '<p class="muted">Zero open findings on this page.</p>') +
      '</details>';
    }).join('');
}

function docsTag(r) {
  if (!r.claim) return '<span class="tag">no claim</span>';
  if (r.docs === 'covered') return '<span class="tag success" data-docs="covered">docs cover it' + (r.docsPieces ? ' (' + r.docsPieces + ')' : '') + '</span>';
  if (r.docs === 'none') return '<span class="tag warning" data-docs="none">docs do not cover it</span>';
  if (r.docs === 'not-counted') return '<span class="tag" data-docs="not-counted">not counted as a code fact</span>';
  return '<span class="tag" data-docs="unknown">docs coverage unknown</span>';
}

function renderToolGraphTab() {
  const b = curBundle();
  const idx = curIndex();
  const slug = activeSlug();
  const SECTIONS = idx.sections;
  const PROCEDURES = idx.procedures;
  const SECTION_BY_KEY = idx.sectionByKey;
  const toolCode = (b.clean && b.clean.toolCode) || (b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.code) || 'SV';
  if (CLEAN && !SECTIONS.length) return '<div class="card">The Fact graph tab needs the outline (outline/' + esc(slug) + '/tool.yml and its chapter files), which has no sections yet.</div>';
  const q = state.graphQuery.trim().toLowerCase();
  const surfaces = b.coverage.bySurface.map(function(x) { return x.surface; });
  const tags = CLEAN ? [] : DATA.registries.tags;

  const filteredChapters = b.toolFacts.chapters.map(function(ch) {
    const sections = ch.sections.filter(function(sec) {
      if (state.graphKind !== 'all' && sec.kind !== state.graphKind) return false;
      if (state.graphSurface && sec.surfaces.indexOf(state.graphSurface) < 0) return false;
      if (state.graphTag && sec.tags.indexOf(state.graphTag) < 0) return false;
      if (q) {
        const procHay = (sec.procedures || []).map(function(pr) {
          const stepTxt = (pr.steps || []).map(function(st) { return (st.text || '') + ' ' + ((st.facts || []).join(' ')); }).join(' ');
          return (pr.code || '') + ' ' + (pr.id || '') + ' ' + (pr.goal || '') + ' ' + (pr.entry || '') + ' ' + stepTxt;
        }).join(' ');
        const hay = [sec.code, sec.key, sec.title, sec.summary, procHay, sec.refs.map(function(r) { return (r.code || '') + ' ' + r.path + ' ' + (r.symbol || '') + ' ' + (r.claim || '') + ' ' + (r.feature_flag || r.featureFlag || ''); }).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    return Object.assign({}, ch, { sections: sections });
  }).filter(function(ch) { return ch.sections.length > 0; });

  const shownCount = filteredChapters.reduce(function(sum, ch) { return sum + ch.sections.length; }, 0);
  const autoOpen = shownCount <= 6;

  return '<div class="card" style="margin-bottom:12px">' +
      '<div class="toolbar-left" style="margin-bottom:8px">' +
        '<input type="search" id="graph-search" placeholder="Search ' + esc(toolCode) + ' code, section, file, or symbol..." value="' + esc(state.graphQuery) + '">' +
        '<button type="button" class="pill-btn ' + (state.graphKind === 'all' ? 'active' : '') + '" data-gk="all">All (' + SECTIONS.length + ')</button>' +
        '<button type="button" class="pill-btn ' + (state.graphKind === 'action' ? 'active' : '') + '" data-gk="action">Procedures (' + PROCEDURES.length + ')</button>' +
        '<button type="button" class="pill-btn ' + (state.graphKind === 'setting' ? 'active' : '') + '" data-gk="setting">Settings</button>' +
        '<button type="button" class="pill-btn ' + (state.graphKind === 'behavior' ? 'active' : '') + '" data-gk="behavior">Behaviors</button>' +
        ((state.graphSurface || state.graphTag || state.graphQuery || state.graphKind !== 'all') ? '<button type="button" class="pill-btn" id="graph-clear">Clear</button>' : '') +
        '<span class="muted" style="font-size:12px;margin-left:auto">Showing ' + shownCount + ' of ' + SECTIONS.length + ' sections</span>' +
      '</div>' +
      '<div style="margin-bottom:6px"><strong style="font-size:12px">Surfaces:</strong> ' + surfaces.map(function(s) {
        return '<button type="button" class="pill-btn ' + (state.graphSurface === s ? 'active' : '') + '" data-gs="' + esc(s) + '">' + esc(s) + '</button>';
      }).join(' ') + '</div>' +
      '<div><strong style="font-size:12px">Tags:</strong> ' + tags.map(function(t) {
        return '<button type="button" class="pill-btn ' + (state.graphTag === t ? 'active' : '') + '" data-gt="' + esc(t) + '">' + esc(t) + '</button>';
      }).join(' ') + '</div>' +
    '</div>' +
    filteredChapters.map(function(ch) {
      return '<div class="card" style="margin-bottom:12px">' +
        '<h2 class="panel-title"><span class="tag mono">' + esc(ch.code) + '</span> ' + esc(ch.title) + '</h2>' +
        '<p class="muted" style="font-size:13px;margin:2px 0 10px">' + esc(ch.intro) + '</p>' +
        ch.sections.map(function(sec) {
          return '<details class="lemon-acc" ' + (autoOpen ? 'open' : '') + '>' +
            '<summary>' +
              '<span><span class="tag mono">' + esc(sec.code) + '</span> ' + esc(sec.title) + ' <span class="tag ' + (sec.kind === 'action' ? 'accent' : '') + '">' + esc(sec.kind) + '</span></span> ' +
              '<span>' + sec.surfaces.map(function(s) { return '<span class="tag mono">' + esc(s) + '</span> '; }).join('') +
              (CLEAN ? '' : sec.tags.map(function(t) { return '<a class="tag info" href="skills/by-tag/' + encodeURIComponent(t) + '.md">' + esc(t) + '</a> '; }).join('')) + '</span>' +
            '</summary>' +
            '<p style="margin:8px 0">' + esc(sec.summary) + '</p>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0">' +
              (!CLEAN && sec.kind === 'action' ? '<a class="lemon-btn sm" href="skills/by-procedure/' + encodeURIComponent(sec.key) + '.md">Open raw skill (.md)</a>' : '') +
              (CLEAN ? [] : sec.tags).map(function(t) {
                return '<a class="pill-btn" href="skills/by-tag/' + encodeURIComponent(t) + '.md">Skill: ' + esc(t) + '.md</a>';
              }).join('') +
            '</div>' +
            (sec.prereqs.length ? '<div class="muted" style="font-size:12px;margin:4px 0"><strong>Prereqs:</strong> ' + sec.prereqs.map(function(pk) {
              const dep = SECTION_BY_KEY[pk];
              return dep ? '<button type="button" class="inline-link-btn mono" data-nav="' + esc(sectionGraphHref(pk)) + '">' + esc(dep.code) + '</button>' : esc(pk);
            }).join(', ') + '</div>' : '') +
            (sec.procedures && sec.procedures.length ? '<div class="uc-chip-row" style="margin:6px 0">' + sec.procedures.map(function(pr) {
              return '<button type="button" class="uc-item-btn" data-inspect-proc="' + esc(pr.code) + '"><span class="tag mono accent">' + esc(pr.surface_code || pr.surface) + '</span><span class="mono">' + esc(pr.code) + '</span><span class="uc-item-text">' + esc(pr.goal) + '</span></button>';
            }).join('') + '</div>' : '') +
            '<ul class="ref-list">' + sec.refs.map(function(r) {
              const url = repoBlobUrl(r);
              const lineStr = Array.isArray(r.lines) && r.lines[0] ? ' L' + r.lines[0] : (typeof r.lines === 'string' && r.lines ? ' L' + r.lines : '');
              const label = r.repo + ':' + r.path + (r.symbol ? ' (' + r.symbol + ')' : '') + lineStr;
              const factKey = r.code || r.id;
              if (CLEAN) {
                const rFlag = r.feature_flag || r.featureFlag || '';
                return '<li data-fact="' + esc(r.id) + '"><div>' +
                  (r.code ? '<button type="button" class="inline-link-btn mono" data-inspect-fact="' + esc(factKey) + '">' + esc(r.code) + '</button> ' : '') +
                  (r.surface ? '<span class="tag mono">' + esc(r.surface) + '</span> ' : '') +
                  docsTag(r) +
                  (rFlag ? ' <span class="tag warning mono" data-feature-flag="' + esc(rFlag) + '">flag: ' + esc(rFlag) + '</span>' : '') +
                  (r.claim_type ? ' <span class="tag info">' + esc(r.claim_type) + '</span>' : '') + (r.claim ? ' ' + esc(r.claim) : '') + '</div>' +
                  '<div class="mono muted" style="font-size:12px">' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noreferrer">' + esc(label) + '</a>' : esc(label)) + '</div></li>';
              }
              return '<li class="mono">' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noreferrer">' + esc(label) + '</a>' : esc(label)) + '</li>';
            }).join('') + '</ul>' +
          '</details>';
        }).join('') +
      '</div>';
    }).join('');
}

function anchorSlug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function getUseCaseDetails(uc) {
  const idx = curIndex();
  const SECTION_BY_KEY = idx.sectionByKey;
  const SECTION_BY_CODE = idx.sectionByCode;
  const FACT_BY_CODE = idx.factByCode;
  const pathKeys = (uc.path && uc.path.length ? uc.path : [uc.home]).filter(Boolean);
  const pathSet = {};
  const sections = [];
  pathKeys.forEach(function(k) {
    const sec = SECTION_BY_KEY[k] || SECTION_BY_CODE[k];
    if (sec && !pathSet[sec.key]) {
      pathSet[sec.key] = true;
      sections.push(sec);
    }
  });

  const prereqSections = [];
  const seenPrereq = {};
  const walkPrereqs = function(sec) {
    (sec.prereqs || []).forEach(function(pk) {
      const dep = SECTION_BY_KEY[pk];
      if (!dep || pathSet[dep.key] || seenPrereq[dep.key]) return;
      seenPrereq[dep.key] = true;
      walkPrereqs(dep);
      prereqSections.push(dep);
    });
  };
  sections.forEach(walkPrereqs);

  const procs = [];
  const seenProc = {};
  const prereqProcs = [];
  const seenPrereqProc = {};
  const facts = [];
  const seenFact = {};
  const unsupported = [];
  const seenUnsup = {};
  const procSurfaceSet = {};
  const factSurfaceSet = {};
  const FACT_BY_ID = idx.factById;

  const pushFact = function(r, sec) {
    if (!r) return;
    const fk = r.code || r.id;
    if (!fk || seenFact[fk]) return;
    seenFact[fk] = true;
    if (r.surface) factSurfaceSet[String(r.surface).trim().toUpperCase()] = true;
    facts.push(Object.assign({}, r, { factKey: fk, sectionCode: (sec && sec.code) || r.sectionCode || '', sectionKey: (sec && sec.key) || r.sectionKey || '', sectionTitle: (sec && sec.title) || r.sectionTitle || '' }));
  };

  sections.forEach(function(sec) {
    (sec.procedures || []).forEach(function(pr) {
      if (!pr || !pr.code || seenProc[pr.code]) return;
      seenProc[pr.code] = true;
      const sc = procSurfaceCode(pr);
      if (sc) procSurfaceSet[sc] = true;
      procs.push(Object.assign({}, pr, { surface_code: sc || pr.surface_code, sectionCode: sec.code, sectionKey: sec.key, sectionTitle: sec.title, sectionPrereqs: sec.prereqs || [] }));
      (pr.facts || []).forEach(function(fc) { pushFact(FACT_BY_CODE[fc] || FACT_BY_ID[fc], sec); });
      (pr.steps || []).forEach(function(st) { (st.facts || []).forEach(function(fc) { pushFact(FACT_BY_CODE[fc] || FACT_BY_ID[fc], sec); }); });
    });
    (sec.unsupportedSurfaces || []).forEach(function(u) {
      const uk = sec.code + ':' + u.surface;
      if (seenUnsup[uk]) return;
      seenUnsup[uk] = true;
      unsupported.push(Object.assign({}, u, { sectionCode: sec.code, sectionTitle: sec.title }));
    });
    (sec.refs || []).forEach(function(r) { pushFact(r, sec); });
  });

  prereqSections.forEach(function(sec) {
    (sec.procedures || []).forEach(function(pr) {
      if (!pr || !pr.code || seenProc[pr.code] || seenPrereqProc[pr.code]) return;
      seenPrereqProc[pr.code] = true;
      const sc = procSurfaceCode(pr);
      prereqProcs.push(Object.assign({}, pr, { surface_code: sc || pr.surface_code, sectionCode: sec.code, sectionKey: sec.key, sectionTitle: sec.title, sectionPrereqs: sec.prereqs || [] }));
    });
  });

  const procFactSet = {};
  procs.forEach(function(pr) {
    (pr.facts || []).forEach(function(fc) { procFactSet[fc] = true; });
    (pr.steps || []).forEach(function(st) { (st.facts || []).forEach(function(fc) { procFactSet[fc] = true; }); });
  });
  facts.sort(function(a, b) {
    const ap = procFactSet[a.code || a.id] ? 1 : 0, bp = procFactSet[b.code || b.id] ? 1 : 0;
    if (ap !== bp) return bp - ap;
    const ac = a.docs === 'covered' ? 1 : 0, bc = b.docs === 'covered' ? 1 : 0;
    return bc - ac;
  });

  const procSurfaces = Object.keys(procSurfaceSet);
  const surfaces = procSurfaces.slice();
  Object.keys(factSurfaceSet).forEach(function(s) {
    if (!procSurfaceSet[s]) surfaces.push(s);
  });

  return {
    sections: sections,
    prereqSections: prereqSections,
    procedures: procs,
    prereqProcedures: prereqProcs,
    facts: facts,
    unsupported: unsupported,
    procSurfaces: procSurfaces,
    surfaces: surfaces
  };
}

function buildUseCaseSkillText(uc, surfaceFilter) {
  const idx = curIndex();
  const b = curBundle();
  const slug = activeSlug();
  const toolName = (b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.name) || slug;
  const SECTION_BY_KEY = idx.sectionByKey;
  const FACT_BY_CODE = idx.factByCode;
  const FACT_BY_ID = idx.factById;
  const bt = String.fromCharCode(96);
  const fence = bt + bt + bt;
  const d = getUseCaseDetails(uc);
  const resolvedFilter = surfaceFilter === undefined || surfaceFilter === null || surfaceFilter === ''
    ? defaultSkillSurface(d)
    : surfaceFilter;
  const surf = resolvedFilter && resolvedFilter !== 'all' ? String(resolvedFilter).trim().toUpperCase() : null;
  const procs = surf ? d.procedures.filter(function(p) { return procSurfaceCode(p) === surf; }) : d.procedures;
  const unsup = surf ? d.unsupported.filter(function(u) { return String(u.surface || '').trim().toUpperCase() === surf; }) : d.unsupported;
  const activeSurfs = surf ? [surf] : (d.procSurfaces.length ? d.procSurfaces : d.surfaces);

  // Determine which prerequisite sections apply to the active procedures (transitive closure)
  const pathKeySet = {};
  d.sections.forEach(function(s) { pathKeySet[s.key] = true; });
  const activeSecKeys = {};
  if (procs.length) {
    procs.forEach(function(p) { activeSecKeys[p.sectionKey] = true; });
  }

  const prereqSecList = [];
  const seenPrSec = {};
  const walkPr = function(sec) {
    (sec.prereqs || []).forEach(function(pk) {
      const dep = SECTION_BY_KEY[pk];
      if (!dep || pathKeySet[dep.key] || seenPrSec[dep.key]) return;
      seenPrSec[dep.key] = true;
      walkPr(dep);
      prereqSecList.push(dep);
    });
  };
  Object.keys(activeSecKeys).forEach(function(sk) {
    if (SECTION_BY_KEY[sk]) walkPr(SECTION_BY_KEY[sk]);
  });

  // Collect every procedure in prereq sections (filtered to active surface if selected, or setup UI/API fallback)
  const prereqSecAnchor = function(sec) { return 'prereq-' + anchorSlug(sec.code); };
  const procAnchor = function(code) { return anchorSlug(code); };
  const factAnchor = function(code) { return anchorSlug(code); };

  const prereqProcsFor = function(sec) {
    const all = sec.procedures || [];
    if (!surf) return all;
    const exact = all.filter(function(p) { return procSurfaceCode(p) === surf; });
    if (exact.length) return exact;
    const setup = all.filter(function(p) {
      const sc = procSurfaceCode(p);
      return sc === 'UI' || sc === 'API';
    });
    return setup;
  };

  // Track ONLY facts actually cited by active procedures/steps (and their prerequisite procedures)
  const resolvedFactsMap = {};
  const resolvedFactsList = [];
  const registerFact = function(f) {
    if (!f) return;
    const key = f.code || f.id;
    if (!key || resolvedFactsMap[key]) return;
    resolvedFactsMap[key] = f;
    resolvedFactsList.push(f);
  };
  const registerFactCode = function(fc) {
    const f = FACT_BY_CODE[fc] || FACT_BY_ID[fc];
    if (f) registerFact(f);
  };

  procs.forEach(function(pr) {
    (pr.facts || []).forEach(registerFactCode);
    (pr.steps || []).forEach(function(st) { (st.facts || []).forEach(registerFactCode); });
  });
  prereqSecList.forEach(function(sec) {
    const pps = prereqProcsFor(sec);
    pps.forEach(function(pr) {
      (pr.facts || []).forEach(registerFactCode);
      (pr.steps || []).forEach(function(st) { (st.facts || []).forEach(registerFactCode); });
    });
  });

  // Sort resolved facts deterministically by code
  resolvedFactsList.sort(function(a, b) {
    return String(a.code || a.id).localeCompare(String(b.code || b.id));
  });

  const factLink = function(fc) {
    const f = resolvedFactsMap[fc];
    if (!f) return bt + fc + bt;
    return '[' + bt + fc + bt + '](#' + factAnchor(fc) + ')';
  };

  const prereqLinkForKey = function(pk) {
    const dep = SECTION_BY_KEY[pk];
    if (!dep) return null;
    if (seenPrSec[dep.key]) return '[' + bt + dep.code + bt + '](#' + prereqSecAnchor(dep) + ')';
    // If prerequisite section is earlier in this same use case's main procedures, link to its first main procedure
    const mainPr = procs.find(function(p) { return p.sectionKey === dep.key; });
    if (mainPr) return '[' + bt + mainPr.code + bt + '](#' + procAnchor(mainPr.code) + ')';
    return null;
  };

  const lines = [
    '---',
    'name: ' + slug + '-' + uc.key + (surf ? '-' + surf.toLowerCase() : ''),
    'code: ' + uc.code,
    'goal: ' + JSON.stringify(uc.goal),
    'surfaces: [' + activeSurfs.join(', ') + ']',
    'prerequisites: [' + prereqSecList.map(function(s) { return s.code; }).join(', ') + ']',
    'procedures: [' + procs.map(function(p) { return p.code; }).join(', ') + ']',
    'facts_resolved: ' + resolvedFactsList.length,
    '---',
    '',
    '# ' + uc.code + ': ' + uc.goal,
    '',
    '## Prerequisites',
    ''
  ];

  if (prereqSecList.length) {
    lines.push('Complete these before starting. Each code links to its full steps and facts under [Resolved prerequisites](#resolved-prerequisites):');
    lines.push('');
    prereqSecList.forEach(function(sec) {
      const pCodes = sec.prereqCodes && sec.prereqCodes.length ? ' (' + sec.prereqCodes.map(function(c) { return bt + c + bt; }).join(', ') + ')' : '';
      lines.push('- [' + bt + sec.code + bt + '](#' + prereqSecAnchor(sec) + ') ' + sec.title + pCodes);
    });
  } else {
    lines.push('None. This skill starts from initial ' + toolName + ' setup.');
  }

  lines.push('');
  lines.push('## Procedures');
  lines.push('');

  if (procs.length) {
    lines.push('Follow these procedures in order for your surface:');
    lines.push('');
    procs.forEach(function(pr, idx) {
      const pSurf = procSurfaceCode(pr);
      lines.push((idx + 1) + '. **[' + bt + pr.code + bt + '](#' + procAnchor(pr.code) + ')** (' + bt + pSurf + bt + '): ' + pr.goal);
    });
    lines.push('');
    lines.push('---');
    lines.push('');

    procs.forEach(function(pr) {
      const pSurf = procSurfaceCode(pr);
      const sPrLinks = (pr.sectionPrereqs || []).map(prereqLinkForKey).filter(Boolean);
      lines.push('### <a id="' + procAnchor(pr.code) + '"></a>' + bt + pr.code + bt + ': ' + pr.goal);
      lines.push('');
      lines.push('- **Surface:** ' + (SURFACE_NAMES[pSurf] || pSurf) + ' (' + bt + pSurf + bt + ')');
      lines.push('- **Capability:** ' + bt + pr.sectionCode + bt + ' ' + pr.sectionTitle);
      if (sPrLinks.length) lines.push('- **Requires:** ' + sPrLinks.join(', '));
      if (pr.entry) lines.push('- **Entry:** ' + bt + pr.entry + bt);
      lines.push('');

      const steps = pr.steps && pr.steps.length ? pr.steps : [{ text: pr.goal, facts: pr.facts || [] }];
      steps.forEach(function(st, i) {
        const stepFacts = (st.facts || []).filter(function(fc) { return Boolean(resolvedFactsMap[fc]); });
        const factSuffix = stepFacts.length ? ' (' + stepFacts.map(factLink).join(', ') + ')' : '';
        lines.push((i + 1) + '. ' + (st.text || pr.goal) + factSuffix);
      });
      lines.push('');

      const uncited = (pr.facts || []).filter(function(fc) {
        if (!resolvedFactsMap[fc]) return false;
        return !steps.some(function(st) { return (st.facts || []).indexOf(fc) >= 0; });
      });
      if (uncited.length) {
        lines.push('- **Additional procedure facts:** ' + uncited.map(factLink).join(', '));
        lines.push('');
      }
      lines.push('---');
      lines.push('');
    });
  } else {
    const scopeLabel = surf
      ? 'surface ' + bt + surf + bt + ' in ' + bt + uc.code + bt
      : bt + uc.code + bt;
    const avail = d.procSurfaces.length
      ? ' Available procedure surfaces: ' + d.procSurfaces.map(function(s) { return bt + s + bt; }).join(', ') + '.'
      : '';
    lines.push('> **Warning:** Missing synthesized PR-* procedures for this surface/use case (' + scopeLabel + ').' + avail);
    lines.push('');
  }

  if (unsup.length) {
    lines.push('## Unsupported surfaces');
    lines.push('');
    unsup.forEach(function(u) {
      lines.push('- **' + bt + u.sectionCode + bt + ' ' + u.sectionTitle + '** (' + bt + u.surface + bt + '): ' + u.copy);
    });
    lines.push('');
  }

  if (prereqSecList.length) {
    lines.push('## <a id="resolved-prerequisites"></a>Resolved prerequisites');
    lines.push('');
    prereqSecList.forEach(function(sec) {
      lines.push('### <a id="' + prereqSecAnchor(sec) + '"></a>' + bt + sec.code + bt + ': ' + sec.title);
      lines.push('');
      if (sec.prereqCodes && sec.prereqCodes.length) {
        lines.push('- **Codes:** ' + sec.prereqCodes.map(function(c) { return bt + c + bt; }).join(', '));
      }
      const depLinks = (sec.prereqs || []).map(prereqLinkForKey).filter(Boolean);
      if (depLinks.length) lines.push('- **Requires:** ' + depLinks.join(', '));
      lines.push('- **Summary:** ' + sec.summary);
      lines.push('');

      const pps = prereqProcsFor(sec);
      pps.forEach(function(pr) {
        const pSurf = procSurfaceCode(pr);
        lines.push('#### <a id="' + procAnchor(pr.code) + '"></a>' + bt + pr.code + bt + ' (' + bt + pSurf + bt + '): ' + pr.goal);
        lines.push('');
        if (pr.entry) lines.push('- **Entry:** ' + bt + pr.entry + bt);
        lines.push('');
        const steps = pr.steps && pr.steps.length ? pr.steps : [{ text: pr.goal, facts: pr.facts || [] }];
        steps.forEach(function(st, i) {
          const stepFacts = (st.facts || []).filter(function(fc) { return Boolean(resolvedFactsMap[fc]); });
          const factSuffix = stepFacts.length ? ' (' + stepFacts.map(factLink).join(', ') + ')' : '';
          lines.push((i + 1) + '. ' + (st.text || pr.goal) + factSuffix);
        });
        lines.push('');
      });

      if (!pps.length) {
        lines.push('> **Warning:** Missing synthesized PR-* procedures for prerequisite ' + bt + sec.code + bt + (surf ? ' on surface ' + bt + surf + bt : '') + '.');
        lines.push('');
      }
      lines.push('---');
      lines.push('');
    });
  }

  lines.push('## <a id="resolved-facts"></a>Resolved facts (' + resolvedFactsList.length + ')');
  lines.push('');
  if (!resolvedFactsList.length) {
    lines.push('No cited facts resolved because this surface/use case has 0 synthesized PR-* procedures.');
    lines.push('');
  }
  resolvedFactsList.forEach(function(f) {
    const fc = f.code || f.id;
    const loc = f.repo + ':' + f.path + (f.symbol ? '#' + f.symbol : '') + (f.lines ? ' (L' + f.lines + ')' : '');
    const metaParts = [
      f.surface ? '**Surface:** ' + bt + f.surface + bt : null,
      f.claim_type ? '**Type:** ' + bt + f.claim_type + bt : null,
      '**Source:** ' + bt + loc + bt,
      f.pin ? '**Pin:** ' + bt + String(f.pin).slice(0, 20) + bt : null
    ].filter(Boolean);
    lines.push('### <a id="' + factAnchor(fc) + '"></a>' + bt + fc + bt);
    lines.push('');
    lines.push('- ' + metaParts.join(' | '));
    lines.push('- **Claim:** ' + (f.claim || ''));
    if (f.quote) {
      lines.push('');
      lines.push(fence);
      lines.push(String(f.quote).trim());
      lines.push(fence);
    }
    lines.push('');
  });

  return lines.join('\\n');
}

function renderSkillMarkdownHtml(md) {
  const bt = String.fromCharCode(96);
  const inlineFmt = function(raw) {
    let s = esc(raw);
    s = s.replace(/\\[\\x60([^\\]]+?)\\x60\\]\\(#([a-z0-9-]+)\\)/gi, function(_, label, id) {
      return '<a href="#' + id + '" class="md-anchor" data-jump-anchor="' + id + '"><code>' + label + '</code></a>';
    });
    s = s.replace(/\\[([^\\]]+)\\]\\(#([a-z0-9-]+)\\)/gi, function(_, label, id) {
      return '<a href="#' + id + '" class="md-anchor" data-jump-anchor="' + id + '">' + label + '</a>';
    });
    s = s.replace(/\\x60([^\\x60]+)\\x60/g, '<code>$1</code>');
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    return s;
  };

  const lines = md.split('\\n');
  const out = [];
  let i = 0;
  if (lines[0] === '---') {
    i = 1;
    const fm = [];
    while (i < lines.length && lines[i] !== '---') { fm.push(lines[i]); i++; }
    if (i < lines.length) i++;
    out.push('<pre class="drawer-pre" style="margin-bottom:14px">' + esc(fm.join('\\n')) + '</pre>');
  }

  let inFence = false;
  let fenceBuf = [];
  let listType = null;
  const closeList = function() {
    if (listType) { out.push('</' + listType + '>'); listType = null; }
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.indexOf(bt + bt + bt) === 0) {
      closeList();
      if (!inFence) { inFence = true; fenceBuf = []; }
      else {
        out.push('<pre><code>' + esc(fenceBuf.join('\\n')) + '</code></pre>');
        inFence = false;
      }
      continue;
    }
    if (inFence) { fenceBuf.push(line); continue; }
    if (!line.trim()) {
      if (listType) {
        let nextIdx = i + 1;
        while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx++;
        const nextLine = nextIdx < lines.length ? lines[nextIdx] : '';
        const continuesSameList =
          (listType === 'ol' && /^\\d+\\.\\s+/.test(nextLine)) ||
          (listType === 'ul' && /^-\\s+/.test(nextLine));
        if (!continuesSameList) closeList();
      }
      continue;
    }
    if (line === '---') { closeList(); out.push('<hr>'); continue; }

    const hMatch = /^(#{1,4})\\s+(?:<a id="([a-z0-9-]+)"><\\/a>)?(.*)$/.exec(line);
    if (hMatch) {
      closeList();
      const lvl = hMatch[1].length;
      const aid = hMatch[2] ? ' id="skill-a-' + esc(hMatch[2]) + '"' : '';
      out.push('<h' + lvl + aid + '>' + inlineFmt(hMatch[3]) + '</h' + lvl + '>');
      continue;
    }

    const olMatch = /^(\\d+)\\.\\s+(.*)$/.exec(line);
    if (olMatch) {
      if (listType !== 'ol') { closeList(); out.push('<ol>'); listType = 'ol'; }
      let sub = '';
      while (i + 1 < lines.length && /^\\s+-\\s+/.test(lines[i + 1])) {
        sub += '<div style="margin-top:4px;font-size:12px">' + inlineFmt(lines[i + 1].replace(/^\\s+-\\s+/, '')) + '</div>';
        i++;
      }
      out.push('<li>' + inlineFmt(olMatch[2]) + sub + '</li>');
      continue;
    }

    const ulMatch = /^-\\s+(.*)$/.exec(line);
    if (ulMatch) {
      if (listType !== 'ul') { closeList(); out.push('<ul>'); listType = 'ul'; }
      out.push('<li>' + inlineFmt(ulMatch[1]) + '</li>');
      continue;
    }

    const bqMatch = /^>\\s?(.*)$/.exec(line);
    if (bqMatch) {
      closeList();
      const bqLines = [bqMatch[1]];
      while (i + 1 < lines.length && /^>\\s?/.test(lines[i + 1])) {
        i++;
        bqLines.push(lines[i].replace(/^>\\s?/, ''));
      }
      out.push('<blockquote class="skill-warning"><p>' + bqLines.map(inlineFmt).join('<br>') + '</p></blockquote>');
      continue;
    }

    closeList();
    out.push('<p>' + inlineFmt(line) + '</p>');
  }
  closeList();
  return '<div class="skill-md">' + out.join('') + '</div>';
}

function renderDrawer() {
  const root = document.getElementById('drawer-root');
  if (!root) return;
  if (!drawerState) {
    root.innerHTML = '';
    return;
  }
  if (SHARDED && !toolHas(activeSlug(), 'graph') && !(drawerState.kind === 'fact' && pageFact(drawerState.key))) {
    // Procedures, skills, and graph facts live in graph.json, so load it once and render again.
    const wanted = drawerState;
    root.innerHTML = '<div class="drawer-backdrop"><aside class="drawer" role="dialog" aria-modal="true" data-loading="graph"><div class="drawer-head"><span class="tag">Loading fact graph...</span></div><div class="drawer-body">' + skelLines([85, 70, 90, 60, 75, 80]) + '</div></aside></div>';
    ensureTool(activeSlug(), ['summary', 'graph']).then(function() {
      if (drawerState === wanted) renderDrawer();
    }).catch(function(err) {
      if (drawerState === wanted) root.innerHTML = '<div class="drawer-backdrop"><aside class="drawer" role="dialog"><div class="drawer-body">' + shardErrorCard(err) + '</div></aside></div>';
    });
    return;
  }
  const idx = curIndex();
  const PROC_BY_CODE = idx.procByCode;
  const FACT_BY_CODE = idx.factByCode;
  const FACT_BY_ID = idx.factById;
  const USE_CASES = idx.useCases;

  let headHtml = '';
  let toolbarHtml = '';
  let bodyHtml = '';

  if (drawerState.kind === 'proc') {
    const pr = PROC_BY_CODE[drawerState.code];
    if (!pr) { drawerState = null; root.innerHTML = ''; return; }
    const linkedFacts = (pr.facts || []).map(function(c) { return FACT_BY_CODE[c] || GLOBAL_FACT_BY_CODE[c]; }).filter(Boolean);
    headHtml = '<div>' +
      '<div class="drawer-meta-grid"><span class="tag mono accent">' + esc(pr.surface_code || pr.surface) + '</span><span class="tag mono">' + esc(pr.code) + '</span><span class="tag mono">' + esc(pr.sectionCode) + '</span></div>' +
      '<h2 class="drawer-title">' + esc(pr.goal) + '</h2>' +
    '</div>';
    toolbarHtml = '<div class="toolbar-left"><span class="muted" style="font-size:12px">Section: <strong>' + esc(pr.sectionTitle) + '</strong></span></div>' +
      '<button type="button" class="lemon-btn sm" data-nav="' + esc(sectionGraphHref(pr.sectionKey)) + '" data-close-drawer="1">Open in Fact graph &rarr;</button>';
    bodyHtml = (pr.entry ? '<div><div class="uc-block-label">Entry point</div><div class="drawer-pre">' + esc(pr.entry) + '</div></div>' : '') +
      (pr.steps && pr.steps.length ? '<div><div class="uc-block-label">Steps (' + pr.steps.length + ')</div><ol class="ref-list" style="font-size:13px">' +
        pr.steps.map(function(st) {
          return '<li style="margin:6px 0">' + esc(st.text) +
            (st.facts && st.facts.length ? '<div class="uc-chip-row" style="margin-top:4px">' + st.facts.map(function(fc) {
              return '<button type="button" class="pill-btn mono" data-inspect-fact="' + esc(fc) + '">' + esc(fc) + '</button>';
            }).join('') + '</div>' : '') +
          '</li>';
        }).join('') + '</ol></div>' : '') +
      '<div><div class="uc-block-label">Pinned facts (' + linkedFacts.length + ')</div>' +
        (linkedFacts.length ? '<div class="uc-chip-row">' + linkedFacts.map(function(f) {
          return '<button type="button" class="uc-item-btn" data-inspect-fact="' + esc(f.code || f.id) + '">' +
            '<span class="uc-fact-dot ' + esc(f.docs || 'unknown') + '"></span>' +
            '<span class="mono">' + esc(f.code || f.id) + '</span>' +
            '<span class="uc-item-text">' + esc(f.claim || '') + '</span>' +
          '</button>';
        }).join('') + '</div>' : '<div class="muted" style="font-size:12px">No pinned facts linked to this procedure in this outline.</div>') +
      '</div>';
  } else if (drawerState.kind === 'fact') {
    const f = FACT_BY_CODE[drawerState.key] || FACT_BY_ID[drawerState.key] || GLOBAL_FACT_BY_CODE[drawerState.key] || GLOBAL_FACT_BY_ID[drawerState.key] || pageFact(drawerState.key);
    if (!f) { drawerState = null; root.innerHTML = ''; return; }
    const url = repoBlobUrl(f);
    const loc = f.repo + ':' + f.path + (f.symbol ? ' (' + f.symbol + ')' : '') + (f.lines ? ' L' + f.lines : '');
    headHtml = '<div>' +
      '<div class="drawer-meta-grid">' +
        (f.surface ? '<span class="tag mono accent">' + esc(f.surface) + '</span>' : '') +
        '<span class="tag mono">' + esc(f.code || f.id) + '</span>' +
        docsTag(f) +
        (f.claim_type ? '<span class="tag info">' + esc(f.claim_type) + '</span>' : '') +
      '</div>' +
      '<h2 class="drawer-title">' + esc(f.claim || f.id) + '</h2>' +
    '</div>';
    toolbarHtml = '<div class="toolbar-left">' +
        (drawerState.backProc ? '<button type="button" class="lemon-btn sm" data-inspect-proc="' + esc(drawerState.backProc) + '">&larr; Back to ' + esc(drawerState.backProc) + '</button>' : '') +
        '<button type="button" class="lemon-btn sm" data-nav="' + esc(sectionGraphHref(f.sectionKey)) + '" data-close-drawer="1">' + esc(f.sectionCode) + ' in Fact graph &rarr;</button>' +
      '</div>' +
      '<div class="toolbar-right">' +
        '<button type="button" class="lemon-btn sm" id="drawer-copy-fact-link" data-fact-code="' + esc(f.code || f.id) + '">Copy link</button>' +
        (url ? '<a class="lemon-btn sm primary" href="' + esc(url) + '" target="_blank" rel="noreferrer">Open source &rarr;</a>' : '') +
      '</div>';
    bodyHtml = '<div><div class="uc-block-label">Source location</div><div class="drawer-pre">' + esc(loc) + (f.pin ? '\\npin: ' + esc(f.pin) : '') + '</div></div>' +
      (f.quote ? '<div><div class="uc-block-label">Verbatim code quote</div><pre class="drawer-pre">' + esc(f.quote) + '</pre></div>' : '') +
      '<div class="muted" style="font-size:12px">Section: <strong style="color:var(--text-primary)">' + esc(f.sectionCode + ' · ' + f.sectionTitle) + '</strong> (' + esc(f.chapterTitle || '') + ')</div>';
  } else if (drawerState.kind === 'skill') {
    const uc = USE_CASES.find(function(u) { return u.key === drawerState.ucKey; });
    if (!uc) { drawerState = null; root.innerHTML = ''; return; }
    const d = getUseCaseDetails(uc);
    const defaultSurf = defaultSkillSurface(d);
    const activeSurf = drawerState.surface || defaultSurf;
    drawerState.surface = activeSurf;
    const mode = drawerState.mode || 'readable';
    const activeProcs = activeSurf !== 'all'
      ? d.procedures.filter(function(p) { return procSurfaceCode(p) === activeSurf; })
      : d.procedures;
    const text = buildUseCaseSkillText(uc, activeSurf);
    drawerState.lastText = text;
    const lineCount = text.split('\\n').length;
    headHtml = '<div>' +
      '<div class="drawer-meta-grid"><span class="tag mono">' + esc(uc.code) + '</span>' +
        (activeProcs.length ? '<span class="tag success">Resolved skill</span>' : '<span class="tag warning">Missing procedures</span>') +
        '<span class="muted">' + lineCount + ' lines</span></div>' +
      '<h2 class="drawer-title">' + esc(uc.goal) + '</h2>' +
    '</div>';
    toolbarHtml = '<div class="toolbar-left">' +
        '<button type="button" class="pill-btn ' + (mode === 'readable' ? 'active' : '') + '" data-skill-mode="readable">Readable</button>' +
        '<button type="button" class="pill-btn ' + (mode === 'raw' ? 'active' : '') + '" data-skill-mode="raw">Raw Markdown</button>' +
        '<span class="muted">|</span>' +
        d.surfaces.map(function(s) {
          return '<button type="button" class="pill-btn mono ' + (activeSurf === s ? 'active' : '') + '" data-skill-surf="' + esc(s) + '">' + esc(s) + '</button>';
        }).join('') +
        '<button type="button" class="pill-btn ' + (activeSurf === 'all' ? 'active' : '') + '" data-skill-surf="all">All</button>' +
      '</div>' +
      '<div class="toolbar-right">' +
        '<button type="button" class="lemon-btn sm primary" id="drawer-copy-skill">Copy Markdown</button>' +
        '<button type="button" class="lemon-btn sm" id="drawer-dl-skill">Download</button>' +
      '</div>';
    bodyHtml = mode === 'raw'
      ? '<pre class="drawer-pre" id="drawer-skill-text">' + esc(text) + '</pre>'
      : renderSkillMarkdownHtml(text);
  }

  root.innerHTML = '<div class="drawer-backdrop" id="drawer-backdrop">' +
    '<div class="drawer" role="dialog" aria-modal="true">' +
      '<div class="drawer-head">' + headHtml + '<button type="button" class="lemon-btn sm" id="drawer-close" aria-label="Close">Close</button></div>' +
      (toolbarHtml ? '<div class="drawer-toolbar">' + toolbarHtml + '</div>' : '') +
      '<div class="drawer-body" id="drawer-body">' + bodyHtml + '</div>' +
    '</div>' +
  '</div>';

  bindDrawerEvents();
}

function bindDrawerEvents() {
  const slug = activeSlug();
  const closeDrawer = function() {
    drawerState = null;
    renderDrawer();
    if (window.location.hash && window.location.hash.indexOf('#fact/') === 0 && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', '#tool/' + encodeURIComponent(slug) + '?tab=graph');
    }
  };
  const backdrop = document.getElementById('drawer-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', function(e) {
      if (e.target === backdrop) closeDrawer();
    });
  }
  const closeBtn = document.getElementById('drawer-close');
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
  const copyFactBtn = document.getElementById('drawer-copy-fact-link');
  if (copyFactBtn) {
    copyFactBtn.addEventListener('click', function() {
      const code = copyFactBtn.getAttribute('data-fact-code') || '';
      const href = window.location.origin + window.location.pathname + '#fact/' + encodeURIComponent(code);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(href).then(function() {
          copyFactBtn.textContent = 'Copied!';
          setTimeout(function() { copyFactBtn.textContent = 'Copy link'; }, 1400);
        }).catch(function() {});
      }
    });
  }

  document.querySelectorAll('#drawer-root [data-close-drawer]').forEach(function(el) {
    el.addEventListener('click', function() {
      const target = el.getAttribute('data-nav');
      drawerState = null;
      renderDrawer();
      if (target) navigate(target);
    });
  });
  document.querySelectorAll('#drawer-root [data-inspect-fact]').forEach(function(el) {
    el.addEventListener('click', function() {
      const back = drawerState && drawerState.kind === 'proc' ? drawerState.code : null;
      drawerState = { kind: 'fact', key: el.getAttribute('data-inspect-fact'), backProc: back };
      renderDrawer();
    });
  });
  document.querySelectorAll('#drawer-root [data-inspect-proc]').forEach(function(el) {
    el.addEventListener('click', function() {
      drawerState = { kind: 'proc', code: el.getAttribute('data-inspect-proc') };
      renderDrawer();
    });
  });
  document.querySelectorAll('#drawer-root [data-skill-surf]').forEach(function(el) {
    el.addEventListener('click', function() {
      if (!drawerState || drawerState.kind !== 'skill') return;
      drawerState.surface = el.getAttribute('data-skill-surf');
      renderDrawer();
    });
  });
  document.querySelectorAll('#drawer-root [data-skill-mode]').forEach(function(el) {
    el.addEventListener('click', function() {
      if (!drawerState || drawerState.kind !== 'skill') return;
      drawerState.mode = el.getAttribute('data-skill-mode');
      renderDrawer();
    });
  });
  document.querySelectorAll('#drawer-root [data-jump-anchor]').forEach(function(el) {
    el.addEventListener('click', function(e) {
      e.preventDefault();
      const target = document.getElementById('skill-a-' + el.getAttribute('data-jump-anchor'));
      const scroller = document.getElementById('drawer-body');
      if (target && scroller) {
        const sRect = scroller.getBoundingClientRect();
        const tRect = target.getBoundingClientRect();
        scroller.scrollTop += (tRect.top - sRect.top) - 12;
        target.classList.add('anchor-flash');
        setTimeout(function() { target.classList.remove('anchor-flash'); }, 1100);
      }
    });
  });
  const copyBtn = document.getElementById('drawer-copy-skill');
  if (copyBtn) copyBtn.addEventListener('click', function() {
    const txt = (drawerState && drawerState.lastText) || '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function() {
        copyBtn.textContent = 'Copied!';
        setTimeout(function() { copyBtn.textContent = 'Copy Markdown'; }, 1400);
      });
    }
  });
  const dlBtn = document.getElementById('drawer-dl-skill');
  if (dlBtn) dlBtn.addEventListener('click', function() {
    const txt = (drawerState && drawerState.lastText) || '';
    const blob = new Blob([txt], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const surfSuffix = drawerState && drawerState.surface && drawerState.surface !== 'all' ? '-' + drawerState.surface.toLowerCase() : '';
    a.download = activeSlug() + '-' + (drawerState.ucKey || 'skill') + surfSuffix + '-skill.' + 'md';
    a.click();
  });
}

// Use-case cards render from the summary.json preview until graph.json has loaded.
function useCaseCardDetails(uc) {
  if (curIndex().lite && uc.preview) return uc.preview;
  return getUseCaseDetails(uc);
}
function ucFactCount(d) { return d.factCount !== undefined ? d.factCount : d.facts.length; }

function renderToolUseCasesTab() {
  const USE_CASES = curIndex().useCases;
  if (CLEAN && !USE_CASES.length) return '<div class="card">The outline has no use cases yet.</div>';
  const q = state.ucQuery.trim().toLowerCase();
  const hasSources = USE_CASES.some(function(u) { return Boolean(u.source); });
  const list = USE_CASES.filter(function(uc) {
    if (hasSources && state.ucSource !== 'all' && uc.source !== state.ucSource) return false;
    if (!q) return true;
    const d = useCaseCardDetails(uc);
    const hay = [
      uc.code, uc.key, uc.goal, (uc.path || []).join(' '),
      d.procedures.map(function(p) { return p.code + ' ' + p.goal; }).join(' '),
      d.facts.slice(0, 20).map(function(f) { return (f.code || f.id) + ' ' + (f.claim || ''); }).join(' ')
    ].join(' ').toLowerCase();
    return hay.indexOf(q) >= 0;
  });

  const srcBadge = function(s) {
    if (!s) return '';
    const cls = s === 'code-gap' ? 'warning' : s === 'marketing' ? 'accent' : 'info';
    return '<span class="tag ' + cls + '">' + esc(s) + '</span>';
  };

  return '<div class="card" style="margin-bottom:12px">' +
      '<div class="toolbar-left">' +
        '<input type="search" id="uc-search" placeholder="Filter use cases, procedures, or facts..." value="' + esc(state.ucQuery) + '">' +
        (hasSources ? (
          '<button type="button" class="pill-btn ' + (state.ucSource === 'all' ? 'active' : '') + '" data-uc-src="all">All (' + USE_CASES.length + ')</button>' +
          '<button type="button" class="pill-btn ' + (state.ucSource === 'live-docs' ? 'active' : '') + '" data-uc-src="live-docs">Live docs</button>' +
          '<button type="button" class="pill-btn ' + (state.ucSource === 'code-gap' ? 'active' : '') + '" data-uc-src="code-gap">Code gaps</button>'
        ) : '') +
        '<span class="muted" style="font-size:12px;margin-left:auto">' + list.length + ' of ' + USE_CASES.length + ' shown</span>' +
      '</div>' +
    '</div>' +
    '<div class="uc-list">' +
      list.map(function(uc) {
        const d = useCaseCardDetails(uc);
        const expProcs = Boolean(state.ucExpanded['p:' + uc.key]);
        const expFacts = Boolean(state.ucExpanded['f:' + uc.key]);
        const shownProcs = expProcs ? d.procedures : d.procedures.slice(0, 5);
        const shownFacts = expFacts ? d.facts : d.facts.slice(0, 6);
        const legacyHref = !CLEAN ? 'skills/by-use-case/' + encodeURIComponent(uc.key) + '.md' : '';

        return '<div class="uc-card" data-uc="' + esc(uc.key) + '">' +
          '<div class="uc-head">' +
            '<div class="uc-head-left">' +
              '<div class="uc-title-row">' +
                '<span class="tag mono">' + esc(uc.code) + '</span>' +
                '<span class="uc-goal">' + esc(uc.goal) + '</span>' +
                srcBadge(uc.source) +
              '</div>' +
              '<div class="prod-meta">' +
                d.sections.length + ' sections · ' + d.procedures.length + ' procedures · ' + ucFactCount(d) + ' facts' +
                (d.surfaces.length ? ' · ' + d.surfaces.join(', ') : '') +
              '</div>' +
            '</div>' +
            '<div class="uc-head-right">' +
              '<button type="button" class="lemon-btn sm primary" data-uc-skill="' + esc(uc.key) + '">Give me this as a skill</button>' +
              (!CLEAN ? '<a class="lemon-btn sm" href="' + esc(legacyHref) + '">Open .md</a>' : '') +
            '</div>' +
          '</div>' +
          (d.sections.length ? '<div class="uc-chip-row" style="margin-top:8px">' + d.sections.map(function(sec) {
            return '<button type="button" class="pill-btn" data-nav="' + esc(sectionGraphHref(sec.key)) + '"><span class="mono">' + esc(sec.code) + '</span> ' + esc(sec.title) + '</button>';
          }).join('') + '</div>' : '') +
          (d.procedures.length ? '<div class="uc-block">' +
            '<div class="uc-block-label">Procedures (' + d.procedures.length + ')</div>' +
            '<div class="uc-chip-row">' +
              shownProcs.map(function(pr) {
                return '<button type="button" class="uc-item-btn" data-inspect-proc="' + esc(pr.code) + '">' +
                  '<span class="tag mono accent">' + esc(pr.surface_code || pr.surface) + '</span>' +
                  '<span class="mono">' + esc(pr.code) + '</span>' +
                  '<span class="uc-item-text">' + esc(pr.goal) + '</span>' +
                '</button>';
              }).join('') +
              (d.procedures.length > 5 ? '<button type="button" class="pill-btn" data-uc-more="p:' + esc(uc.key) + '">' + (expProcs ? 'Show fewer' : '+' + (d.procedures.length - 5) + ' more') + '</button>' : '') +
            '</div>' +
          '</div>' : '') +
          (ucFactCount(d) ? '<div class="uc-block">' +
            '<div class="uc-block-label">Facts (' + ucFactCount(d) + ')</div>' +
            '<div class="uc-chip-row">' +
              shownFacts.map(function(f) {
                return '<button type="button" class="uc-item-btn" data-inspect-fact="' + esc(f.factKey) + '">' +
                  '<span class="uc-fact-dot ' + esc(f.docs || 'unknown') + '"></span>' +
                  (f.surface ? '<span class="tag mono">' + esc(f.surface) + '</span>' : '') +
                  '<span class="mono">' + esc(f.code || f.id) + '</span>' +
                  '<span class="uc-item-text">' + esc(f.claim || f.symbol || f.path) + '</span>' +
                '</button>';
              }).join('') +
              (ucFactCount(d) > 6 ? '<button type="button" class="pill-btn" data-uc-more="f:' + esc(uc.key) + '">' + (expFacts ? 'Show fewer' : '+' + (ucFactCount(d) - 6) + ' more') + '</button>' : '') +
            '</div>' +
          '</div>' : '') +
        '</div>';
      }).join('') +
    '</div>';
}

function renderToolView() {
  const b = curBundle();
  const slug = activeSlug();
  const sv = b.stats;
  const cov = b.coverage;
  const sub = state.toolTab;
  const toolName = (b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.name) || slug;
  const toolCode = (b.clean && b.clean.toolCode) || (b.toolFacts && b.toolFacts.tool && b.toolFacts.tool.code) || 'SV';
  const livePageCount = CLEAN ? b.clean.docsPages.length : cov.totals.livePageCount;
  let body = '';
  if (sub === 'docs') body = renderToolDocsTab();
  else if (sub === 'graph') body = renderToolGraphTab();
  else if (sub === 'use-cases') body = renderToolUseCasesTab();
  else body = renderToolSurfacesTab();

  const toolHelp = 'Live posthog.com doc audit and code coverage for this tool. Switch tabs below to inspect surfaces, live docs, fact graph, and use cases.';
  const toolFreshness = b.clean && b.clean.freshness;
  const toolFreshnessBadge = toolFreshness && typeof toolFreshness.commitsBehind === 'number'
    ? (function() {
        const n = toolFreshness.commitsBehind;
        const lbl = n === 0 ? 'Up to date' : (n.toLocaleString() + (n === 1 ? ' commit behind' : ' commits behind'));
        const cls = n === 0 ? 'success' : (n >= 10 ? 'warning' : '');
        const tip = Array.isArray(toolFreshness.byRepo)
          ? toolFreshness.byRepo.map(function(x) { return x.repo + ': ' + x.behind + ' behind'; }).join(' · ')
          : '';
        return '<span class="tag ' + cls + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + esc(lbl) + '</span>';
      })()
    : '';
  const toolMockContra = CLEAN ? 0 : ((cov.totals.findingsByKind && cov.totals.findingsByKind.contradiction) || cov.totals.byState.contradicted || 0);

  return '<div class="scene-header">' +
      '<div class="scene-title-row">' +
        '<button type="button" class="lemon-btn sm" data-nav="#leaderboard">&larr; Leaderboard</button>' +
        '<span class="dot" style="background:rgb(243 84 84);width:12px;height:12px"></span>' +
        '<h1 class="scene-title">' + esc(toolName) + '</h1>' +
        '<span class="tag mono">' + esc(toolCode) + '</span>' +
        '<span class="tag success">Indexed</span>' +
        toolFreshnessBadge +
        infoTip(toolHelp, 'left') +
      '</div>' +
      (CLEAN ? '' : '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button type="button" class="lemon-btn" data-nav="#skills/by-tag">Browse all skills</button>' +
        '<a class="lemon-btn primary" href="skills/by-tool/' + encodeURIComponent(slug) + '.md">Open raw skill (.md)</a>' +
      '</div>') +
    '</div>' +
    pocDisclaimerBanner() +
    (CLEAN ? cleanBanner() : '') +
    '<div class="kpis">' +
      (CLEAN ? cleanCards() :
      reachCards(
        DATA.leaderboard.filter(function(r) { return r.slug === slug; }),
        '<div class="kpi-card" data-card="accuracy"><div class="kpi-label-row"><span class="kpi-label">Docs accuracy</span>' + infoTip(DOCS_ACCURACY_TIP, 'left') + '</div><div class="kpi-val-row"><div class="kpi-val">' + cov.totals.accuracyPct + '%</div><span class="kpi-contra ' + (toolMockContra === 0 ? 'zero' : 'nonzero') + '">&middot; ' + toolMockContra + ' contra</span></div><div class="kpi-note">(' + (cov.totals.byState.fresh || 0) + ' / ' + (cov.totals.statements - (cov.totals.byState.excluded || 0)) + ') checkable statements</div></div>',
        '<div class="kpi-card" data-card="findings"><div class="kpi-label-row"><span class="kpi-label">Open findings</span>' + infoTip(OPEN_FINDINGS_TIP, 'right') + '</div><div class="kpi-val">' + cov.totals.findingsTotal + '</div><div class="kpi-note">' + cov.totals.livePageCount + ' live pages audited</div></div>'
      )) +
    '</div>' +
    '<div class="lemon-tabs" role="tablist">' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (sub === 'surfaces') + '" data-ptab="surfaces">By surface <span class="tag">' + cov.bySurface.length + '</span></button>' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (sub === 'docs') + '" data-ptab="docs">Live docs <span class="tag">' + livePageCount + '</span></button>' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (sub === 'graph') + '" data-ptab="graph">Fact graph <span class="tag">' + sv.sections + '</span></button>' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (sub === 'use-cases') + '" data-ptab="use-cases">Use cases <span class="tag">' + sv.useCases + '</span></button>' +
    '</div>' +
    body;
}

function renderSkillsView() {
  const cat = DATA.skillsCatalog;
  const tab = state.skillsTab;
  const q = state.skillsQuery.trim().toLowerCase();

  let tableHtml = '';
  if (tab === 'tag') {
    const items = cat.byTag.filter(function(x) { return !q || (x.id + ' ' + x.description + ' ' + x.surfaces.join(' ')).toLowerCase().indexOf(q) >= 0; });
    tableHtml = '<div class="table-wrap"><table class="lemon-table"><thead><tr>' +
      '<th>Tag</th><th>What it covers</th><th class="num">Sections</th><th>Surfaces</th><th class="num">Lines</th><th class="num">Skill</th>' +
      '</tr></thead><tbody>' +
      items.map(function(x) {
        return '<tr class="row-clickable" data-href="' + esc(x.href) + '" tabindex="0">' +
          '<td><span class="tag info mono">' + esc(x.id) + '</span></td>' +
          '<td>' + esc(x.description) + '<div class="prod-meta mono">' + esc(x.href) + '</div></td>' +
          '<td class="num">' + x.sectionCount + '</td>' +
          '<td>' + (x.surfaces.length ? x.surfaces.slice(0, 4).map(function(s) { return '<span class="tag mono">' + esc(s) + '</span> '; }).join('') : '<span class="muted">-</span>') + '</td>' +
          '<td class="num">' + x.lines + '</td>' +
          '<td class="num"><a class="lemon-btn sm" href="' + esc(x.href) + '">Open .md</a></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  } else if (tab === 'use-case') {
    const items = cat.byUseCase.filter(function(x) { return !q || (x.code + ' ' + x.id + ' ' + x.title).toLowerCase().indexOf(q) >= 0; });
    tableHtml = '<div class="table-wrap"><table class="lemon-table"><thead><tr>' +
      '<th>Code</th><th>Use case</th><th class="num">Steps</th><th class="num">Lines</th><th class="num">Skill</th>' +
      '</tr></thead><tbody>' +
      items.map(function(x) {
        return '<tr class="row-clickable" data-href="' + esc(x.href) + '" tabindex="0">' +
          '<td><span class="tag mono">' + esc(x.code) + '</span></td>' +
          '<td><strong style="color:var(--text-primary)">' + esc(x.title) + '</strong><div class="prod-meta mono">' + esc(x.href) + '</div></td>' +
          '<td class="num">' + x.sectionCount + '</td>' +
          '<td class="num">' + x.lines + '</td>' +
          '<td class="num"><a class="lemon-btn sm" href="' + esc(x.href) + '">Open .md</a></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  } else if (tab === 'procedure') {
    const items = cat.byProcedure.filter(function(x) { return !q || (x.code + ' ' + x.id + ' ' + x.title + ' ' + x.chapter).toLowerCase().indexOf(q) >= 0; });
    tableHtml = '<div class="table-wrap"><table class="lemon-table"><thead><tr>' +
      '<th>Code</th><th>Procedure</th><th>Chapter</th><th>Surfaces</th><th class="num">Lines</th><th class="num">Skill</th>' +
      '</tr></thead><tbody>' +
      items.map(function(x) {
        return '<tr class="row-clickable" data-href="' + esc(x.href) + '" tabindex="0">' +
          '<td><span class="tag mono">' + esc(x.code) + '</span></td>' +
          '<td><strong style="color:var(--text-primary)">' + esc(x.title) + '</strong><div class="prod-meta mono">' + esc(x.href) + '</div></td>' +
          '<td>' + esc(x.chapter) + '</td>' +
          '<td>' + x.surfaces.slice(0, 4).map(function(s) { return '<span class="tag mono">' + esc(s) + '</span> '; }).join('') + '</td>' +
          '<td class="num">' + x.lines + '</td>' +
          '<td class="num"><a class="lemon-btn sm" href="' + esc(x.href) + '">Open .md</a></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  } else if (tab === 'tool') {
    const items = cat.byTool.filter(function(x) { return !q || (x.name + ' ' + (x.code || '') + ' ' + x.slug).toLowerCase().indexOf(q) >= 0; });
    tableHtml = '<div class="table-wrap"><table class="lemon-table"><thead><tr>' +
      '<th>Tool</th><th>Docs path</th><th class="num">Sections</th><th class="num">Lines</th><th>Status</th><th class="num">Skill</th>' +
      '</tr></thead><tbody>' +
      items.map(function(x) {
        if (!x.active) {
          return '<tr class="row-disabled" aria-disabled="true">' +
            '<td><div class="prod-cell"><span class="dot muted"></span><div><div class="prod-name">' + esc(x.name) + (x.code ? ' <span class="tag mono">' + esc(x.code) + '</span>' : '') + '</div></div></div></td>' +
            '<td class="muted">' + esc(x.docs_path || '') + '</td>' +
            '<td class="num muted">-</td>' +
            '<td class="num muted">-</td>' +
            '<td><span class="tag">Not indexed</span></td>' +
            '<td class="num muted">-</td>' +
          '</tr>';
        }
        return '<tr class="row-clickable" data-href="' + esc(x.href) + '" tabindex="0">' +
          '<td><div class="prod-cell"><span class="dot" style="background:var(--accent)"></span><div><div class="prod-name">' + esc(x.name) + (x.code ? ' <span class="tag mono">' + esc(x.code) + '</span>' : '') + '</div><div class="prod-meta mono">' + esc(x.href) + '</div></div></div></td>' +
          '<td>' + esc(x.docs_path || '') + '</td>' +
          '<td class="num">' + x.sectionCount + '</td>' +
          '<td class="num">' + x.lines + '</td>' +
          '<td><span class="tag success">Indexed</span></td>' +
          '<td class="num"><a class="lemon-btn sm" href="' + esc(x.href) + '">Open .md</a></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }

  const activeToolsCount = cat.byTool.filter(function(p) { return p.active; }).length;
  return '<div class="scene-header">' +
      '<div>' +
        '<h1 class="scene-title">Skills</h1>' +
        '<p class="scene-sub">Click any row to open the plain raw Markdown skill built from verified bounds, rules, option tables, and guardrails.</p>' +
      '</div>' +
      '<button type="button" class="lemon-btn" data-nav="#tool/surveys?tab=surfaces">Open Surveys coverage &rarr;</button>' +
    '</div>' +
    '<div class="lemon-tabs" role="tablist">' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (tab === 'tag') + '" data-stab="by-tag">By tag <span class="tag">' + cat.byTag.length + '</span></button>' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (tab === 'use-case') + '" data-stab="by-use-case">By use case <span class="tag">' + cat.byUseCase.length + '</span></button>' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (tab === 'procedure') + '" data-stab="by-procedure">By procedure <span class="tag">' + cat.byProcedure.length + '</span></button>' +
      '<button type="button" class="lemon-tab" role="tab" aria-selected="' + (tab === 'tool') + '" data-stab="by-tool">By tool <span class="tag">' + activeToolsCount + ' / ' + cat.byTool.length + '</span></button>' +
    '</div>' +
    '<div class="lemon-table-card">' +
      '<div class="table-toolbar">' +
        '<div class="toolbar-left"><input type="search" id="skills-search" placeholder="Filter skills..." value="' + esc(state.skillsQuery) + '" aria-label="Filter skills"></div>' +
        '<div class="muted" style="font-size:12px;">All links open plain raw .md skill files (text/plain)</div>' +
      '</div>' +
      tableHtml +
    '</div>';
}

function normalizeLiveText(raw) {
  return String(raw || '')
    .replace(/[\\u2018\\u2019\\u2032]/g, "'")
    .replace(/[\\u201C\\u201D\\u2033]/g, '"')
    .replace(/[\\u2013\\u2014]/g, '-')
    .replace(/\\u2026/g, '...')
    .replace(/\\u00A0/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeSearchSnippet(raw) {
  let s = String(raw || '');
  // Extract alt text from JSX image/screenshot components if present
  const altM = s.match(/alt\\s*=\\s*["']([^"']+)["']/i);
  if (/^\\s*<[A-Z]/.test(s) && altM) return normalizeLiveText(altM[1]);
  s = s
    .replace(/\\x60{3,}[a-z0-9_-]*/gi, ' ')
    .replace(/^\\s*(?:[-*+]|\\d+[.)])\\s+/gm, '')
    .replace(/!\\[([^\\]]*)\\]\\([^)]+\\)/g, ' $1 ')
    .replace(/\\[([^\\]]+)\\]\\([^)]+\\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\\\\([_*\\[\\]()#+-])/g, '$1')
    .replace(/[*_\\x60]/g, '')
    .replace(/[>#|]/g, ' ');
  return normalizeLiveText(s);
}

function safeDocHref(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!u) return '#';
  if (u.charAt(0) === '/' && u.charAt(1) !== '/') return 'https://posthog.com' + u;
  if (/^(https?:\\/\\/|mailto:|#)/i.test(u)) return u;
  return '#';
}

function formatLiveTextSeg(raw) {
  let s = esc(String(raw || '').replace(/\\\\([_*\\[\\]()#+-|])/g, '$1'));
  s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\\w])\\*([^\\s*][^*]*?[^\\s*]|[^\\s*])\\*(?![*\\w])/g, '$1<em>$2</em>');
  return s;
}

function formatLiveInline(raw) {
  const stash = [];
  const put = function(html) {
    const idx = stash.length;
    stash.push(html);
    return '\\u0000STASH_' + idx + '\\u0000';
  };
  const restore = function(str) {
    return str.replace(/\\u0000STASH_(\\d+)\\u0000/g, function(_, n) {
      return stash[Number(n)] || '';
    });
  };
  let s = String(raw || '');
  // 1. Stash inline code spans first so markdown characters inside backticks stay untouched
  s = s.replace(/(\\x60+)([^\\x60]+?)\\1/g, function(_, _ticks, code) {
    return put('<code>' + esc(code) + '</code>');
  });
  // 2. Stash inline Markdown images ![alt](url) as self-contained media chips
  s = s.replace(/!\\[([^\\]]*)\\]\\(([^)\\s]+)(?:\\s+"[^"]*")?\\)/g, function(_, alt) {
    const label = String(alt || '').replace(/\\u0000STASH_\\d+\\u0000/g, '').trim() || 'Image';
    return put('<span class="ld-media-chip"><span aria-hidden="true">&#9635;</span> ' + esc(label) + '</span>');
  });
  // 3. Stash inline Markdown links [label](url)
  s = s.replace(/\\[([^\\]]+)\\]\\(([^)\\s]+)(?:\\s+"[^"]*")?\\)/g, function(_, label, url) {
    const href = safeDocHref(url);
    const inner = restore(formatLiveTextSeg(label));
    return put('<a href="' + esc(href) + '" target="_blank" rel="noreferrer">' + inner + '</a>');
  });
  return restore(formatLiveTextSeg(s));
}

function splitMarkdownTableRow(line) {
  let s = String(line || '').trim();
  if (s.charAt(0) === '|') s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\\\|')) s = s.slice(0, -1);
  const cells = [];
  let buf = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === '\\\\' && i + 1 < s.length) {
      const next = s.charAt(i + 1);
      if (next === '|') { buf += '|'; i++; continue; }
      buf += ch + next;
      i++;
      continue;
    }
    if (ch === '\\x60') {
      inCode = !inCode;
      buf += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function isMarkdownTableSep(line) {
  const t = String(line || '').trim();
  if (!t || t.indexOf('-') < 0) return false;
  const cells = splitMarkdownTableRow(t);
  return cells.length > 0 && cells.every(function(c) { return /^:?-{2,}:?$/.test(c); });
}

function extractJsxProp(tagText, propName) {
  const re = new RegExp('\\\\b' + propName + '\\\\s*=\\\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|\\\\{([^}]*)\\\\})', 'i');
  const m = re.exec(tagText);
  return m ? (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3] || '').trim() : '';
}

function getOrderedDocPieces(curPage, allBindings) {
  const bindMap = {};
  (allBindings || []).forEach(function(b) { bindMap[b.id] = b; });
  const out = [];
  const seenBind = {};

  if (Array.isArray(curPage.docPieces) && curPage.docPieces.length) {
    curPage.docPieces.forEach(function(dp) {
      if (!dp || dp.kind === 'import') return;
      const b = bindMap[dp.id] || null;
      if (b) seenBind[b.id] = true;
      out.push({
        id: dp.id,
        kind: dp.kind || (b && b.kind) || 'paragraph',
        state: (b && b.state) || dp.state || 'structural',
        raw: String(dp.raw !== undefined ? dp.raw : (b ? b.text : '')),
        isBinding: Boolean(b),
        binding: b
      });
    });
  } else if (Array.isArray(curPage.pieces)) {
    curPage.pieces.forEach(function(x) {
      if (!x || x.kind === 'import') return;
      const b = bindMap[x.id] || (!['frontmatter', 'import', 'heading'].includes(x.kind) ? x : null);
      if (b && b.id) seenBind[b.id] = true;
      out.push({
        id: x.id,
        kind: x.kind || 'paragraph',
        state: (b && b.state) || x.state || 'structural',
        raw: String(x.raw !== undefined ? x.raw : (x.text || '')),
        isBinding: Boolean(b),
        binding: b
      });
    });
  } else {
    (allBindings || []).forEach(function(b) {
      seenBind[b.id] = true;
      out.push({
        id: b.id,
        kind: b.kind || 'paragraph',
        state: b.state || 'structural',
        raw: String(b.raw !== undefined ? b.raw : (b.text || '')),
        isBinding: true,
        binding: b
      });
    });
  }

  (allBindings || []).forEach(function(b) {
    if (!seenBind[b.id]) {
      out.push({
        id: b.id,
        kind: b.kind || 'paragraph',
        state: b.state || 'structural',
        raw: String(b.raw !== undefined ? b.raw : (b.text || '')),
        isBinding: true,
        binding: b
      });
    }
  });
  return out;
}

function renderLiveDocArticle(curPage, allBindings) {
  const pieces = getOrderedDocPieces(curPage, allBindings);
  const bt = String.fromCharCode(96);
  let fmTitle = '';
  pieces.forEach(function(p) {
    if (p.kind === 'frontmatter' && !fmTitle) {
      const m = /^title:\\s*(.+)$/m.exec(p.raw);
      if (m) fmTitle = m[1].trim().replace(/^["']|["']$/g, '');
    }
  });
  const hasExplicitH1 = pieces.some(function(p) {
    return p.kind === 'heading' && /^#\\s+/.test(p.raw.trim());
  });
  const fallbackSlugTitle = String(curPage.page || '').split('/').filter(Boolean).pop() || curPage.page || 'Live doc';
  const docTitle = fmTitle || fallbackSlugTitle.replace(/-/g, ' ').replace(/^\\w/, function(c) { return c.toUpperCase(); });

  const bindAttrs = function(p) {
    if (!p || !p.isBinding) return '';
    const st = esc(p.state || 'structural');
    const bid = esc(p.id);
    return ' data-bind-id="' + bid + '" data-cm-bind-ids="' + bid + '" data-cm-bind-state="' + st + '"';
  };

  const isTableHeadPiece = function(p) {
    return p && p.kind === 'heading' && /^\\|/.test(p.raw.trim());
  };
  const isTableRowPiece = function(p) {
    return p && (p.kind === 'table_row' || p.kind === 'table-row');
  };
  const isListItemPiece = function(p) {
    return p && (p.kind === 'list_item' || p.kind === 'list-item');
  };

  const renderJsxOrComponent = function(p, stepCounterRef) {
    const raw = p.raw.trim();
    const clsBase = p.isBinding ? 'ld-piece ' : '';
    const attrs = bindAttrs(p);

    if (/^<Steps\\b/i.test(raw)) {
      stepCounterRef.n = 0;
      return '<div class="' + clsBase + 'ld-struct-tag"' + attrs + ' title="' + esc(raw) + '"><span class="ld-struct-label mono">' + esc(raw) + '</span></div>';
    }
    if (/^<Step\\b/i.test(raw)) {
      stepCounterRef.n += 1;
      const title = extractJsxProp(raw, 'title') || ('Step ' + stepCounterRef.n);
      const sub = extractJsxProp(raw, 'subtitle');
      const badge = extractJsxProp(raw, 'badge');
      const isCheckpoint = /\\bcheckpoint\\b/i.test(raw);
      return '<div class="' + clsBase + 'ld-step-head"' + attrs + '>' +
        '<div class="ld-step-row">' +
          '<span class="ld-step-num">' + stepCounterRef.n + '</span>' +
          '<h3 class="ld-step-title">' + esc(title) + '</h3>' +
          (badge ? '<span class="tag">' + esc(badge) + '</span>' : '') +
          (isCheckpoint ? '<span class="tag info">checkpoint</span>' : '') +
        '</div>' +
        (sub ? '<div class="ld-step-sub">' + esc(sub) + '</div>' : '') +
      '</div>';
    }
    if (/^<(?:ProductScreenshot|ProductVideo|ImageAnnotations\\.Image|img)\\b/i.test(raw)) {
      const alt = extractJsxProp(raw, 'alt') || extractJsxProp(raw, 'caption');
      const src = extractJsxProp(raw, 'imageLight') || extractJsxProp(raw, 'src') || extractJsxProp(raw, 'videoWebm') || '';
      const srcName = src ? src.split('/').pop().split('?')[0] : '';
      const label = alt || srcName || 'Embedded media';
      const isVideo = /Video/i.test(raw);
      return '<figure class="' + clsBase + 'ld-media-card"' + attrs + '>' +
        '<div><span class="tag mono">' + (isVideo ? 'Video' : 'Screenshot') + '</span> <strong style="color:var(--text-primary)">' + esc(label) + '</strong></div>' +
        '<span class="tag">' + esc(p.state || 'unverified') + '</span>' +
      '</figure>';
    }
    if (/^<(?:CallToAction|OSButton)\\b/i.test(raw)) {
      const toUrl = extractJsxProp(raw, 'to') || extractJsxProp(raw, 'href') || '';
      const inner = raw.replace(/^<[^>]+>/, '').replace(/<\\/[A-Za-z0-9_.]+>\\s*$/, '').replace(/\\s+/g, ' ').trim() || 'Open link';
      return '<div class="' + clsBase + 'ld-cta"' + attrs + '>' +
        (toUrl
          ? '<a class="lemon-btn sm" href="' + esc(safeDocHref(toUrl)) + '" target="_blank" rel="noreferrer">' + esc(inner) + ' &nearr;</a>'
          : '<span class="tag">' + esc(inner) + '</span>') +
      '</div>';
    }
    if (/^<CalloutBox\\b/i.test(raw)) {
      const title = extractJsxProp(raw, 'title');
      const inner = raw.replace(/^<CalloutBox[^>]*>/i, '').replace(/<\\/CalloutBox>\\s*$/i, '').trim();
      return '<blockquote class="' + clsBase + 'ld-callout"' + attrs + '>' +
        (title ? '<div style="font-weight:700;color:var(--text-primary);margin-bottom:3px">' + esc(title) + '</div>' : '') +
        (inner ? '<div>' + formatLiveInline(inner) + '</div>' : '') +
      '</blockquote>';
    }
    if (/^<\\/[A-Za-z0-9_.]+>\\s*$/.test(raw) || /^<(?:MultiLanguage|Tab\\.[A-Za-z]+|SurfaceCards|QuestLog|QuestLogItem|Icon[A-Z][A-Za-z0-9]*|div|details)\\b[^>]*>\\s*$/.test(raw)) {
      return '<div class="' + clsBase + 'ld-struct-tag"' + attrs + ' title="' + esc(raw) + '"><span class="ld-struct-label mono">' + esc(raw.slice(0, 60)) + '</span></div>';
    }
    const compMatch = /^<([A-Za-z0-9_.]+)/.exec(raw);
    const compName = compMatch ? compMatch[1] : 'Snippet';
    const propHint = extractJsxProp(raw, 'title') || extractJsxProp(raw, 'product') || extractJsxProp(raw, 'command') || '';
    return '<div class="' + clsBase + 'ld-snippet-card"' + attrs + '>' +
      '<div><span class="tag mono">&lt;' + esc(compName) + ' /&gt;</span>' + (propHint ? ' <span>' + esc(propHint) + '</span>' : '') + '</div>' +
      '<span class="tag">' + esc(p.state || 'structural') + '</span>' +
    '</div>';
  };

  const html = [];
  html.push('<article class="live-doc-article">');
  html.push('<header class="ld-doc-header">' +
    '<div class="ld-doc-path mono"><span>' + esc(curPage.page) + '</span>' +
      (curPage.source ? '<span class="muted">&middot; ' + esc(curPage.source) + '</span>' : '') +
    '</div>' +
    (!hasExplicitH1 ? '<h1 class="ld-h1" data-cm-sec-head="' + esc(docTitle) + '">' + esc(docTitle) + '</h1>' : '') +
  '</header>');

  const stepCounterRef = { n: 0 };
  let i = 0;
  while (i < pieces.length) {
    const p = pieces[i];
    if (!p || p.kind === 'frontmatter' || p.kind === 'import') {
      i++;
      continue;
    }

    // Group Markdown tables: optional leading tableHead (kind === 'heading' starting with '|') + consecutive table_row pieces
    if (isTableHeadPiece(p) || isTableRowPiece(p)) {
      let headCells = null;
      let headPiece = null;
      const bodyRows = [];

      if (isTableHeadPiece(p)) {
        const lines = p.raw.split('\\n').map(function(l) { return l.trim(); }).filter(Boolean);
        const firstLine = lines.find(function(l) { return !isMarkdownTableSep(l); });
        if (firstLine) headCells = splitMarkdownTableRow(firstLine);
        headPiece = p;
        i++;
      }
      while (i < pieces.length && isTableRowPiece(pieces[i])) {
        const rp = pieces[i];
        const rowLines = rp.raw.split('\\n').map(function(l) { return l.trim(); }).filter(function(l) { return l && !isMarkdownTableSep(l); });
        const cells = splitMarkdownTableRow(rowLines[0] || rp.raw);
        if (!headCells && bodyRows.length === 0 && i + 1 < pieces.length && isTableRowPiece(pieces[i + 1])) {
          headCells = cells;
          headPiece = rp;
        } else {
          bodyRows.push({ piece: rp, cells: cells });
        }
        i++;
      }

      const colCount = Math.max(
        headCells ? headCells.length : 0,
        bodyRows.reduce(function(m, r) { return Math.max(m, r.cells.length); }, 0),
        1
      );
      const padCells = function(cells, tag) {
        const out = [];
        for (let c = 0; c < colCount; c++) {
          out.push('<' + tag + '>' + formatLiveInline(cells[c] || '') + '</' + tag + '>');
        }
        return out.join('');
      };

      html.push('<div class="ld-table-wrap"><table class="ld-table">');
      if (headCells) {
        const hCls = headPiece && headPiece.isBinding ? ' class="ld-piece ld-tr"' : '';
        html.push('<thead><tr' + hCls + bindAttrs(headPiece) + '>' + padCells(headCells, 'th') + '</tr></thead>');
      }
      if (bodyRows.length) {
        html.push('<tbody>' + bodyRows.map(function(r) {
          const rCls = r.piece.isBinding ? ' class="ld-piece ld-tr"' : '';
          return '<tr' + rCls + bindAttrs(r.piece) + '>' + padCells(r.cells, 'td') + '</tr>';
        }).join('') + '</tbody>');
      }
      html.push('</table></div>');
      continue;
    }

    // Group consecutive list items
    if (isListItemPiece(p)) {
      const isOrdered = /^\\s*\\d+[.)]\\s+/.test(p.raw);
      const tag = isOrdered ? 'ol' : 'ul';
      const itemsHtml = [];
      let ordIdx = 0;
      while (i < pieces.length && isListItemPiece(pieces[i])) {
        const lp = pieces[i];
        const rawTrim = lp.raw.trim();
        const itemOrdered = /^\\d+[.)]\\s+/.test(rawTrim);
        if (itemsHtml.length > 0 && itemOrdered !== isOrdered) break;
        ordIdx++;
        const numMatch = /^(\\d+)[.)]\\s+([\\s\\S]*)$/.exec(rawTrim);
        const bulMatch = /^[-*+]\\s+([\\s\\S]*)$/.exec(rawTrim);
        const marker = numMatch ? (numMatch[1] + '.') : '&bull;';
        const body = numMatch ? numMatch[2] : (bulMatch ? bulMatch[1] : rawTrim);
        const liCls = lp.isBinding ? 'ld-piece ld-li' : 'ld-li';
        itemsHtml.push('<li class="' + liCls + '"' + bindAttrs(lp) + '>' +
          '<span class="ld-li-marker">' + marker + '</span>' +
          '<span class="ld-li-body">' + formatLiveInline(body.replace(/\\s*\\n\\s*/g, ' ')) + '</span>' +
        '</li>');
        i++;
      }
      html.push('<' + tag + ' class="ld-list">' + itemsHtml.join('') + '</' + tag + '>');
      continue;
    }

    // Markdown headings (#, ##, ###, ####)
    if (p.kind === 'heading') {
      const hm = /^(#{1,6})\\s+([\\s\\S]*)$/.exec(p.raw.trim());
      const lvl = hm ? Math.min(4, hm[1].length) : 2;
      const rawTitle = hm ? hm[2].trim() : p.raw.trim();
      const plainTitle = rawTitle.replace(/[\\x60*_]/g, '').replace(/\\[([^\\]]+)\\]\\([^)]+\\)/g, '$1').trim() || rawTitle;
      if (lvl <= 2) stepCounterRef.n = 0;
      const hCls = 'ld-h' + lvl + (p.isBinding ? ' ld-piece' : '');
      html.push('<h' + lvl + ' class="' + hCls + '" data-cm-sec-head="' + esc(plainTitle) + '"' + bindAttrs(p) + '>' + formatLiveInline(rawTitle) + '</h' + lvl + '>');
      i++;
      continue;
    }

    // Fenced code blocks
    if (p.kind === 'code') {
      const lines = p.raw.split('\\n');
      let langLabel = '';
      let bodyLines = lines;
      const openFence = /^\\s*(\\x60{3,}|~{3,})(.*)$/.exec(lines[0] || '');
      if (openFence) {
        langLabel = openFence[2].trim();
        bodyLines = lines.slice(1);
        if (bodyLines.length && new RegExp('^\\\\s*' + openFence[1].charAt(0) + '{3,}\\\\s*$').test(bodyLines[bodyLines.length - 1])) {
          bodyLines = bodyLines.slice(0, -1);
        }
      }
      const cCls = p.isBinding ? 'ld-piece ld-code-block' : 'ld-code-block';
      html.push('<div class="' + cCls + '"' + bindAttrs(p) + '>' +
        (langLabel ? '<div class="ld-code-head"><span class="mono">' + esc(langLabel) + '</span></div>' : '') +
        '<pre class="ld-pre"><code>' + esc(bodyLines.join('\\n')) + '</code></pre>' +
      '</div>');
      i++;
      continue;
    }

    // JSX / MDX component pieces (or paragraphs that are pure JSX tags)
    const trimmed = p.raw.trim();
    if (p.kind === 'jsx' || p.kind === 'component' || (/^<[A-Za-z/]/.test(trimmed) && />$/.test(trimmed))) {
      html.push(renderJsxOrComponent(p, stepCounterRef));
      i++;
      continue;
    }

    // Blockquote / callout paragraphs (> Note: ...)
    if (/^>\\s?/.test(trimmed)) {
      const quoteText = trimmed.split('\\n').map(function(l) { return l.replace(/^\\s*>\\s?/, ''); }).join(' ').trim();
      const qCls = p.isBinding ? 'ld-piece ld-callout' : 'ld-callout';
      html.push('<blockquote class="' + qCls + '"' + bindAttrs(p) + '>' + formatLiveInline(quoteText) + '</blockquote>');
      i++;
      continue;
    }

    // Standard paragraph
    const pCls = p.isBinding ? 'ld-piece ld-p' : 'ld-p';
    html.push('<p class="' + pCls + '"' + bindAttrs(p) + '>' + formatLiveInline(trimmed.replace(/\\s*\\n\\s*/g, ' ')) + '</p>');
    i++;
  }

  html.push('</article>');
  return html.join('');
}

function scrollContainerToEl(container, el) {
  if (!container || !el) return;
  if (container.getBoundingClientRect && el.getBoundingClientRect) {
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (cRect.height > 0) {
      const targetTop = Math.max(0, container.scrollTop + (eRect.top - cRect.top) - Math.max(24, (cRect.height - eRect.height) / 3));
      if (typeof container.scrollTo === 'function') container.scrollTo({ top: targetTop, behavior: 'smooth' });
      else container.scrollTop = targetTop;
      return;
    }
  }
  if (typeof el.offsetTop === 'number' && typeof container.offsetTop === 'number') {
    container.scrollTop = Math.max(0, el.offsetTop - container.offsetTop - 24);
  }
}

function findPanelCard(bid) {
  const list = document.getElementById('live-panel-list');
  if (!list || !list.querySelectorAll) return null;
  const cards = list.querySelectorAll('.live-bind-card');
  for (let i = 0; i < cards.length; i++) {
    if (cards[i].getAttribute('data-bind-id') === bid) return cards[i];
  }
  return null;
}

let liveDocFramePage = null;
let liveDocMapper = null;
let liveDocEscBound = false;

function handleLiveDocEscape() {
  if (!liveDocState) return;
  if (liveDocState.selectedFact || liveDocState.selectedSection || liveDocState.selectedBindIds || liveDocState.focusedCardId) {
    liveDocState.selectedFact = null;
    liveDocState.selectedSection = null;
    liveDocState.selectedBindIds = null;
    liveDocState.selectedLabel = null;
    liveDocState.focusedCardId = null;
    if (liveDocMapper) liveDocMapper.clearSelection();
    renderLiveDocsOverlay();
  } else {
    liveDocState = null;
    renderLiveDocsOverlay();
  }
}

function renderLiveDocsOverlay() {
  const root = document.getElementById('live-doc-root');
  if (!root) return;
  if (!liveDocState || !CLEAN) {
    liveDocFramePage = null;
    liveDocMapper = null;
    document.body.classList.remove('live-docs-open');
    root.innerHTML = '';
    return;
  }
  const pages = curBundle().clean.docsPages || [];
  const curPage = pages.find(function(p) { return p.page === liveDocState.page; }) || pages[0];
  if (!curPage) {
    liveDocState = null;
    liveDocFramePage = null;
    liveDocMapper = null;
    document.body.classList.remove('live-docs-open');
    root.innerHTML = '';
    return;
  }
  document.body.classList.add('live-docs-open');
  if (!liveDocEscBound) {
    liveDocEscBound = true;
    document.addEventListener('keydown', function(ev) {
      if (ev.key === 'Escape' && liveDocState) handleLiveDocEscape();
    });
  }
  if (SHARDED && !curPage.loaded) {
    // The page's pieces, bindings, and bound facts arrive in pages/<id>.json.
    liveDocFramePage = null;
    liveDocMapper = null;
    const wantedPage = curPage.page;
    root.innerHTML = '<div class="live-overlay" role="dialog" aria-modal="true" data-loading="page">' +
      '<div class="live-topbar"><div class="toolbar-left">' +
        '<button type="button" class="lemon-btn sm" id="live-doc-close">&larr; Back to Live docs</button>' +
        '<span class="mono">' + esc(curPage.page) + '</span>' +
      '</div><div class="toolbar-right"><span class="tag">Loading page...</span></div></div>' +
      '<div class="card" style="margin:16px">' + skelLines([92, 80, 86, 64, 90, 72, 84]) + '</div>' +
    '</div>';
    const closeLoading = document.getElementById('live-doc-close');
    if (closeLoading) closeLoading.addEventListener('click', function() { liveDocState = null; renderLiveDocsOverlay(); });
    ensurePage(activeSlug(), curPage).then(function() {
      if (liveDocState && (liveDocState.page === wantedPage || !liveDocState.page)) renderLiveDocsOverlay();
    }).catch(function(err) {
      if (liveDocState && liveDocState.page === wantedPage) root.innerHTML = '<div class="live-overlay" role="dialog">' + shardErrorCard(err) + '</div>';
    });
    return;
  }

  const allBindings = curPage.bindings || [];
  const byState = {
    fresh: curPage.fresh || 0,
    contradicted: curPage.contradicted || 0,
    unbound: curPage.unbound || 0,
    structural: curPage.structural || 0
  };
  const totalCheckable = (curPage.fresh || 0) + (curPage.contradicted || 0) + (curPage.unbound || 0);

  // Build shell + persistent in-DOM reader only when opening or changing page (preserve scroll on filter/select!)
  if (liveDocFramePage !== curPage.page || !document.getElementById('live-doc-reader')) {
    liveDocFramePage = curPage.page;
    liveDocState.selectedFact = null;
    liveDocState.selectedSection = null;
    liveDocState.selectedBindIds = null;
    liveDocState.selectedLabel = null;
    liveDocState.focusedCardId = null;
    liveDocState.hoveredBindIds = null;
    liveDocState.hoveredSection = null;
    liveDocState.anchoredCount = 0;
    root.innerHTML = '<div class="live-overlay" role="dialog" aria-modal="true">' +
      '<div class="live-topbar">' +
        '<div class="toolbar-left">' +
          '<button type="button" class="lemon-btn sm" id="live-doc-close">&larr; Back to Live docs</button>' +
          '<select class="lemon-select mono" id="live-doc-select">' +
            pages.map(function(p) {
              return '<option value="' + esc(p.page) + '" ' + (p.page === curPage.page ? 'selected' : '') + '>' + esc(p.page) + ' (' + p.contradicted + ' contra, ' + p.fresh + ' fresh)</option>';
            }).join('') +
          '</select>' +
          '<a class="lemon-btn sm" href="https://posthog.com' + esc(curPage.page) + '" target="_blank" rel="noreferrer">posthog.com &nearr;</a>' +
        '</div>' +
        '<div class="toolbar-right">' +
          '<span class="tag mono" id="live-anchor-stat">' + allBindings.length + '/' + allBindings.length + ' anchored</span>' +
          '<span class="tag success">' + curPage.fresh + ' fresh</span>' +
          (curPage.contradicted ? '<span class="tag danger">' + curPage.contradicted + ' contra</span>' : '') +
          (curPage.unbound ? '<span class="tag warning">' + curPage.unbound + ' unbound</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="live-split">' +
        '<div class="live-frame-wrap">' +
          '<div class="live-doc-reader" id="live-doc-reader" tabindex="0">' + renderLiveDocArticle(curPage, allBindings) + '</div>' +
          '<div class="live-hover-pill" id="live-hover-pill" aria-hidden="true"></div>' +
        '</div>' +
        '<aside class="live-panel">' +
          '<div class="live-panel-head" id="live-panel-head"></div>' +
          '<div class="live-panel-list" id="live-panel-list"></div>' +
        '</aside>' +
      '</div>' +
    '</div>';

    const closeBtn = document.getElementById('live-doc-close');
    if (closeBtn) closeBtn.addEventListener('click', function() { liveDocState = null; renderLiveDocsOverlay(); });
    const sel = document.getElementById('live-doc-select');
    if (sel) sel.addEventListener('change', function(e) {
      liveDocState.page = e.target.value;
      liveDocState.filter = 'all';
      renderLiveDocsOverlay();
    });

    liveDocMapper = attachLiveDocReader(curPage, allBindings);
  }

  renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
}

function resolveBindingFacts(b) {
  const idx = curIndex();
  const out = [];
  const seen = {};
  const pageFacts = PAGE_FACTS[activeSlug()] || {};
  (b.facts || []).forEach(function(fid) {
    const f = idx.factById[fid] || idx.factByCode[fid] || pageFacts[fid] || GLOBAL_FACT_BY_ID[fid] || GLOBAL_FACT_BY_CODE[fid];
    const key = f ? (f.code || f.id) : fid;
    if (!key || seen[key]) return;
    seen[key] = true;
    out.push(f || { id: fid, code: fid, type: 'fact', claim: fid });
  });
  return out;
}

function renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable) {
  const head = document.getElementById('live-panel-head');
  const list = document.getElementById('live-panel-list');
  if (!head || !list) return;

  const anchorBadge = document.getElementById('live-anchor-stat');
  if (anchorBadge && liveDocState) {
    anchorBadge.textContent = (liveDocState.anchoredCount || 0) + '/' + allBindings.length + ' anchored';
  }

  const filter = liveDocState.filter || 'all';
  const selFact = liveDocState.selectedFact || null;
  const selSecCode = liveDocState.selectedSection || null;
  const selBindIds = liveDocState.selectedBindIds || null;
  const selLabel = liveDocState.selectedLabel || null;
  const focusedCardId = liveDocState.focusedCardId || null;
  const hovBindIds = liveDocState.hoveredBindIds || null;
  const hovSec = liveDocState.hoveredSection || null;

  // Compute overlap counts: how many bindings on this page share each fact or capability section
  const factDocCount = {};
  const secDocCount = {};
  allBindings.forEach(function(b) {
    resolveBindingFacts(b).forEach(function(f) {
      const k = f.code || f.id;
      factDocCount[k] = (factDocCount[k] || 0) + 1;
    });
    (b.sections || []).forEach(function(s) {
      secDocCount[s] = (secDocCount[s] || 0) + 1;
    });
  });

  const visible = allBindings.filter(function(b) {
    if (selFact) {
      const fList = resolveBindingFacts(b);
      if (!fList.some(function(f) { return (f.code || f.id) === selFact; })) return false;
    }
    if (selSecCode) {
      if ((b.sections || []).indexOf(selSecCode) < 0) return false;
    }
    if (selBindIds && selBindIds.length) {
      if (selBindIds.indexOf(b.id) < 0) return false;
    }
    if (filter === 'all') return true;
    return b.state === filter;
  });

  const activeBanner = selFact
    ? '<div class="live-active-banner" data-live-banner="fact">' +
        '<span>Fact <strong class="mono">' + esc(selFact) + '</strong> supports <strong>' + visible.length + '</strong> doc block(s)</span>' +
        '<button type="button" class="lemon-btn sm" id="live-clear-sel">Clear</button>' +
      '</div>'
    : selSecCode
      ? '<div class="live-active-banner" data-live-banner="section-code">' +
          '<span>Capability <strong class="mono">' + esc(selSecCode) + '</strong> appears in <strong>' + visible.length + '</strong> doc block(s)</span>' +
          '<button type="button" class="lemon-btn sm" id="live-clear-sel">Clear</button>' +
        '</div>'
      : (selBindIds && selBindIds.length)
        ? '<div class="live-active-banner" data-live-banner="block">' +
            '<span>' + esc(selLabel || 'Selected doc block') + ': <strong>' + visible.length + '</strong> binding(s)</span>' +
            '<button type="button" class="lemon-btn sm" id="live-clear-sel">Clear</button>' +
          '</div>'
        : focusedCardId
          ? '<div class="live-active-banner" data-live-banner="card">' +
              '<span>Focused <strong class="mono">' + esc(focusedCardId) + '</strong> on live page</span>' +
              '<button type="button" class="lemon-btn sm" id="live-clear-sel">Clear</button>' +
            '</div>'
          : hovSec
            ? '<div class="live-active-banner hover" data-live-banner="hover">' +
                '<span>Hovering: <strong>' + esc(hovSec) + '</strong> (' + (hovBindIds ? hovBindIds.length : 0) + ' attached)</span>' +
              '</div>'
            : '';

  const structuralCount = allBindings.filter(function(b) { return b.state === 'structural'; }).length;
  const unverifiedCount = allBindings.filter(function(b) { return b.state === 'unverified'; }).length;
  const staleCount = allBindings.filter(function(b) { return b.state === 'stale'; }).length;
  head.innerHTML = stateBar(byState, totalCheckable || 1, false) +
    '<div class="uc-chip-row">' +
      '<button type="button" class="pill-btn ' + (filter === 'all' ? 'active' : '') + '" data-live-filter="all">All (' + allBindings.length + ')</button>' +
      '<button type="button" class="pill-btn ' + (filter === 'contradicted' ? 'active' : '') + '" data-live-filter="contradicted">Contra (' + curPage.contradicted + ')</button>' +
      (staleCount ? '<button type="button" class="pill-btn ' + (filter === 'stale' ? 'active' : '') + '" data-live-filter="stale">Stale (' + staleCount + ')</button>' : '') +
      '<button type="button" class="pill-btn ' + (filter === 'fresh' ? 'active' : '') + '" data-live-filter="fresh">Fresh (' + curPage.fresh + ')</button>' +
      '<button type="button" class="pill-btn ' + (filter === 'unbound' ? 'active' : '') + '" data-live-filter="unbound">Unbound (' + curPage.unbound + ')</button>' +
      (unverifiedCount ? '<button type="button" class="pill-btn ' + (filter === 'unverified' ? 'active' : '') + '" data-live-filter="unverified">Unverified (' + unverifiedCount + ')</button>' : '') +
      (structuralCount ? '<button type="button" class="pill-btn ' + (filter === 'structural' ? 'active' : '') + '" data-live-filter="structural">Structural (' + structuralCount + ')</button>' : '') +
    '</div>' + activeBanner;

  const isAnchored = function(bid) { return liveDocMapper && liveDocMapper.hasBinding(bid); };

  list.innerHTML = visible.length
    ? visible.map(function(b) {
        const stCls = b.state === 'contradicted' ? 'danger' : b.state === 'fresh' ? 'success' : (b.state === 'unbound' || b.state === 'stale') ? 'warning' : '';
        const codes = (b.claimCodes && b.claimCodes.length ? b.claimCodes : [b.id]).slice(0, 3);
        const facts = resolveBindingFacts(b);
        const isHov = hovBindIds && hovBindIds.indexOf(b.id) >= 0;
        const isSel = (selBindIds && selBindIds.indexOf(b.id) >= 0) || focusedCardId === b.id;
        const anchored = isAnchored(b.id);
        return '<div class="live-bind-card ' + esc(b.state) + (isHov ? ' hover-match' : '') + (isSel ? ' active-view' : '') + (!anchored ? ' not-anchored' : '') + '" data-bind-id="' + esc(b.id) + '" tabindex="0" role="button">' +
          '<div class="drawer-meta-grid">' +
            '<span class="tag ' + stCls + '">' + esc(b.state) + '</span>' +
            codes.map(function(c) { return '<span class="tag mono">' + esc(c) + '</span>'; }).join('') +
            (b.sections || []).slice(0, 3).map(function(s) {
              const ovS = secDocCount[s] || 1;
              return '<button type="button" class="tag mono info live-sec-chip' + (selSecCode === s ? ' active' : '') + '" data-select-sec="' + esc(s) + '" title="Show all blocks for ' + esc(s) + '">' + esc(s) + (ovS > 1 ? ' &times;' + ovS : '') + '</button>';
            }).join('') +
            (facts.length > 1 ? '<span class="tag">' + facts.length + ' facts overlap</span>' : '') +
            (!anchored ? '<span class="tag" title="Not matched to a visible DOM node">off-page</span>' : '') +
          '</div>' +
          '<div class="live-bind-text">' + esc(b.text) + '</div>' +
          (b.why ? '<div class="live-bind-why">' + esc(b.why) + '</div>' : '') +
          (b.quote ? '<pre class="live-bind-quote">' + esc(String(b.quote).slice(0, 180)) + '</pre>' : '') +
          (facts.length
            ? '<div class="live-fact-list">' +
                facts.slice(0, 6).map(function(f) {
                  const fc = f.code || f.id;
                  const ov = factDocCount[fc] || 1;
                  const activeF = selFact === fc ? ' active' : '';
                  return '<button type="button" class="live-fact-chip' + activeF + '" data-select-fact="' + esc(fc) + '" title="' + esc(f.claim || '') + '">' +
                    '<span class="mono">' + esc(fc) + '</span>' +
                    (ov > 1 ? ' <span class="ov-cnt">&times;' + ov + '</span>' : '') +
                    (f.claim ? '<span class="live-fact-claim"> ' + esc(String(f.claim).slice(0, 88)) + '</span>' : '') +
                  '</button>';
                }).join('') +
                (facts.length > 6 ? '<span class="tag">+' + (facts.length - 6) + ' more</span>' : '') +
              '</div>'
            : '') +
        '</div>';
      }).join('')
    : '<div class="empty-msg">No bindings match this filter.</div>';

  head.querySelectorAll('[data-live-filter]').forEach(function(b) {
    b.addEventListener('click', function() {
      liveDocState.filter = b.getAttribute('data-live-filter');
      renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
    });
  });
  const clearBtn = document.getElementById('live-clear-sel');
  if (clearBtn) {
    clearBtn.addEventListener('click', function() {
      liveDocState.selectedFact = null;
      liveDocState.selectedSection = null;
      liveDocState.selectedBindIds = null;
      liveDocState.selectedLabel = null;
      liveDocState.focusedCardId = null;
      if (liveDocMapper) liveDocMapper.clearSelection();
      renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
    });
  }

  // Right -> Left: click a fact chip to filter & highlight EVERY doc block that fact supports
  list.querySelectorAll('[data-select-fact]').forEach(function(chip) {
    chip.addEventListener('click', function(e) {
      e.stopPropagation();
      const fc = chip.getAttribute('data-select-fact');
      liveDocState.selectedFact = (liveDocState.selectedFact === fc) ? null : fc;
      liveDocState.selectedSection = null;
      liveDocState.selectedBindIds = null;
      liveDocState.selectedLabel = null;
      liveDocState.focusedCardId = null;
      const matchingIds = liveDocState.selectedFact
        ? allBindings.filter(function(b) {
            return resolveBindingFacts(b).some(function(f) { return (f.code || f.id) === liveDocState.selectedFact; });
          }).map(function(b) { return b.id; })
        : [];
      if (liveDocMapper) liveDocMapper.highlightBindIds(matchingIds, true, null);
      renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
    });
  });

  // Right -> Left: click a capability section tag (SV-x.y) to highlight EVERY doc block for that capability
  list.querySelectorAll('[data-select-sec]').forEach(function(chip) {
    chip.addEventListener('click', function(e) {
      e.stopPropagation();
      const sc = chip.getAttribute('data-select-sec');
      liveDocState.selectedSection = (liveDocState.selectedSection === sc) ? null : sc;
      liveDocState.selectedFact = null;
      liveDocState.selectedBindIds = null;
      liveDocState.selectedLabel = null;
      liveDocState.focusedCardId = null;
      const matchingIds = liveDocState.selectedSection
        ? allBindings.filter(function(b) { return (b.sections || []).indexOf(liveDocState.selectedSection) >= 0; }).map(function(b) { return b.id; })
        : [];
      if (liveDocMapper) liveDocMapper.highlightBindIds(matchingIds, true, null);
      renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
    });
  });

  // Right -> Left: click or hover a binding card (keeps list intact! highlights & scrolls left)
  list.querySelectorAll('.live-bind-card').forEach(function(card) {
    const bid = card.getAttribute('data-bind-id');
    card.addEventListener('mouseenter', function() {
      if (liveDocMapper) liveDocMapper.hoverBindIds([bid]);
    });
    card.addEventListener('mouseleave', function() {
      if (liveDocMapper) liveDocMapper.clearHoverTarget();
    });
    card.addEventListener('click', function() {
      liveDocState.selectedFact = null;
      liveDocState.selectedSection = null;
      liveDocState.selectedBindIds = null;
      liveDocState.selectedLabel = null;
      liveDocState.focusedCardId = (liveDocState.focusedCardId === bid) ? null : bid;
      if (liveDocMapper) {
        if (liveDocState.focusedCardId) liveDocMapper.highlightBindIds([bid], true, null);
        else liveDocMapper.clearSelection();
      }
      renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
    });
    card.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        card.click();
      }
    });
  });
}

function attachLiveDocReader(curPage, allBindings) {
  const reader = document.getElementById('live-doc-reader');
  const pill = document.getElementById('live-hover-pill');
  const byBindId = {};
  const elToBinds = new WeakMap();
  const headingToElements = new WeakMap();
  const headingToBinds = new WeakMap();
  const elToHeading = new WeakMap();
  const mappedEntries = [];

  const byState = {
    fresh: curPage.fresh || 0,
    contradicted: curPage.contradicted || 0,
    unbound: curPage.unbound || 0,
    structural: curPage.structural || 0
  };
  const totalCheckable = (curPage.fresh || 0) + (curPage.contradicted || 0) + (curPage.unbound || 0);

  const bindLookup = {};
  (allBindings || []).forEach(function(b) { bindLookup[b.id] = b; });

  const clearHoverTarget = function() {
    if (!reader || !reader.querySelectorAll) return;
    reader.querySelectorAll('.cm-hover-target').forEach(function(n) {
      n.classList.remove('cm-hover-target');
    });
  };

  const hoverBindIds = function(bindIds) {
    if (!reader) return;
    clearHoverTarget();
    (bindIds || []).forEach(function(bid) {
      const entry = byBindId[bid];
      if (entry && entry.el) entry.el.classList.add('cm-hover-target');
    });
  };

  const clearSelection = function() {
    if (!reader || !reader.querySelectorAll) return;
    reader.querySelectorAll('.cm-sel-active,.cm-sec-sel-member,.cm-sec-sel-head,.cm-hover-target').forEach(function(n) {
      n.classList.remove('cm-sel-active', 'cm-sec-sel-member', 'cm-sec-sel-head', 'cm-hover-target');
    });
  };

  const highlightBindIds = function(bindIds, scrollToFirst, sectionEls) {
    if (!reader) return;
    clearSelection();
    if (sectionEls && sectionEls.length) {
      sectionEls.forEach(function(el, i) {
        el.classList.add(i === 0 ? 'cm-sec-sel-head' : 'cm-sec-sel-member');
      });
    }
    const firstList = [];
    (bindIds || []).forEach(function(bid) {
      const entry = byBindId[bid];
      if (entry && entry.el) {
        entry.el.classList.add('cm-sel-active');
        firstList.push(entry.el);
      }
    });
    if (scrollToFirst && firstList.length) {
      scrollContainerToEl(reader, firstList[0]);
    }
  };

  const locate = function() {
    if (!reader || !reader.querySelectorAll) return;
    const nodes = Array.prototype.slice.call(reader.querySelectorAll('[data-cm-sec-head], [data-bind-id]'));
    const headingStack = [];

    nodes.forEach(function(el) {
      const isHead = el.hasAttribute('data-cm-sec-head') && !el.hasAttribute('data-bind-id');
      if (isHead) {
        const hm = (el.tagName || '').match(/^H([1-4])$/);
        const level = hm ? Number(hm[1]) : 2;
        while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        const title = el.getAttribute('data-cm-sec-head') || (el.textContent || '').replace(/\\s+/g, ' ').trim();
        const entry = { level: level, el: el, title: title };
        headingStack.push(entry);
        headingToElements.set(el, [el]);
        headingToBinds.set(el, []);
        for (let i = 0; i < headingStack.length - 1; i++) {
          headingToElements.get(headingStack[i].el).push(el);
        }
      } else {
        for (let i = 0; i < headingStack.length; i++) {
          headingToElements.get(headingStack[i].el).push(el);
        }
      }
      if (headingStack.length) elToHeading.set(el, headingStack[headingStack.length - 1]);

      const bid = el.getAttribute('data-bind-id');
      if (bid && bindLookup[bid]) {
        const b = bindLookup[bid];
        const nearest = headingStack.length ? headingStack[headingStack.length - 1].title : curPage.page;
        byBindId[bid] = { el: el, binding: b, section: nearest };
        mappedEntries.push({ el: el, binding: b, section: nearest });
        const arr = elToBinds.get(el) || [];
        arr.push(b);
        elToBinds.set(el, arr);
        headingStack.forEach(function(h) {
          const hb = headingToBinds.get(h.el);
          if (hb) hb.push(b);
        });
      }
    });

    if (liveDocState) {
      liveDocState.anchoredCount = Object.keys(byBindId).length;
    }
  };

  locate();

  if (reader && reader.addEventListener) {
    let lastHoverKey = null;
    const clearHover = function() {
      if (reader.querySelectorAll) {
        reader.querySelectorAll('.cm-sec-hover-head,.cm-sec-hover-member,.cm-sec-hover-fresh,.cm-sec-hover-contradicted,.cm-sec-hover-stale,.cm-sec-hover-unbound,.cm-sec-hover-unverified,.cm-sec-hover-structural').forEach(function(n) {
          n.classList.remove('cm-sec-hover-head', 'cm-sec-hover-member', 'cm-sec-hover-fresh', 'cm-sec-hover-contradicted', 'cm-sec-hover-stale', 'cm-sec-hover-unbound', 'cm-sec-hover-unverified', 'cm-sec-hover-structural');
        });
      }
      if (pill && pill.style) pill.style.display = 'none';
    };

    const showPill = function(target, label, binds) {
      if (!pill || !pill.style || !target.getBoundingClientRect) return;
      const factSet = {};
      let contraCnt = 0;
      let claimCnt = 0;
      binds.forEach(function(b) {
        if (b.state === 'contradicted') contraCnt++;
        claimCnt += (b.claimCodes || []).length;
        resolveBindingFacts(b).forEach(function(f) { factSet[f.code || f.id] = true; });
      });
      const fCnt = Object.keys(factSet).length;
      const metric = fCnt > 0 ? (fCnt + ' facts') : (claimCnt > 0 ? (claimCnt + ' claims') : 'structural');
      pill.textContent = String(label || '').slice(0, 34) + ' · ' + binds.length + ' bound · ' + metric + (contraCnt ? ' · ' + contraCnt + ' contra' : '');
      const rect = target.getBoundingClientRect();
      const wrapRect = reader.getBoundingClientRect ? reader.getBoundingClientRect() : { left: 0, right: 800, top: 48 };
      const top = rect.top > wrapRect.top + 32 ? (rect.top - 28) : Math.min((window.innerHeight || 900) - 32, rect.bottom + 6);
      const left = Math.max(wrapRect.left + 12, Math.min(rect.left, (wrapRect.right || 700) - 290));
      pill.style.top = Math.round(top) + 'px';
      pill.style.left = Math.round(left) + 'px';
      pill.style.display = 'block';
    };

    const resetHoverState = function() {
      if (lastHoverKey === null) return;
      lastHoverKey = null;
      clearHover();
      if (liveDocState && !liveDocState.selectedFact && !liveDocState.selectedSection && !liveDocState.selectedBindIds && !liveDocState.focusedCardId) {
        liveDocState.hoveredBindIds = null;
        liveDocState.hoveredSection = null;
        renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
      }
    };

    const scrollPanelToFirstMatch = function(cls) {
      const list = document.getElementById('live-panel-list');
      const firstCard = list && list.querySelector ? list.querySelector('.live-bind-card.' + cls) : null;
      if (list && firstCard) scrollContainerToEl(list, firstCard);
    };

    reader.addEventListener('mouseleave', resetHoverState);

    // Left -> Right HOVER
    reader.addEventListener('mouseover', function(ev) {
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-bind-id], [data-cm-sec-head]') : null;
      if (!target || !reader.contains(target)) {
        resetHoverState();
        return;
      }
      const isHead = target.hasAttribute('data-cm-sec-head') && !target.hasAttribute('data-bind-id');
      if (isHead) {
        const secEls = headingToElements.get(target) || [target];
        const binds = headingToBinds.get(target) || [];
        const title = target.getAttribute('data-cm-sec-head') || (target.textContent || '').trim();
        const hoverKey = 'head:' + title;
        if (hoverKey === lastHoverKey) return;
        lastHoverKey = hoverKey;
        clearHover();

        target.classList.add('cm-sec-hover-head');
        secEls.forEach(function(el, i) {
          if (i === 0) return;
          const st = el.getAttribute('data-cm-bind-state');
          if (st) el.classList.add('cm-sec-hover-' + st);
          else el.classList.add('cm-sec-hover-member');
        });
        showPill(target, title, binds);

        if (liveDocState && !liveDocState.selectedFact && !liveDocState.selectedSection && !liveDocState.selectedBindIds && !liveDocState.focusedCardId) {
          liveDocState.hoveredBindIds = binds.map(function(b) { return b.id; });
          liveDocState.hoveredSection = title;
          renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
          scrollPanelToFirstMatch('hover-match');
        }
      } else {
        const binds = elToBinds.get(target) || [];
        if (!binds.length) return;
        const hoverKey = 'el:' + target.getAttribute('data-bind-id');
        if (hoverKey === lastHoverKey) return;
        lastHoverKey = hoverKey;
        clearHover();

        const st = target.getAttribute('data-cm-bind-state') || 'structural';
        target.classList.add('cm-sec-hover-' + st);
        const hInfo = elToHeading.get(target);
        const label = hInfo ? hInfo.title : curPage.page;
        showPill(target, label, binds);

        if (liveDocState && !liveDocState.selectedFact && !liveDocState.selectedSection && !liveDocState.selectedBindIds && !liveDocState.focusedCardId) {
          liveDocState.hoveredBindIds = binds.map(function(b) { return b.id; });
          liveDocState.hoveredSection = label;
          renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
          scrollPanelToFirstMatch('hover-match');
        }
      }
    });

    // Left -> Right CLICK: click a piece to highlight & scroll its card in the right panel, or click a section header to filter/highlight the section
    reader.addEventListener('click', function(ev) {
      if (ev.target && ev.target.closest && ev.target.closest('a')) return;
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-bind-id], [data-cm-sec-head]') : null;
      if (!target || !reader.contains(target) || !liveDocState) return;
      const isHead = target.hasAttribute('data-cm-sec-head') && !target.hasAttribute('data-bind-id');

      if (isHead) {
        const secEls = headingToElements.get(target) || [target];
        const binds = headingToBinds.get(target) || [];
        const title = target.getAttribute('data-cm-sec-head') || (target.textContent || '').trim();
        const ids = binds.map(function(b) { return b.id; });
        liveDocState.selectedFact = null;
        liveDocState.selectedSection = null;
        liveDocState.focusedCardId = null;
        liveDocState.selectedBindIds = ids.length ? ids : ['__none__'];
        liveDocState.selectedLabel = 'Section "' + title.slice(0, 32) + '"';
        highlightBindIds(ids, false, secEls);
        renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
      } else {
        const bid = target.getAttribute('data-bind-id');
        const b = bindLookup[bid];
        if (!b) return;
        const nextFocused = liveDocState.focusedCardId === bid ? null : bid;
        liveDocState.selectedFact = null;
        liveDocState.selectedSection = null;
        liveDocState.selectedBindIds = null;
        liveDocState.selectedLabel = null;
        liveDocState.focusedCardId = nextFocused;
        if (nextFocused && liveDocState.filter && liveDocState.filter !== 'all' && b.state !== liveDocState.filter) {
          liveDocState.filter = 'all';
        }
        if (nextFocused) highlightBindIds([bid], false, null);
        else clearSelection();
        renderLiveDocsPanel(curPage, allBindings, byState, totalCheckable);
        if (nextFocused) {
          const card = findPanelCard(bid);
          const list = document.getElementById('live-panel-list');
          if (list && card) scrollContainerToEl(list, card);
        }
      }
    });

    // Scroll sync (Left -> Right) when unlocked
    let scrollTimer = null;
    reader.addEventListener('scroll', function() {
      if (pill && pill.style) pill.style.display = 'none';
      if (scrollTimer) return;
      scrollTimer = setTimeout(function() {
        scrollTimer = null;
        if (!liveDocState || liveDocState.selectedFact || liveDocState.selectedSection || liveDocState.selectedBindIds || liveDocState.focusedCardId || !mappedEntries.length) return;
        const rBase = reader.getBoundingClientRect ? reader.getBoundingClientRect().top : 48;
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < mappedEntries.length; i++) {
          const r = mappedEntries[i].el.getBoundingClientRect();
          if (r.bottom < rBase + 16) continue;
          const dist = Math.abs(r.top - (rBase + 110));
          if (dist < bestDist) { bestDist = dist; best = mappedEntries[i]; }
        }
        if (!best) return;
        const list = document.getElementById('live-panel-list');
        if (list && list.querySelectorAll) {
          list.querySelectorAll('.live-bind-card').forEach(function(c) { c.classList.remove('active-view'); });
        }
        const card = findPanelCard(best.binding.id);
        if (list && card) {
          card.classList.add('active-view');
          scrollContainerToEl(list, card);
        }
      }, 100);
    });
  }

  return {
    highlightBindIds: highlightBindIds,
    hoverBindIds: hoverBindIds,
    clearHoverTarget: clearHoverTarget,
    clearSelection: clearSelection,
    locate: locate,
    hasBinding: function(bid) { return Boolean(byBindId[bid]); }
  };
}

function bindEvents() {
  document.querySelectorAll('[data-nav]').forEach(function(el) {
    el.addEventListener('click', function(e) {
      e.stopPropagation();
      navigate(el.getAttribute('data-nav'));
    });
  });

  document.querySelectorAll('[data-href]').forEach(function(row) {
    row.addEventListener('click', function(e) {
      if (e.target && e.target.closest && e.target.closest('a,button')) return;
      window.location.href = row.getAttribute('data-href');
    });
    row.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        window.location.href = row.getAttribute('data-href');
      }
    });
  });

  document.querySelectorAll('[data-open-tool]').forEach(function(openProd) {
    const toolSlug = openProd.getAttribute('data-open-tool');
    if (!toolSlug) return;
    openProd.addEventListener('click', function(e) {
      if (e.target && e.target.closest && e.target.closest('.tip-wrap')) return;
      navigate('#tool/' + encodeURIComponent(toolSlug) + '?tab=surfaces');
    });
    openProd.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        navigate('#tool/' + encodeURIComponent(toolSlug) + '?tab=surfaces');
      }
    });
  });

  const lbSearch = document.getElementById('lb-search');
  if (lbSearch) lbSearch.addEventListener('input', function(e) {
    state.leaderboardFilter = e.target.value;
    render();
    const inp = document.getElementById('lb-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  const lbShowGrey = document.getElementById('lb-show-grey');
  if (lbShowGrey) lbShowGrey.addEventListener('change', function(e) { state.leaderboardShowUnindexed = e.target.checked; render(); });
  const lbSort = document.getElementById('lb-sort');
  if (lbSort) lbSort.addEventListener('change', function(e) { state.leaderboardSort = e.target.value; render(); });

  document.querySelectorAll('[data-ptab]').forEach(function(b) {
    b.addEventListener('click', function() { navigate('#tool/' + encodeURIComponent(activeSlug()) + '?tab=' + b.getAttribute('data-ptab')); });
  });
  document.querySelectorAll('[data-stab]').forEach(function(b) {
    b.addEventListener('click', function() { navigate('#skills/' + b.getAttribute('data-stab')); });
  });

  const skillsSearch = document.getElementById('skills-search');
  if (skillsSearch) skillsSearch.addEventListener('input', function(e) {
    state.skillsQuery = e.target.value;
    render();
    const inp = document.getElementById('skills-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });

  const uncovSurf = document.getElementById('uncov-surface');
  if (uncovSurf) uncovSurf.addEventListener('change', function(e) { state.uncoveredSurface = e.target.value; render(); });
  const uncovQ = document.getElementById('uncov-q');
  if (uncovQ) uncovQ.addEventListener('input', function(e) {
    state.uncoveredQuery = e.target.value;
    render();
    const inp = document.getElementById('uncov-q');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });

  const uncovFileSurf = document.getElementById('uncov-file-surface');
  if (uncovFileSurf) uncovFileSurf.addEventListener('change', function(e) { state.uncoveredFileSurface = e.target.value; render(); });
  const uncovFileQ = document.getElementById('uncov-file-q');
  if (uncovFileQ) uncovFileQ.addEventListener('input', function(e) {
    state.uncoveredFileQuery = e.target.value;
    render();
    const inp = document.getElementById('uncov-file-q');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });

  const docsSearch = document.getElementById('docs-search');
  if (docsSearch) docsSearch.addEventListener('input', function(e) {
    state.docsQuery = e.target.value;
    render();
    const inp = document.getElementById('docs-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  document.querySelectorAll('[data-dk]').forEach(function(b) {
    b.addEventListener('click', function() { state.docsFilterKind = b.getAttribute('data-dk'); render(); });
  });
  const docsClear = document.getElementById('docs-clear');
  if (docsClear) docsClear.addEventListener('click', function() { state.docsQuery = ''; state.docsFilterKind = 'all'; navigate('#tool/' + encodeURIComponent(activeSlug()) + '?tab=docs'); });

  const graphSearch = document.getElementById('graph-search');
  if (graphSearch) graphSearch.addEventListener('input', function(e) {
    state.graphQuery = e.target.value;
    render();
    const inp = document.getElementById('graph-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  document.querySelectorAll('[data-gk]').forEach(function(b) {
    b.addEventListener('click', function() { state.graphKind = b.getAttribute('data-gk'); render(); });
  });
  document.querySelectorAll('[data-gs]').forEach(function(b) {
    b.addEventListener('click', function() {
      const s = b.getAttribute('data-gs');
      state.graphSurface = state.graphSurface === s ? null : s;
      render();
    });
  });
  document.querySelectorAll('[data-gt]').forEach(function(b) {
    b.addEventListener('click', function() {
      const t = b.getAttribute('data-gt');
      state.graphTag = state.graphTag === t ? null : t;
      render();
    });
  });
  const graphClear = document.getElementById('graph-clear');
  if (graphClear) graphClear.addEventListener('click', function() {
    state.graphSurface = null; state.graphTag = null; state.graphKind = 'all'; state.graphQuery = '';
    navigate('#tool/' + encodeURIComponent(activeSlug()) + '?tab=graph');
  });

  const ucSearch = document.getElementById('uc-search');
  if (ucSearch) ucSearch.addEventListener('input', function(e) {
    state.ucQuery = e.target.value;
    render();
    const inp = document.getElementById('uc-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  document.querySelectorAll('[data-uc-src]').forEach(function(b) {
    b.addEventListener('click', function() { state.ucSource = b.getAttribute('data-uc-src'); render(); });
  });
  document.querySelectorAll('[data-uc-more]').forEach(function(b) {
    b.addEventListener('click', function() {
      const k = b.getAttribute('data-uc-more');
      state.ucExpanded[k] = !state.ucExpanded[k];
      render();
    });
  });
  document.querySelectorAll('[data-inspect-proc]').forEach(function(b) {
    b.addEventListener('click', function() {
      drawerState = { kind: 'proc', code: b.getAttribute('data-inspect-proc') };
      renderDrawer();
    });
  });
  document.querySelectorAll('[data-inspect-fact]').forEach(function(b) {
    b.addEventListener('click', function() {
      drawerState = { kind: 'fact', key: b.getAttribute('data-inspect-fact'), backProc: null };
      renderDrawer();
    });
  });
  document.querySelectorAll('[data-uc-skill]').forEach(function(b) {
    b.addEventListener('click', function() {
      const ucKey = b.getAttribute('data-uc-skill');
      const uc = curIndex().useCases.find(function(u) { return u.key === ucKey; });
      const surf = uc ? defaultSkillSurface(useCaseCardDetails(uc)) : 'all';
      drawerState = { kind: 'skill', ucKey: ucKey, surface: surf };
      renderDrawer();
    });
  });
  document.querySelectorAll('[data-open-live-doc]').forEach(function(b) {
    b.addEventListener('click', function() {
      liveDocState = { page: b.getAttribute('data-open-live-doc'), filter: 'all' };
      renderLiveDocsOverlay();
    });
  });
  const positionTip = function(wrap) {
    if (!wrap) return;
    const btn = wrap.querySelector('.tip-btn');
    const pop = wrap.querySelector('.tip-pop');
    if (!btn || !pop || !btn.getBoundingClientRect) return;
    const r = btn.getBoundingClientRect();
    if (!r.width && !r.height) return;
    pop.style.position = 'fixed';
    pop.style.right = 'auto';
    pop.style.transform = 'none';
    const pw = Math.min(360, pop.offsetWidth || 320);
    const ph = pop.offsetHeight || 64;
    let left = wrap.classList.contains('tip-right') ? (r.right - pw) : wrap.classList.contains('tip-left') ? (r.left - 4) : (r.left + r.width / 2 - pw / 2);
    left = Math.max(8, Math.min(left, (window.innerWidth || 1280) - pw - 8));
    let top = r.bottom + 8;
    if (top + ph > (window.innerHeight || 900) - 8 && r.top - ph - 8 > 8) top = r.top - ph - 8;
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  };
  document.querySelectorAll('.tip-wrap').forEach(function(wrap) {
    wrap.addEventListener('mouseenter', function() { positionTip(wrap); });
    wrap.addEventListener('focusin', function() { positionTip(wrap); });
  });
  document.querySelectorAll('.tip-btn').forEach(function(b) {
    b.addEventListener('click', function(e) {
      e.stopPropagation();
      const wrap = b.closest('.tip-wrap');
      const wasOpen = wrap && wrap.classList.contains('open');
      document.querySelectorAll('.tip-wrap.open').forEach(function(w) { w.classList.remove('open'); });
      if (wrap && !wasOpen) {
        positionTip(wrap);
        wrap.classList.add('open');
      }
    });
  });
}

document.addEventListener('click', function() {
  document.querySelectorAll('.tip-wrap.open').forEach(function(w) { w.classList.remove('open'); });
});
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') {
    document.querySelectorAll('.tip-wrap.open').forEach(function(w) { w.classList.remove('open'); });
    if (liveDocState) { liveDocState = null; renderLiveDocsOverlay(); }
    else if (drawerState) { drawerState = null; renderDrawer(); }
  }
});

function toolNeeds() {
  const need = ['summary'];
  const factsExpanded = Object.keys(state.ucExpanded).some(function(k) { return state.ucExpanded[k] && k.indexOf('f:') === 0; });
  if (state.toolTab === 'graph' || (state.toolTab === 'use-cases' && factsExpanded)) need.push('graph');
  return need;
}

function render() {
  renderSidebar();
  renderBreadcrumbs();
  const app = document.getElementById('app');
  const seq = ++renderSeq;
  if (SHARDED && state.view === 'tool') {
    const slug = activeSlug();
    const missing = toolNeeds().filter(function(t) { return !toolHas(slug, t); });
    if (missing.length) {
      app.innerHTML = renderToolSkeleton(slug, missing);
      app.querySelectorAll('[data-nav]').forEach(function(el) {
        el.addEventListener('click', function() { navigate(el.getAttribute('data-nav')); });
      });
      ensureTool(slug, missing).then(function() {
        if (seq === renderSeq) render();
      }).catch(function(err) {
        if (seq === renderSeq) app.innerHTML = shardErrorCard(err);
      });
      return;
    }
  }
  if (state.view === 'tool') app.innerHTML = renderToolView();
  else if (state.view === 'skills') app.innerHTML = renderSkillsView();
  else app.innerHTML = renderLeaderboardView();
  bindEvents();
  if (SHARDED) bindShardEvents();
}

// Lazy findings accordions and hover prefetch for the sharded site.
function bindShardEvents() {
  document.querySelectorAll('details[data-lazy-page]').forEach(function(d) {
    const load = function() {
      const pageKey = d.getAttribute('data-lazy-page');
      const b = curBundle();
      const p = ((b && b.clean && b.clean.docsPages) || []).find(function(x) { return x.page === pageKey; });
      if (!p) return;
      ensurePage(activeSlug(), p).then(function(loaded) {
        const body = d.querySelector('.lazy-findings');
        if (body && loaded && loaded.findings) body.innerHTML = renderPageFindingsBody(loaded);
      }).catch(function(err) {
        const body = d.querySelector('.lazy-findings');
        if (body) body.innerHTML = shardErrorCard(err);
      });
    };
    d.addEventListener('toggle', function() { if (d.open) load(); });
    if (d.open) load();
  });
  const prefetchGraph = function() { ensureTool(activeSlug(), ['graph']).catch(function() {}); };
  document.querySelectorAll('[data-ptab="graph"], [data-uc-skill], [data-inspect-proc], [data-uc-more^="f:"]').forEach(function(el) {
    el.addEventListener('mouseenter', prefetchGraph, { once: true });
  });
  document.querySelectorAll('[data-open-live-doc]').forEach(function(el) {
    el.addEventListener('mouseenter', function() {
      const b = curBundle();
      const p = ((b && b.clean && b.clean.docsPages) || []).find(function(x) { return x.page === el.getAttribute('data-open-live-doc'); });
      if (p) ensurePage(activeSlug(), p).catch(function() {});
    }, { once: true });
  });
  document.querySelectorAll('[data-open-tool], [data-nav^="#tool/"]').forEach(function(el) {
    el.addEventListener('mouseenter', function() {
      const target = el.getAttribute('data-open-tool') || String(el.getAttribute('data-nav') || '').split('?')[0].split('/')[1];
      if (target && TOOL_BUNDLES[target]) ensureTool(target, ['summary']).catch(function() {});
    }, { once: true });
  });
}

document.getElementById('theme-toggle').addEventListener('click', function() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  if (window.localStorage) window.localStorage.setItem('ph-facts-theme', next);
  updateThemeButton();
});

window.addEventListener('hashchange', applyHash);
initTheme();
applyHash();
</script>
</body>
</html>`;
}
