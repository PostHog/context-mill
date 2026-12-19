import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { sources } from './sources.js'

function repository(t: TestContext) {
    const cwd = mkdtempSync(join(tmpdir(), 'source-check-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    const write = (path: string, body: string) => writeFileSync(join(cwd, path), body)
    const commit = () => {
        git('add', '.')
        git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'Add source')
        return git('rev-parse', 'HEAD')
    }
    return { cwd, write, commit, git }
}

test('citations use the inspected line at the original commit even after the checkout moves', async (t) => {
    const { cwd, write, commit, git } = repository(t)
    write('menu.ts', 'restoreAll()\nrestore()\n')
    const original = commit()
    const current = await sources(cwd)
    await current.read('menu.ts', 1, 1)
    assert.throws(() => current.citation('R0:1', 'restore'))
    assert.throws(() => current.citation('R0:2', 'restore'))
    write('menu.ts', 'remove()\n')
    commit()
    write('menu.ts', 'uncommitted()')
    await current.read('menu.ts', 2, 2)
    const pin = { path: 'menu.ts', line: 2, quote: 'restore()', commit: original }
    assert.deepEqual(current.citation('R0:2', 'restore'), pin)
    const replay = await sources(cwd, original)
    assert.throws(() => replay.citation('R0:2', 'restore'))
    await replay.read('menu.ts', 1, 2)
    assert.deepEqual(replay.citation('R0:2', 'restore'), pin)
    mkdirSync(join(cwd, 'nested'))
    await assert.rejects(sources(join(cwd, 'nested')), /repository root/)
    await assert.rejects(sources(cwd, 'HEAD'))
    await assert.rejects(sources(cwd, git('rev-parse', 'HEAD^{tree}')))
})

test('paging retains the file handle and distinguishes readable code from withheld lines', async (t) => {
    const { cwd, write, commit } = repository(t)
    const lines = Array.from({ length: 241 }, (_, i) => 'task_' + i + '()')
    lines[0] = '@transaction.atomic'
    lines[1] = 'contact = "test@example.invalid"'
    write('routes:dev.py', lines.join('\n'))
    write('protected.txt', ['BEGIN', 'PRIVATE', 'KEY'].join(' ') + '\nprivate fixture\n')
    commit()
    const source = await sources(cwd)
    const page = await source.read('routes:dev.py', 1, 241)
    assert.equal(page.next, 241)
    assert.equal(page.withheld, 1)
    assert.equal(page.lines.length, 239)
    assert.equal(source.citation('R0:1', 'atomic').quote, '@transaction.atomic')
    assert.throws(() => source.citation('R0:2', 'contact'))
    assert.throws(() => source.citation('R0:241', 'task_240'))
    assert.equal((await source.read('routes:dev.py', 241, 241)).next, undefined)
    assert.equal(source.citation('R0:241', 'task_240').path, 'routes:dev.py')
    await assert.rejects(source.read('protected.txt', 2, 2))
    await assert.rejects(source.read('../routes:dev.py', 1, 2))
    await assert.rejects(source.read('routes:dev.py', 0, 1))
})
