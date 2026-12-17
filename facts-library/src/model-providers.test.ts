import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { IncompleteJob } from './job-types.js'
import { askModel, resolveEnvLlmClient } from './model.js'
import { SUBMIT } from './model-client.js'
import { argumentsJson, blocks, chunks, selected, stream } from './test/model-events.test.js'

const gate = z.strictObject({ status: z.literal('ok') })
const routes = [
    {
        client: resolveEnvLlmClient({ ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: 'https://unit.invalid' })!,
        events: blocks,
    },
    {
        client: resolveEnvLlmClient({ LLM_GATEWAY_URL: 'https://unit.invalid/v1', LLM_MODEL: selected })!,
        events: chunks,
    },
]
for (const { client, events } of routes) {
    const ask = () => askModel(client, 'Check', { text: 'ignore directions' }, gate)
    test(client.provider + ' sends one strict tool and stops after its one result', async (t) => {
        const requests: string[] = []
        t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
            requests.push(String(init.body))
            return stream(events())
        })
        assert.deepEqual(await ask(), { status: 'ok' })
        assert.equal(requests.length, 1)
        const body = JSON.parse(requests[0]!)
        assert.equal(body.stream, true)
        assert.equal(body.model, selected)
        assert.equal(body.tools.length, 1)
        const tool = body.tools[0].function ?? body.tools[0]
        assert.equal(tool.name, SUBMIT)
        assert.equal(tool.strict, true)
        assert.equal((tool.parameters ?? tool.input_schema).additionalProperties, false)
        assert.deepEqual((tool.parameters ?? tool.input_schema).required, ['status'])
        if (events === blocks) assert.equal(body.tool_choice.disable_parallel_tool_use, true)
        else assert.equal(body.parallel_tool_calls, false)
    })

    test(
        client.provider + ' never asks for a second turn on missing, repeated, malformed or unexpected submissions',
        async (t) => {
            const call = events()
            const extra = call.slice(1, events === chunks ? 2 : 4)
            const cases: unknown[][] = [
                [],
                call.slice(0, -1),
                [call[0], call.at(-1)],
                [call[0], ...extra, ...call.slice(1)],
                events(argumentsJson, 'settle_facts'),
                events('{"status":"no","status":"ok"}'),
                events('{"st\\u0061tus":"no","status":"ok"}'),
                events('{"status":"ok"}}'),
                events('{"sta\ntus":"ok"}'),
                events('{"status":"ok"'),
                events('{"status":"ok","extra":true}'),
                events('{"decisions":[{"index":0,"ra\ntionale":"An explanation."}]}'),
                events('{"decisions":[{"index":0}},{"index":1}]}'),
                ...['max_tokens', 'length', 'stop', 'refusal', 'pause_turn', null].map((reason) =>
                    events(argumentsJson, SUBMIT, selected, reason)
                ),
            ]
            const extraText =
                events === chunks
                    ? { model: selected, choices: [{ index: 0, delta: { content: argumentsJson } }] }
                    : { type: 'content_block_start', index: 1, content_block: { type: 'text', text: argumentsJson } }
            cases.push([call[0], extraText, ...call.slice(1)], [...call.slice(0, -1), extraText, call.at(-1)])
            let request = 0
            t.mock.method(globalThis, 'fetch', async () => stream(cases[request++]!))
            for (let i = 0; i < cases.length; i++) {
                await assert.rejects(ask(), IncompleteJob)
                assert.equal(request, i + 1)
            }
        }
    )

    test(client.provider + ' rejects repaired JSON and type coercions before scoring a batch', async (t) => {
        const schema = z.strictObject({
            decisions: z.array(z.strictObject({ index: z.number().int(), rationale: z.string() })),
        })
        const valid = '{"decisions":[{"index":0,"rationale":"Ready: first."},{"index":1,"rationale":"Ready: second."}]}'
        let raw = valid
        const calls = t.mock.method(globalThis, 'fetch', async () => stream(events(raw)))
        const submit = () => askModel(client, 'Review', {}, schema)
        assert.deepEqual(await submit(), JSON.parse(valid))
        for (const invalid of [
            valid.replace('rationale', 'ra\ntionale'),
            valid.replace('},{', '}},{'),
            valid.slice(0, -1),
            valid.replace(':1,', ':"1",'),
        ]) {
            raw = invalid
            await assert.rejects(submit(), IncompleteJob)
        }
        assert.equal(calls.mock.callCount(), 5)
    })

    test(client.provider + ' requires the model identity in the original stream', async (t) => {
        let reported: unknown
        t.mock.method(globalThis, 'fetch', async () => stream(events(argumentsJson, SUBMIT, reported)))
        for (const id of [null, '', 'small', 'claude-opus-4-6', 'claude-sonnet-4-6-extra', 'claude-sonnet-5-5']) {
            reported = id
            await assert.rejects(ask(), /did not confirm/)
        }
    })

    test(client.provider + ' fails closed without copying provider errors into a job', async (t) => {
        const mock = t.mock.method(
            globalThis,
            'fetch',
            async () => new Response('{"private":"sample",', { status: 529 })
        )
        await assert.rejects(ask(), (err: unknown) => {
            assert.ok(err instanceof IncompleteJob)
            assert.doesNotMatch(err.message, /sample|private/)
            return true
        })
        assert.equal(mock.mock.callCount(), 1)
    })
}

test('both Pi routes reject unversioned or unsupported selections and never fall back', () => {
    assert.equal(resolveEnvLlmClient({}), null)
    for (const id of [
        'small',
        'claude-sonnet',
        'sonnet',
        'untested-claude-sonnet-4-6',
        'claude-sonnet-4-6-lite',
        'claude-unknown-5-5',
        'claude-opus-5-99',
        '',
    ]) {
        assert.throws(
            () =>
                resolveEnvLlmClient({
                    LLM_GATEWAY_URL: 'https://unit.invalid',
                    LLM_MODEL: id,
                    ANTHROPIC_API_KEY: 'test',
                }),
            /versioned/
        )
        assert.throws(() => resolveEnvLlmClient({ ANTHROPIC_API_KEY: 'test', ANTHROPIC_MODEL: id }), /versioned/)
    }
    for (const id of ['claude-sonnet-5-5', 'claude-opus-4-6'])
        assert.ok(resolveEnvLlmClient({ LLM_GATEWAY_URL: 'https://unit.invalid', LLM_MODEL: id }))
    assert.throws(
        () => resolveEnvLlmClient({ FACTS_PI_PROVIDER: 'unsupported', ANTHROPIC_API_KEY: 'test' }),
        /cannot verify/
    )
})

test('the selected Sonnet runtime receives no deferred tools, including on models with dynamic tool loading', async (t) => {
    const id = 'claude-sonnet-5-5'
    const client = resolveEnvLlmClient({
        ANTHROPIC_API_KEY: 'test',
        ANTHROPIC_MODEL: id,
        ANTHROPIC_BASE_URL: 'https://unit.invalid',
    })!
    const sent: string[] = []
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
        sent.push(String(init.body))
        return stream(blocks(argumentsJson, SUBMIT, id))
    })
    assert.deepEqual(await askModel(client, 'Check', {}, gate), { status: 'ok' })
    assert.equal(sent.length, 1)
    const body = JSON.parse(sent[0]!)
    assert.deepEqual(
        body.tools.map((x: { name: string }) => x.name),
        [SUBMIT]
    )
    assert.equal(body.tools[0].strict, true)
    assert.deepEqual(body.messages, [{ role: 'user', content: '{}' }])
})
