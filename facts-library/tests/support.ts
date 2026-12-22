import { randomUUID } from 'node:crypto'
import { after, describe } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { type Db, openPglite, openPostgres } from '../src/db.ts'

const SERVER = process.env.TEST_DATABASE_URL
if (!SERVER && process.env.CI) throw new Error('CI must set TEST_DATABASE_URL, or the Postgres tests would be skipped')

/** For `describe` and `test`. Two workers at once need real Postgres, since PGlite has one connection. */
export const needsPostgres = { concurrency: 4, skip: SERVER ? false : 'Set TEST_DATABASE_URL to run this' }

const created: string[] = []
after(() => admin(...created.map((name) => `drop database ${name} with (force)`)))

async function admin(...statements: string[]): Promise<void> {
    if (!statements.length) return
    const client = new pg.Client(SERVER)
    await client.connect()
    for (const sql of statements) await client.query(sql)
    await client.end()
}

/** An empty Postgres database, dropped when the test file is done. */
export async function emptyDatabase(): Promise<string> {
    const name = `test_${randomUUID().replaceAll('-', '')}`
    await admin(`create database ${name}`)
    created.push(name)
    const url = new URL(SERVER!)
    url.pathname = name
    return url.toString()
}

/** Runs the same tests on what a laptop uses and on what HostHog uses. */
export function onBoth(name: string, tests: (open: () => Promise<Db>) => void): void {
    describe(`${name} on PGlite`, { concurrency: 4 }, () => tests(() => openPglite()))
    describe(`${name} on Postgres`, needsPostgres, () => tests(async () => openPostgres(await emptyDatabase())))
}

/** Waits for something to become true, and fails after 15 seconds. */
export async function until(what: string, check: () => unknown): Promise<void> {
    for (const deadline = Date.now() + 15_000; Date.now() < deadline; await sleep(25)) if (await check()) return
    throw new Error(`Gave up waiting until ${what}`)
}
