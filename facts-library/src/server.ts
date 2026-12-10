import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { type Sql, connectPostgres, migrate } from './db.js'
import { createInProcessScheduler, createPgBossScheduler } from './jobs.js'

async function openDatabase(): Promise<{ sql: Sql; databaseUrl: string | undefined }> {
    const databaseUrl = process.env.DATABASE_URL
    if (databaseUrl) {
        return { sql: connectPostgres(databaseUrl), databaseUrl }
    }
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('DATABASE_URL is required outside NODE_ENV=development')
    }
    const { PGlite } = await import('@electric-sql/pglite')
    const pglite = new PGlite(process.env.PGLITE_DATA_DIR || './.repos/pglite')
    const sql: Sql = {
        query: <R = Record<string, unknown>>(text: string, params?: unknown[]) =>
            pglite.query<R>(text, params),
        exec: (sqlText: string) => pglite.exec(sqlText),
        close: () => pglite.close(),
    }
    return { sql, databaseUrl: undefined }
}

async function main(): Promise<void> {
    const port = Number(process.env.PORT || 4321)
    const { sql, databaseUrl } = await openDatabase()
    await migrate(sql)

    const jobs = databaseUrl ? createPgBossScheduler(databaseUrl, sql) : createInProcessScheduler(sql)
    await jobs.start()

    const app = createApp({
        sql,
        jobs,
        auth: {
            nodeEnv: process.env.NODE_ENV,
            devEmail: process.env.FACTS_DEV_EMAIL || 'dev@posthog.com',
        },
    })

    const server = serve({ fetch: app.fetch, hostname: '0.0.0.0', port }, () => {
        console.log(`HogRef listening on http://0.0.0.0:${port}`)
    })

    const shutdown = async () => {
        server.close()
        await jobs.stop()
        await sql.close?.()
        process.exit(0)
    }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
}

main().catch((err) => {
    console.error(err)
    process.exit(1)
})
