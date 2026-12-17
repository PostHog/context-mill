import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { getRepoBindingsStatus } from './catalog-repositories.js'
import { DEFAULT_MAIN_REPO } from './git.js'
import { run, setup } from './test/catalog-fixture.test.js'

test('offline snapshots stay pinned across page checks, explicit refreshes and mirror setup', async (t) => {
    const original = { ...process.env }
    t.after(() => {
        for (const k of ['FACTS_OFFLINE', 'GIT_TRACE2_EVENT', 'GIT_COMMITTER_DATE']) {
            if (original[k] === undefined) delete process.env[k]
            else process.env[k] = original[k]
        }
    })
    process.env.FACTS_OFFLINE = '1'
    process.env.GIT_COMMITTER_DATE = '2020-01-01T00:00:00Z'
    const { git, sql, fixture, post, page } = await setup(t)
    const trace = join(fixture.dir, 'git-trace.jsonl')
    run(fixture.dir, 'remote', 'add', 'origin', fixture.dir)
    process.env.GIT_TRACE2_EVENT = trace

    const before = await sql.query('select slug, bound_ref, bound_sha, updated_at from repositories order by slug')
    const forced = await getRepoBindingsStatus(sql, git, { checkRemote: true, forceRemote: true })
    for (const binding of forced) {
        assert.equal(binding.boundSha, fixture.sha2)
        assert.equal(binding.remoteSha, null)
        assert.equal(binding.remoteCheckedAt, null)
        assert.equal(binding.remoteError, null)
        assert.equal(binding.freshness, 'fresh')
        assert.deepEqual(binding.staleReasons, [])
        assert.ok(binding.ageDays && binding.ageDays > 2)
    }
    const sync = await page('/sync')
    assert.match(sync, /Pinned offline/)
    assert.doesNotMatch(sync, /Commit is \d+d old|action="\/api\/repos\/refresh"/)
    assert.equal((await post('/api/repos/check')).status, 200)
    for (const repo of [DEFAULT_MAIN_REPO, 'all']) {
        const refresh = await post('/api/repos/refresh', JSON.stringify({ repo }))
        assert.equal(refresh.status, 400)
        assert.match(await refresh.text(), /pinned offline/i)
    }
    await assert.rejects(git.fetchRepoOrigin(), /pinned offline/i)
    await assert.rejects(git.ensureBareMirror(DEFAULT_MAIN_REPO, 'https://example.invalid/fixture'), /pinned offline/i)
    assert.equal(await git.resolveHeadSha(), fixture.sha2)
    const after = await sql.query('select slug, bound_ref, bound_sha, updated_at from repositories order by slug')
    assert.deepEqual(before.rows, after.rows)
    assert.ok(!existsSync(join(fixture.dir, '.git', 'FETCH_HEAD')))
    const operations = readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row))
        .filter((event) => event.event === 'cmd_name')
        .map((event) => event.name)
    assert.ok(operations.includes('rev-parse'))
    assert.deepEqual(
        operations.filter((name) => ['ls-remote', 'fetch', 'clone', 'pull', 'update-ref'].includes(name)),
        []
    )
})
