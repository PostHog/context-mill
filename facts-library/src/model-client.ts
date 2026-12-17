import { setTimeout as wait } from 'node:timers/promises'
import { IncompleteJob } from './job-types.js'

export class AgentConfigError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'AgentConfigError'
    }
}

export interface LlmToolCall {
    id: string
    name: string
    arguments: Record<string, unknown>
}

export interface LlmTurnMessage {
    role: 'system' | 'user' | 'assistant' | 'tool'
    content: string
    toolCalls?: LlmToolCall[]
    toolCallId?: string
    toolName?: string
}

export interface LlmResponse {
    text: string
    toolCalls: LlmToolCall[]
}

export interface LlmClient {
    provider: string
    complete(params: {
        messages: LlmTurnMessage[]
        tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>
        signal?: AbortSignal
    }): Promise<LlmResponse>
}

type Block = Record<string, unknown>
type ProviderMessage = { role: 'user' | 'assistant'; content: string | Block[] }

export function buildAnthropicMessages(messages: LlmTurnMessage[]) {
    const system = messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n')
    const anthropicMessages: ProviderMessage[] = []
    for (const message of messages) {
        if (message.role === 'system') continue
        const previous = anthropicMessages.at(-1)
        if (message.role === 'assistant') {
            const content: Block[] = []
            if (message.content) content.push({ type: 'text', text: message.content })
            for (const call of message.toolCalls ?? []) {
                content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments })
            }
            if (content.length) anthropicMessages.push({ role: 'assistant', content })
            continue
        }
        if (message.role === 'tool') {
            const block = { type: 'tool_result', tool_use_id: message.toolCallId ?? 'tool', content: message.content }
            if (previous?.role === 'user' && Array.isArray(previous.content)) previous.content.push(block)
            else anthropicMessages.push({ role: 'user', content: [block] })
            continue
        }
        if (previous?.role !== 'user') anthropicMessages.push({ role: 'user', content: message.content })
        else if (Array.isArray(previous.content)) previous.content.push({ type: 'text', text: message.content })
        else previous.content += '\n\n' + message.content
    }
    return { system, anthropicMessages }
}

export function requireClient(client: LlmClient | null): LlmClient {
    if (!client)
        throw new AgentConfigError(
            'LLM_UNCONFIGURED: Set ANTHROPIC_API_KEY, GEMINI_API_KEY, or LLM_GATEWAY_URL. You can still verify evidence via MCP.'
        )
    return client
}

// The deadline covers the entire judgment, including provider retries. Clients
// that ignore cancellation still release the single worker when time runs out.
export async function withDeadline<T>(
    invoke: (signal: AbortSignal) => Promise<T>,
    parent?: AbortSignal,
    timeoutMs = 90_000
): Promise<T> {
    parent?.throwIfAborted()
    const timeout = new AbortController()
    const signal = parent ? AbortSignal.any([parent, timeout.signal]) : timeout.signal
    const timer = setTimeout(() => timeout.abort(new IncompleteJob('Model deadline exceeded')), timeoutMs)
    let onAbort: () => void
    const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
        return await Promise.race([aborted, invoke(signal)])
    } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort!)
    }
}

export async function requestJson(
    endpoint: string,
    headers: Record<string, string>,
    payload: unknown,
    signal?: AbortSignal,
    attempts = 1
): Promise<unknown> {
    const body = JSON.stringify(payload)
    const deadline = AbortSignal.timeout(90_000)
    const gate = signal ? AbortSignal.any([deadline, signal]) : deadline
    for (let attempt = 1; attempt <= attempts; attempt++) {
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body,
            signal: gate,
        })
        if (response.ok) {
            try {
                return await response.json()
            } catch {
                gate.throwIfAborted()
                throw new IncompleteJob('The provider returned incomplete or malformed JSON')
            }
        }
        await response.body?.cancel()
        if (attempt === attempts || ![429, 503, 529].includes(response.status)) {
            throw new Error(`Model provider returned HTTP ${response.status}`)
        }
        const seconds = Number(response.headers.get('retry-after'))
        const ms = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 15_000) : attempt * 2500
        await wait(ms, undefined, { signal: gate })
    }
    throw new Error('Model provider failed to respond')
}

export function checkResponse(result: LlmResponse, expectsTool: boolean): LlmResponse {
    if (typeof result?.text !== 'string' || !Array.isArray(result.toolCalls)) {
        throw new IncompleteJob('Malformed model response')
    }
    if (Boolean(result.toolCalls.length) !== expectsTool)
        throw new IncompleteJob('Model returned an incomplete tool call')
    if (!expectsTool && !result.text.trim()) throw new IncompleteJob('The model returned no result')
    if (new Set(result.toolCalls.map((call) => call.id)).size !== result.toolCalls.length)
        throw new IncompleteJob('Model repeated a tool call ID')
    return result
}
