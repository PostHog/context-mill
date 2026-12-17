import { discoverComparisons, saveComparisons } from './related-claims.js'
import { discoveryPass } from './discovery-pass.js'
import { enqueueRechecks, recheckClaim } from './recheck.js'
import type { Sql } from './db.js'
import { boundVersion, progress, scanScope } from './discovery.js'
import { ScopeSchema, type Scope, type Candidate } from './inventory.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import { IncompleteJob, type JobHandlerContext, type JobScheduler } from './jobs.js'
import { type LlmClient, resolveEnvLlmClient } from './model.js'
import { WORKER } from './judgment.js'
import { compileReference } from './reference.js'
import { extractSurface } from './behavior.js'
import { draft } from './draft.js'
import { replay } from './replay.js'
import type { FactsTool } from './tools.js'
import { refreshRepoBinding } from './catalog-repositories.js'

export { AgentConfigError, buildAnthropicMessages, runAgentToolLoop, type LlmClient } from './model.js'

interface AgentDeps {
    sql: Sql
    git: GitReader
    tools: FactsTool<any, any>[]
    llmClient?: LlmClient | null
}
type Payload = Record<string, unknown>
function domain(payload: Payload) {
    if (typeof payload.domain_slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(payload.domain_slug)) {
        throw new IncompleteJob('Choose a domain before scanning.')
    }
    return payload.domain_slug
}

async function scopeFor(sql: Sql, payload: Payload): Promise<Scope> {
    if (payload.scope) return ScopeSchema.parse(payload.scope)
    const { rows } = await sql.query<{ scope: Scope }>('select scope from inventories where domain_slug=$1', [
        domain(payload),
    ])
    if (rows.length) return rows[0]!.scope
    const roots = await sql.query<{ path: string }>(
        `select distinct jsonb_array_elements_text(triggers->'paths') as path
        from decisions where kind='entrypoint' and status='active' and (apply->'add_labels') ? $1`,
        [domain(payload)]
    )
    if (roots.rows.length) return ScopeSchema.parse({ roots: roots.rows })
    if (typeof payload.path === 'string') return { roots: [{ path: payload.path }] }
    throw new IncompleteJob('Add a source file or directory to start discovery.')
}

async function contextualize(git: GitReader, sha: string, scope: Scope) {
    const out = []
    for (const loc of scope.context ?? []) {
        const lines = await git.readLinesAtSha(sha, loc.path, loc.start_line, loc.end_line)
        if (lines.endLine !== loc.end_line) throw new IncompleteJob('Context range changed. Check ' + loc.path)
        out.push({ ...loc, quote: lines.text })
    }
    return out
}

async function scan(deps: AgentDeps, client: LlmClient | null, p: Payload, ctx: JobHandlerContext) {
    const { sql, git } = deps
    const slug = domain(p)
    const scope = await scopeFor(sql, p)
    await ctx.setStep('read_registrations')
    const retry = p.retryRejected === true
    const result = retry ? await progress(sql, slug) : await scanScope(sql, git, slug, scope, WORKER)
    if (retry && result.source_sha !== (await boundVersion(sql)))
        throw new IncompleteJob('The source changed. Run new discovery.')
    const sha = result.source_sha
    const { publicItems, suggested, rejected, errors } =
        client && p.classify === true && result.pending
            ? await discoveryPass(sql, slug, sha, client, await contextualize(git, sha, scope), ctx, retry)
            : { suggested: 0, rejected: 0, errors: [], publicItems: [] }
    let comparisons = 0
    if (!retry && client && publicItems.length > 2 && git.hasRepo(DEFAULT_DOCS_REPO)) {
        await ctx.setStep('compare_documented_lists')
        const docs = await boundVersion(sql, DEFAULT_DOCS_REPO)
        const leads = await discoverComparisons(git, docs, client, publicItems, ctx.signal)
        await sql.withTransaction(async (tx) => {
            ctx.signal.throwIfAborted()
            if (docs !== (await boundVersion(tx, DEFAULT_DOCS_REPO)) || sha !== (await boundVersion(tx)))
                throw new IncompleteJob('Source changed during comparison')
            await saveComparisons(tx, ctx.runId, docs, leads)
        })
        comparisons = leads.length
    }
    const now = await progress(sql, slug)
    return {
        ...now,
        expected: now.total,
        comparisons,
        rejected,
        suggested,
        errors,
        reason:
            now.issues[0] ??
            errors[0] ??
            (now.pending ? `Review ${now.pending} unclassified candidates in Proposals.` : undefined),
    }
}

async function refresh(sql: Sql, git: GitReader, slug: string) {
    if (!git.hasRepo(slug)) throw new IncompleteJob('Repository unavailable: ' + slug)
    if (process.env.FACTS_OFFLINE === '1') return boundVersion(sql, slug)
    const updated = await refreshRepoBinding(sql, git, slug)
    if (!updated.boundSha) throw new IncompleteJob('Could not refresh ' + slug)
    return updated.boundSha
}

async function sync({ sql, git }: AgentDeps, jobs: JobScheduler, p: Payload, ctx: JobHandlerContext) {
    const [main, docs] = await Promise.all([
        p.to_sha ? boundVersion(sql) : refresh(sql, git, DEFAULT_MAIN_REPO),
        git.hasRepo(DEFAULT_DOCS_REPO)
            ? p.to_sha
                ? boundVersion(sql, DEFAULT_DOCS_REPO)
                : refresh(sql, git, DEFAULT_DOCS_REPO)
            : null,
    ])
    if (p.to_sha && main !== p.to_sha) throw new IncompleteJob('Sync only accepts the bound commit')
    const result = await replay(sql, git, main, docs, ctx)
    ctx.signal.throwIfAborted()
    const queued = docs ? await enqueueRechecks(sql, jobs, WORKER) : 0
    return { ...result, rechecks: queued }
}

// Only operators can start jobs. Each model gets immutable input and returns data, never writable tools.
export function registerJobHandlers(jobs: JobScheduler, deps: AgentDeps) {
    const { sql, git } = deps
    const client = () => (deps.llmClient === undefined ? resolveEnvLlmClient() : deps.llmClient)
    jobs.register('propose_entrypoints', async (p, ctx) => {
        const repo = p.repo === DEFAULT_DOCS_REPO ? DEFAULT_DOCS_REPO : DEFAULT_MAIN_REPO
        const sha = await refresh(sql, git, repo)
        if (repo === DEFAULT_DOCS_REPO) return { repo, sha }
        const slug = String(p.domain_slug ?? p.focus ?? '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
        return scan(deps, null, { ...p, path: p.path_prefix, domain_slug: slug }, ctx)
    })
    jobs.register('discover_surfaces', (p, ctx) => scan(deps, client(), p, ctx))
    jobs.register('crawl_behavior', async (p, ctx) => {
        if (typeof p.recheck_code === 'string')
            return recheckClaim(sql, git, client(), domain(p), p.recheck_code, ctx, p)
        if (p.source_sha && p.source_sha !== (await boundVersion(sql)))
            throw new IncompleteJob('Source changed since scheduling. Please retry.')
        if (p.docs_sha && p.docs_sha !== (await boundVersion(sql, DEFAULT_DOCS_REPO)))
            throw new IncompleteJob('Docs changed since scheduling. Please retry.')
        if (typeof p.surface_code !== 'string') throw new IncompleteJob('Choose a verified surface for this job')
        return extractSurface(sql, git, client(), domain(p), p.surface_code, ctx)
    })
    jobs.register('compile_reference', (p, ctx) => compileReference(sql, domain(p), ctx))
    jobs.register('replay_diffs', (p, ctx) => sync(deps, jobs, p, ctx))
    jobs.register('draft_docs_fix', (p, ctx) => draft(sql, git, client(), p, ctx))
}
