import { readFileSync } from 'node:fs'
import pg from 'pg'

export interface QueryResult<R = Record<string, unknown>> {
    rows: R[]
}

export interface Sql {
    query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<R>>
    exec?(sqlText: string): Promise<unknown>
    close?(): Promise<void>
}

export function normalizeDatabaseUrl(raw: string): string {
    const url = new URL(raw)
    if (!/^(localhost|127\.0\.0\.1|::1)$/.test(url.hostname)) {
        // HostHog's managed Postgres certificate is not in Node's default trust store.
        url.searchParams.set('sslmode', 'no-verify')
    }
    return url.toString()
}

export function connectPostgres(rawUrl: string): Sql {
    const connectionString = normalizeDatabaseUrl(rawUrl)
    const pool = new pg.Pool({ connectionString, max: 5 })
    return {
        query: <R = Record<string, unknown>>(text: string, params?: unknown[]) =>
            pool.query(text, params) as unknown as Promise<QueryResult<R>>,
        exec: (sqlText: string) => pool.query(sqlText),
        close: () => pool.end(),
    }
}

const SCHEMA_SQL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')

export async function migrate(sql: Sql): Promise<void> {
    if (sql.exec) {
        await sql.exec(SCHEMA_SQL)
    } else {
        await sql.query(SCHEMA_SQL)
    }
}
