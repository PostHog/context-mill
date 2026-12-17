import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { IncompleteJob } from './job-types.js'
import { askModel, resolveEnvLlmClient } from './model.js'

const gate = z.strictObject({ status: z.literal('ok') })
const answer = '{"status":"ok"}'
const selected = 'claude-sonnet-4-6'
const gateway = resolveEnvLlmClient({ LLM_GATEWAY_URL: 'https://unit.invalid/v1', LLM_MODEL: selected })!
const anthropic = resolveEnvLlmClient({ ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: 'https://unit.invalid' })!
const text = { type: 'text', text: answer }

test('provider stop reasons prevent success even when truncated output happens to parse', async (t) => {
    const provider = { reply: {} }
    t.mock.method(globalThis, 'fetch', async () => Response.json(provider.reply))
    for (const stop_reason of ['max_tokens', 'pause_turn', 'refusal', null, undefined]) {
        provider.reply = { model: selected, stop_reason, content: [text] }
        await assert.rejects(askModel(anthropic, 'Check', {}, gate), IncompleteJob)
    }
    for (const finish_reason of ['length', 'content_filter', null, undefined]) {
        provider.reply = { model: selected, choices: [{ finish_reason, message: { content: answer } }] }
        await assert.rejects(askModel(gateway, 'Check', {}, gate), IncompleteJob)
    }
})

test('unexpected or truncated provider blocks never become tool calls with guessed arguments', async (t) => {
    const provider = { reply: {} }
    t.mock.method(globalThis, 'fetch', async () => Response.json(provider.reply))
    for (const message of [
        { content: null },
        { content: '' },
        { content: answer, refusal: 'declined' },
        { content: answer, tool_calls: [{ id: 'a', function: { name: 'list_decisions', arguments: '{"a":' } }] },
    ]) {
        provider.reply = { model: selected, choices: [{ finish_reason: 'stop', message }] }
        await assert.rejects(askModel(gateway, 'Check', {}, gate), IncompleteJob)
    }
    for (const content of [
        [],
        [text, { type: 'tool_use' }],
        [text, { type: 'tool_use', id: 'a', name: 'list_decisions', input: {} }],
    ]) {
        provider.reply = { model: selected, stop_reason: 'end_turn', content }
        await assert.rejects(askModel(anthropic, 'Check', {}, gate), IncompleteJob)
    }
    provider.reply = { model: selected, choices: [{ finish_reason: 'tool_calls', message: { content: answer } }] }
    await assert.rejects(askModel(gateway, 'Check', {}, gate), IncompleteJob)
})

test('malformed HTTP bodies fail without copying private content into a job error', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('{"private":"sample",'))
    for (const model of [gateway, anthropic])
        await assert.rejects(askModel(model, 'Check', {}, gate), (err: unknown) => {
            assert.ok(err instanceof IncompleteJob)
            assert.doesNotMatch(err.message, /private|sample/)
            return true
        })
})

test('model requests carry no tools and an Anthropic retry respects the same worker deadline', async (t) => {
    let calls = 0
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        calls++
        const body = JSON.parse(String(init.body))
        assert.equal('tools' in body, false)
        if (calls === 1) return new Response('', { status: 529, headers: { 'retry-after': '0.001' } })
        if (url.endsWith('/v1/messages'))
            return Response.json({ model: selected, stop_reason: 'end_turn', content: [text] })
        return Response.json({ model: selected, choices: [{ finish_reason: 'stop', message: { content: answer } }] })
    })
    for (const model of [anthropic, gateway]) {
        assert.deepEqual(await askModel(model, 'Check', {}, gate), { status: 'ok' })
    }
    assert.equal(calls, 3)
    assert.equal(resolveEnvLlmClient({}), null)
})

test('both routes reject unknown or unversioned selections and never fall back', () => {
    for (const id of [
        'small',
        'claude-sonnet',
        'sonnet',
        'untested-claude-sonnet-4-6',
        'claude-sonnet-4-6-lite',
        'claude-unknown-5-5',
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
    for (const id of ['claude-sonnet-5-5', 'claude-opus-4-6']) {
        assert.ok(resolveEnvLlmClient({ LLM_GATEWAY_URL: 'https://unit.invalid', LLM_MODEL: id }))
    }
})
test('a parseable response without the selected identity cannot be saved', async (t) => {
    let reported: string | undefined
    t.mock.method(globalThis, 'fetch', async () =>
        Response.json({
            model: reported,
            choices: [{ finish_reason: 'stop', message: { content: answer } }],
            stop_reason: 'end_turn',
            content: [text],
        })
    )
    for (const actual of [undefined, 'small', 'claude-opus-4-6', 'claude-sonnet-4-6-extra', 'claude-sonnet-5-5']) {
        reported = actual
        for (const client of [anthropic, gateway])
            await assert.rejects(askModel(client, 'Review', {}, gate), /did not confirm/)
    }
})
