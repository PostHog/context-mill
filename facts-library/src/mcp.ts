import { z } from 'zod'
import type { FactsTool } from './tools.js'

const SUPPORTED_MCP_VERSIONS = new Set(['2025-03-26', '2024-11-05'])
const DEFAULT_MCP_VERSION = '2025-03-26'

const SERVER_INSTRUCTIONS =
    'HogRef Facts Library MCP server. Always call `resolve_decisions` or `list_decisions` before proposing or modifying entrypoints, groupings, or facts. MCP can propose changes. An operator must approve them in Proposals. Request a local docs draft only on explicit instruction, via `queue_targeted_doc_fix`.'

interface JsonRpcRequest {
    jsonrpc?: unknown
    id?: string | number | null
    method?: unknown
    params?: unknown
}

export interface McpHttpResult {
    status: 200 | 202 | 400
    body?: Record<string, unknown>
}

function toToolInputSchema(schema: z.ZodType): Record<string, unknown> {
    const raw = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
    const { $schema: _ignored, ...rest } = raw
    return rest
}

function rpcError(id: string | number | null, code: number, message: string): McpHttpResult {
    return {
        status: 200,
        body: {
            jsonrpc: '2.0',
            id,
            error: { code, message },
        },
    }
}

export async function handleMcpJsonRpc(
    tools: FactsTool<any, any>[],
    payload: unknown,
    actor: string
): Promise<McpHttpResult> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return {
            status: 400,
            body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request object' } },
        }
    }

    const req = payload as JsonRpcRequest
    const hasId = 'id' in req && req.id !== undefined
    const id = typeof req.id === 'string' || typeof req.id === 'number' || req.id === null ? req.id : null

    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
        return {
            status: 400,
            body: { jsonrpc: '2.0', id, error: { code: -32600, message: 'Missing jsonrpc: "2.0" or method string' } },
        }
    }

    // JSON-RPC notifications carry no `id` and return 202 Accepted with no body per Streamable HTTP MCP.
    if (!hasId) {
        return { status: 202 }
    }

    const params =
        req.params && typeof req.params === 'object' && !Array.isArray(req.params)
            ? (req.params as Record<string, unknown>)
            : {}

    if (req.method === 'initialize') {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
        const protocolVersion = SUPPORTED_MCP_VERSIONS.has(requested) ? requested : DEFAULT_MCP_VERSION
        return {
            status: 200,
            body: {
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion,
                    capabilities: { tools: {} },
                    serverInfo: { name: 'hogref-facts-library', version: '0.1.0' },
                    instructions: SERVER_INSTRUCTIONS,
                },
            },
        }
    }

    if (req.method === 'ping') {
        return { status: 200, body: { jsonrpc: '2.0', id, result: {} } }
    }

    if (req.method === 'tools/list') {
        return {
            status: 200,
            body: {
                jsonrpc: '2.0',
                id,
                result: {
                    tools: tools.map((t) => ({
                        name: t.name,
                        title: t.title,
                        description: t.description,
                        inputSchema: toToolInputSchema(t.inputSchema),
                    })),
                },
            },
        }
    }

    if (req.method === 'tools/call') {
        const toolName = typeof params.name === 'string' ? params.name : ''
        const tool = tools.find((t) => t.name === toolName)
        if (!tool) {
            return rpcError(id, -32602, `Unknown tool: ${toolName || '(empty)'}`)
        }

        const rawArgs =
            params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
                ? params.arguments
                : {}

        const parsed = tool.inputSchema.safeParse(rawArgs)
        if (!parsed.success) {
            const detail = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        isError: true,
                        content: [{ type: 'text', text: `Validation failed for ${tool.name}: ${detail}` }],
                    },
                },
            }
        }

        try {
            const output = await tool.execute(parsed.data, { actor })
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
                        structuredContent: output,
                    },
                },
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        isError: true,
                        content: [{ type: 'text', text: message }],
                    },
                },
            }
        }
    }

    return rpcError(id, -32601, `Method not found: ${req.method}`)
}
