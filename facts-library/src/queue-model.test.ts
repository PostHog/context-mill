import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type LlmClient } from './agent.js'
import { trackedFixture } from './test/catalog-fixture.test.js'

test('a live model request cannot invoke privileged actions through the worker', async (t) => {
    const { sql, jobs, tools, git, fixture } = await trackedFixture(t, ['test'])
    const { registerJobHandlers } = await import('./agent.js')
    const client: LlmClient = {
        provider: 'test',
        async complete(request) {
            assert.equal('tools' in request, false)
            return { text: '', toolCalls: [{ id: '1', name: 'upsert_decision', arguments: { status: 'active' } }] }
        },
    }
    registerJobHandlers(jobs, { sql, git, tools, llmClient: client })
    await jobs.enqueue(
        'discover_surfaces',
        {
            domain_slug: 'test',
            classify: true,
            scope: {
                roots: [
                    {
                        path: 'posthog/hogql/functions/clickhouse/arrays.py',
                        symbols: ['HOGQL_ARRAY_FUNCTIONS'],
                        kind: 'hogql',
                    },
                ],
            },
        },
        'operator'
    )
    await jobs.stop()
    const [job] = await jobs.listRecent()
    assert.equal(job?.status, 'incomplete')
    assert.equal((await sql.query('select 1 from decisions')).rows.length, 0)
    assert.equal((await sql.query("select 1 from candidates where disposition='pending'")).rows.length, 2)
    assert.equal((await sql.query('select source_sha from inventories')).rows[0]?.source_sha, fixture.sha2)
})

test('valid access suggestions remain visible for review and cannot create a public fact', async (t) => {
    const { sql, jobs, tools, git } = await trackedFixture(t, ['test'])
    const { registerJobHandlers } = await import('./agent.js')
    const client: LlmClient = {
        provider: 'test',
        async complete({ input }) {
            const { candidates } = JSON.parse(input)
            return {
                decisions: [0, 1].map((index) => ({
                    index,
                    public_name: candidates[index].name,
                    feature_flags: [],
                    is_plan_gated: false,
                    is_cloud_only: false,
                    disposition: 'public',
                    rationale: 'Invoked through a query',
                })),
            }
        },
    }
    registerJobHandlers(jobs, { sql, git, tools, llmClient: client })
    await jobs.enqueue(
        'discover_surfaces',
        {
            domain_slug: 'test',
            classify: true,
            scope: {
                roots: [
                    {
                        path: 'posthog/hogql/functions/clickhouse/arrays.py',
                        symbols: ['HOGQL_ARRAY_FUNCTIONS'],
                        kind: 'hogql',
                    },
                ],
            },
        },
        'editor'
    )
    await jobs.stop()
    assert.equal((await jobs.listRecent())[0]?.status, 'incomplete')
    const { rows } = await sql.query(
        "select identity from candidates where disposition='pending' and suggestion->>'key'=identity"
    )
    assert.equal(rows.length, 2)
    assert.equal((await sql.query('select id from facts')).rows.length, 0)
})
