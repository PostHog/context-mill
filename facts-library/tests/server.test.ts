import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { type TestContext, test } from 'node:test'
import { createApp } from '../src/app.ts'
import { emptyDatabase, needsPostgres } from './support.ts'

/** Runs the real server on a free port. `output` collects what it prints. */
function run(t: TestContext, env: Record<string, string>): { child: ChildProcess; output: () => string } {
    const child = spawn(process.execPath, ['src/server.ts'], {
        cwd: new URL('..', import.meta.url),
        env: { PATH: process.env.PATH!, PORT: '0', ...env },
    })
    t.after(() => child.kill('SIGKILL'))
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk))
    return { child, output: () => text }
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
    const { child, output } = run(t, { DATABASE_URL: await emptyDatabase(), DEV_EMAIL: 'dev@posthog.com' })
    const exited = once(child, 'exit')
    while (!output().includes('listening')) await Promise.race([once(child.stdout!, 'data'), exited])
    const port = output().match(/port (\d+)/)?.[1]
    assert.equal((await fetch(`http://localhost:${port}/healthz`)).status, 200)
    // DEV_EMAIL must do nothing in production.
    assert.equal((await fetch(`http://localhost:${port}/`)).status, 401)
    child.kill('SIGTERM')
    assert.deepEqual(await exited, [0, null])
})

// A version that opened its port without a database would replace one that works.
for (const [name, env, reason] of [
    ['the database is down', { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/app' }, /ECONNREFUSED/],
    ['no database is set', {}, /DATABASE_URL is required/],
] as const) {
    test(`the server doesn't start when ${name}`, async (t) => {
        const { child, output } = run(t, env)
        assert.deepEqual(await once(child, 'exit'), [1, null])
        assert.match(output(), reason)
        assert.doesNotMatch(output(), /listening/)
    })
}
