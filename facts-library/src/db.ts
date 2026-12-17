import { readFileSync } from 'node:fs'
import pg from 'pg'

export interface QueryResult<R = Record<string, unknown>> {
    rows: R[]
}

export interface SqlTx {
    query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<R>>
}

export interface Sql extends SqlTx {
    exec(sqlText: string): Promise<unknown>
    withTransaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>
    close(): Promise<void>
}

export interface PGliteAdapterTarget {
    query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<R>>
    exec(sqlText: string): Promise<unknown>
    transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>
    close(): Promise<void>
}

export function normalizeDatabaseUrl(raw: string): string {
    const url = new URL(raw)
    const isLoopback = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(url.hostname)
    if (!isLoopback && !url.searchParams.has('sslmode')) {
        // HostHog's managed Postgres certificate is not in Node's default trust store.
        url.searchParams.set('sslmode', 'no-verify')
    }
    return url.toString()
}

export function connectPostgres(rawUrl: string): Sql {
    const connectionString = normalizeDatabaseUrl(rawUrl)
    const pool = new pg.Pool({
        connectionString,
        max: 6,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 10_000,
    })
    pool.on('error', (err) => {
        console.error('[postgres] idle pool error:', err)
    })

    return {
        query: <R = Record<string, unknown>>(text: string, params?: unknown[]) =>
            pool.query(text, params) as unknown as Promise<QueryResult<R>>,
        exec: (sqlText: string) => pool.query(sqlText),
        async withTransaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
            const client = await pool.connect()
            try {
                await client.query('begin')
                const out = await fn({
                    query: <R = Record<string, unknown>>(text: string, params?: unknown[]) =>
                        client.query(text, params) as unknown as Promise<QueryResult<R>>,
                })
                await client.query('commit')
                return out
            } catch (err) {
                await client.query('rollback').catch(() => {})
                throw err
            } finally {
                client.release()
            }
        },
        close: () => pool.end(),
    }
}

export function wrapPglite(pglite: PGliteAdapterTarget): Sql {
    return {
        query: <R = Record<string, unknown>>(text: string, params?: unknown[]) => pglite.query<R>(text, params),
        exec: (sqlText: string) => pglite.exec(sqlText),
        withTransaction: <T>(fn: (tx: SqlTx) => Promise<T>) => pglite.transaction(fn),
        close: () => pglite.close(),
    }
}

const SCHEMA_SQL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')

export async function migrate(sql: Sql): Promise<void> {
    await sql.exec(SCHEMA_SQL)
    await sql.exec(readFileSync(new URL('./tracking.sql', import.meta.url), 'utf8'))
}
