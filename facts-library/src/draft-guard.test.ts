import { migrate } from './db.js'
import { draftThroughQueue } from './test/draft-worker.test.js'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { settleBindings } from './bindings.js'
import {
    actor,
    behavior,
    docsLine,
    docsPath,
    extract,
    patch,
    recordGap,
    reverse,
    trackedFixture,
} from './test/catalog-fixture.test.js'
import { verifyAndSettleDocChange, verifyAndSettleDocSection } from './verify.js'

async function draftFixture(t: TestContext) {
    const f = await trackedFixture(t)
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    const request = { domain_slug: 'hogql', fact_codes: [behavior.code], target_path: docsPath }
    const save = (replacement: string, brief = '', end = '\n') =>
        verifyAndSettleDocChange(
            f.sql,
            {
                ...request,
                target_sha: f.fixture.sha2,
                patch_diff: patch(docsLine, replacement).replaceAll('\n', end) + end,
                pr_brief_md: brief,
            },
            actor,
            null,
            f.git
        )
    return { ...f, request, save }
}

test('staff-only markers cannot reach queue notes, public Markdown, patches, or handoff text', async (t) => {
    const f = await draftFixture(t)
    await recordGap(f, behavior.code)
    await f.settle({ ...extract, labels: ['hogql'], internal_name: 'HiddenCanaryTag', exposure: 'staff_only' })
    const marker = 'hidden\u200bCanaryTAG'
    await assert.rejects(f.save('Use _HiddenCanaryTag_'), /restricted name/)
    await assert.rejects(f.save('Use **Hidden**CanaryTag'), /restricted name/)
    await assert.rejects(f.save('Use ' + marker), /restricted name/)
    await assert.rejects(f.save('Accepts two arguments', marker), /restricted name/)
    await assert.rejects(
        verifyAndSettleDocSection(f.sql, {
            domain_slug: 'hogql',
            section_key: 'review',
            section_kind: 'facts',
            position: 1,
            source_sha: f.fixture.sha2,
            heading: 'Arguments',
            body_md: marker + '\n<!-- facts: ' + behavior.code + ' -->',
        }),
        /restricted name/
    )
    assert.equal((await f.post('/api/doc-fixes', JSON.stringify({ ...f.request, note: marker }))).status, 422)
    assert.equal((await f.jobs.listRecent()).length, 0)
    assert.equal((await f.sql.query('select id from doc_changes')).rows.length, 0)
    assert.equal((await f.sql.query('select id from doc_sections')).rows.length, 0)
})

test('simultaneous retries and equivalent line endings keep one local draft and one set of citations', async (t) => {
    const f = await draftFixture(t)
    await recordGap(f, behavior.code)
    const body = 'arrayReverseSort accepts one or two arguments.'
    const run = () => draftThroughQueue(f.sql, f.git, [behavior.code], docsLine, body)
    await assert.rejects(f.save(body), /running draft worker/)
    const [a, b] = await Promise.all([run(), run()])
    assert.equal(a.id, b.id)
    await assert.rejects(f.save(body, '', '\r\n'), /running draft worker/)
    assert.equal((await run()).id, a.id)
    await migrate(f.sql)
    assert.equal((await f.sql.query("select id from doc_changes where status='ready'")).rows.length, 1)
    assert.equal(a.pr_url, null)
    assert.deepEqual(a.fact_codes, [behavior.code])
})

test('a draft may fix only the page that contains the verified contradiction', async (t) => {
    const f = await draftFixture(t)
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
                    rationale: 'Seeded contradiction in this page for validation.',
                },
            ],
        },
        'reviewer@example.org'
    )
    const wrong = { ...f.request, target_path: 'contents/docs/sql/different.mdx' }
    assert.equal((await f.post('/api/doc-fixes', JSON.stringify(wrong))).status, 422)
    assert.equal(
        (await draftThroughQueue(f.sql, f.git, [behavior.code], docsLine, 'Correct the function arguments.'))
            .target_path,
        docsPath
    )
})
