import { ruleSummary } from './rule-summary.js'
import type { DecisionRow, DecisionStatus } from './decisions.js'
import { decisionRevision } from './access-policy.js'
import type { ProposalsPageData, ShellHeaderData } from './catalog-types.js'
import type { DomainSummary } from './inventory-view.js'
import { formatDomainName } from './catalog-shell.js'
import { escapeHtml, renderLayout } from './layout.js'

function proposalGroups(reviews: DomainSummary[]) {
    if (!reviews.length) return ''
    const rows = reviews.map(
        (
            d
        ) => `<a class="scope-row" href="/proposals/surfaces/${escapeHtml(d.domain_slug)}${d.pending ? '?filter=pending' : ''}">
     <strong>${escapeHtml(formatDomainName(d.domain_slug))}</strong>
     <span class="muted">${d.total.toLocaleString('en-US')} candidates</span>
     <span class="pill ${d.pending || d.issues.length ? 'pill-warn' : 'pill-active'}">${d.issues.length ? d.issues.length + ' scan issues' : d.pending ? d.pending + ' to review' : 'Reviewed'} →</span>
    </a>`
    )
    return `<section class="card"><div class="toolbar"><strong>Surface proposals</strong>
    <span class="muted">Decide which registrations users can reach</span></div>${rows.join('')}</section>`
}

function decisionActions(d: DecisionRow) {
    const prompt =
        d.status === 'proposed'
            ? `Use HogRef MCP list_decisions / upsert_decision to refine ${d.id} ("${d.title}").`
            : `Read reviewed decision ${d.id} in HogRef MCP. Propose changes under a fresh ID.`
    function action(status: DecisionStatus, label: string) {
        const activate = status === 'active'
        return `<form class="inline-act" method="post" action="/api/decisions/${encodeURIComponent(d.id)}/status">
            <input type="hidden" name="revision" value="${decisionRevision(d)}" />
            <input type="hidden" name="status" value="${status}" />
            ${activate ? '<input type="hidden" name="enqueue" value="1" />' : ''}
            <button class="btn${activate ? ' btn-primary' : ''}" type="submit">${escapeHtml(label)}</button></form>`
    }
    const copy = `<button class="btn btn-subtle" type="button" data-copy="${escapeHtml(prompt)}">Copy /mcp edit prompt</button>`
    if (d.status === 'proposed')
        return (
            copy +
            action('rejected', 'Reject') +
            action('active', d.kind === 'entrypoint' ? 'Approve & scan' : 'Approve')
        )
    return copy + (d.status === 'active' ? action('superseded', 'Supersede') : action('active', 'Activate'))
}

function decisionCard({ decision: d, matchingFactCount, conflictCount }: ProposalsPageData['decisions'][number]) {
    const guidance = d.body_md.trim()
        ? `<details class="guidance"><summary>Decision guidance</summary><pre class="md">${escapeHtml(d.body_md)}</pre></details>`
        : ''

    return `<div class="card card-pad">
  <div class="domain-head">
    <div>
      <div class="domain-title-row">
        <span class="pill pill-${escapeHtml(d.status)}">${escapeHtml(d.kind)}</span>
        <strong style="font-size:14px;">${escapeHtml(d.id)} · ${escapeHtml(d.title)}</strong>
        <span class="mono muted">p${escapeHtml(d.priority)}</span>
        ${conflictCount > 0 ? `<span class="pill pill-failed">${escapeHtml(conflictCount)} conflict${conflictCount === 1 ? '' : 's'}</span>` : ''}
      </div>
      <div class="muted" style="margin-top:3px;">${escapeHtml(d.scope_summary)}</div>
    </div>
    <div class="actions">${decisionActions(d)}</div>
  </div>
  <div class="mono muted" style="font-size:11.5px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-top:6px;border-top:1px solid #ecece4;">
    <div>${ruleSummary(d)}</div>
    <span>${escapeHtml(matchingFactCount)} facts</span>
  </div>
  ${guidance}
</div>`
}

export function renderProposalsPage(
    data: ProposalsPageData,
    header: ShellHeaderData,
    reviews: DomainSummary[] = []
): string {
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
            ? `<div class="card"><div class="empty">No decisions in this filter. Agents can propose rules through MCP.</div></div>`
            : data.decisions.map(decisionCard).join('')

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
        <td class="mono"><a class="btn btn-sm" href="/proof/${escapeHtml(cf.code)}">${escapeHtml(cf.code)} →</a></td>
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
    <h1 class="domain-title">Proposals (${escapeHtml(header.pendingProposals)})</h1>
    <div class="actions"><a class="btn" href="/reviews">Verification requests</a><a class="btn btn-primary" href="/proposals/surfaces">Map a domain</a></div>
  </div>
  ${proposalGroups(reviews)}
  <div class="domain-head">
    <h2 class="sec-title">Rules</h2>
    <div class="chips">${chipsHtml}</div>
  </div>
  ${cardsHtml}
  ${contestedHtml}
</div>`
    )
}
