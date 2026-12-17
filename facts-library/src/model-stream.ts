import { isDeepStrictEqual } from 'node:util'
import type { AgentTurnContext } from '@earendil-works/pi-agent-core'
import { IncompleteJob } from './job-types.js'
import { SUBMIT } from './model-client.js'
import { checkModel } from './model-policy.js'

function requirePart(ok: unknown): asserts ok {
    if (!ok) throw new IncompleteJob('Expected one complete submission and no other output.')
}

function object(value: unknown): Record<string, unknown> {
    requirePart(value !== null && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>
}

// Count property separators outside strings. JSON.parse otherwise keeps the
// last of two identical keys, even if one used a Unicode escape.
function originalArguments(raw: string) {
    let keys = 0
    let value: unknown
    try {
        value = JSON.parse(raw, (_key, child) => {
            if (child && typeof child === 'object' && !Array.isArray(child)) keys += Object.keys(child).length
            return child
        })
    } catch {
        throw new IncompleteJob('The provider returned malformed tool arguments.')
    }
    const fields = raw.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1
    requirePart(keys === fields)
    return object(value)
}

// Pi can recover partial JSON while streaming and coerce tool arguments. A
// decision must also pass with the bytes and model reported by the provider.
export class SubmissionProof {
    private phase: 'new' | 'started' | 'reading' | 'closed' | 'finished' | 'done' = 'new'
    private id = ''
    private raw = ''
    private index: number | null = null
    private error?: IncompleteJob

    constructor(
        private model: string,
        private gateway: boolean
    ) {}

    observe = (event: unknown) => {
        try {
            if (this.gateway) this.chunk(object(event))
            else this.block(object(event))
        } catch (err) {
            this.error = err instanceof IncompleteJob ? err : new IncompleteJob('Invalid provider stream.')
            throw this.error
        }
    }

    private start(id: unknown, name: unknown) {
        requirePart(this.phase === 'started' && name === SUBMIT && typeof id === 'string' && id.trim())
        this.id = id
        this.phase = 'reading'
    }

    private append(fragment: unknown) {
        requirePart(this.phase === 'reading' && typeof fragment === 'string')
        this.raw += fragment
        requirePart(this.raw.length <= 150_000)
    }

    private block(event: Record<string, unknown>) {
        switch (event.type) {
            case 'message_start':
                requirePart(this.phase === 'new')
                checkModel(event.message, this.model)
                this.phase = 'started'
                return
            case 'content_block_start': {
                const part = object(event.content_block)
                requirePart(this.phase === 'started' && this.index === null && typeof event.index === 'number')
                this.index = event.index
                if (part.type === 'thinking' || part.type === 'redacted_thinking') return
                requirePart(part.type === 'tool_use' && !Object.keys(object(part.input)).length)
                return this.start(part.id, part.name)
            }
            case 'content_block_delta': {
                requirePart(this.index !== null && this.index === event.index)
                const delta = object(event.delta)
                if (this.phase === 'started')
                    return requirePart(delta.type === 'thinking_delta' || delta.type === 'signature_delta')
                requirePart(delta.type === 'input_json_delta')
                return this.append(delta.partial_json)
            }
            case 'content_block_stop':
                requirePart(this.index !== null && this.index === event.index)
                this.index = null
                if (this.phase === 'reading') this.phase = 'closed'
                return
            case 'message_delta':
                requirePart(this.phase === 'closed' && object(event.delta).stop_reason === 'tool_use')
                this.phase = 'finished'
                return
            case 'message_stop':
                requirePart(this.phase === 'finished')
                this.phase = 'done'
                return
            default:
                requirePart(event.type === 'ping')
        }
    }

    private chunk(event: Record<string, unknown>) {
        checkModel(event, this.model)
        if (this.phase === 'new') this.phase = 'started'
        requirePart(Array.isArray(event.choices))
        if (event.choices.length === 0) return requirePart(this.phase === 'done' && event.usage)
        requirePart(event.choices.length === 1 && this.phase !== 'done')
        const choice = object(event.choices[0])
        const delta = object(choice.delta)
        requirePart(choice.index === 0 && !delta.content && !delta.refusal && !delta.function_call)
        if (delta.tool_calls != null) {
            requirePart(Array.isArray(delta.tool_calls) && delta.tool_calls.length === 1)
            const call = object(delta.tool_calls[0])
            const fn = object(call.function)
            requirePart(call.index === 0 && (!call.type || call.type === 'function'))
            if (call.id != null || fn.name != null) this.start(call.id, fn.name)
            if (fn.arguments !== undefined) this.append(fn.arguments)
        }
        if (choice.finish_reason != null) {
            requirePart(this.phase === 'reading' && choice.finish_reason === 'tool_calls')
            this.phase = 'done'
        }
    }

    verify(turn: AgentTurnContext | undefined) {
        if (this.error) throw this.error
        requirePart(this.phase === 'done' && turn?.message.stopReason === 'toolUse')
        const calls = turn.message.content.filter((block) => block.type !== 'thinking')
        const call = calls[0]
        requirePart(calls.length === 1 && call?.type === 'toolCall' && call.name === SUBMIT && call.id === this.id)
        const [result] = turn.toolResults
        requirePart(turn.toolResults.length === 1 && !result?.isError && result?.toolCallId === this.id)
        const args = originalArguments(this.raw)
        requirePart(isDeepStrictEqual(args, call.arguments))
        return args
    }
}
