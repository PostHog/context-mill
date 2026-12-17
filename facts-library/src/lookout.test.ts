import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGitReader } from './git.js'
import { findSources, rootTools } from './lookout.js'

function repository(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'lookout-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const run = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    run('init', '-q')
    function commit(tree: Record<string, string>) {
        for (const [path, text] of Object.entries(tree)) {
            mkdirSync(dirname(join(dir, path)), { recursive: true })
            writeFileSync(join(dir, path), text)
        }
        run('add', '.')
        run(
            '-c',
            'commit.gpgsign=false',
            '-c',
            'user.name=Operator',
            '-c',
            'user.email=operator@example.com',
            'commit',
            '-qm',
            'fixture'
        )
        return run('rev-parse', 'HEAD')
    }
    return { git: createGitReader({ posthogRepoPath: dir }), commit, dir }
}

test('source leads join filename and text matches without leaking code or test fixtures', async (t) => {
    const { git, commit } = repository(t)
    const path = 'services/mcp/definitions/proxy-records.yaml'
    const sha = commit({
        [path]: 'category: service\noperation: proxy_records_list\nsecret: DO_NOT_EMIT\nnotes: Managed reverse proxy',
        'services/mcp/schema/generated-tool-definitions.json':
            '{"operation":"ProxyRecords", "description":"managed-reverse-proxy"}',
        'frontend/src/ManagedReverseProxy.tsx': 'export const Enabled = true',
        'posthog/api/settings.py': '\nclass ProxyRecords: pass\n',
        'src/schema/project.ts': '// proxy.records',
        'config/root.toml': '# proxy/records',
        'tests/proxy-records.ts': '',
        'src/test_proxy_records.py': '',
        'src/proxyRecords.test.tsx': '',
        'src/proxyRecords.stories.tsx': '',
        'dir/__snapshots__/proxy_records.json': '',
        'src/fixtures/proxyRecords.ts': '',
        'migrations/proxy_records.py': '',
        'notes/proxy-records.md': '',
    })
    const expected = await findSources(git, { sha, terms: ['proxy_records'] })
    assert.equal(expected.total, 5)
    assert.equal(expected.scanned_paths, 6)
    assert.deepEqual(expected.items[0], { path, reason: 'path and reference', line: 2, area: 'mcp', generated: false })
    assert.ok(expected.items.find((x) => x.generated && x.area === 'mcp' && x.line === 1))
    assert.equal(expected.items.find((x) => x.area === 'api')?.line, 2)
    assert.equal(expected.next_after, null)
    assert.ok(!JSON.stringify(expected).includes('DO_NOT_EMIT'))
    for (const phrase of ['proxy-records', 'ProxyRecords', 'PROXY RECORDS']) {
        assert.deepEqual(await findSources(git, { sha, terms: [phrase] }), expected)
    }
    const managed = await findSources(git, { sha, terms: ['managed reverse proxy'] })
    assert.equal(managed.total, 3)
    assert.equal(managed.items.find((x) => x.path === path)?.line, 4)
    assert.equal(managed.items.find((x) => x.area === 'ui')?.reason, 'path')
    const [tool] = rootTools(git)
    assert.equal(tool?.name, 'find_sources')
    assert.deepEqual(await tool?.execute({ sha, terms: ['managed reverse proxy'] }, { actor: 'reviewer' }), managed)
})

test('pages cover every distinct path, even across commits, and reject foreign cursors', async (t) => {
    const { git, commit, dir } = repository(t)
    const sha = commit(
        Object.fromEntries(Array.from({ length: 321 }, (_, i) => ['folder/path ' + i + '.py', 'result = "Notebook"\n']))
    )
    const newer = commit({ 'folder/later.ts': 'Notebook' })
    writeFileSync(join(dir, 'folder/path 0.py'), 'changed working copy')
    const first = await findSources(git, { sha, terms: ['notebook'], limit: 20 })
    assert.ok(first.next_after)
    const terms = ['notebook']
    await assert.rejects(findSources(git, { sha: newer, terms, after: first.next_after }), /cursor/)
    await assert.rejects(findSources(git, { sha, terms: ['other'], after: first.next_after }), /cursor/)
    await assert.rejects(findSources(git, { sha, terms, after: 'not-a-cursor' }), /cursor/)
    const names = first.items.map((row) => row.path)
    let cursor: string | null = first.next_after
    while (cursor) {
        const page = await findSources(git, { sha, terms, after: cursor, limit: 29 })
        assert.equal(page.total, 321)
        names.push(...page.items.map((row) => row.path))
        cursor = page.next_after
    }
    assert.equal(names.length, 321)
    assert.equal(new Set(names).size, 321)
    assert.equal((await findSources(git, { sha: newer, terms })).total, 322)
    assert.deepEqual(await findSources(git, { sha, terms, limit: 20 }), first)
})

test('lookout returns an empty result only when the bounded query and pinned repository are valid', async (t) => {
    const { git, commit } = repository(t)
    const sha = commit({ 'index.ts': 'const api = 2' })
    for (const terms of [[], ['x'], ['api.*'], ['--help'], ['A'.repeat(81)], Array(9).fill('api')]) {
        await assert.rejects(findSources(git, { sha, terms }))
    }
    await assert.rejects(findSources(git, { sha, terms: ['api'], limit: 101 }))
    await assert.rejects(findSources(git, { sha: 'HEAD', terms: ['api'] }))
    await assert.rejects(findSources(git, { sha: '0'.repeat(40), terms: ['api'] }), /failed/)
    const empty = await findSources(git, { sha, terms: ['notebook'] })
    assert.equal(empty.total, 0)
    assert.equal(empty.next_after, null)
})
