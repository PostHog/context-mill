import { rootTools } from './lookout.js'
import type { z } from 'zod'
import { bindingTools } from './bindings.js'
import type { Sql } from './db.js'
import { decisionTools } from './decision-tools.js'
import { discoveryTools } from './discovery.js'
import { docsTools } from './docs-tools.js'
import { evidenceTools } from './evidence.js'
import { factTools } from './fact-tools.js'
import type { GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import { WORKER } from './judgment.js'
import { queueTools } from './queue-tools.js'

export interface ToolContext {
    actor: string
}

export interface FactsTool<TInput = unknown, TOutput = unknown> {
    name: string
    title: string
    description: string
    inputSchema: z.ZodType<TInput>
    execute: (input: TInput, ctx: ToolContext) => Promise<TOutput>
}

export function createFactsTools({
    sql,
    jobs,
    git,
}: {
    sql: Sql
    jobs: JobScheduler
    git: GitReader
}): FactsTool<any, any>[] {
    // The MCP registry is for authenticated operators and their agents. Background
    // workers receive no tools, even if a job tries to call a tool directly.
    const tools = [
        ...decisionTools(sql),
        ...factTools(sql, git),
        ...docsTools(sql, jobs, git),
        ...queueTools(jobs),
        ...bindingTools(sql, git),
        ...evidenceTools(sql),
        ...rootTools(git),
        ...discoveryTools(sql, git),
    ]
    return tools.map((tool) => ({
        ...tool,
        async execute(input, ctx) {
            if (ctx.actor.trim().toLowerCase() === WORKER) throw new Error('Background workers cannot call MCP tools')
            return tool.execute(input, ctx)
        },
    }))
}
