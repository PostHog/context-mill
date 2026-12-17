import type { Sql } from './db.js'
import { getEvidence, listVerifications, type VerificationJob } from './evidence.js'
import { escapeHtml as h } from './render.js'

const levels = {
    unproven: 'Unproven',
    code_supported: 'Code-supported',
    independently_reviewed: 'Independently reviewed',
    reproduced: 'Reproduced',
}
const targets = { independently_reviewed: 'Independent review', reproduced: 'Reproduction' }
const date = (value: string) => new Date(value).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

function anchor(repo: string, sha: string, path: string, line: number, end: number) {
    const href = `https://github.com/${repo}/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}#L${line}-L${end}`
    return `<a class="mono" style="text-decoration:underline" href="${h(href)}" rel="noreferrer" target="_blank">${h(path)}:${line}${end > line ? '-' + end : ''} @ ${h(sha.slice(0, 8))}</a>`
}

function badge(job: VerificationJob) {
    const value = job.report?.verdict ?? job.status
    const tones: Record<string, string> = {
        confirmed: 'covered',
        contradicted: 'failed',
        inconclusive: 'warn',
        claimed: 'info',
    }
    const tone = tones[value] ?? job.status
    return `<span class="pill pill-${h(tone)}">${h(value)}</span>`
}

function reportDetails(job: VerificationJob, revision: string | null) {
    const r = job.report
    const previous = job.revision !== revision
    const field = (name: string, val?: string) => (val ? `<div><strong>${name}</strong> ${h(val)}</div>` : '')
    return `<article class="doc-sec">
      <div class="sec-head"><div class="chips">${badge(job)}
        <strong>#${job.id} · ${targets[job.target]}</strong>
        ${previous ? '<span class="muted">Previous evidence</span>' : ''}
      </div></div>
      <div class="muted">Requested by ${h(job.requested_by)} · ${date(job.requested_at)}${job.reason ? ' · ' + h(job.reason) : ''}</div>
      ${
          r
              ? `<div class="card-pad" style="padding:10px 0 0">
        <div>Submitted by ${h(job.claimed_by)} · ${job.submitted_at ? date(job.submitted_at) : ''} · ${h(r.verifier)}${r.model ? ' · ' + h(r.model) : ''}</div>
        ${field('Method', r.method)}${field('Setup', r.setup)}${field('Conditions', r.constraints)}
        ${r.steps ? '<ol style="margin:0">' + r.steps.map((step) => `<li>${h(step)}</li>`).join('') + '</ol>' : ''}
        ${field('Expected', r.expected)}${field('Observed', r.observed)}
        <div class="meta-box"><div class="meta-title">Evidence</div><div class="sec-body">${h(r.evidence)}</div></div>
        ${field('Resolution', r.resolution_note)}
      </div>`
              : job.status === 'claimed' && job.lease_until
                ? `<div>Claimed by ${h(job.claimed_by)} until ${date(job.lease_until)}</div>`
                : ''
      }
    </article>`
}

type Proof = Awaited<ReturnType<typeof getEvidence>>
function renderClaim(item: Proof) {
    const { claim, code } = item
    const gates = [
        claim.exposure.replaceAll('_', ' '),
        claim.stage,
        ...claim.flags,
        claim.plan_gated && 'Plan required',
        claim.cloud_only && 'Cloud only',
    ].filter(Boolean)
    return `<div class="domain-head"><div>
        <div class="chips muted"><a href="/proposals">Proposals</a> / Evidence / <span class="mono">${h(code)}</span></div>
        <div class="domain-title-row" style="margin-top:6px"><h1 class="domain-title">${h(claim.public_name)}</h1>
          <span class="pill pill-${item.level === 'unproven' ? 'unknown' : 'info'}">${levels[item.level]}</span>
          ${item.status !== 'active' ? `<span class="pill pill-${h(item.status)}">${h(item.status)}</span>` : ''}
        </div>
        <div class="domain-sub">${gates.map(h).join(' · ')} · Recorded by ${h(item.author)}</div>
      </div><a class="btn" href="/reviews">Verification queue</a></div>
      <section class="card card-pad">
        <h2 class="sec-title">${h(claim.summary || claim.public_name)}</h2>
        ${item.evidence_note ? `<div>${h(item.evidence_note)}</div>` : ''}
        ${claim.requires_reproduction && item.level !== 'reproduced' ? '<div style="color:var(--warn)">Reproduce this behavior before using it in a docs fix.</div>' : ''}
        ${item.status === 'contested' && item.dispute ? `<div style="color:var(--err)">Disputed by ${h(item.dispute.actor)} · ${h(item.dispute.reason)}</div>` : ''}
        ${item.needs_recheck ? '<div style="color:var(--warn)">Evidence changed. Recheck the source and docs before requesting a review.</div>' : ''}
      </section>`
}

function renderPassages(item: Proof) {
    const { claim, bindings, pins, search } = item
    const conflicts = bindings.filter((b) => b.verdict === 'contradicts').length
    const remaining = search ? search.hit_count - search.judged_count : 0
    return `<div class="two-col" style="align-items:start">
        <section class="card" style="min-width:0">
          <div class="toolbar"><h2 class="sec-title">Source · ${pins.length}</h2><span class="muted">Pinned code</span></div>
          ${
              pins
                  .map(
                      (p) => `<article class="doc-sec">
            ${anchor(p.repo, p.commit_sha, p.path, p.start_line, p.end_line)}
            <pre class="codebox" style="margin-bottom:0">${h(p.quote)}</pre>
          </article>`
                  )
                  .join('') || '<div class="empty">No source pins.</div>'
          }
        </section>
        <section class="card" style="min-width:0">
          <div class="toolbar"><h2 class="sec-title">Docs · ${bindings.length}</h2>
            ${conflicts ? `<span class="pill pill-failed">${conflicts} conflicting</span>` : `<span class="muted">${h(claim.docs_status)}</span>`}
          </div>
          ${
              search
                  ? `<div class="doc-sec">
            <div>Search · ${[search.query, ...search.aliases].map(h).join(' · ')}</div>
            <div class="muted">${search.judged_count} of ${search.hit_count} hits checked by ${h(search.checked_by)} · ${date(search.checked_at)}</div>
            ${remaining ? `<strong>${remaining} still to check</strong>` : ''}
            ${search.miss_reason ? `<div>${h(search.miss_reason)}</div>` : ''}
          </div>`
                  : '<div class="empty">No verified docs search recorded.</div>'
          }
          ${bindings
              .map(
                  (b) => `<article class="doc-sec">
            <div class="chips"><span class="pill pill-${b.verdict === 'supports' ? 'covered' : b.verdict === 'contradicts' ? 'failed' : 'unknown'}">${h(b.verdict)}</span>
            ${anchor('PostHog/posthog.com', b.docs_sha, b.path, b.line, b.end_line)}</div>
            <blockquote class="meta-box sec-body" style="margin:8px 0">${h(b.excerpt)}</blockquote>
            <div>${h(b.rationale)}</div><div class="muted">${h(b.checked_by)} · ${date(b.checked_at)}</div>
          </article>`
              )
              .join('')}
        </section>
      </div>`
}

function renderHistory(item: Proof) {
    const { claim, history, code } = item
    const canReview = ['active', 'contested'].includes(item.status) && !item.needs_recheck
    const open = history.filter((j) => j.status === 'queued' || j.status === 'claimed')
    const options = (['independently_reviewed', 'reproduced'] as const).filter(
        (t) =>
            item.level !== 'reproduced' &&
            (t === 'reproduced' || (!claim.requires_reproduction && item.level !== 'independently_reviewed')) &&
            !open.some((j) => j.target === t)
    )
    return `<section class="card">
        <div class="toolbar"><h2 class="sec-title">Independent verification · ${history.length}</h2>
         <button type="button" class="btn btn-sm" data-copy="inspect_evidence({&quot;code&quot;:&quot;${h(code)}&quot;})">Copy MCP lookup</button>
        </div>
        ${
            canReview && options.length
                ? `<form action="/api/verify/${encodeURIComponent(code)}" method="post" class="doc-sec chips">
            <select name="target" class="select-input" aria-label="Verification type">${options.map((t) => `<option value="${t}">${targets[t]}</option>`).join('')}</select>
            <input name="reason" class="search-input" style="flex:1 1 240px" aria-label="Reason" maxlength="1000" placeholder="What should the reviewer check?"/>
            <button type="submit" class="btn btn-primary">Request verification</button>
        </form>`
                : ''
        }
        ${history.map((j) => reportDetails(j, item.needs_recheck ? null : item.revision)).join('')}
      </section>`
}

export async function renderProof(sql: Sql, code: string): Promise<string> {
    const item = await getEvidence(sql, code)
    return `<main class="page-wrap" style="overflow-wrap:anywhere">
        ${renderClaim(item)}
        ${renderPassages(item)}
        ${renderHistory(item)}
        ${
            item.status === 'active'
                ? `<details class="card card-pad"><summary>Contest this claim</summary>
            <form action="/api/facts/${h(item.code)}/contest" method="post" class="scope-form">
             <label>What conflicts with the claim?<textarea class="search-input" name="reason" required minlength="3" maxlength="1000"></textarea></label>
             <button class="btn" type="submit">Send to Proposals</button>
            </form></details>`
                : ''
        }
    </main>`
}

export async function renderReviews(sql: Sql, after?: number): Promise<string> {
    const { jobs, next_after } = await listVerifications(sql, { after: after || undefined })
    return `<main class="page-wrap" style="overflow-wrap:anywhere">
      <div class="domain-head"><div><h1 class="domain-title">Verification queue</h1>
        <div class="domain-sub">Open a fact to inspect its evidence and past reviews.</div></div>
        <a class="btn" href="/proposals">All proposals</a></div>
      <details class="guidance card card-pad">
        <summary>Verify a fact with MCP</summary>
        <ol>
          <li>Find available jobs with <code>list_verifications({"status":"queued"})</code>.</li>
          <li>Call <code>claim_verification</code> with the job ID. The lease lasts two hours. Choose another reviewer if you authored or disputed the fact.</li>
          <li>Check the snapshot independently. Call <code>submit_verification</code> with the ID, lease, verdict, verifier, method, and evidence. Agents must name their model.</li>
          <li>For a reproduction, include setup, steps, expected and observed results. Supply a resolution note for disputes. Omit private data.</li>
        </ol>
      </details>
      <section class="card">
        ${
            jobs
                .map(
                    (j) => `<article class="doc-sec">
          <div class="sec-head">
            <div class="chips">${badge(j)}
              <a href="/proof/${encodeURIComponent(j.code)}" style="text-decoration:underline"><strong>${h(j.code)}</strong></a>
              <span class="muted">#${j.id} · ${targets[j.target]}</span>
            </div>
            ${j.status === 'queued' ? `<button type="button" class="btn btn-sm" data-copy="claim_verification({&quot;id&quot;:${j.id}})">Copy MCP claim</button>` : ''}
          </div>
          ${j.reason ? `<div>${h(j.reason)}</div>` : ''}
          <div class="muted">Requested by ${h(j.requested_by)} · ${date(j.requested_at)}${j.submitted_at ? ` · Submitted by ${h(j.claimed_by)} · ${date(j.submitted_at)}` : ''}${j.status === 'claimed' && j.lease_until ? ` · Claimed by ${h(j.claimed_by)} until ${date(j.lease_until)}` : ''}</div>
        </article>`
                )
                .join('') ||
            '<div class="empty">No requests here. Open a fact in Catalog and request verification.</div>'
        }
      </section>
      <div class="domain-head">${after ? '<a class="btn" href="/reviews">First page</a>' : ''}${next_after ? `<a class="btn" href="/reviews?after=${next_after}">Next page</a>` : ''}</div>
    </main>`
}
