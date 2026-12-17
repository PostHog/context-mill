import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createGitReader } from './git.js'
import { inventory } from './inventory.js'
import { initFixtureRepo, run } from './test/catalog-fixture.test.js'

test('inventory pages share one immutable Git blob across slices, with explicit size and retention limits', async (t) => {
    const { dir } = initFixtureRepo(t)
    const git = createGitReader({ posthogRepoPath: dir })
    const path = 'actions.ts'
    const contents = Array.from({ length: 4999 }, () => '// comment').join('\n') + "\nregister('final')"
    writeFileSync(join(dir, path), contents)
    for (let i = 0; i < 32; i++) writeFileSync(join(dir, 'f' + i), String(i))
    writeFileSync(join(dir, 'large'), 'line\n' + 'x'.repeat(8 * 1024 * 1024 - 4096))
    writeFileSync(join(dir, 'huge'), 'x'.repeat(8 * 1024 * 1024 + 10))
    run(dir, 'add', '.')
    run(dir, 'commit', '-qm', 'test input')
    const sha = run(dir, 'rev-parse', 'HEAD')
    const log = join(dir, 'trace')
    const old = process.env.GIT_TRACE2_EVENT
    t.after(() => {
        if (old === undefined) delete process.env.GIT_TRACE2_EVENT
        else process.env.GIT_TRACE2_EVENT = old
    })
    process.env.GIT_TRACE2_EVENT = log
    const reads = () =>
        readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((row) => JSON.parse(row))
            .filter((row) => row.event === 'start' && row.argv?.includes(sha + ':' + path) && row.argv.includes('show'))
            .length
    const scan = await inventory(git, sha, { roots: [{ path, calls: ['register'] }] })
    assert.deepEqual(scan.issues, [])
    assert.equal(scan.candidates[0]?.start_line, 5000)
    assert.equal(reads(), 1)
    await assert.rejects(git.readLinesAtSha(sha, path, 1, 5000), /slice cap/)
    const page = await git.readLinesAtSha(sha, path, 5000, 5000)
    page.lines[0]!.text = 'mutated'
    assert.equal((await git.readLinesAtSha(sha, path, 5000, 5000)).text, "register('final')")
    assert.equal(reads(), 1)
    for (let i = 0; i < 32; i++) await git.readLinesAtSha(sha, 'f' + i, 1, 1)
    await Promise.all([1, 2, 3].map((i) => git.readLinesAtSha(sha, path, i, i)))
    assert.equal(reads(), 2)
    // This blob fits by itself but cannot share the byte budget with actions.ts.
    assert.equal((await git.readLinesAtSha(sha, 'large', 1, 1)).text, 'line')
    assert.equal((await git.readLinesAtSha(sha, path, 1, 1)).text, '// comment')
    assert.equal(reads(), 3)
    await assert.rejects(git.readLinesAtSha(sha, 'huge', 1, 1), /8 MiB/)
    writeFileSync(join(dir, path), "register('new')")
    run(dir, 'add', path)
    run(dir, 'commit', '-qm', 'new snapshot')
    const next = run(dir, 'rev-parse', 'HEAD')
    assert.equal((await git.readLinesAtSha(next, path, 1, 1)).text, "register('new')")
    assert.equal((await git.readLinesAtSha(sha, path, 1, 1)).text, '// comment')
})
