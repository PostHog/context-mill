import { IncompleteJob } from './job-types.js'

export class AgentConfigError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'AgentConfigError'
    }
}

export const SUBMIT = 'StructuredOutput'

export interface Judgment {
    system: string
    input: string
    parameters: Record<string, unknown>
    signal: AbortSignal
}

export interface LlmClient {
    provider: string
    complete(request: Judgment): Promise<unknown>
}

export function requireClient(client: LlmClient | null): LlmClient {
    if (!client)
        throw new AgentConfigError(
            'LLM_UNCONFIGURED: Set ANTHROPIC_API_KEY or LLM_GATEWAY_URL. You can still verify evidence via MCP.'
        )
    return client
}

// The deadline covers the entire judgment, including the provider stream. Clients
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
