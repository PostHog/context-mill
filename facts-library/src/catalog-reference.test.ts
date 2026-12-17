import { registerJobHandlers } from './agent.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type TestContext } from 'node:test'
import { settleBindings } from './bindings.js'
import { upsertDecision } from './decisions.js'
import {
    trackedFixture,
    headers,
    docsPath,
    docsLine,
    recordGap,
    patch,
    reverse,
    behavior,
} from './test/catalog-fixture.test.js'

async function trackedDomain(t: TestContext) {
    const f = await trackedFixture(t)
    const { sql, git, fixture } = f
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    await settleBindings(
        sql,
        git,
        {
            code: reverse.code,
            source_sha: fixture.sha2,
            docs_sha: fixture.sha2,
            query: 'arrayReverseSort',
            bindings: [
                {
                    path: docsPath,
                    line: 1,
                    excerpt: docsLine,
                    verdict: 'supports',
                    rationale: 'The SQL guide explicitly confirms availability.',
                },
            ],
        },
        'reviewer@example.org'
    )
    await recordGap(f, behavior.code)
    return f
}

test('compile a reference and draft one local patch without exposing fact codes', async (t) => {
    const { sql, app, fixture, jobs, git, tools } = await trackedDomain(t)
    registerJobHandlers(jobs, {
        sql,
        git,
        tools,
        llmClient: {
            provider: 'fixture',
            async complete() {
                return {
                    text: JSON.stringify({
                        before: docsLine,
                        after: 'arrayReverseSort accepts one or two arguments.',
                        brief: 'Clarify the accepted arguments.',
                    }),
                    toolCalls: [],
                }
            },
        },
    })
    await jobs.enqueue('compile_reference', { domain_slug: 'hogql', deterministic: true }, 'editor@example.org')
    await jobs.enqueue(
        'draft_docs_fix',
        {
            domain_slug: 'hogql',
            fact_codes: ['FCT-HQL-0151'],
            target_path: 'contents/docs/sql/clickhouse-functions.mdx',
            target_sha: fixture.sha2,
        },
        'editor@example.org'
    )
    await jobs.stop()

    const refMd = await (await app.request('/api/domains/hogql/reference.md', { headers })).text()
    assert.match(refMd, /# HogQL Reference/)
    assert.match(refMd, /Accepts 1 to 2 arguments/)
    assert.doesNotMatch(refMd, /<!-- facts:|(?:FCT|SRF)-HQL-/)
    const { rows: draftRows } = await sql.query<{ patch_diff: string }>('select patch_diff from doc_changes')
    assert.equal(draftRows.length, 1)
    assert.match(draftRows[0]!.patch_diff, /arrayReverseSort accepts one or two arguments/)

    const trackedHtml = await (await app.request('/catalog/hogql', { headers })).text()
    assert.ok(trackedHtml.includes('class="surf-card has-miss"'))
    assert.ok(trackedHtml.includes('class="fact-row selected"'))
    assert.ok(trackedHtml.includes('Fix this miss (FCT-HQL-0151)'))
    assert.ok(trackedHtml.includes('Rescan HogQL'))
    assert.match(trackedHtml, /Unchecked \(0\)/)
    assert.doesNotMatch(trackedHtml, /Add via \/mcp|classify_candidates|Review candidates|Map a domain/)
    assert.ok(trackedHtml.includes('Current posthog.com'))

    const refHtml = await (await app.request('/catalog/hogql?tab=reference', { headers })).text()
    assert.ok(refHtml.includes('Compiled Reference'))
    assert.ok(refHtml.includes('Download .md'))
    const changelogHtml = await (await app.request('/catalog/hogql?tab=changelog', { headers })).text()
    assert.ok(changelogHtml.includes('Fact Change History'))
})

test('domain-specific proposals, rescans, and a single fix per form submission', async (t) => {
    const { sql, app, jobs } = await trackedDomain(t)
    await upsertDecision(
        sql,
        {
            id: 'D-021',
            title: 'HogQL Date Functions Entrypoint',
            kind: 'entrypoint',
            status: 'proposed',
            priority: 60,
            scope_summary: 'Scan HogQL date function mappings',
            triggers: { paths: ['posthog/hogql/functions/clickhouse/arrays.py'] },
            apply: { add_labels: ['hogql'], label_tier: 'platform' },
        },
        'agent@example.org'
    )
    const trackedSurfacesHtml = await (await app.request('/catalog/hogql', { headers })).text()
    assert.ok(!trackedSurfacesHtml.includes('Pending HogQL proposals (1)'))
    assert.ok(!trackedSurfacesHtml.includes('?tab=proposals'))
    assert.ok(!trackedSurfacesHtml.includes('HogQL Date Functions Entrypoint'))
    assert.ok(trackedSurfacesHtml.includes('Proposals <span class="badge-count">1</span>'))

    const legacy = await app.request('/catalog/hogql?tab=proposals', { headers })
    assert.equal(legacy.headers.get('location'), '/proposals')
    const trackedProposalsHtml = await (await app.request('/proposals', { headers })).text()
    assert.ok(trackedProposalsHtml.includes('Pending (1)'))
    assert.ok(trackedProposalsHtml.includes('D-021 · HogQL Date Functions Entrypoint'))

    // Rescan HogQL fans out crawl_behavior + compile_reference jobs.
    await jobs.pausePool(true)
    const rescanRes = await app.request('http://localhost/api/domains/hogql/rescan', {
        method: 'POST',
        headers: {
            'x-auth-request-email': 'editor@example.org',
            'content-type': 'application/json',
            origin: 'http://localhost',
        },
        body: '{}',
    })
    assert.equal(rescanRes.status, 200)
    const rescanBody = (await rescanRes.json()) as { enqueued: Array<{ queue: string }> }
    assert.ok(rescanBody.enqueued.some((j) => j.queue === 'crawl_behavior'))
    assert.ok(rescanBody.enqueued.some((j) => j.queue === 'compile_reference'))
    await jobs.pausePool(false)
    // UI form POST enforces strictly 1 fix for 1 miss (rejects multi-fact bundling).
    const bundledFormFix = await app.request('http://localhost/api/doc-fixes', {
        method: 'POST',
        headers: {
            'x-auth-request-email': 'editor@example.org',
            'content-type': 'application/x-www-form-urlencoded',
            origin: 'http://localhost',
        },
        body: 'domain_slug=hogql&fact_codes=SRF-HQL-0151,FCT-HQL-0151',
    })
    assert.equal(bundledFormFix.status, 400)
})

test('MCP can queue a draft, prioritize or cancel it, and dispute a fact', async (t) => {
    const { app } = await trackedDomain(t)
    const mcpCall = async (id: number, name: string, args: Record<string, unknown>) => {
        const res = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
        })
        return (await res.json()) as { result: { isError?: boolean; structuredContent: Record<string, any> } }
    }

    const pauseOut = await mcpCall(10, 'control_work_queue', { action: 'pause' })
    assert.equal(pauseOut.result.structuredContent.pool.paused, true)

    const queueFixOut = await mcpCall(11, 'queue_targeted_doc_fix', {
        domain_slug: 'hogql',
        fact_codes: ['FCT-HQL-0151'],
        target_path: 'contents/docs/sql/clickhouse-functions.mdx',
    })
    assert.equal(queueFixOut.result.isError, undefined)
    const queuedJobId = Number(queueFixOut.result.structuredContent.job.id)

    const prioOut = await mcpCall(12, 'control_work_queue', { action: 'prioritize', job_id: queuedJobId })
    assert.ok(prioOut.result.structuredContent.job.priority >= 100)

    const cancelOut = await mcpCall(13, 'control_work_queue', { action: 'cancel', job_id: queuedJobId })
    assert.equal(cancelOut.result.structuredContent.job.status, 'cancelled')

    const contestOut = await mcpCall(14, 'contest_fact', {
        code: 'FCT-HQL-0151',
        reason: 'PR #146819 changed target lowering',
    })
    assert.equal(contestOut.result.structuredContent.fact.status, 'contested')

    const proposalsWithContested = await (await app.request('/proposals', { headers })).text()
    assert.ok(proposalsWithContested.includes('Contested Facts (1)'))
    assert.ok(proposalsWithContested.includes('FCT-HQL-0151'))
})
