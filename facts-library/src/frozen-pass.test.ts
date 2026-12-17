import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerJobHandlers } from './agent.js'
import { settleBindings } from './bindings.js'
import { classifyCandidates, scanScope } from './discovery.js'
import {
    actor,
    arraysPath,
    docsLine,
    docsPath,
    reverse,
    trackedFixture,
    type Fixture,
} from './test/catalog-fixture.test.js'

const slug = 'hogql'
const scope = {
    roots: [{ path: arraysPath, symbols: ['HOGQL_ARRAY_FUNCTIONS'], kind: 'hogql' as const, namespace: 'fn' }],
}
const vote = {
    key: 'hogql:fn:arraySort',
    disposition: 'public' as const,
    rationale: 'An operator believes this is a supported function.',
}

async function checkLocked(f: Fixture) {
    const { sql, git, fixture } = f
    const sha = fixture.sha2
    const before = await sql.query('select code,summary from facts order by code')
    await assert.rejects(
        classifyCandidates(sql, git, { domain_slug: slug, source_sha: sha, decisions: [vote] }, actor),
        /Finish a discovery pass/
    )
    await assert.rejects(f.settle({ ...reverse, summary: 'Injected claim' }), /worker discovery/)
    await assert.rejects(
        settleBindings(
            sql,
            git,
            {
                code: reverse.code,
                source_sha: sha,
                docs_sha: sha,
                query: 'arrayReverseSort',
                bindings: [
                    {
                        path: docsPath,
                        line: 1,
                        excerpt: docsLine,
                        verdict: 'supports',
                        rationale: 'Attempted external opinion.',
                    },
                ],
            },
            actor
        ),
        /worker discovery/
    )
    assert.deepEqual((await sql.query('select code,summary from facts order by code')).rows, before.rows)
    assert.equal((await sql.query('select * from doc_checks')).rows.length, 0)
    assert.equal((await sql.query("select * from candidates where disposition<>'pending'")).rows.length, 0)
}

test('the first discovery blocks manual writes while queued, running and after provider failure', async (t) => {
    const f = await trackedFixture(t)
    const { sql, git, jobs, tools } = f
    await f.settle(reverse)
    await scanScope(sql, git, slug, scope, actor)
    await jobs.pausePool(true)
    let unblock!: () => void
    let signal!: () => void
    const started = new Promise<void>((res) => (signal = res))
    const barrier = new Promise<void>((res) => (unblock = res))
    registerJobHandlers(jobs, {
        sql,
        git,
        tools,
        llmClient: {
            provider: 'fixture',
            async complete() {
                signal()
                await barrier
                throw new Error('Fixture provider unavailable')
            },
        },
    })
    assert.equal((await f.post('/api/domains/hogql/track')).status, 200)
    await checkLocked(f)
    await jobs.pausePool(false)
    await started
    try {
        await checkLocked(f)
    } finally {
        unblock()
    }
    await jobs.stop()
    assert.equal((await jobs.listRecent())[0]?.status, 'failed')
    await checkLocked(f)
    assert.equal((await sql.query('select * from discovery_passes')).rows.length, 0)
})

test('operator decisions cannot change the frozen population, including an abstention', async (t) => {
    const f = await trackedFixture(t)
    const { sql, git, jobs, tools } = f
    registerJobHandlers(jobs, {
        sql,
        git,
        tools,
        llmClient: {
            provider: 'fixture',
            async complete() {
                return {
                    decisions: [
                        {
                            index: 0,
                            public_name: null,
                            feature_flags: [],
                            is_plan_gated: false,
                            is_cloud_only: false,
                            disposition: 'internal',
                            rationale: 'Only called internally.',
                        },
                        {
                            index: 1,
                            public_name: null,
                            feature_flags: [],
                            is_plan_gated: false,
                            is_cloud_only: false,
                            disposition: 'pending',
                            rationale: 'No caller available.',
                        },
                    ],
                }
            },
        },
    })
    const job = await jobs.enqueue('discover_surfaces', { domain_slug: slug, classify: true, scope }, actor)
    await jobs.stop()
    const read = async () => JSON.parse(await f.page('/api/domains/' + slug + '/passes/' + job.id))
    const pass = await read()
    assert.deepEqual(
        pass.answers.map((r: { reason: string }) => r.reason),
        ['model', 'abstained']
    )
    await classifyCandidates(sql, git, { domain_slug: slug, source_sha: f.fixture.sha2, decisions: [vote] }, actor)
    assert.deepEqual(await read(), pass)
    const ledger = JSON.parse(await f.page('/api/domains/' + slug + '/lineage'))
    assert.equal(ledger.facts.length, 1)
    assert.equal(ledger.facts[0].approved_job_id, null)
    assert.equal(ledger.facts[0].decided_by, actor)
    await assert.rejects(sql.query("update discovery_passes set answers='[]'"), /immutable/)
    await assert.rejects(sql.query('delete from discovery_passes'), /immutable/)
})

test('a malformed response can be retried as a separate pass without rewriting a frozen answer', async (t) => {
    const f = await trackedFixture(t)
    const { sql, git, jobs, tools } = f
    let calls = 0
    registerJobHandlers(jobs, {
        sql,
        git,
        tools,
        llmClient: {
            provider: 'fixture',
            async complete({ input }) {
                ++calls
                if (calls === 1) return { text: '{"decisions":[{"index":0}}', toolCalls: [] }
                return {
                    decisions: [
                        {
                            index: 0,
                            public_name: JSON.parse(input).candidates[0].name,
                            feature_flags: [],
                            is_plan_gated: false,
                            is_cloud_only: false,
                            disposition: 'public',
                            rationale: 'Documented input to a report.',
                        },
                        {
                            index: 1,
                            public_name: null,
                            feature_flags: [],
                            is_plan_gated: false,
                            is_cloud_only: false,
                            disposition: 'pending',
                            rationale: 'No role information.',
                        },
                    ],
                }
            },
        },
    })
    const first = await jobs.enqueue('discover_surfaces', { domain_slug: slug, classify: true, scope }, actor)
    await jobs.stop()
    const read = async (id: number | string) => JSON.parse(await f.page('/api/domains/' + slug + '/passes/' + id))
    const before = await read(first.id)
    assert.deepEqual(
        before.answers.map((r: { reason: string }) => r.reason),
        ['rejected', 'rejected']
    )
    await jobs.start()
    const res = await f.post('/api/inventory/hogql/retry')
    assert.equal(res.status, 303)
    await jobs.stop()
    const second = (await jobs.listRecent())[0]!
    assert.notEqual(first.id, second.id)
    assert.deepEqual(await read(first.id), before)
    const retry = await read(second.id)
    assert.deepEqual(
        retry.answers.map((r: { reason: string }) => r.reason),
        ['model', 'abstained']
    )
    assert.equal((await sql.query('select * from facts')).rows.length, 0)
})
