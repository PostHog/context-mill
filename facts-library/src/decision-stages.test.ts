import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from './app.js'
import { migrate, wrapPglite } from './db.js'
import { DecisionTargetSchema, DecisionTriggersSchema, evaluateDecisions, type DecisionRow } from './decisions.js'
import { createInProcessScheduler } from './jobs.js'

const rule = {
    id: 'D-310',
    title: 'Inspect alternate launchers',
    kind: 'rule',
    scope_summary: 'Look for menu items and keyboard shortcuts.',
} as const

test('a stage boundary applies before other triggers, overrides and the cold-start catalog', () => {
    for (const extra of [
        {},
        { always: true },
        { labels: ['ui'] },
        { labels: ['ui'], paths: ['editor.ts'], match: 'all' },
    ]) {
        const decision: DecisionRow = {
            ...rule,
            status: 'active',
            priority: 50,
            updated_at: '',
            updated_by: 'reviewer',
            body_md: '',
            triggers: DecisionTriggersSchema.parse({ stages: ['actions', 'review'], ...extra }),
            apply: { set_exposure: 'staff_only' },
        }
        const resolve = (stage?: string, labels = ['ui']) =>
            evaluateDecisions(DecisionTargetSchema.parse({ stage, labels, paths: ['editor.ts'] }), [decision])
        for (const stage of ['actions', 'review']) assert.equal(resolve(stage).applied.exposure, 'staff_only')
        if (extra.labels) assert.deepEqual(resolve('actions', []).matched, [])
        for (const stage of [undefined, 'intake', 'scope', 'interfaces', 'evidence']) {
            const result = resolve(stage)
            assert.deepEqual(result.matched, [])
            assert.deepEqual(result.catalog, [])
            assert.equal(result.applied.exposure, undefined)
        }
    }
})

test('MCP stores stage triggers and still requires the selected label and path', async (t) => {
    const sql = wrapPglite(new PGlite())
    t.after(() => sql.close())
    await migrate(sql)
    const jobs = createInProcessScheduler(sql)
    const app = createApp({ sql, jobs, auth: { nodeEnv: 'development', devEmail: 'reader@example.invalid' } })
    const call = async (name: string, args: object) => {
        const response = await app.request('/mcp', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        })
        assert.equal(response.status, 200)
        return ((await response.json()) as { result: { isError?: boolean; structuredContent?: unknown } }).result
    }
    const save = (triggers: object) => call('upsert_decision', { ...rule, status: 'active', triggers })
    for (const stages of [[], ['typo']]) {
        assert.equal((await save({ stages, labels: ['ui'] })).isError, true)
    }
    assert.equal((await call('resolve_decisions', { stage: 'typo' })).isError, true)
    assert.deepEqual((await sql.query('select id from decision_revisions')).rows, [])

    const stages = ['actions']
    const target = { stage: 'actions', labels: ['ui'], paths: ['editor.ts'] }
    assert.equal((await save({ stages })).isError, undefined)
    const resolve = async (input: object) =>
        (await call('resolve_decisions', input)).structuredContent as {
            matched: { id: string }[]
            catalog: { id: string }[]
        }
    assert.equal((await resolve({ stage: 'actions' })).matched[0]?.id, rule.id)
    assert.equal((await save({ stages, labels: ['ui'], paths: ['editor.ts'], match: 'all' })).isError, undefined)
    assert.equal((await resolve(target)).matched[0]?.id, rule.id)
    for (const miss of [{ labels: [] }, { paths: [] }]) {
        const result = await resolve({ ...target, ...miss })
        assert.deepEqual(result.matched, [])
        assert.equal(result.catalog[0]?.id, rule.id)
    }
    assert.deepEqual((await resolve({ ...target, stage: 'scope' })).catalog, [])
    assert.match(await (await app.request('/decisions')).text(), /stages:actions/)
    const legacy = { ...rule, id: 'D-311', status: 'active', triggers: { labels: ['ui'] } }
    assert.equal((await call('upsert_decision', legacy)).isError, undefined)
    for (const input of [{ labels: ['ui'] }, { ...target, stage: 'review' }]) {
        assert.deepEqual(
            (await resolve(input)).matched.map((m) => m.id),
            [legacy.id]
        )
    }
    assert.deepEqual(await jobs.listRecent(), [])
})
