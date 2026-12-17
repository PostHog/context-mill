import type { ShellHeaderData, WorkQueuePageData } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'
import type { JobQueueName, JobRunRow } from './jobs.js'
import { escapeHtml, renderLayout } from './layout.js'
import { renderJobResultHtml } from './sync-view.js'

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
        (job.status === 'failed' || job.status === 'incomplete') && job.error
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

    const runningStrip = pool.runningJob
        ? `<div class="card" style="padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
    <span class="dot-run"></span>
    <strong>${escapeHtml(humanTaskName(pool.runningJob.queue))}</strong>
    ${renderQueueTargetCell(pool.runningJob)}
    <span class="muted">· ${escapeHtml(triggeredFromLabel(pool.runningJob))}</span>
  </div>
  <form class="inline-act" method="post" action="/api/jobs/${encodeURIComponent(String(pool.runningJob.id))}/cancel">
    <button class="btn btn-sm" type="submit">Cancel</button>
  </form>
</div>`
        : !header.llmProvider
          ? `<div class="card" style="padding:10px 14px;background:#fffdf6;border-color:#edd7a8;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
  <span class="pill pill-warn">No LLM key</span>
  <span class="muted">Set <span class="mono">ANTHROPIC_API_KEY</span> or settle facts via <span class="mono">POST /mcp</span>.</span>
</div>`
          : ''

    const statusTabs: Array<{ key: WorkQueuePageData['statusFilter']; label: string }> = [
        { key: 'queued', label: `Upcoming (${data.statusCounts.queued})` },
        { key: 'incomplete', label: `Incomplete (${data.statusCounts.incomplete})` },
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
    const showFilters = data.domains.length > 0 || data.jobs.length > 0 || Boolean(data.searchQuery)

    const emptyLabel =
        data.statusFilter === 'queued' && pool.runningJob ? 'Nothing else queued.' : 'No tasks in this view.'
    const rowsHtml =
        data.jobs.length === 0
            ? `<tr><td colspan="5" class="empty">${emptyLabel}</td></tr>`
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
    <div class="domain-title-row">
      <h1 class="domain-title">Queue</h1>
      ${pool.paused ? '<span class="pill pill-warn">Paused</span>' : ''}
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
      ${
          showFilters
              ? `<form class="inline-act" method="get" action="/queue">
        <input type="hidden" name="status" value="${escapeHtml(data.statusFilter)}" />
        ${
            data.domains.length > 0
                ? `<select class="select-input" name="domain" aria-label="Filter by domain" data-auto-submit>${domainOptions}</select>`
                : ''
        }
        ${
            data.jobs.length > 0 || data.searchQuery
                ? `<input class="search-input" style="width:180px;padding:5px 8px;" type="search" name="q" value="${escapeHtml(data.searchQuery)}" placeholder="Filter queue..." />`
                : ''
        }
      </form>`
              : ''
      }
    </div>
    <table>
      <thead><tr><th>Order</th><th>Task</th><th>Target</th><th>Triggered From</th><th>Controls</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</div>`
    )
}
