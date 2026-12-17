import { trackedFixture } from './test/catalog-fixture.test.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settleBindings } from './bindings.js'
import { listDecisions } from './decisions.js'
import { DEFAULT_DOCS_REPO } from './git.js'
import { WORKER } from './judgment.js'
import {
    actor,
    arraysPath,
    behavior,
    docsLine,
    docsPath,
    type Fixture,
    recordGap,
    reverse,
    setup,
} from './test/catalog-fixture.test.js'

const form = { 'content-type': 'application/x-www-form-urlencoded' }
const proposal = {
    id: 'D-201',
    kind: 'grouping',
    title: 'Search',
    scope_summary: 'Group search controls',
    triggers: { paths: ['src/search/**'] },
    apply: { add_labels: ['search'], label_tier: 'platform' },
}

async function mcp(f: Fixture, name: string, args: unknown) {
    const result = await f.post(
        '/mcp',
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    )
    return result.json() as Promise<{
        result?: { isError?: boolean; structuredContent?: Record<string, unknown> }
        error?: { code: number }
    }>
}

test('MCP handles proposals only. Activation and subsequent changes require the operator', async (t) => {
    const f = await setup(t)
    const names = f.tools.map((tool) => tool.name)
    assert.equal(new Set(names).size, names.length)
    assert.ok(!names.includes('set_decision_status'))
    assert.equal((await mcp(f, 'set_decision_status', { id: proposal.id, status: 'active' })).error?.code, -32602)
    assert.equal((await mcp(f, 'upsert_decision', { ...proposal, status: 'active' })).result?.isError, true)
    assert.ok((await mcp(f, 'upsert_decision', proposal)).result?.structuredContent)
    assert.equal((await f.sql.query('select * from labels')).rows.length, 0)

    const path = '/api/decisions/' + proposal.id + '/status'
    assert.equal((await f.post(path, 'status=active', { ...form, 'x-auth-request-email': WORKER })).status, 403)
    assert.equal((await f.post(path, 'status=active', form)).status, 400)
    const page = await f.page('/proposals')
    const revision = page.match(/name="revision" value="([a-f0-9]+)"/)?.[1]
    assert.ok(revision)
    assert.equal((await f.post(path, 'status=active&revision=' + revision, form)).status, 303)
    const changed = { ...proposal, title: 'Replacement', apply: { add_labels: ['search'], label_tier: 'misc' } }
    assert.equal((await mcp(f, 'upsert_decision', changed)).result?.isError, true)
    assert.equal((await listDecisions(f.sql, { status: 'active' }))[0]?.title, proposal.title)
    assert.deepEqual((await f.sql.query('select slug,tier from labels')).rows, [{ slug: 'search', tier: 'platform' }])
    assert.equal((await f.sql.query('select id from decision_revisions')).rows.length, 2)
})

test('no tool permits worker invocation and raw queue routes reject document drafts', async (t) => {
    const f = await setup(t)
    for (const tool of f.tools) {
        await assert.rejects(tool.execute({}, { actor: WORKER }), /Background workers/, tool.name)
    }
    const draft = {
        queue: 'draft_docs_fix',
        payload: { domain_slug: 'hogql', fact_codes: [reverse.code], target_path: docsPath },
    }
    assert.equal((await f.post('/api/jobs', JSON.stringify(draft))).status, 400)
    assert.equal((await f.post('/api/jobs', 'queue=draft_docs_fix', form)).status, 400)
    assert.equal((await mcp(f, 'enqueue_job', draft)).result?.isError, true)
    assert.equal((await f.jobs.listRecent()).length, 0)
})

const input = { domain_slug: 'hogql', fact_codes: [behavior.code], target_path: docsPath }

test('queued drafts require a checked public gap, existing file and current pinned versions', async (t) => {
    const f = await trackedFixture(t)
    await f.jobs.pausePool(true)
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    const request = (args: unknown) => mcp(f, 'queue_targeted_doc_fix', args)
    assert.equal((await request(input)).result?.isError, true)
    await f.sql.query("update facts set docs_status='miss',docs_checked_sha=$1 where code=$2", [
        f.fixture.sha2,
        behavior.code,
    ])
    assert.equal((await request(input)).result?.isError, true, 'Legacy coverage labels alone do not prove a miss')
    await recordGap(f, behavior.code)
    for (const invalid of [
        { target_path: 'contents/docs/sql/missing.mdx' },
        { target_path: 'contents/company-policy.md' },
        { target_path: 'contents/docs/../secret.mdx' },
        { target_repo: 'Other/repo' },
        { target_path: 'contents/docs/readme.ts' },
        { domain_slug: 'other' },
        { pr_url: 'https://example.org/pr' },
    ])
        assert.equal((await request({ ...input, ...invalid })).result?.isError, true, JSON.stringify(invalid))
    await f.sql.query("update facts set exposure='internal' where code=$1", [reverse.code])
    assert.equal((await f.post('/api/doc-fixes', JSON.stringify(input))).status, 422)
    await f.sql.query("update facts set exposure='public' where code=$1", [reverse.code])
    await f.sql.query('update repositories set bound_sha=$2 where slug=$1', [DEFAULT_DOCS_REPO, f.fixture.sha1])
    assert.equal((await request(input)).result?.isError, true)
    await f.sql.query('update repositories set bound_sha=$2 where slug=$1', [DEFAULT_DOCS_REPO, f.fixture.sha2])
    assert.equal((await f.jobs.listRecent()).length, 0)
    const ok = await f.post('/api/doc-fixes', JSON.stringify({ ...input, note: 'Correct the range' }))
    assert.equal(ok.status, 201)
    const [job] = await f.jobs.listRecent()
    assert.equal(job?.requested_by, actor)
    assert.equal(job?.payload.target_sha, f.fixture.sha2)
    assert.equal(job?.payload.note, 'Correct the range')
    await f.jobs.cancelJob(Number(job!.id))
})

test('a contradiction must target the disputed passage, with no unresolved search hits', async (t) => {
    const f = await trackedFixture(t)
    await f.jobs.pausePool(true)
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    await settleBindings(
        f.sql,
        f.git,
        {
            code: behavior.code,
            source_sha: f.fixture.sha2,
            docs_sha: f.fixture.sha2,
            query: 'arrayReverseSort',
            bindings: [
                {
                    path: docsPath,
                    line: 1,
                    excerpt: docsLine,
                    verdict: 'contradicts',
                    rationale: 'Deliberately seeded contradictory verdict for the routing check.',
                },
            ],
        },
        'reviewer@example.org'
    )
    await f.sql.query('update doc_checks set judged_count=0')
    assert.equal((await f.post('/api/doc-fixes', JSON.stringify(input))).status, 422)
    await f.sql.query('update doc_checks set judged_count=hit_count')
    const ok = await f.post('/api/doc-fixes', 'domain_slug=hogql&fact_codes=' + behavior.code, form)
    assert.equal(ok.status, 303)
    const [job] = await f.jobs.listRecent()
    assert.equal(job?.payload.target_path, docsPath)
    await f.jobs.cancelJob(Number(job!.id))
})

test('exact-path fact queries retain all pins and page without duplication', async (t) => {
    const f = await trackedFixture(t)
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    const input = { path: arraysPath, label: 'hogql', limit: 1 }
    const first = (await mcp(f, 'query_facts', input)).result?.structuredContent
    assert.equal(first?.next_after, behavior.code)
    const second = (await mcp(f, 'query_facts', { ...input, after: first?.next_after })).result?.structuredContent
    assert.equal(second?.next_after, null)
    assert.equal(second?.count, 1)
    assert.ok(JSON.stringify(second).includes(reverse.code))
    assert.ok(JSON.stringify(second).includes(arraysPath))
})

test('the visible approval covers one revision including every exposure change', async (t) => {
    const f = await trackedFixture(t)
    const trigger = {
        ...proposal,
        triggers: { paths: [arraysPath], match: 'all', kinds: ['hogql'], key_patterns: ['hogql:*'] },
    }
    await f.settle(reverse, behavior)
    await mcp(f, 'upsert_decision', trigger)
    const page = await f.page('/proposals')
    const revision = page.match(/name="revision" value="([a-f0-9]+)"/)?.[1]
    assert.ok(revision)
    await mcp(f, 'upsert_decision', { ...trigger, apply: { ...trigger.apply, set_exposure: 'staff_only' } })
    const path = '/api/decisions/' + proposal.id + '/status'
    assert.equal((await f.post(path, 'status=active&revision=' + revision, form)).status, 422)
    const updated = await f.page('/proposals')
    assert.match(updated, /Match all · Path .* · Kind hogql · Key hogql:\*/)
    assert.match(updated, /Labels platform .*Access staff_only/)
    const latest = updated.match(/name="revision" value="([a-f0-9]+)"/)?.[1]
    assert.ok(latest && latest !== revision)
    assert.equal((await f.post(path, 'status=active&revision=' + latest, form)).status, 303)
    assert.equal((await f.sql.query("select id from facts where exposure='staff_only'")).rows.length, 2)
    assert.doesNotMatch(await f.page('/catalog/hogql'), /arrayReverseSort/)
})
