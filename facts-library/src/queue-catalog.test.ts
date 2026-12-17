import { draftThroughQueue } from './test/draft-worker.test.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type TestContext } from 'node:test'
import { upsertDecision } from './decisions.js'
import { verifyAndSettleDocChange } from './verify.js'
import {
    trackedFixture,
    extract,
    reverse,
    docsLine,
    docsPath,
    patch,
    recordGap,
    headers as actorHeaders,
} from './test/catalog-fixture.test.js'

async function approvedDomain(t: TestContext) {
    const f = await trackedFixture(t)
    const { sql, app, jobs } = f
    await jobs.pausePool(true)
    await upsertDecision(
        sql,
        {
            id: 'D-010',
            title: 'HogQL ClickHouse Functions',
            kind: 'entrypoint',
            status: 'proposed',
            priority: 60,
            scope_summary: 'Arrays and Strings ClickHouse mappings',
            triggers: {
                paths: [
                    'posthog/hogql/functions/clickhouse/arrays.py',
                    'posthog/hogql/functions/clickhouse/strings.py',
                ],
            },
            apply: { add_labels: ['hogql'], label_tier: 'platform' },
            body_md: 'Read HOGQL_ARRAY_FUNCTIONS and HOGQL_STRING_FUNCTIONS.',
        },
        'agent@example.org'
    )

    const revision = (await f.page('/proposals')).match(/name="revision" value="([a-f0-9]+)"/)?.[1]
    assert.ok(revision)
    const approveRes = await app.request('http://localhost/api/decisions/D-010/status', {
        method: 'POST',
        headers: {
            ...actorHeaders,
            'content-type': 'application/x-www-form-urlencoded',
            origin: 'http://localhost',
        },
        body: 'status=active&enqueue=1&revision=' + revision,
    })
    assert.equal(approveRes.status, 303)
    assert.equal(approveRes.headers.get('location'), '/queue')

    const queuedAfterApprove = await jobs.listRecent(20, { queue: 'discover_surfaces', status: 'queued' })
    assert.equal(queuedAfterApprove.length, 2)

    await f.settle(reverse, extract)
    return f
}

test('approve schedules the two files, track schedules each surface and one reference', async (t) => {
    const { app, post } = await approvedDomain(t)
    const rootRedirect = await app.request('/', { headers: actorHeaders })
    assert.equal(rootRedirect.status, 302)
    assert.equal(rootRedirect.headers.get('location'), '/catalog')

    const catalogHtml = await (await app.request('/catalog/hogql', { headers: actorHeaders })).text()
    assert.ok(catalogHtml.includes('Tracked'))
    assert.ok(catalogHtml.includes('Rescan HogQL'))
    assert.ok(catalogHtml.includes('SRF-HQL-0151'))

    const track = '/api/domains/hogql/track'
    assert.equal((await post(track, '{}', { origin: 'https://evil.example' })).status, 403)
    assert.equal((await post(track, '{}', { 'content-type': 'text/plain' })).status, 415)
    const trackRes = await post(track)
    assert.equal(trackRes.status, 200)
    const trackBody = (await trackRes.json()) as {
        domain: { slug: string; tracked: boolean }
        enqueued: Array<{ queue: string }>
    }
    assert.equal(trackBody.domain.tracked, true)
    assert.equal(trackBody.enqueued.filter((j) => j.queue === 'crawl_behavior').length, 2)
    assert.equal(trackBody.enqueued.filter((j) => j.queue === 'compile_reference').length, 1)
})

test('a draft must apply at the bound commit, cite eligible facts and keep IDs private', async (t) => {
    const f = await approvedDomain(t)
    const { app, sql, git, fixture } = f
    await f.post('/api/domains/hogql/track')
    const draft = {
        domain_slug: 'hogql',
        target_path: docsPath,
        target_sha: fixture.sha2,
        fact_codes: ['SRF-HQL-0151', 'SRF-HQL-0913'],
        patch_diff: patch(docsLine, 'arrayReverseSort accepts one or two arguments.'),
        pr_brief_md: 'Clarify the SQL function signature.',
    }
    const save = (changes: Partial<typeof draft>) =>
        verifyAndSettleDocChange(sql, { ...draft, ...changes }, 'editor@example.org', null, git)
    await assert.rejects(save({ fact_codes: ['SRF-HQL-0151', 'SRF-HQL-9999'] }), /unknown or non-active/)
    await assert.rejects(save({}), /confirmed documentation gap/)
    await recordGap(f, 'SRF-HQL-0151')
    await assert.rejects(save({ patch_diff: '+ <!-- facts: SRF-HQL-0151 -->' }), /unified diff/)
    await assert.rejects(save({ patch_diff: patch('Wrong original content', 'Correction') }), /apply --check/)
    await assert.rejects(save({ target_sha: fixture.sha1 }), /bound docs commit/)
    await assert.rejects(save({ patch_diff: patch(docsLine, '<!-- facts: SRF-HQL-0151 -->') }), /private identifiers/)
    await assert.rejects(save({ pr_brief_md: 'Correct SRF-HQL-0151' }), /private identifiers/)
    await assert.rejects(save({}), /running draft worker/)
    await f.jobs.pausePool(false)
    await f.jobs.stop()
    const docFix = await draftThroughQueue(
        sql,
        git,
        draft.fact_codes,
        docsLine,
        'arrayReverseSort accepts one or two arguments.'
    )
    assert.deepEqual(docFix.fact_codes, draft.fact_codes)
    assert.equal(docFix.patch_diff.trimEnd(), draft.patch_diff.replace('@@ -1 +1 @@', '@@ -1,1 +1,1 @@').trimEnd())
    assert.equal(docFix.pr_url, null)
    assert.equal((await sql.query('select * from doc_changes')).rows.length, 1)

    const fixHtml = await (await app.request(`/catalog/hogql/fixes/${docFix.id}`, { headers: actorHeaders })).text()
    assert.ok(fixHtml.includes('Docs fix · HogQL'))
    assert.ok(fixHtml.includes('contents/docs/sql/clickhouse-functions.mdx'))
    assert.doesNotMatch(fixHtml, /Fact-verified patch|Unbacked claims 0/)
    assert.match(fixHtml, /arrayReverseSort accepts one or two arguments/)
})

test('queue, sync and proposals expose only authorized controls', async (t) => {
    const { app } = await approvedDomain(t)

    const queueHtml = await (await app.request('/queue', { headers: actorHeaders })).text()
    assert.ok(queueHtml.includes('Resume queue'))
    assert.ok(queueHtml.includes('Run next'))
    assert.ok(queueHtml.includes('Domain: All'))
    assert.ok(queueHtml.includes('Triggered From'))
    assert.ok(!queueHtml.includes('1. Platform Workflows'))

    const syncUnauth = await app.request('/sync')
    assert.equal(syncUnauth.status, 401)
    const syncHtml = await (await app.request('/sync', { headers: actorHeaders })).text()
    assert.ok(syncHtml.includes('Sync main now'))
    assert.ok(syncHtml.includes('Recent Sync Ticks'))

    // In-app /guide route is removed; operator docs live in facts-library/README.md.
    assert.equal((await app.request('/guide', { headers: actorHeaders })).status, 404)

    const proposalsHtml = await (await app.request('/proposals?status=active', { headers: actorHeaders })).text()
    assert.ok(proposalsHtml.includes('D-010 · HogQL ClickHouse Functions'))
    assert.match(proposalsHtml, /Match any · Path .*arrays\.py, .*strings\.py/)
    assert.match(proposalsHtml, /Labels platform \/ hogql/)
})

test('tracking without a model compiles existing facts and avoids a failed job per surface', async (t) => {
    const f = await trackedFixture(t, ['hogql'], false)
    await f.jobs.pausePool(true)
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...extract, labels: ['hogql'] })
    const result = await f.post('/api/domains/hogql/track')
    assert.equal(result.status, 200)
    const scheduled = await f.jobs.listRecent()
    assert.deepEqual(
        scheduled.map((j) => j.queue),
        ['compile_reference']
    )
    assert.match(await f.page('/catalog/hogql'), /Rescan HogQL/)
})
