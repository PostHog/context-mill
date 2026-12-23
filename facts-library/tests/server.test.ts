import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { type TestContext, test } from 'node:test'
import { createApp } from '../src/app.ts'
import { openPostgres } from '../src/db.ts'
import { emptyDatabase, needsPostgres, until } from './support.ts'

/** Runs the real server on a free port, until it listens or exits. */
async function run(t: TestContext, env: Record<string, string>) {
    const child = spawn(process.execPath, ['src/server.ts'], {
        cwd: new URL('..', import.meta.url),
        env: { PATH: process.env.PATH!, PORT: '0', ...env },
    })
    t.after(() => child.kill('SIGKILL'))
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk))
    const exited = once(child, 'exit')
    await until('the server listens or exits', () => text.includes('listening') || child.exitCode !== null)
    return { child, exited, output: text }
}

// An open route would let anyone who reaches the app act without a name.
test('only the health check works without a signed-in email', async () => {
    const app = createApp()
    app.get('/me', (c) => c.text(c.get('email')))
    assert.equal((await app.request('/healthz')).status, 200)
    assert.equal((await app.request('/me')).status, 401)
    assert.equal((await app.request('/me', { headers: { 'x-auth-request-email': ' ' } })).status, 401)
    const signedIn = await app.request('/me', { headers: { 'x-auth-request-email': 'Me@PostHog.com' } })
    assert.equal(await signedIn.text(), 'me@posthog.com')
})

// HostHog stops the old version on each deploy, and kills it if it doesn't leave by itself.
test('the server starts, answers and stops cleanly', needsPostgres, async (t) => {
    const url = await emptyDatabase()
    const { child, exited, output } = await run(t, { DATABASE_URL: url, DEV_EMAIL: 'dev@posthog.com' })
    const port = output.match(/port (\d+)/)?.[1]
    assert.equal((await fetch(`http://localhost:${port}/healthz`)).status, 200)
    // DEV_EMAIL must do nothing in production.
    assert.equal((await fetch(`http://localhost:${port}/`)).status, 401)
    child.kill('SIGTERM')
    assert.deepEqual(await exited, [0, null])
    // The app would answer without its tables or its queue, and only fail once someone used them.
    const db = openPostgres(url)
    t.after(() => db.close())
    await db.query('select 1 from job_runs')
    assert.equal((await db.query("select 1 from pgboss.queue where name = 'jobs'")).rows.length, 1)
})

// A version that opened its port without a database would replace one that works. A broken address used to be
// printed whole, with its password.
for (const [name, env, reason] of [
    ['the database is down', { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/app' }, /ECONNREFUSED/],
    ['the database address is broken', { DATABASE_URL: 'postgres://u:hunter2#@127.0.0.1/app' }, /not a valid URL/],
    ['no database is set', {}, /DATABASE_URL is required/],
] as const) {
    test(`the server doesn't start when ${name}`, async (t) => {
        const { child, output } = await run(t, env)
        assert.equal(child.exitCode, 1)
        assert.match(output, reason)
        assert.doesNotMatch(output, /listening|hunter2/)
    })
}
