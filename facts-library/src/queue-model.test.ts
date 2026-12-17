import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentConfigError, type LlmClient, buildAnthropicMessages, runAgentToolLoop } from './agent.js'
import { trackedFixture } from './test/catalog-fixture.test.js'

test('a missing model fails, a configured model can use read-only tools', async (t) => {
    const { tools } = await trackedFixture(t, ['test'])
    await assert.rejects(
        runAgentToolLoop({
            client: null,
            tools,
            systemPrompt: 'sys',
            userPrompt: 'usr',
            actor: 'agent@example.org',
        }),
        AgentConfigError
    )

    let turn = 0
    const mockClient: LlmClient = {
        provider: 'mock',
        async complete() {
            turn += 1
            if (turn === 1) {
                return {
                    text: '',
                    toolCalls: [{ id: 'c1', name: 'list_decisions', arguments: { status: 'active' } }],
                }
            }
            return { text: 'done', toolCalls: [] }
        },
    }
    const loopResult = await runAgentToolLoop({
        client: mockClient,
        tools,
        systemPrompt: 'sys',
        userPrompt: 'usr',
        actor: 'agent@example.org',
    })
    assert.equal(loopResult.turns, 2)
    assert.equal(loopResult.toolCallsExecuted, 1)
    assert.equal(loopResult.finalText, 'done')
})

test('Anthropic tool results from parallel calls share one user message', () => {
    const built = buildAnthropicMessages([
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'go' },
        {
            role: 'assistant',
            content: '',
            toolCalls: [
                { id: 't1', name: 'list_decisions', arguments: {} },
                { id: 't2', name: 'query_facts', arguments: {} },
            ],
        },
        { role: 'tool', toolCallId: 't1', content: '{"count":0}' },
        { role: 'tool', toolCallId: 't2', content: '{"count":0}' },
    ])
    assert.equal(built.system, 'sys')
    assert.equal(built.anthropicMessages.length, 3)
    assert.equal(built.anthropicMessages[2]!.role, 'user')
    const toolBlocks = built.anthropicMessages[2]!.content as Array<{ type: string; tool_use_id: string }>
    assert.equal(toolBlocks.length, 2)
    assert.equal(toolBlocks[0]!.tool_use_id, 't1')
    assert.equal(toolBlocks[1]!.tool_use_id, 't2')
})

test('a live model request cannot invoke privileged actions through the worker', async (t) => {
    const { sql, jobs, tools, git, fixture } = await trackedFixture(t, ['test'])
    const { registerJobHandlers } = await import('./agent.js')
    const client: LlmClient = {
        provider: 'test',
        async complete({ tools }) {
            assert.deepEqual(tools, [])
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
        async complete({ tools }) {
            assert.equal(tools.length, 0)
            return {
                text: JSON.stringify({
                    decisions: [0, 1].map((index) => ({
                        index,
                        disposition: 'public',
                        rationale: 'Invoked through a query',
                    })),
                }),
                toolCalls: [],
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
