import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from './db.ts'

const MIGRATIONS = join(import.meta.dirname, '../migrations')
const LOCK = 620_001

/**
 * Applies each numbered SQL file once, all in one transaction. A second copy of the app waits its turn.
 * During a deploy the old version keeps running on the new schema, so a file must not break it.
 */
export async function migrate(db: Db, dir = MIGRATIONS): Promise<string[]> {
    const files = readdirSync(dir)
        .filter((name) => name.endsWith('.sql'))
        .sort()
    return db.tx(async (tx) => {
        await tx.query('select pg_advisory_xact_lock($1)', [LOCK])
        await tx.exec(`create table if not exists schema_migrations (
            name text primary key,
            applied_at timestamptz not null default now()
        )`)
        const { rows } = await tx.query<{ name: string }>('select name from schema_migrations')
        const applied = new Set(rows.map((row) => row.name))
        const missing = files.filter((name) => !applied.has(name))
        for (const name of missing) {
            await tx.exec(readFileSync(join(dir, name), 'utf8'))
            await tx.query('insert into schema_migrations (name) values ($1)', [name])
        }
        return missing
    })
}
