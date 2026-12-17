import { z } from 'zod'
import { IncompleteJob } from './job-types.js'
import {
    buildAnthropicMessages,
    checkResponse,
    requestJson,
    type LlmClient,
    type LlmTurnMessage,
    type LlmToolCall,
} from './model-client.js'

const content = z.record(z.string(), z.unknown())
const anthropicBody = z.object({
    stop_reason: z.string(),
    content: z.array(
        z.discriminatedUnion('type', [
            z.object({ type: z.literal('text'), text: z.string() }),
            z.object({ type: z.literal('tool_use'), id: z.string().min(1), name: z.string().min(1), input: content }),
            z.object({ type: z.enum(['thinking', 'redacted_thinking']) }),
        ])
    ),
})

function readAnthropic(raw: unknown) {
    const result = anthropicBody.safeParse(raw)
    if (!result.success) throw new IncompleteJob('Incomplete Anthropic response')
    const { stop_reason, content } = result.data
    if (stop_reason !== 'end_turn' && stop_reason !== 'tool_use')
        throw new IncompleteJob('Model stopped early: ' + stop_reason)
    const text: string[] = []
    const toolCalls: LlmToolCall[] = []
    for (const part of content) {
        if (part.type === 'text') text.push(part.text)
        if (part.type === 'tool_use') toolCalls.push({ id: part.id, name: part.name, arguments: part.input })
    }
    return checkResponse({ text: text.join('\n'), toolCalls }, stop_reason === 'tool_use')
}

function createAnthropicClient(apiKey: string, baseUrl: string, model: string): LlmClient {
    const endpoint = baseUrl.replace(/\/$/, '') + '/v1/messages'
    const headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    return {
        provider: 'anthropic:' + model,
        async complete({ messages, tools, signal }) {
            const { system, anthropicMessages } = buildAnthropicMessages(messages)
            const payload = {
                model,
                max_tokens: 8192,
                system,
                messages: anthropicMessages,
                tools: tools.length
                    ? tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))
                    : undefined,
            }
            return readAnthropic(await requestJson(endpoint, headers, payload, signal, 3))
        },
    }
}

const gatewayChoice = z.object({
    finish_reason: z.string(),
    message: z.object({
        content: z.string().nullish(),
        refusal: z.string().nullish(),
        tool_calls: z
            .array(
                z.object({
                    id: z.string().min(1),
                    function: z.object({ name: z.string().min(1), arguments: z.string() }),
                })
            )
            .nullish(),
    }),
})

function readGateway(raw: unknown) {
    const result = z.object({ choices: z.array(gatewayChoice).length(1) }).safeParse(raw)
    if (!result.success) throw new IncompleteJob('Incomplete gateway response')
    const { finish_reason, message } = result.data.choices[0]!
    if (finish_reason !== 'stop' && finish_reason !== 'tool_calls')
        throw new IncompleteJob('Model stopped early: ' + finish_reason)
    if (message.refusal) throw new IncompleteJob('Model declined the judgment')
    const toolCalls = (message.tool_calls ?? []).map((call) => {
        try {
            return {
                id: call.id,
                name: call.function.name,
                arguments: content.parse(JSON.parse(call.function.arguments)),
            }
        } catch {
            throw new IncompleteJob('Model returned malformed tool arguments')
        }
    })
    return checkResponse({ text: message.content ?? '', toolCalls }, finish_reason === 'tool_calls')
}

function gatewayMessage(m: LlmTurnMessage) {
    if (m.role === 'tool') return { role: m.role, tool_call_id: m.toolCallId, content: m.content }
    if (m.role !== 'assistant' || !m.toolCalls?.length) return { role: m.role, content: m.content }
    return {
        role: m.role,
        content: m.content || null,
        tool_calls: m.toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
    }
}

function createOpenAiCompatClient(url: string, apiKey: string | undefined, model: string, provider: string): LlmClient {
    const base = url.replace(/\/$/, '')
    const endpoint = base.endsWith('/chat/completions') ? base : base + '/chat/completions'
    const headers: Record<string, string> = {}
    if (apiKey) headers.authorization = 'Bearer ' + apiKey
    return {
        provider: provider + ':' + model,
        async complete({ messages, tools, signal }) {
            const payload = {
                model,
                messages: messages.map(gatewayMessage),
                tools: tools.length
                    ? tools.map((t) => ({
                          type: 'function',
                          function: { name: t.name, description: t.description, parameters: t.inputSchema },
                      }))
                    : undefined,
            }
            return readGateway(await requestJson(endpoint, headers, payload, signal))
        },
    }
}
export function resolveEnvLlmClient(env: NodeJS.ProcessEnv = process.env): LlmClient | null {
    if (env.LLM_GATEWAY_URL) {
        const model = env.LLM_MODEL || 'claude-sonnet-4-6'
        return createOpenAiCompatClient(
            env.LLM_GATEWAY_URL,
            env.LLM_GATEWAY_API_KEY || env.OPENAI_API_KEY,
            model,
            'gateway'
        )
    }
    if (env.ANTHROPIC_API_KEY) {
        const baseUrl = env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
        const model = env.ANTHROPIC_MODEL || 'claude-sonnet-4-6'
        return createAnthropicClient(env.ANTHROPIC_API_KEY, baseUrl, model)
    }
    if (env.GEMINI_API_KEY) {
        const model = env.GEMINI_MODEL || 'gemini-2.5-flash'
        return createOpenAiCompatClient(
            'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
            env.GEMINI_API_KEY,
            model,
            'gemini'
        )
    }
    return null
}
