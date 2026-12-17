import { SUBMIT } from '../model-client.js'

export const selected = 'claude-sonnet-4-6'
export const argumentsJson = '{"status":"ok"}'
export function blocks(raw = argumentsJson, name = SUBMIT, model: unknown = selected, stop: unknown = 'tool_use') {
    return [
        {
            type: 'message_start',
            message: {
                type: 'message',
                id: 'm',
                role: 'assistant',
                model,
                content: [],
                usage: { input_tokens: 1, output_tokens: 0 },
            },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name, input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: raw } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
    ]
}
export function chunks(raw = argumentsJson, name = SUBMIT, model: unknown = selected, stop: unknown = 'tool_calls') {
    const entry = (delta: unknown, finish_reason: unknown = null) => ({
        id: 'm',
        model,
        choices: [{ index: 0, delta, finish_reason }],
    })
    const call = { index: 0, id: 'call', type: 'function', function: { name, arguments: raw } }
    return [entry({ role: 'assistant' }), entry({ tool_calls: [call] }), entry({}, stop)]
}
export function stream(events: unknown[]) {
    const body =
        events
            .map((data) => {
                const prefix = data && typeof data === 'object' && 'type' in data ? 'event: ' + data.type + '\n' : ''
                return prefix + 'data: ' + JSON.stringify(data) + '\n\n'
            })
            .join('') + (events.some((e) => e && typeof e === 'object' && 'choices' in e) ? 'data: [DONE]\n\n' : '')
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}
