import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import {
    type BindingInput,
    bindingTools,
    changedDocsChecks,
    getBindings,
    searchDocs,
    settleBindings,
} from './bindings.js'
import { migrate, type Sql, wrapPglite } from './db.js'
import { createGitReader, DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO } from './git.js'
import { handleMcpJsonRpc } from './mcp.js'

describe('Pinned docs search and binding judgments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hogref-docs-'))
    const git = createGitReader({ repos: { [DEFAULT_DOCS_REPO]: dir } })
    const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
    const file = (path: string, text: string) => writeFileSync(join(dir, path), text)
    const commit = () => {
        run('add', '.')
        run(
            '-c',
            'user.name=test',
            '-c',
            'user.email=test@example.org',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-qm',
            'snapshot'
        )
        return run('rev-parse', 'HEAD')
    }
    const path = 'contents/docs/sql:guide.mdx'
    const code = 'SRF-SQL-0001'
    const source_sha = 'f'.repeat(40)
    const first = 'SortItems returns a sorted list.'
    const second = 'ITEMSORT returns an unordered set.'
    const mention = '- `SortItems`'
    const yes = {
        path,
        line: 1,
        excerpt: first,
        verdict: 'supports',
        rationale: 'This explicitly describes the sorting behavior.',
    } as const
    const no = {
        path,
        line: 2,
        excerpt: second,
        verdict: 'contradicts',
        rationale: 'The alias claims there is no ordering.',
    } as const
    let sql: Sql
    let docs_sha: string
    let clean: string
    let unrelated: string
    let relevant: string
    let scope: BindingInput

    before(async () => {
        run('init', '-q', '-b', 'main')
        file('news.md', 'SortItems\n'.repeat(1500))
        clean = commit()
        mkdirSync(join(dir, 'contents/docs'), { recursive: true })
        file(path, [first, second, mention, 'Another sentence.', 'One more sentence.'].join('\r\n'))
        file('contents/docs/large.md', 'repeatable\n'.repeat(155))
        docs_sha = commit()
        file('contents/docs/other.mdx', 'Other material.')
        unrelated = commit()
        file('contents/docs/other.mdx', 'Introducing the FooBar function.')
        relevant = commit()
        file(path, 'Dirty checkout')
        scope = { code, source_sha, docs_sha, query: 'sortitems', aliases: ['itemsort'], bindings: [] }
        sql = wrapPglite(new PGlite())
        await migrate(sql)
        await sql.query('insert into repositories (slug, bound_sha) values ($1,$2),($3,$4)', [
            DEFAULT_MAIN_REPO,
            source_sha,
            DEFAULT_DOCS_REPO,
            docs_sha,
        ])
        await sql.withTransaction(async (tx) => {
            const tracked = await startTracking(tx, 'hogql', 'test')
            await tx.query(
                `insert into facts (code,canonical_key,fact_type,kind,internal_name,public_name,exposure,first_seen_sha,last_seen_sha)
             select c,c,'surface','hogql',c,c,'public',$2,$2 from unnest($1::text[]) c`,
                [[code, 'SRF-SQL-0002', 'SRF-SQL-0003'], source_sha]
            )
            await tx.query("insert into fact_labels(fact_id,label_id,assigned_by) select id,$1,'human' from facts", [
                tracked.id,
            ])
        })
    })
    after(async () => {
        await sql?.close()
        rmSync(dir, { recursive: true, force: true })
    })

    it('uses the pinned docs tree, handles colons and aliases, and paginates beyond the old cut', async () => {
        const hits = await searchDocs(git, { query: 'sortitems', aliases: ['ItemSort', 'sortitems'], docs_sha })
        assert.equal(hits.total, 3)
        assert.deepEqual(hits.hits[1], { path, line: 2, text: second })
        const page = await searchDocs(git, { query: 'REPEATABLE', docs_sha, limit: 100 })
        assert.equal(page.total, 155)
        assert.equal(page.next_offset, 100)
        const rest = await searchDocs(git, { query: 'repeatable', docs_sha, limit: 100, offset: 100 })
        assert.equal(rest.hits.length, 55)
        assert.equal(rest.hits[54]?.line, 155)
        assert.equal(rest.next_offset, null)
        assert.equal(rest.digest, page.digest)
        await assert.rejects(searchDocs(git, { query: 'foo', docs_sha: clean }), /No contents\/docs/)
        await assert.rejects(searchDocs(git, { query: 'foo', docs_sha: 'e'.repeat(40) }), /search failed/)
        await assert.rejects(searchDocs(git, { query: '\n', docs_sha }))
    })

    it('verifies every passage and both commit bindings before materializing coverage', async () => {
        const invalid = [
            { ...yes, path: 'news.md' },
            { ...yes, path: 'contents/docs/../news.md' },
            { ...yes, excerpt: 'Dirty checkout' },
            { ...yes, line: 2 },
            { ...yes, end_line: 20 },
            { ...yes, line: 3, excerpt: mention },
        ]
        for (const b of invalid) {
            await assert.rejects(settleBindings(sql, git, { ...scope, bindings: [yes, b] }, 'analyst'))
        }
        await assert.rejects(settleBindings(sql, git, { ...scope, docs_sha: unrelated }, 'analyst'), /bound/)
        await assert.rejects(settleBindings(sql, git, { ...scope, source_sha: docs_sha }, 'analyst'), /bound/)
        await sql.query('update facts set needs_recheck=true where code=$1', [code])
        await assert.rejects(settleBindings(sql, git, scope, 'analyst'), /active and current/)
        await sql.query('update facts set needs_recheck=false where code=$1', [code])
        assert.equal((await getBindings(sql, code)).check, null)
    })

    it('keeps partial reviews unknown and preserves competing judgments, including a conflicting passage', async () => {
        await sql.query('update repositories set bound_sha=$1 where slug=$2', ['b'.repeat(40), DEFAULT_MAIN_REPO])
        await assert.rejects(settleBindings(sql, git, { ...scope, bindings: [yes] }, 'analyst'), /bound/)
        await sql.query('update repositories set bound_sha=$1 where slug=$2', [source_sha, DEFAULT_MAIN_REPO])
        const one = await settleBindings(sql, git, { ...scope, bindings: [yes] }, 'analyst')
        assert.deepEqual(one, { status: 'unknown', conflicts: 0, supports: 1, total: 3, judged: 1, remaining: 2 })
        const original = (await getBindings(sql, code)).bindings[0]!.id
        const nameOnly = { ...yes, line: 3, excerpt: mention, verdict: 'unrelated' as const }
        const both = await settleBindings(sql, git, { ...scope, bindings: [no, nameOnly] }, 'reviewer')
        assert.equal(both.conflicts, 1)
        assert.equal(both.status, 'unknown')
        assert.equal(both.remaining, 0)
        await assert.rejects(settleBindings(sql, git, { ...scope, miss_reason: 'Missing ordering' }, 'analyst'))
        const state = await getBindings(sql, code)
        assert.equal(state.bindings[0]?.id, original)
        assert.equal(state.bindings[1]?.verdict, 'contradicts')
        assert.equal(state.bindings.length, 3)
        const positive = await settleBindings(
            sql,
            git,
            {
                ...scope,
                code: 'SRF-SQL-0002',
                query: 'sorted list',
                aliases: [],
                bindings: [yes],
            },
            'analyst'
        )
        assert.equal(positive.status, 'covered')
        const empty = await settleBindings(
            sql,
            git,
            { ...scope, code: 'SRF-SQL-0002', query: 'absentNewPhrase', aliases: [] },
            'analyst'
        )
        assert.equal(empty.supports, 0)
        assert.equal(empty.status, 'unknown')
        assert.equal((await getBindings(sql, 'SRF-SQL-0002')).bindings.length, 0)
    })

    it('requires an independent negative assessment for zero hits and only invalidates it on relevant changes', async () => {
        const query = { ...scope, code: 'SRF-SQL-0003', query: 'FooBar', aliases: ['foo bar'] }
        const miss = { ...query, miss_reason: 'Checked both spellings and inspected the feature reference.' }
        assert.equal((await settleBindings(sql, git, query, 'worker')).status, 'unknown')
        await assert.rejects(settleBindings(sql, git, miss, 'worker'), /independent/)
        await assert.rejects(
            settleBindings(sql, git, { ...miss, aliases: ['foobar'] }, 'reviewer', true),
            /independent/
        )
        await assert.rejects(settleBindings(sql, git, miss, 'worker', true), /independent/)
        const mcp = await handleMcpJsonRpc(
            bindingTools(sql, git),
            {
                id: 1,
                jsonrpc: '2.0',
                method: 'tools/call',
                params: { name: 'settle_bindings', arguments: miss },
            },
            'external'
        )
        const result = mcp.body?.result as { structuredContent: { status: string } }
        assert.equal(result.structuredContent.status, 'miss')
        assert.equal((await getBindings(sql, query.code)).check?.checked_by, 'external')
        assert.deepEqual(await changedDocsChecks(sql, git, unrelated), [])
        assert.deepEqual(await changedDocsChecks(sql, git, relevant), [query.code])
        await assert.rejects(changedDocsChecks(sql, git, 'd'.repeat(40)), /search failed/)
    })
})
