import { mkdirSync } from 'node:fs'
import pg from 'pg'
import { type ConstructorOptions, fromPglite } from 'pg-boss'

export interface Tx {
    query<Row>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>
    /** Runs a whole SQL file. Takes no values. */
    exec(text: string): Promise<unknown>
}

export interface Db extends Tx {
    /** Commits when `fn` returns and rolls back when it throws. */
    tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
    /** Lets pg-boss share these connections, since HostHog allows 20 and a deploy runs two copies of the app. */
    boss: Pick<ConstructorOptions, 'db' | 'backend'>
    close(): Promise<void>
}

/** Makes pg-boss calls part of a transaction. */
export function inTx(tx: Tx): { db: NonNullable<ConstructorOptions['db']> } {
    return { db: { executeSql: (text, values) => tx.query(text, values) } }
}

/**
 * HostHog's URL says `sslmode=require`, which node-postgres reads as "check the certificate".
 * Node doesn't trust that certificate. This gives `require` its Postgres meaning: encrypt, don't check.
 */
export function postgresUrl(raw: string): string {
    // Node's own error would print the whole URL, with the password.
    if (!URL.canParse(raw)) throw new Error('DATABASE_URL is not a valid URL')
    const url = new URL(raw)
    if (url.searchParams.get('sslmode') === 'require') url.searchParams.set('uselibpqcompat', 'true')
    return url.toString()
}

export function openPostgres(url: string): Db {
    const pool = new pg.Pool({
        connectionString: postgresUrl(url),
        max: 6,
        connectionTimeoutMillis: 5_000,
        statement_timeout: 30_000,
        lock_timeout: 10_000,
        idle_in_transaction_session_timeout: 30_000,
    })
    // Without a listener, losing an idle connection ends the process.
    pool.on('error', (error) => console.error('Lost an idle database connection:', error.message))

    return {
        query: (text, values) => pool.query<any>(text, values),
        exec: (text) => pool.query(text),
        async tx(fn) {
            const client = await pool.connect()
            let broken: Error | undefined
            const onError = (error: Error) => (broken = error)
            client.on('error', onError)
            try {
                await client.query('begin')
                const result = await fn({
                    query: (text, values) => client.query<any>(text, values),
                    exec: (text) => client.query(text),
                })
                await client.query('commit')
                return result
            } catch (error) {
                await client.query('rollback').catch((lost: Error) => (broken = lost))
                throw error
            } finally {
                client.off('error', onError)
                client.release(broken)
            }
        },
        boss: { db: { executeSql: (text, values) => pool.query(text, values) } },
        close: () => pool.end(),
    }
}

/** Local dev and tests only. `dir` keeps the data, and without it the data lives in memory. */
export async function openPglite(dir?: string): Promise<Db> {
    const { PGlite } = await import('@electric-sql/pglite')
    if (dir) mkdirSync(dir, { recursive: true })
    const lite = await PGlite.create(dir)
    return {
        query: (text, values) => lite.query<any>(text, values),
        exec: (text) => lite.exec(text),
        tx: (fn) =>
            lite.transaction((tx) =>
                fn({ query: (text, values) => tx.query<any>(text, values), exec: (text) => tx.exec(text) })
            ),
        boss: { db: fromPglite(lite), backend: 'pglite' },
        close: () => lite.close(),
    }
}
