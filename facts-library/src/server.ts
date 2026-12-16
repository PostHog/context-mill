import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { serve } from '@hono/node-server'
import { fromPglite } from 'pg-boss'
import { registerJobHandlers } from './agent.js'
import { createApp } from './app.js'
import { refreshRepoBinding } from './catalog.js'
import { type Sql, connectPostgres, migrate, wrapPglite } from './db.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, createGitReader } from './git.js'
import { type JobScheduler, createPgBossScheduler } from './jobs.js'
import { createFactsTools } from './tools.js'

async function openRuntime(): Promise<{ sql: Sql; jobs: JobScheduler }> {
    const databaseUrl = process.env.DATABASE_URL
    if (databaseUrl) {
        const sql = connectPostgres(databaseUrl)
        await migrate(sql)
        return { sql, jobs: createPgBossScheduler(sql) }
    }
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('DATABASE_URL is required outside NODE_ENV=development')
    }
    const { PGlite } = await import('@electric-sql/pglite')
    const dataDir = process.env.PGLITE_DATA_DIR || './.repos/pglite'
    mkdirSync(dirname(dataDir), { recursive: true })
    const pglite = new PGlite(dataDir)
    const sql = wrapPglite(pglite)
    await migrate(sql)
    return {
        sql,
        jobs: createPgBossScheduler(sql, { backend: 'pglite', db: fromPglite(pglite) }),
    }
}

async function main(): Promise<void> {
    const port = Number(process.env.PORT || 4321)
    const hostname = process.env.HOST || (process.env.NODE_ENV === 'development' ? '127.0.0.1' : '0.0.0.0')
    const { sql, jobs } = await openRuntime()
    const git = createGitReader({ nodeEnv: process.env.NODE_ENV })
    const tools = createFactsTools({ sql, jobs, git })
    registerJobHandlers(jobs, { sql, git, tools })
    await jobs.start()

    const app = createApp({
        sql,
        jobs,
        git,
        auth: {
            nodeEnv: process.env.NODE_ENV,
            devEmail: process.env.FACTS_DEV_EMAIL || 'dev@posthog.com',
        },
    })

    const server = serve({ fetch: app.fetch, hostname, port }, () => {
        console.log(`HogRef listening on http://${hostname}:${port}`)
    })

    // Non-blocking startup refresh so local and HostHog bindings start on fresh origin/<branch>
    // without blocking boot or touching any local working checkout.
    void (async () => {
        for (const slug of [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO]) {
            if (!git.hasRepo(slug)) continue
            try {
                const updated = await refreshRepoBinding(sql, git, slug)
                console.log(
                    `[repos] bound ${updated.slug} -> ${updated.boundRef} @ ${updated.boundSha?.slice(0, 7) ?? 'unknown'}`
                )
            } catch (err) {
                console.warn(
                    `[repos] startup refresh skipped for ${slug}:`,
                    err instanceof Error ? err.message : String(err)
                )
            }
        }
    })()

    let shuttingDown = false
    const shutdown = async () => {
        if (shuttingDown) return
        shuttingDown = true
        server.close()
        await jobs.stop()
        await sql.close()
        process.exit(0)
    }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
}

main().catch((err) => {
    console.error(err)
    process.exit(1)
})
