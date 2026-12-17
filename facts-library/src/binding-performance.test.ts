import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { changedDocsChecks, getBindings, searchDocs, settleBindings } from './bindings.js'
import type { Sql } from './db.js'
import { DEFAULT_MAIN_REPO, type GitReader } from './git.js'
import type { LlmClient } from './model.js'
import { checkClaim } from './recheck-docs.js'
import { actor, bindFixture, docsPath, reverse, run, trackedFixture } from './test/catalog-fixture.test.js'

function commit(dir: string, path: string, text: string) {
    writeFileSync(join(dir, path), text)
    run(dir, 'add', path)
    run(dir, 'commit', '-qm', 'docs change')
    return run(dir, 'rev-parse', 'HEAD')
}

const lines = Array.from({ length: 200 }, (_, i) => 'Feature item[' + i + '] is supported.')
const claim = { query: 'Feature', code: reverse.code, summary: reverse.summary }
function instrument(db: Sql, source: GitReader) {
    const counts = { scans: 0, reads: 0, transactions: 0, queries: 0, locked: false }
    const git: GitReader = {
        ...source,
        // The streaming grep resolves its cwd once per invocation.
        resolveRepoDir(repo) {
            assert.equal(counts.locked, false)
            counts.scans++
            return source.resolveRepoDir(repo)
        },
        readLinesAtSha(...params) {
            assert.equal(counts.locked, false)
            counts.reads++
            return source.readLinesAtSha(...params)
        },
    }
    const sql: Sql = {
        ...db,
        query(statement, args) {
            counts.queries++
            return db.query(statement, args)
        },
        async withTransaction(fn) {
            counts.transactions++
            counts.locked = true
            try {
                return await db.withTransaction(fn)
            } finally {
                counts.locked = false
            }
        },
    }
    return { git, sql, counts }
}

function model(observe: (hits: unknown[]) => Promise<void>): LlmClient {
    return {
        provider: 'test',
        async complete({ input }) {
            const hits = JSON.parse(input).hits as { line: number }[]
            await observe(hits)
            const judgments = hits.map(({ line }, index) => ({
                start_line: line,
                end_line: line,
                index,
                verdict: 'supports',
                rationale: 'The passage explains the behavior.',
            }))
            return { judgments }
        },
    }
}

test('short aliases count overlapping matches once and distinguish zero hits from a failed scan', async (t) => {
    const { fixture, git } = await trackedFixture(t)
    const docs_sha = commit(fixture.dir, docsPath, 'E() is valid.\nSort() works.\nSort(e()) works.\nNothing.\n')
    const scope = { docs_sha, query: 'e', aliases: ['sort()', 'SORT()'] }
    const page = await searchDocs(git, { ...scope, limit: 1, offset: 2 })
    assert.equal(page.total, 3)
    assert.equal(page.hits[0]?.line, 3)
    assert.equal((await searchDocs(git, { docs_sha, query: 'z', aliases: ['unknown'] })).total, 0)
    await assert.rejects(searchDocs(git, { ...scope, docs_sha: 'f'.repeat(40) }), /search failed/)
})

test('200 hits share one search, one file window and one atomic write', async (t) => {
    const f = await trackedFixture(t)
    await f.settle(reverse)
    const docs = commit(f.fixture.dir, docsPath, lines.join('\n'))
    await bindFixture(f.sql, f.fixture.sha2, docs)
    const { counts, git, sql } = instrument(f.sql, f.git)
    let pages = 0
    const judge = model(async (hits) => {
        assert.equal(counts.locked, false)
        assert.ok(hits.length <= 15)
        assert.equal((await getBindings(f.sql, claim.code)).check, null)
        pages++
    })
    const result = await checkClaim(sql, git, judge, claim, new AbortController().signal)
    assert.equal(result.judged, 200)
    assert.equal(pages, 14)
    assert.equal(counts.scans, 1)
    assert.equal(counts.reads, 1)
    assert.equal(counts.transactions, 1)
    const { rows } = await sql.query("select after_state from fact_changes where after_state ? 'check'")
    assert.equal(rows.length, 1)
    assert.equal((await getBindings(f.sql, claim.code)).bindings.length, 200)
})

test('200 checks skip untouched docs and share one search when docs change', async (t) => {
    const f = await trackedFixture(t)
    const old = commit(f.fixture.dir, docsPath, lines.join('\n'))
    const unrelated = commit(f.fixture.dir, 'news.md', 'Site changes only.')
    const next = commit(f.fixture.dir, docsPath, lines.slice(1).join('\n'))
    const inputs = lines.map((line, i) => ({
        code: 'SRF-APP-' + String(i + 1).padStart(4, '0'),
        query: 'ITEM[' + i + ']',
        digest: createHash('sha256')
            .update(JSON.stringify([docsPath, line]))
            .digest('hex'),
    }))
    await f.sql.withTransaction(async (tx) => {
        const tracked = await startTracking(tx, 'hogql', 'test')
        await tx.query(
            `with seed as (
            select * from jsonb_to_recordset($1::jsonb) as r(code text,query text,digest text)
         ), created as (
            insert into facts (code,canonical_key,fact_type,kind,internal_name,public_name,
                               first_seen_sha,last_seen_sha,docs_checked_sha,exposure)
            select code,code,'surface','ui',code,code,$2,$2,$3,'public' from seed returning id,code
         ) insert into doc_checks (fact_id,source_sha,docs_sha,query,hit_count,hit_digest,judged_count,checked_by)
           select id,$2,$3,query,1,digest,1,'test' from created join seed using(code)`,
            [JSON.stringify(inputs), f.fixture.sha2, old]
        )
        await tx.query("insert into fact_labels(fact_id,label_id,assigned_by) select id,$1,'human' from facts", [
            tracked.id,
        ])
    })
    const { counts, sql, git } = instrument(f.sql, f.git)
    assert.deepEqual(await changedDocsChecks(sql, git, unrelated), [])
    assert.equal(counts.scans, 0)
    assert.deepEqual(await changedDocsChecks(sql, git, next), [inputs[0]!.code])
    assert.equal(counts.scans, 1)
    assert.ok(counts.queries <= 4)
})

test('changing only the source binding or a pin during judgment prevents every write', async (t) => {
    const { sql, git, settle, fixture } = await trackedFixture(t)
    await settle(reverse)
    const input = { ...claim, query: 'arrayReverseSort' }
    const check = (edit: () => Promise<unknown>) =>
        checkClaim(
            sql,
            git,
            model(async () => {
                await edit()
            }),
            input,
            new AbortController().signal
        )
    await assert.rejects(
        check(() => sql.query('update repositories set bound_sha=$1 where slug=$2', [fixture.sha1, DEFAULT_MAIN_REPO])),
        /changed during review/
    )
    await bindFixture(sql, fixture.sha2, fixture.sha2)
    await assert.rejects(
        check(() => sql.query("update fact_pins set quote='other'")),
        /changed during review/
    )
    assert.equal((await getBindings(sql, claim.code)).check, null)
})

test('a second reviewer cannot turn the original author into an independent confirmer', async (t) => {
    const { sql, git, settle, fixture } = await trackedFixture(t)
    await settle(reverse)
    const input = {
        code: reverse.code,
        source_sha: fixture.sha2,
        docs_sha: fixture.sha2,
        query: 'unknown name',
        aliases: ['unseen alias'],
        bindings: [],
    }
    await settleBindings(sql, git, input, 'someone-else')
    const miss = { ...input, miss_reason: 'No coverage in either spelling.' }
    await assert.rejects(settleBindings(sql, git, miss, actor, true), /independent/)
    await assert.rejects(settleBindings(sql, git, miss, 'someone-else', true), /independent/)
    assert.equal((await settleBindings(sql, git, miss, 'another', true)).status, 'miss')
})

test('changing searches never hides unfinished or conflicting evidence without explicit restart', async (t) => {
    const { sql, git, fixture, settle } = await trackedFixture(t)
    await settle(reverse)
    const docs_sha = commit(fixture.dir, docsPath, 'Search allows filtering.\nSearch disallows filtering.\n')
    await bindFixture(sql, fixture.sha2, docs_sha)
    const scope = { code: reverse.code, source_sha: fixture.sha2, docs_sha, query: 'Search' }
    const yes = {
        path: docsPath,
        line: 1,
        excerpt: 'Search allows filtering.',
        verdict: 'supports' as const,
        rationale: 'The first line supports filtering.',
    }
    const no = {
        path: docsPath,
        line: 2,
        excerpt: 'Search disallows filtering.',
        verdict: 'contradicts' as const,
        rationale: 'The second line contradicts the claim.',
    }
    const narrow = { ...scope, query: 'disallows', bindings: [] }
    await settleBindings(sql, git, { ...scope, bindings: [yes] }, actor)
    await assert.rejects(settleBindings(sql, git, narrow, actor), /restart=true/)
    const conflict = await settleBindings(sql, git, { ...scope, bindings: [no] }, actor)
    assert.equal(conflict.status, 'unknown')
    assert.equal(conflict.conflicts, 1)
    await assert.rejects(settleBindings(sql, git, narrow, actor), /restart=true/)
    await assert.rejects(
        settleBindings(sql, git, { ...scope, bindings: [{ ...no, verdict: 'supports' }] }, actor),
        /restart=true/
    )
    assert.equal((await getBindings(sql, reverse.code)).bindings[1]?.verdict, 'contradicts')
    const restarted = await settleBindings(sql, git, { ...narrow, restart: true }, actor)
    assert.equal(restarted.remaining, 1)
    assert.deepEqual((await getBindings(sql, reverse.code)).bindings, [])
})
