import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyAndSettleDocChange } from './verify.js'
import {
    actor,
    behavior,
    docsLine,
    docsPath,
    headers,
    patch,
    recordGap,
    reverse,
    trackedFixture,
} from './test/catalog-fixture.test.js'
import { WORKER } from './lineage.js'
import { draftThroughQueue } from './test/draft-worker.test.js'

test('manual, fabricated and mismatched job IDs cannot create or reuse a ready draft', async (t) => {
    const f = await trackedFixture(t)
    const { sql, git, jobs } = f
    await f.settle(reverse, behavior)
    await recordGap(f, behavior.code)
    const text = 'Accept one or two arguments.'
    const input = {
        domain_slug: 'hogql',
        target_path: docsPath,
        target_sha: f.fixture.sha2,
        fact_codes: [behavior.code],
        patch_diff: patch(docsLine, text).replace('@@ -1 +1 @@', '@@ -1,1 +1,1 @@') + '\n',
        pr_brief_md: 'Correct the example.',
    }
    const save = (id: number | null, caller = WORKER) => verifyAndSettleDocChange(sql, input, caller, id, git)
    assert.ok(!f.tools.some((t) => t.name === 'settle_doc_change'))
    await assert.rejects(save(null, actor), /running draft worker/)
    await assert.rejects(save(123), /running job/)
    const request = await f.post(
        '/mcp',
        JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
                name: 'settle_doc_change',
                arguments: input,
            },
        })
    )
    assert.match(await request.text(), /unknown|not found/i)
    await jobs.pausePool(true)
    const unrelated = await jobs.enqueue('compile_reference', { domain_slug: 'hogql' }, actor)
    await assert.rejects(save(Number(unrelated.id)), /running job/)
    await assert.rejects(save(Number(unrelated.id), actor), /Only a worker/)
    await jobs.cancelJob(Number(unrelated.id))
    await jobs.pausePool(false)
    await jobs.stop()
    assert.equal((await sql.query('select id from doc_changes')).rows.length, 0)
    const genuine = await draftThroughQueue(sql, git, [behavior.code], docsLine, text)
    assert.equal(genuine.patch_diff, input.patch_diff)
    await assert.rejects(save(null, actor), /running draft worker/)
    await assert.rejects(save(Number(genuine.job_run_id)), /running job/)
    assert.equal((await sql.query('select id from doc_changes')).rows.length, 1)
    const spoof = await f.app.request('/mcp', {
        method: 'POST',
        headers: { ...headers, 'x-auth-request-email': WORKER },
        body: '{}',
    })
    assert.equal(spoof.status, 403)
})

test('the same patch cannot reuse a worker record whose receipt no longer matches', async (t) => {
    const f = await trackedFixture(t)
    await f.settle(reverse, behavior)
    await recordGap(f, behavior.code)
    const create = () => draftThroughQueue(f.sql, f.git, [behavior.code], docsLine, 'Use the documented arguments.')
    const actual = await create()
    const url = '/catalog/hogql/fixes/' + actual.id
    assert.match(await f.page(url), /Copy patch/)
    await f.sql.query("update job_runs set result=result-'digest' where id=$1", [actual.job_run_id])
    const blocked = await f.page(url)
    assert.doesNotMatch(blocked, /Copy patch|Use the documented arguments/)
    assert.match(blocked, /originating worker output/)
    await assert.rejects(create(), /no matching completed worker job/)
    assert.equal((await f.sql.query('select id from doc_changes')).rows.length, 1)
})
