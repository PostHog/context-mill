import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { getDomainCatalogData } from './catalog.js'
import { migrate, wrapPglite } from './db.js'
import { createGitReader, DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO } from './git.js'
import { verifyAndSettleFacts } from './verify.js'

async function fixture(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-check-'))
    const sql = wrapPglite(new PGlite())
    t.after(async () => {
        await sql.close()
        rmSync(dir, { recursive: true, force: true })
    })
    await migrate(sql)
    const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
    run('init', '-q', '-b', 'main')
    mkdirSync(join(dir, 'contents/docs'), { recursive: true })
    writeFileSync(join(dir, 'first.ts'), 'root()\n')
    const doc = 'contents/docs/root.mdx'
    const commit = async (other: string, docs: string) => {
        writeFileSync(join(dir, 'second.ts'), other)
        writeFileSync(join(dir, doc), docs)
        run('add', '.')
        run(
            '-c',
            'user.name=Test',
            '-c',
            'user.email=test@example.org',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-qm',
            'fixture'
        )
        const sha = run('rev-parse', 'HEAD')
        await sql.query(
            `insert into repositories(slug,bound_sha) values ($1,$3),($2,$3)
             on conflict(slug) do update set bound_sha=$3`,
            [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO, sha]
        )
        return sha
    }
    const git = createGitReader({ repos: { [DEFAULT_MAIN_REPO]: dir, [DEFAULT_DOCS_REPO]: dir } })
    const docs = 'This feature is available to members.'
    const first = await commit('if (member) show()', docs)
    await verifyAndSettleFacts(
        sql,
        git,
        {
            commit_sha: first,
            facts: [
                {
                    code: 'SRF-APP-0001',
                    canonical_key: 'ui:root',
                    internal_name: 'Root',
                    public_name: 'Root',
                    kind: 'ui',
                    fact_type: 'surface',
                    labels: ['example'],
                    pins: [
                        { path: 'first.ts', quote: 'root()', start_line: 1, end_line: 1 },
                        { path: 'second.ts', quote: 'show()', start_line: 1, end_line: 1 },
                    ],
                },
            ],
        },
        'owner'
    )
    await sql.query(
        `update facts set docs_status='covered',docs_path=$1,docs_line=1,docs_excerpt=$2,docs_checked_sha=$3`,
        [doc, docs, first]
    )
    const view = () => getDomainCatalogData(sql, { domainSlug: 'example' }, git)
    return { sql, git, view, commit, docs }
}

test('the catalog follows moved source and docs quotes and checks pins beyond the preview', async (t) => {
    const { view, commit, docs } = await fixture(t)
    await commit('// header\nif (member) show()', '# Info\n' + docs)
    const moved = await view()
    assert.equal(moved.staleCount, 0)
    assert.equal(moved.selectedFact?.pin?.path, 'first.ts')
    await commit('// header\nif (employee) show()', '# Info\n' + docs)
    const changed = await view()
    assert.equal(changed.staleCount, 1)
    assert.match(changed.selectedFact!.stale_reasons.join(' '), /second\.ts/)
    assert.doesNotMatch(changed.selectedFact!.stale_reasons.join(' '), /first\.ts|root\.mdx/)
})

test('stored review flags survive without Git and failed comparisons never appear fresh', async (t) => {
    const { view, sql, git, commit } = await fixture(t)
    await commit('if (member) show()', 'Other claim')
    assert.match((await view()).selectedFact!.stale_reasons.join(' '), /root\.mdx/)
    git.listChangedPaths = async () => {
        throw new Error('offline')
    }
    const reasons = (await view()).selectedFact!.stale_reasons.join(' ')
    assert.match(reasons, /Could not verify source/)
    assert.match(reasons, /Could not verify docs/)
    await sql.query('update facts set needs_recheck=true, docs_stale=true')
    const offline = await getDomainCatalogData(sql, { domainSlug: 'example' })
    assert.equal(offline.staleCount, 1)
    assert.deepEqual(offline.selectedFact?.stale_reasons, [
        'Source evidence needs review',
        'The relevant documentation changed',
    ])
})
