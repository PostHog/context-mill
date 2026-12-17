import { escapeHtml as h } from './layout.js'
import { decisionDigest, type CandidateRow } from './discovery.js'
import type { Sql } from './db.js'

export async function groupForReview(sql: Sql, slug: string, key: string) {
    const { rows } = await sql.query<CandidateRow & { source_sha: string; reason: string }>(
        `with batch as (
           select c.suggestion_job_id job,c.identity,c.domain_slug,i.source_sha,l.related,l.reason
           from candidates c join inventories i using(domain_slug)
           join discovery_leads l on l.job_run_id=c.suggestion_job_id and l.identity=c.identity
           join repositories docs on docs.slug='PostHog/posthog.com' and docs.bound_sha=l.docs_sha
           where c.domain_slug=$1 and c.identity=$2 and c.disposition='pending'
        )
        select distinct c.identity,c.details,c.disposition,c.suggestion,c.suggestion_job_id,b.source_sha
        from batch b join candidates c on c.domain_slug=b.domain_slug
        where c.identity=b.identity or c.identity=any(b.related)
        order by c.identity`,
        [slug, key]
    )
    if (
        !rows.length ||
        rows.length > 12 ||
        rows.some((r) => r.disposition !== 'pending' || r.suggestion?.disposition !== 'public')
    )
        throw new Error('Review the individual surfaces. The comparison is no longer pending as a group.')
    if (!rows.some((r) => r.identity === key)) throw new Error('Unknown primary suggestion')
    return rows
}

export function groupPage(slug: string, key: string, items: Awaited<ReturnType<typeof groupForReview>>) {
    return `<main class="page-wrap"><h1 class="domain-title">Review related surfaces</h1>
    <p>Check each registration and the proposed access. Approving them starts a docs check on the selected comparison.</p>
    <form method="post" class="scope-form" action="/api/inventory/${h(slug)}/accept">
    <input type="hidden" name="key" value="${h(key)}">
    <input type="hidden" name="sha" value="${h(items[0]!.source_sha)}">
    <input type="hidden" name="group" value="yes">
    ${items
        .map(
            (r) => `<section class="card card-pad">
        <h2 class="sec-title">${h(r.details.name)}${r.identity === key ? ' · Selected' : ''}</h2>
        <div>${h(r.details.path)}#${r.details.start_line}</div><pre class="codebox">${h(r.details.quote)}</pre>
        <div>${h(r.details.hints.join(' · '))}</div>
        <p>${h(r.suggestion!.rationale)}</p>
        <label><input type="checkbox" required name="approve-${decisionDigest(r)}" value="yes">
          Confirm public access for ${h(r.suggestion!.public_name || r.details.name)}</label>
    </section>`
        )
        .join('')}
    <button class="btn btn-primary">Approve reviewed suggestions and check docs</button>
    </form></main>`
}
