import { serve } from '@hono/node-server'
import { fromPglite } from 'pg-boss'
import { createApp } from './app.js'
import { type Sql, connectPostgres, migrate, wrapPglite } from './db.js'
import { type JobScheduler, createPgBossScheduler } from './jobs.js'

async function openRuntime(): Promise<{ sql: Sql; jobs: JobScheduler }> {
    const databaseUrl = process.env.DATABASE_URL
    if (databaseUrl) {
        const sql = connectPostgres(databaseUrl)
        await migrate(sql)
        return { sql, jobs: createPgBossScheduler(sql, { schedule: false }) }
    }
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('DATABASE_URL is required outside NODE_ENV=development')
    }
    const { PGlite } = await import('@electric-sql/pglite')
    const pglite = new PGlite(process.env.PGLITE_DATA_DIR || './.repos/pglite')
    const sql = wrapPglite(pglite)
    await migrate(sql)
    return {
        sql,
        jobs: createPgBossScheduler(sql, { backend: 'pglite', schedule: false, db: fromPglite(pglite) }),
    }
}

async function main(): Promise<void> {
    const port = Number(process.env.PORT || 4321)
    const hostname = process.env.HOST || (process.env.NODE_ENV === 'development' ? '127.0.0.1' : '0.0.0.0')
    const { sql, jobs } = await openRuntime()
    await jobs.start()

    const app = createApp({
        sql,
        jobs,
        auth: {
            nodeEnv: process.env.NODE_ENV,
            devEmail: process.env.FACTS_DEV_EMAIL || 'dev@posthog.com',
        },
    })

    const server = serve({ fetch: app.fetch, hostname, port }, () => {
        console.log(`HogRef listening on http://${hostname}:${port}`)
    })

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
