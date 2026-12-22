import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { openPglite, openPostgres } from './db.ts'
import { Jobs } from './jobs.ts'
import { migrate } from './migrate.ts'

const { DATABASE_URL, NODE_ENV, PORT = '4321' } = process.env
const dev = NODE_ENV === 'development'
if (!DATABASE_URL && !dev) throw new Error('DATABASE_URL is required, unless NODE_ENV is development')

const db = DATABASE_URL
    ? openPostgres(DATABASE_URL)
    : await openPglite(process.env.PGLITE_DIR ?? join(import.meta.dirname, '../.data/pglite'))
const applied = await migrate(db)
if (applied.length) console.log('Applied migrations', applied)

const jobs = new Jobs(db)
await jobs.start()

// HostHog sends traffic once the port is open, so this comes last.
const app = createApp(dev ? { devEmail: process.env.DEV_EMAIL ?? 'dev@posthog.com' } : {})
const server = serve({ fetch: app.fetch, port: Number(PORT), hostname: dev ? '127.0.0.1' : '0.0.0.0' }, ({ port }) =>
    console.log(`Facts Library is listening on port ${port}`)
)

async function stop(): Promise<void> {
    server.close()
    await jobs.stop()
    await db.close()
    process.exit(0)
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
