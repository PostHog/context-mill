import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { registerJobHandlers } from './agent.js'
import { settleBindings, getBindings } from './bindings.js'
import { IncompleteJob, type JobHandlerContext } from './jobs.js'
import type { LlmClient } from './model.js'
import { enqueueRechecks, recheckClaim } from './recheck.js'
import {
    actor,
    behavior,
    bindFixture,
    docsLine,
    docsPath,
    extract,
    reverse,
    run,
    trackedFixture,
} from './test/catalog-fixture.test.js'

const ctx: JobHandlerContext = { runId: 1, signal: new AbortController().signal, setStep: async () => {} }
const response = (input: string, n: number) => ({
    judgments: JSON.parse(input)
        .hits.slice(0, n)
        .map(({ line }: { line: number }, index: number) => ({
            index,
            start_line: line,
            end_line: line,
            verdict: 'supports',
            rationale: 'This page now documents the argument range.',
        })),
})

async function changedGuide(t: TestContext, lines = 1) {
    const f = await trackedFixture(t)
    const { fixture, sql, git } = f
    const labels = ['hogql']
    await f.settle({ ...reverse, labels }, { ...behavior, labels }, { ...extract, labels })
    await settleBindings(
        sql,
        git,
        {
            code: behavior.code,
            source_sha: fixture.sha2,
            docs_sha: fixture.sha2,
            query: 'reverse sort',
            aliases: ['arrayReverseSort'],
            miss_reason: 'This guide omits the argument range.',
            bindings: [
                {
                    path: docsPath,
                    line: 1,
                    excerpt: docsLine,
                    verdict: 'unrelated',
                    rationale: 'Names the function only.',
                },
            ],
        },
        actor
    )
    writeFileSync(join(fixture.dir, docsPath), 'arrayReverseSort accepts one or two arguments.\n'.repeat(lines))
    run(fixture.dir, 'add', docsPath)
    run(fixture.dir, 'commit', '-qm', 'clarify arguments')
    const docs = run(fixture.dir, 'rev-parse', 'HEAD')
    await bindFixture(sql, fixture.sha2, docs)
    return { ...f, docs }
}

test('sync rechecks a changed docs claim by its saved alias without crawling its neighbors', async (t) => {
    const { sql, git, jobs, tools, fixture, docs } = await changedGuide(t)
    const requests: string[] = []
    const client: LlmClient = {
        provider: 'mock',
        async complete({ input }) {
            requests.push(input)
            return response(input, 1)
        },
    }
    registerJobHandlers(jobs, { sql, git, tools, llmClient: client })
    await jobs.enqueue('replay_diffs', { to_sha: fixture.sha2 }, actor)
    await jobs.stop()
    const rows = await jobs.listRecent()
    const work = rows.filter((j) => j.queue === 'crawl_behavior')
    assert.equal(work.length, 1)
    assert.equal(work[0]!.status, 'completed', work[0]!.error ?? '')
    assert.equal(work[0]!.payload.recheck_code, behavior.code)
    assert.equal(work[0]!.payload.surface_code, undefined)
    assert.equal(work[0]!.payload.docs_sha, docs)
    assert.equal(requests.length, 1)
    assert.match(requests[0]!, /arrayReverseSort accepts/)
    assert.ok(!rows.some((j) => j.queue === 'draft_docs_fix'))
    const checked = await getBindings(sql, behavior.code)
    assert.equal(checked.check?.docs_sha, docs)
    assert.deepEqual(checked.check?.aliases, ['arrayReverseSort'])
    assert.equal(checked.bindings[0]?.verdict, 'supports')
})

test('an incomplete second page preserves prior judgments and cannot auto-requeue forever', async (t) => {
    const { sql, git, jobs, tools, fixture } = await changedGuide(t, 16)
    let requests = 0
    registerJobHandlers(jobs, {
        sql,
        git,
        tools,
        llmClient: {
            provider: 'mock',
            async complete({ input }) {
                return response(input, ++requests === 1 ? 15 : 0)
            },
        },
    })
    await jobs.enqueue('replay_diffs', { to_sha: fixture.sha2 }, actor)
    await jobs.stop()
    const [job] = await jobs.listRecent(1, { queue: 'crawl_behavior' })
    assert.equal(job?.status, 'incomplete')
    assert.equal(requests, 2)
    assert.equal(await enqueueRechecks(sql, jobs, actor), 0)
    const checked = await getBindings(sql, behavior.code)
    assert.equal(checked.check?.docs_sha, fixture.sha2)
    assert.equal(checked.bindings[0]?.verdict, 'unrelated')
    assert.equal(
        (await sql.query('select docs_stale from facts where code=$1', [behavior.code])).rows[0]?.docs_stale,
        true
    )
})

test('a changed source, tampered parent pin or concurrent edits block rechecks', async (t) => {
    const { sql, git, fixture, docs } = await changedGuide(t)
    let calls = 0
    const client: LlmClient = {
        provider: 'mock',
        async complete({ input }) {
            calls++
            await bindFixture(sql, fixture.sha2, fixture.sha2)
            return response(input, 1)
        },
    }
    const check = (p = {}) => recheckClaim(sql, git, client, 'hogql', behavior.code, ctx, p)
    await assert.rejects(check({ source_sha: fixture.sha1 }), IncompleteJob)
    await assert.rejects(check({ docs_sha: fixture.sha2 }), IncompleteJob)
    assert.equal(calls, 0)
    await assert.rejects(check(), /changed during review/)
    await bindFixture(sql, fixture.sha2, docs)
    await sql.query('update fact_pins set quote=$1 where fact_id=(select id from facts where code=$2)', [
        'fake',
        reverse.code,
    ])
    await assert.rejects(check(), /quote mismatch/)
    assert.equal(calls, 1)
})

test('only changed behaviors under current tracked surfaces can queue source extraction', async (t) => {
    const { jobs, sql } = await changedGuide(t)
    await jobs.pausePool(true)
    await sql.query('update facts set needs_recheck=true where code=any($1::text[])', [[behavior.code, reverse.code]])
    assert.equal(await enqueueRechecks(sql, jobs, actor), 0)
    await sql.query('update facts set needs_recheck=false where code=$1', [reverse.code])
    await sql.query('update labels set tracked=false')
    assert.equal(await enqueueRechecks(sql, jobs, actor), 0)
    await sql.query('update labels set tracked=true')
    assert.equal(await enqueueRechecks(sql, jobs, actor), 1)
    const [job] = await jobs.listRecent(1, { queue: 'crawl_behavior' })
    assert.equal(job?.payload.surface_code, reverse.code)
    assert.equal(job?.payload.recheck_code, undefined)
})

test('no match after a change stays unverified, never an automatic miss or a draft', async (t) => {
    const { sql, git, jobs, tools, fixture } = await changedGuide(t, 0)
    registerJobHandlers(jobs, { sql, git, tools, llmClient: null })
    await jobs.enqueue('replay_diffs', { to_sha: fixture.sha2 }, actor)
    await jobs.stop()
    const [job] = await jobs.listRecent(1, { queue: 'crawl_behavior' })
    assert.equal(job?.status, 'incomplete')
    assert.equal(job?.result?.total, 0)
    assert.equal(job?.result?.status, 'unknown')
    assert.equal((await getBindings(sql, behavior.code)).check?.miss_reason, null)
    assert.equal((await jobs.listRecent(1, { queue: 'draft_docs_fix' })).length, 0)
})
