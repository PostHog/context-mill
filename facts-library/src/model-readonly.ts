import { z } from 'zod'
import { IncompleteJob } from './job-types.js'
import type { FactsTool } from './tools.js'
import {
    checkResponse,
    requireClient,
    withDeadline,
    type LlmClient,
    type LlmToolCall,
    type LlmTurnMessage,
} from './model-client.js'

// Interactive read-only compatibility for the legacy caller. Workers use askModel.
const reads = new Set([
    'list_decisions',
    'resolve_decisions',
    'query_facts',
    'list_candidates',
    'inspect_evidence',
    'list_verifications',
    'search_docs',
    'get_bindings',
])

type Tool = FactsTool<any, any>
type Params = {
    client: LlmClient | null
    tools: Tool[]
    actor: string
    userPrompt: string
    systemPrompt: string
    maxTurns?: number
    signal?: AbortSignal
    logLabel?: string
}

function describe(tool: Tool) {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(tool.inputSchema, { io: 'input' })
    return { name: tool.name, description: tool.description, inputSchema }
}

async function resultFor(call: LlmToolCall, tools: Map<string, Tool>, actor: string): Promise<LlmTurnMessage> {
    const tool = tools.get(call.name)
    if (!tool) throw new IncompleteJob('Tool is unavailable in read-only mode: ' + call.name)
    const input = tool.inputSchema.safeParse(call.arguments)
    if (!input.success) throw new IncompleteJob('Invalid arguments for ' + call.name)
    let output
    try {
        output = await tool.execute(input.data, { actor })
    } catch {
        throw new IncompleteJob('Rejected ' + call.name)
    }
    if (output == null || output.error || output.isError) throw new IncompleteJob('Rejected ' + call.name)
    const content = JSON.stringify(output)
    if (content.length > 24_000)
        throw new IncompleteJob('Tool result exceeded 24000 characters. Request a smaller page.')
    return { role: 'tool', toolCallId: call.id, toolName: tool.name, content }
}

export async function runAgentToolLoop(params: Params) {
    const client = requireClient(params.client)
    const allowed = params.tools.filter((t) => reads.has(t.name))
    const tools = allowed.map(describe)
    const registry = new Map(allowed.map((t) => [t.name, t]))
    const messages: LlmTurnMessage[] = [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
    ]
    const maxTurns = params.maxTurns ?? 16
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) throw new IncompleteJob('Invalid model turn limit')
    return withDeadline(async (signal) => {
        let toolCallsExecuted = 0
        for (let turns = 1; turns <= maxTurns; turns++) {
            signal.throwIfAborted()
            const raw = await client.complete({ messages, tools, signal })
            const result = checkResponse(raw, Boolean(raw?.toolCalls?.length))
            if (!result.toolCalls.length)
                return { provider: client.provider, turns, toolCallsExecuted, finalText: result.text }
            if (turns === maxTurns) break
            messages.push({ role: 'assistant', content: result.text, toolCalls: result.toolCalls })
            for (const call of result.toolCalls) {
                signal.throwIfAborted()
                messages.push(await resultFor(call, registry, params.actor))
                toolCallsExecuted++
            }
        }
        throw new IncompleteJob('Turn limit reached without a final result')
    }, params.signal)
}
