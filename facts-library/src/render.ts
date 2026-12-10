import { JOB_QUEUES, type JobRunRow } from './jobs.js'

function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

type NavTab = 'surfaces' | 'decisions' | 'docs' | 'jobs'

function renderLayout(title: string, active: NavTab, bodyHtml: string): string {
    const tabs: { id: NavTab; label: string; href: string }[] = [
        { id: 'surfaces', label: 'Surfaces', href: '/surfaces' },
        { id: 'decisions', label: 'Decisions', href: '/decisions' },
        { id: 'docs', label: 'Docs', href: '/docs' },
        { id: 'jobs', label: 'Jobs', href: '/jobs' },
    ]
    const navHtml = tabs
        .map(
            (t) =>
                `<a href="${t.href}" class="tab${t.id === active ? ' is-active' : ''}">${escapeHtml(t.label)}</a>`
        )
        .join('')

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} - HogRef</title>
<style>
:root {
  --bg: hsl(75deg 14% 95%);
  --surface: #ffffff;
  --header-bg: #f9faf7;
  --border: #dadbd2;
  --ink: #111111;
  --muted: rgba(17, 17, 17, 0.62);
  --accent: #f54e00;
  --ok: #2e6e00;
  --ok-bg: #eef7e6;
  --warn: #925400;
  --warn-bg: #fef5e0;
  --err: #c63106;
  --err-bg: #fdece7;
  --font-sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; }
.topbar { display: flex; align-items: center; gap: 24px; height: 48px; padding: 0 24px; background: var(--surface); border-bottom: 1px solid var(--border); }
.brand { font-weight: 600; color: var(--ink); text-decoration: none; letter-spacing: -0.01em; }
.nav { display: flex; gap: 4px; }
.tab { padding: 6px 12px; border-radius: 6px; color: var(--muted); text-decoration: none; font-weight: 500; }
.tab:hover { color: var(--ink); background: rgba(0, 0, 0, 0.04); }
.tab.is-active { color: var(--accent); background: rgba(245, 78, 0, 0.09); }
.wrap { max-width: 1080px; margin: 24px auto; padding: 0 24px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); background: var(--header-bg); }
.bar h1 { margin: 0; font-size: 15px; font-weight: 600; }
form.enqueue { display: flex; align-items: center; gap: 8px; margin: 0; }
select, input, button { font: inherit; padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); }
button { cursor: pointer; font-weight: 500; }
button:hover { border-color: #a5a399; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th { padding: 8px 16px; font-size: 12px; font-weight: 500; color: var(--muted); background: var(--header-bg); border-bottom: 1px solid var(--border); }
td { padding: 10px 16px; border-bottom: 1px solid var(--border); vertical-align: top; }
tr:last-child td { border-bottom: none; }
.mono { font-family: var(--font-mono); font-size: 12px; font-variant-numeric: tabular-nums; }
.detail { max-width: 420px; overflow-wrap: anywhere; word-break: break-word; }
.pill { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-family: var(--font-mono); }
.pill-completed { color: var(--ok); background: var(--ok-bg); }
.pill-running, .pill-queued { color: var(--warn); background: var(--warn-bg); }
.pill-failed { color: var(--err); background: var(--err-bg); }
.empty { padding: 32px 16px; color: var(--muted); text-align: center; }
</style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/jobs">HogRef</a>
    <nav class="nav">${navHtml}</nav>
  </header>
  <main class="wrap">${bodyHtml}</main>
</body>
</html>`
}

export function renderJobsPage(jobs: JobRunRow[]): string {
    const options = JOB_QUEUES.map((q) => `<option value="${q}">${q}</option>`).join('')
    const rowsHtml =
        jobs.length === 0
            ? `<tr><td colspan="6" class="empty">No jobs recorded yet.</td></tr>`
            : jobs
                  .map((j) => {
                      const created = new Date(j.created_at).toISOString().replace('T', ' ').slice(0, 19)
                      const detail =
                          j.status === 'failed' && j.error
                              ? escapeHtml(j.error)
                              : j.result
                                ? escapeHtml(JSON.stringify(j.result))
                                : j.error
                                  ? escapeHtml(j.error)
                                  : escapeHtml(JSON.stringify(j.payload))
                      return `<tr>
  <td class="mono">#${escapeHtml(j.id)}</td>
  <td class="mono">${escapeHtml(j.queue)}</td>
  <td><span class="pill pill-${escapeHtml(j.status)}">${escapeHtml(j.status)}</span></td>
  <td class="mono">${escapeHtml(j.requested_by)}</td>
  <td class="mono">${escapeHtml(created)}</td>
  <td class="mono detail">${detail}</td>
</tr>`
                  })
                  .join('')

    return renderLayout(
        'Jobs',
        'jobs',
        `<div class="card">
  <div class="bar">
    <h1>Jobs</h1>
    <form class="enqueue" method="post" action="/api/jobs">
      <select name="queue" aria-label="Job queue">${options}</select>
      <button type="submit">Run job</button>
    </form>
  </div>
  <table>
    <thead><tr><th>ID</th><th>Queue</th><th>Status</th><th>Actor</th><th>Created (UTC)</th><th>Detail</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</div>`
    )
}

export function renderPlaceholderPage(tab: NavTab, heading: string, note: string): string {
    return renderLayout(heading, tab, `<div class="card"><div class="empty">${escapeHtml(note)}</div></div>`)
}
