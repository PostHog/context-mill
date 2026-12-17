import { runAgentLoop, type AgentTool, type AgentTurnContext, type StreamFn } from '@earendil-works/pi-agent-core'
import { type Model, type TSchema } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { streamSimple as streamGateway } from '@earendil-works/pi-ai/api/openai-completions'
import { z } from 'zod'
import { IncompleteJob } from './job-types.js'
import { AgentConfigError, SUBMIT, type Judgment, type LlmClient } from './model-client.js'
import { selectModel } from './model-policy.js'
import { SubmissionProof } from './model-stream.js'

type Route = {
    model: Model<'anthropic-messages'> | Model<'openai-completions'>
    apiKey: string
    stream: StreamFn
}

function submission(request: Judgment): AgentTool {
    return {
        name: SUBMIT,
        label: 'Submit judgment',
        description: 'Submit the complete judgment once. This ends the turn and cannot modify the catalog.',
        parameters: request.parameters as TSchema,
        constrainedSampling: { type: 'json_schema', strict: 'require' },
        execute: async () => ({ content: [], details: undefined, terminate: true }),
    }
}

const schemaTool = z.object({ name: z.literal(SUBMIT), strict: z.literal(true) })
const toolList = z.tuple([schemaTool])
const gatewayList = z.tuple([z.object({ type: z.literal('function'), function: schemaTool })])

function singleTool(body: unknown, gateway: boolean) {
    const packet = z.object({ stream: z.literal(true), tools: gateway ? gatewayList : toolList }).safeParse(body)
    if (!packet.success) throw new IncompleteJob('Pi must send exactly one strict tool.')
    return {
        ...(body as object),
        ...(gateway
            ? { parallel_tool_calls: false }
            : { tool_choice: { type: 'auto', disable_parallel_tool_use: true } }),
    }
}

async function runJudgment({ model, apiKey, stream }: Route, request: Judgment) {
    const gateway = model.api === 'openai-completions'
    const proof = new SubmissionProof(model.id, gateway)
    let turn: AgentTurnContext | undefined
    const tool = submission(request)
    const timestamp = Date.now()
    try {
        await runAgentLoop(
            [{ role: 'user', content: request.input, timestamp }],
            { messages: [{ role: 'system', content: request.system, toolsAdded: [tool], timestamp }], tools: [tool] },
            {
                model,
                apiKey,
                maxTokens: 8192,
                maxRetries: 0,
                cacheRetention: 'none',
                convertToLlm: (messages) => messages,
                onProviderStreamEvent: proof.observe,
                onPayload: (body) => singleTool(body, gateway),
                // Pi otherwise asks for a correction after an invalid tool call.
                finishTurn: (completed) => {
                    turn = completed
                    return { action: 'end' }
                },
            },
            () => {},
            request.signal,
            stream
        )
    } catch {
        request.signal.throwIfAborted()
        throw new IncompleteJob('The Pi agent could not finish its submission.')
    }
    request.signal.throwIfAborted()
    return proof.verify(turn)
}

function routeFor(env: NodeJS.ProcessEnv): Route | null {
    const provider =
        env.FACTS_PI_PROVIDER ?? (env.LLM_GATEWAY_URL ? 'gateway' : env.ANTHROPIC_API_KEY ? 'anthropic' : undefined)
    if (provider === undefined) return null
    if (provider !== 'gateway' && provider !== 'anthropic')
        throw new AgentConfigError('This Pi route cannot verify a terminal tool submission.')
    const gateway = provider === 'gateway'
    const id = selectModel(gateway ? env.LLM_MODEL : env.ANTHROPIC_MODEL)
    const anthropic = anthropicProvider()
    const base = anthropic.getModels().find((m) => m.id === id.replace(/^anthropic\//, ''))
    if (!base) throw new AgentConfigError('Select a versioned model in the Pi catalog.')
    if (gateway) {
        if (!env.LLM_GATEWAY_URL) throw new AgentConfigError('Missing Pi gateway URL.')
        const model: Model<'openai-completions'> = {
            ...base,
            id,
            provider: 'gateway',
            api: 'openai-completions',
            baseUrl: env.LLM_GATEWAY_URL.replace(/\/(chat\/completions\/?)?$/, ''),
            compat: {
                supportsStrictMode: true,
                supportsFinishReason: true,
                supportsDeveloperRole: false,
                supportsReasoningEffort: false,
            },
        }
        return {
            model,
            apiKey: env.LLM_GATEWAY_API_KEY || 'unused',
            stream: (_, context, options) => streamGateway(model, context, options),
        }
    }
    if (!env.ANTHROPIC_API_KEY) throw new AgentConfigError('Missing Pi Anthropic API key.')
    // A single turn never needs Pi's deferred tool placeholder or a mid-turn system message.
    const model = {
        ...base,
        baseUrl: env.ANTHROPIC_BASE_URL || base.baseUrl,
        compat: {
            ...base.compat,
            supportsMidConvoEffort: false,
            supportsMidConvoSystemMessages: false,
            supportsMidConvoToolChanges: false,
            supportsEagerToolInputStreaming: false,
        },
    }
    return {
        model,
        apiKey: env.ANTHROPIC_API_KEY,
        stream: (_, context, options) => anthropic.streamSimple(model, context, options),
    }
}

export function resolveEnvLlmClient(env: NodeJS.ProcessEnv = process.env): LlmClient | null {
    const route = routeFor(env)
    if (!route) return null
    return {
        provider: `pi:${route.model.provider}:${route.model.id}`,
        complete: (request) => runJudgment(route, request),
    }
}
