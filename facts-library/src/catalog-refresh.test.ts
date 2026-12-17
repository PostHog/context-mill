import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { settleBindings } from './bindings.js'
import { DEFAULT_DOCS_REPO } from './git.js'
import { verifyAndSettleDocChange } from './verify.js'
import {
    actor,
    setup,
    run,
    docsPath,
    patch,
    bindFixture,
    reverse,
    behavior,
    type Fixture,
} from './test/catalog-fixture.test.js'

const newPath = 'contents/docs/sql/functions.mdx'
async function remote(t: TestContext) {
    const tmp = mkdtempSync(join(tmpdir(), 'hogref-binding-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))
    const origin = join(tmp, 'docs-origin.git')
    const seed = join(tmp, 'seed')
    const local = join(tmp, 'checkout')
    mkdirSync(origin)
    mkdirSync(seed)
    run(origin, 'init', '--bare', '-q', '-b', 'main')
    run(seed, 'init', '-q', '-b', 'main')
    run(seed, 'remote', 'add', 'origin', origin)
    mkdirSync(join(seed, 'contents/docs/sql'), { recursive: true })
    function commit(path: string, content: string) {
        writeFileSync(join(seed, path), content + '\n')
        run(seed, 'add', '.')
        run(seed, 'commit', '-qm', 'update docs')
        run(seed, 'push', '-q', 'origin', 'main')
        return run(seed, 'rev-parse', 'HEAD')
    }
    const initial = commit(docsPath, '# Old path')
    run(tmp, 'clone', '-q', origin, local)
    run(local, 'config', '--replace-all', 'remote.origin.fetch', '+refs/heads/deleted:refs/remotes/origin/deleted')
    const fixture = await setup(t, local)
    const refresh = () => fixture.post('/api/repos/refresh', JSON.stringify({ repo: DEFAULT_DOCS_REPO }))
    return { ...fixture, initial, seed, commit, refresh, head: () => run(local, 'rev-parse', 'HEAD') }
}

test('manual and worker refresh recover a stale fetch refspec without moving HEAD', async (t) => {
    const { initial, head, page, refresh, commit, jobs, sql } = await remote(t)
    const shaNew = commit(newPath, '# Renamed path')
    const beforeSync = await page('/sync')
    assert.ok(beforeSync.includes('1 stale binding · Update'))
    assert.ok(beforeSync.includes('Repository Bindings'))
    assert.ok(beforeSync.includes(`Behind origin/main (${shaNew.slice(0, 7)})`))
    assert.ok(beforeSync.includes('Fetch &amp; bump to origin/main'))
    const res = await refresh()
    assert.equal(res.status, 200)
    const { refreshed } = (await res.json()) as {
        refreshed: Array<{ boundRef: string; boundSha: string; freshness: string }>
    }
    assert.equal(refreshed[0]?.boundRef, 'refs/remotes/origin/main')
    assert.equal(refreshed[0]?.boundSha, shaNew)
    assert.equal(refreshed[0]?.freshness, 'fresh')
    assert.equal(head(), initial)
    const afterSync = await page('/sync')
    assert.ok(!afterSync.includes('1 stale binding · Update'))
    assert.ok(!afterSync.includes('Fetch &amp; bump to origin/main'))
    assert.ok(afterSync.includes(`origin/main @ ${shaNew.slice(0, 7)}`))

    const third = commit(newPath, '# Third commit')
    await jobs.enqueue('propose_entrypoints', { repo: DEFAULT_DOCS_REPO }, actor)
    await jobs.stop()
    const { rows } = await sql.query('select bound_ref,bound_sha from repositories where slug=$1', [DEFAULT_DOCS_REPO])
    assert.deepEqual(rows, [{ bound_ref: 'refs/remotes/origin/main', bound_sha: third }])
    assert.equal(head(), initial)
})

async function legacyFix({ fixture, sql, git, settle }: Fixture, sha: string) {
    await bindFixture(sql, fixture.sha2, sha)
    await startTracking(sql, 'hogql', actor)
    await settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    // A legacy covered surface and a current verified gap share the same docs commit.
    await sql.query(
        `update facts set docs_status='covered',docs_path=$1,docs_line=1,
        docs_excerpt='# New page',docs_checked_sha=$2 where code=$3`,
        [newPath, sha, reverse.code]
    )
    await settleBindings(
        sql,
        git,
        {
            code: behavior.code,
            source_sha: fixture.sha2,
            docs_sha: sha,
            query: 'Old path',
            bindings: [
                {
                    path: docsPath,
                    line: 1,
                    excerpt: '# Old path',
                    verdict: 'unrelated',
                    rationale: 'The heading omits the supported argument count.',
                },
            ],
            miss_reason: 'The docs do not state the allowed number of arguments.',
        },
        'reviewer@example.org'
    )
    // Older installations also tracked a target page for misses.
    await sql.query('update facts set docs_path=$1,docs_line=1 where code=$2', [docsPath, behavior.code])
    return verifyAndSettleDocChange(
        sql,
        {
            domain_slug: 'hogql',
            target_path: docsPath,
            target_sha: sha,
            fact_codes: [behavior.code],
            patch_diff: patch('# Old path', '# Updated path'),
        },
        actor,
        null,
        git
    )
}

test('removing a target invalidates only its fact and draft and queues one targeted recheck', async (t) => {
    const f = await remote(t)
    const sha = f.commit(newPath, '# New page')
    await f.refresh()
    const saved = await legacyFix(f, sha)
    run(f.seed, 'rm', docsPath)
    const newer = f.commit('contents/docs/sql/unrelated.mdx', '# Unrelated')
    await f.refresh()
    const html = await f.page('/catalog/hogql?fact=' + behavior.code)
    assert.ok(html.includes('Stale (1)'))
    assert.ok(html.includes('Re-check stale (1)'))
    assert.ok(html.includes(`Docs file moved or deleted (${docsPath} missing at ${newer.slice(0, 7)})`))
    const fix = await f.page('/catalog/hogql/fixes/' + saved.id)
    assert.ok(fix.includes('Patch out of date'))
    assert.match(fix, /Draft withheld until the evidence is current/)
    assert.doesNotMatch(fix, /Updated path|Copy patch/)
    assert.ok(fix.includes(`Target file moved or deleted (${docsPath} missing at ${newer.slice(0, 7)})`))
    await f.jobs.pausePool(true)
    const res = await f.post('/api/domains/hogql/recheck-stale')
    assert.equal(res.status, 200)
    const result = (await res.json()) as { staleFacts: number; enqueued: Array<{ queue: string; scope_label: string }> }
    assert.equal(result.staleFacts, 1)
    const crawls = result.enqueued.filter((j) => j.queue === 'crawl_behavior')
    assert.equal(crawls.length, 1)
    assert.ok(crawls[0]?.scope_label.includes('arrays.py'))
})
