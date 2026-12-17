import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { IncompleteJob } from './job-types.js'
import { askModel, resolveEnvLlmClient } from './model.js'

const gate = z.strictObject({ status: z.literal('ok') })
const answer = '{"status":"ok"}'
const gateway = resolveEnvLlmClient({ LLM_GATEWAY_URL: 'https://unit.invalid/v1', LLM_MODEL: 'test' })!
const anthropic = resolveEnvLlmClient({ ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: 'https://unit.invalid' })!
const gemini = resolveEnvLlmClient({ GEMINI_API_KEY: 'test' })!
const text = { type: 'text', text: answer }

test('provider stop reasons prevent success even when truncated output happens to parse', async (t) => {
    const provider = { reply: {} }
    t.mock.method(globalThis, 'fetch', async () => Response.json(provider.reply))
    for (const stop_reason of ['max_tokens', 'pause_turn', 'refusal', null, undefined]) {
        provider.reply = { stop_reason, content: [text] }
        await assert.rejects(askModel(anthropic, 'Check', {}, gate), IncompleteJob)
    }
    for (const finish_reason of ['length', 'content_filter', null, undefined]) {
        provider.reply = { choices: [{ finish_reason, message: { content: answer } }] }
        for (const model of [gateway, gemini]) await assert.rejects(askModel(model, 'Check', {}, gate), IncompleteJob)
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
        provider.reply = { choices: [{ finish_reason: 'stop', message }] }
        await assert.rejects(askModel(gateway, 'Check', {}, gate), IncompleteJob)
    }
    for (const content of [
        [],
        [text, { type: 'tool_use' }],
        [text, { type: 'tool_use', id: 'a', name: 'list_decisions', input: {} }],
    ]) {
        provider.reply = { stop_reason: 'end_turn', content }
        await assert.rejects(askModel(anthropic, 'Check', {}, gate), IncompleteJob)
    }
    provider.reply = { choices: [{ finish_reason: 'tool_calls', message: { content: answer } }] }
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
        if (url.endsWith('/v1/messages')) return Response.json({ stop_reason: 'end_turn', content: [text] })
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: answer } }] })
    })
    for (const model of [anthropic, gateway, gemini]) {
        assert.deepEqual(await askModel(model, 'Check', {}, gate), { status: 'ok' })
    }
    assert.equal(calls, 4)
    assert.equal(resolveEnvLlmClient({}), null)
})
