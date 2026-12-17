import type { RepoBindingStatus, ShellHeaderData, SyncPageData } from './catalog-types.js'
import { formatDomainName } from './catalog-shell.js'
import type { JobRunRow } from './jobs.js'
import { escapeHtml, renderLayout } from './layout.js'

function renderTickStageChips(tick: JobRunRow): string {
    if (tick.status === 'completed') {
        return `<span class="mono" style="color:var(--ok);">&#10003; Done</span>`
    }
    if (tick.status === 'incomplete' || tick.status === 'failed' || tick.status === 'cancelled') {
        return `<span class="pill pill-${escapeHtml(tick.status)}">${escapeHtml(tick.status)}</span>`
    }
    if (tick.status !== 'running') {
        return `<span class="mono muted">Queued</span>`
    }
    const stage =
        tick.step === 'pack_pr_range' || tick.step === 'scan_tree'
            ? 'Batch'
            : tick.step === 'settle_tx'
              ? 'Docs'
              : 'Reconcile'
    return `<span style="display:inline-flex;align-items:center;gap:6px;" class="mono"><span class="dot-run"></span>${escapeHtml(stage)}</span>`
}

export function renderJobResultHtml(job: JobRunRow): string {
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
    if (process.env.FACTS_OFFLINE === '1')
        return `<div class="card card-pad"><strong>Pinned offline</strong><span class="mono muted">${bindings.map((b) => escapeHtml(b.slug + ' @ ' + (b.boundSha?.slice(0, 9) ?? 'missing'))).join(' · ')}</span></div>`
    const staleCount = bindings.filter((b) => b.freshness === 'stale').length
    const missingCount = bindings.filter((b) => b.freshness === 'missing').length

    // Healthy state: collapse to a quiet 1-line strip instead of a full table of green pills.
    if (staleCount === 0 && missingCount === 0) {
        const inlineSummary = bindings
            .map((b) => {
                const shortRef = b.boundRef.replace(/^refs\/remotes\//, '')
                const shortSha = b.boundSha ? b.boundSha.slice(0, 7) : 'unpinned'
                return `${b.slug} (${shortRef} @ ${shortSha})`
            })
            .join(' · ')
        const tooltip = bindings
            .map((b) => `${b.slug}: ${b.path ?? '-'} (${b.boundDate?.slice(0, 10) ?? '-'})`)
            .join('\n')
        return `<div class="card" style="padding:8px 14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;" title="${escapeHtml(tooltip)}">
  <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
    <span class="dot-ok"></span>
    <span class="mono muted">${escapeHtml(inlineSummary)}</span>
  </span>
  <div class="actions">
    <form class="inline-act" method="post" action="/api/repos/check">
      <input type="hidden" name="redirect_to" value="/sync" />
      <button class="btn btn-subtle btn-sm" type="submit">Check remote</button>
    </form>
    <form class="inline-act" method="post" action="/api/repos/refresh">
      <input type="hidden" name="repo" value="all" />
      <input type="hidden" name="redirect_to" value="/sync" />
      <button class="btn btn-subtle btn-sm" type="submit">Refresh</button>
    </form>
  </div>
</div>`
    }

    const rowsHtml = bindings
        .map((b) => {
            const shortRef = b.boundRef.replace(/^refs\/remotes\//, '')
            const shortSha = b.boundSha ? b.boundSha.slice(0, 7) : 'unpinned'
            const agePart = b.ageDays !== null ? `${b.ageDays}d ago` : ''

            const freshnessHtml =
                b.freshness === 'stale'
                    ? `<span class="pill pill-miss">Stale</span> <span class="muted" style="font-size:12px;">${escapeHtml(b.staleReasons.join(' · '))}</span>`
                    : b.freshness === 'missing'
                      ? `<span class="pill pill-untracked">Not configured</span>`
                      : `<span class="muted">Up to date</span>`

            const actionHtml = !b.exists
                ? '<span class="muted mono">-</span>'
                : `<form class="inline-act" method="post" action="/api/repos/refresh">
  <input type="hidden" name="repo" value="${escapeHtml(b.slug)}" />
  <input type="hidden" name="redirect_to" value="/sync" />
  <button class="btn ${b.freshness === 'stale' ? 'btn-primary' : 'btn-subtle'} btn-sm" type="submit">${b.freshness === 'stale' ? `Fetch &amp; bump to origin/${escapeHtml(b.defaultBranch)}` : 'Refresh'}</button>
</form>`

            return `<tr>
  <td class="mono"><strong>${escapeHtml(b.slug)}</strong></td>
  <td class="mono">${escapeHtml(shortRef)} · ${escapeHtml(shortSha)}${agePart ? ` <span class="muted">(${escapeHtml(agePart)})</span>` : ''}</td>
  <td>${freshnessHtml}</td>
  <td class="pin">${actionHtml}</td>
</tr>`
        })
        .join('')

    return `<div class="card">
  <div class="toolbar">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <strong>Repository Bindings</strong>
      ${staleCount > 0 ? `<span class="pill pill-warn">${escapeHtml(staleCount)} stale</span>` : ''}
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
    const shortSha = data.lastSha ? data.lastSha.slice(0, 7) : ''
    const active = data.activeTick

    const rowsHtml =
        data.ticks.length === 0
            ? `<tr><td colspan="5" class="empty">No sync ticks yet.</td></tr>`
            : data.ticks
                  .map((t) => {
                      const isInit = t.queue === 'propose_entrypoints'
                      const ts = new Date(t.created_at).toISOString().replace('T', ' ').slice(0, 16)
                      const summaryHtml =
                          (t.status === 'failed' || t.status === 'incomplete') && t.error
                              ? `<span style="color:var(--err);">${escapeHtml(t.error)}</span>`
                              : t.status === 'completed' && t.result
                                ? renderJobResultHtml(t)
                                : escapeHtml(
                                      t.domain_slug
                                          ? `Scoped to ${formatDomainName(t.domain_slug)}`
                                          : isInit
                                            ? 'Entrypoint scan'
                                            : 'Main diff'
                                  )
                      const rangeSha =
                          t.result && typeof t.result.sha === 'string' && t.result.sha.length >= 7
                              ? ` @ ${t.result.sha.slice(0, 7)}`
                              : ''
                      const rangeLabel = `${t.scope_label || `${data.repoSlug}${shortSha ? ` @ ${shortSha}` : ''}`}${rangeSha}`
                      return `<tr class="${active?.id === t.id ? 'selected' : ''}">
  <td class="mono"><strong>#${escapeHtml(t.id)}</strong>${isInit ? ' <span class="muted">init</span>' : ''}</td>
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
    <div class="domain-title-row">
      <h1 class="domain-title">Sync</h1>
      <span class="mono muted">${escapeHtml(data.repoSlug)} · ${process.env.FACTS_OFFLINE === '1' ? 'pinned' : escapeHtml(data.defaultBranch) + ' · daily'}</span>
    </div>
    <div class="actions">
      <a class="btn" href="/proposals">Proposals</a>
      <form class="inline-act" method="post" action="/api/jobs">
        <input type="hidden" name="queue" value="replay_diffs" />
        <input type="hidden" name="redirect_to" value="/sync" />
        <button class="btn btn-primary" type="submit">Sync main now</button>
      </form>
    </div>
  </div>

  ${renderRepoBindingsCard(data.repoBindings)}

  <div class="card">
    <div class="toolbar">
      <strong>Recent Sync Ticks</strong>
      ${shortSha ? `<span class="mono muted">cursor ${escapeHtml(shortSha)}</span>` : ''}
    </div>
    <table>
      <thead><tr><th>Tick</th><th>Scope</th><th>Stage</th><th>Result</th><th>Started (UTC)</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</div>`
    )
}
