import { rootTools } from './lookout.js'
import type { z } from 'zod'
import { bindingTools } from './bindings.js'
import type { Sql } from './db.js'
import { decisionTools } from './decision-tools.js'
import { discoveryTools } from './discovery.js'
import { docsTools } from './docs-tools.js'
import { evidenceTools } from './evidence.js'
import { factTools } from './fact-tools.js'
import { createGitReader, type GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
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
    git = createGitReader(),
}: {
    sql: Sql
    jobs: JobScheduler
    git?: GitReader
}): FactsTool<any, any>[] {
    return [
        ...decisionTools(sql),
        ...factTools(sql, git),
        ...docsTools(sql, jobs, git),
        ...queueTools(jobs),
        ...bindingTools(sql, git),
        ...evidenceTools(sql),
        ...rootTools(git),
        ...discoveryTools(sql, git),
    ]
}
