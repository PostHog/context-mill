import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    actor,
    arraysPath,
    behavior,
    docsLine,
    docsPath,
    headers,
    patch,
    reverse,
    setup,
    type Fixture,
} from './test/catalog-fixture.test.js'
import { createApp } from './app.js'
import { verifyAndSettleDocChange, verifyAndSettleDocSection } from './verify.js'
import { settleBindings } from './bindings.js'

const tables = [
    'repositories',
    'labels',
    'inventories',
    'candidates',
    'facts',
    'fact_labels',
    'fact_pins',
    'fact_changes',
    'doc_checks',
    'doc_bindings',
    'doc_sections',
    'doc_changes',
    'job_runs',
    'verification_jobs',
]
async function snapshot({ sql }: Fixture) {
    const rows = await Promise.all(tables.map((t) => sql.query(`select * from ${t} order by 1`)))
    return rows.map((r) => r.rows)
}
async function tool(f: Fixture, name: string, args: unknown) {
    const res = await f.post(
        '/mcp',
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    )
    return (await res.json()) as { result?: { isError?: boolean; content: { text: string }[] } }
}
const scope = { roots: [{ path: arraysPath, symbols: ['HOGQL_ARRAY_FUNCTIONS'] }] }
const slug = 'hogql'
const fact = { ...reverse, labels: [slug] }

test('an empty catalog refuses manual writes, MCP and queued work without changing state', async (t) => {
    const f = await setup(t)
    const before = await snapshot(f)
    await assert.rejects(f.settle(fact), /Track /)
    await assert.rejects(f.settle({ ...reverse, labels: [] }), /tracked domain/i)
    const result = await tool(f, 'settle_facts', { commit_sha: f.fixture.sha2, facts: [fact] })
    assert.equal(result.result?.isError, true)
    assert.match(result.result!.content[0]!.text, /Track /)
    const job = { queue: 'crawl_behavior', payload: { domain_slug: slug, surface_code: fact.code } }
    assert.equal((await f.post('/api/jobs', JSON.stringify(job))).status, 409)
    assert.equal((await tool(f, 'enqueue_job', job)).result?.isError, true)
    await assert.rejects(f.jobs.enqueue('compile_reference', { domain_slug: slug }, actor), /Track /)
    await assert.rejects(
        f.jobs.enqueue('crawl_behavior', { domain_slug: slug }, actor, { domainSlug: 'other' }),
        /domain/i
    )
    const form = new URLSearchParams({ domain_slug: slug, queue: 'crawl_behavior', surface_code: fact.code })
    const response = await f.post('/api/jobs', form.toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    assert.equal(response.status, 409)
    assert.deepEqual(await snapshot(f), before)
})

test('a pre-Track proposal cannot become a catalog surface via the API or MCP', async (t) => {
    const f = await setup(t)
    const result = await tool(f, 'scan_scope', { domain_slug: slug, scope })
    assert.ok(!result.result?.isError)
    const { rows } = await f.sql.query<{ identity: string }>('select identity from candidates')
    assert.ok(rows[0])
    const input = {
        key: rows[0].identity,
        disposition: 'public',
        public_name: 'Example',
        rationale: 'Available in a report.',
    }
    const before = await snapshot(f)
    const res = await tool(f, 'classify_candidates', {
        domain_slug: slug,
        source_sha: f.fixture.sha2,
        decisions: [input],
    })
    assert.equal(res.result?.isError, true)
    assert.match(res.result!.content[0]!.text, /Track /)
    const body = new URLSearchParams({ ...input, sha: f.fixture.sha2 })
    const request = await f.post('/api/inventory/' + slug + '/decision', body.toString(), {
        'content-type': 'application/x-www-form-urlencoded',
    })
    assert.ok(request.status >= 400)
    assert.match(await request.text(), /Track /)
    assert.deepEqual(await snapshot(f), before)
})

test('a Track action starts discovery on an empty database and never inserts facts', async (t) => {
    const f = await setup(t)
    const app = createApp({ ...f, auth: { nodeEnv: 'production' }, modelAvailable: true, examples: { hogql: scope } })
    const home = await (await app.request('/catalog', { headers })).text()
    assert.match(home, /Track HogQL/)
    assert.equal((await f.sql.query('select * from labels')).rows.length, 0)
    const response = await app.request('/api/domains/hogql/track', { method: 'POST', headers, body: '{}' })
    assert.equal(response.status, 200)
    assert.deepEqual((await f.sql.query('select slug,tracked from labels')).rows, [{ slug, tracked: true }])
    const jobs = await f.jobs.listRecent()
    assert.equal(jobs.length, 1)
    assert.equal(jobs[0]!.queue, 'discover_surfaces')
    assert.equal(jobs[0]!.payload.classify, true)
    assert.equal((await f.sql.query('select * from facts')).rows.length, 0)
})

test('legacy untracked claims cannot be updated, rebound, drafted, or referenced', async (t) => {
    const f = await setup(t, undefined, false)
    await tool(f, 'scan_scope', { domain_slug: slug, scope })
    assert.equal((await f.post('/api/domains/hogql/track')).status, 200)
    await f.jobs.stop()
    await f.settle(fact, { ...behavior, labels: [slug] })
    const sha = f.fixture.sha2
    const check = {
        code: behavior.code,
        source_sha: sha,
        docs_sha: sha,
        query: 'arrayReverseSort',
        bindings: [
            {
                path: docsPath,
                line: 1,
                excerpt: docsLine,
                verdict: 'contradicts' as const,
                rationale: 'The argument counts differ.',
            },
        ],
    }
    await settleBindings(f.sql, f.git, check, actor)
    await f.sql.query('update labels set tracked=false')
    const before = await snapshot(f)
    await assert.rejects(f.settle({ ...fact, summary: 'Another claim' }), /Track /)
    await assert.rejects(settleBindings(f.sql, f.git, check, actor), /Track /)
    await assert.rejects(
        verifyAndSettleDocChange(
            f.sql,
            {
                domain_slug: slug,
                fact_codes: [behavior.code],
                target_sha: sha,
                target_path: docsPath,
                patch_diff: patch(docsLine, 'Proposed new line'),
                pr_brief_md: 'Correct the signature.',
            },
            actor,
            null,
            f.git
        ),
        /Track /
    )
    await assert.rejects(
        verifyAndSettleDocSection(f.sql, {
            domain_slug: slug,
            section_key: 'args',
            heading: 'Arguments',
            position: 1,
            section_kind: 'facts',
            body_md: 'See the signature.\n<!-- facts: ' + behavior.code + ' -->',
            fact_codes: [behavior.code],
            source_sha: sha,
        }),
        /Track /
    )
    await assert.rejects(f.sql.query("update facts set summary='replaced'"), /Track /)
    await assert.rejects(f.sql.query("update doc_bindings set rationale='Changed behind the app'"), /Track /)
    assert.deepEqual(await snapshot(f), before)
})

test('a queued job rechecks Track before running its handler', async (t) => {
    const f = await setup(t)
    await f.jobs.pausePool(true)
    await tool(f, 'scan_scope', { domain_slug: slug, scope })
    assert.equal((await f.post('/api/domains/hogql/track')).status, 200)
    const before = await snapshot(f)
    await f.sql.query('update labels set tracked=false')
    await f.jobs.pausePool(false)
    await f.jobs.stop()
    const job = (await f.jobs.listRecent())[0]!
    assert.equal(job.status, 'incomplete')
    assert.match(job.error!, /Track /)
    const after = await snapshot(f)
    for (const name of tables.filter((k) => k !== 'labels' && k !== 'job_runs')) {
        assert.deepEqual(after[tables.indexOf(name)], before[tables.indexOf(name)], name)
    }
})
