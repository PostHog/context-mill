import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import pg from 'pg'
import { openPostgres, postgresUrl } from '../src/db.ts'
import { migrate } from '../src/migrate.ts'
import { emptyDatabase, needsPostgres, onBoth } from './support.ts'

function folder(t: TestContext, files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'migrations-'))
    t.after(() => rmSync(dir, { recursive: true }))
    for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql)
    return dir
}

onBoth('migrate', (open) => {
    // Running a file twice would fail the start of the app, or repeat a data change.
    test('applies new files once, in order', async (t) => {
        const db = await open()
        t.after(() => db.close())
        const files = { '002_b.sql': 'insert into a values (2)', '001_a.sql': 'create table a (n int)' }
        assert.deepEqual(await migrate(db, folder(t, files)), ['001_a.sql', '002_b.sql'])
        const more = folder(t, { ...files, '003_c.sql': 'insert into a values (3)' })
        assert.deepEqual(await migrate(db, more), ['003_c.sql'])
        assert.deepEqual((await db.query('select n from a order by n')).rows, [{ n: 2 }, { n: 3 }])
    })

    // Half a migration would leave a schema that no version of the app expects.
    test('a broken file leaves nothing behind', async (t) => {
        const db = await open()
        t.after(() => db.close())
        const dir = folder(t, { '001_a.sql': 'create table a (n int)', '002_b.sql': 'create table b (n int); nonsense' })
        await assert.rejects(migrate(db, dir), /nonsense/)
        const { rows } = await db.query("select to_regclass('a') as a, to_regclass('schema_migrations') as log")
        assert.deepEqual(rows, [{ a: null, log: null }])
    })
})

// A deploy starts a second copy while the first may still be starting.
test('two copies starting together apply each file once', needsPostgres, async (t) => {
    const url = await emptyDatabase()
    const copies = [openPostgres(url), openPostgres(url), openPostgres(url)]
    t.after(() => Promise.all(copies.map((db) => db.close())))
    const applied = await Promise.all(copies.map((db) => migrate(db)))
    assert.deepEqual(applied.flat(), ['001_job_runs.sql'])
})

// With plain `require`, node-postgres checks HostHog's certificate, doesn't trust it, and can't connect.
test("HostHog's sslmode=require encrypts without checking the certificate", () => {
    const sslOf = (url: string) => (new pg.Client(postgresUrl(url)) as unknown as { ssl: unknown }).ssl
    assert.deepEqual(sslOf('postgres://u:p@db.internal/app?sslmode=require'), { rejectUnauthorized: false })
    assert.equal(sslOf('postgres://u:p@localhost/app'), false)
    assert.deepEqual(sslOf('postgres://u:p@db.internal/app?sslmode=verify-full'), {})
})
