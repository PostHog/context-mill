import { draftThroughQueue } from './test/draft-worker.test.js'
import { requestVerification, claimVerification, submitVerification } from './evidence.js'
import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { settleBindings } from './bindings.js'
import { migrate, wrapPglite } from './db.js'
import { scanScope, classifyCandidates } from './discovery.js'
import { createGitReader, DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO } from './git.js'
import type { JobHandlerContext } from './jobs.js'
import { replay } from './replay.js'
import { verifyAndSettleFacts } from './settlement.js'

async function setup(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), 'hogref-sync-'))
    const sql = wrapPglite(new PGlite())
    t.after(async () => {
        await sql.close()
        rmSync(root, { recursive: true, force: true })
    })
    await migrate(sql)
    for (const domain of ['a', 'b', 'app']) await startTracking(sql, domain, 'test')
    const repos = { [DEFAULT_MAIN_REPO]: join(root, 'src'), [DEFAULT_DOCS_REPO]: join(root, 'docs') }
    const git = createGitReader({ repos })
    function repository(dir: string) {
        mkdirSync(dir)
        const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
        run('init', '-q', '-b', 'main')
        return (files: Record<string, string>) => {
            for (const [path, text] of Object.entries(files)) {
                mkdirSync(dirname(join(dir, path)), { recursive: true })
                writeFileSync(join(dir, path), text)
            }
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
                'edit'
            )
            return run('rev-parse', 'HEAD')
        }
    }
    const bind = async (source: string, docs?: string) => {
        await sql.query(
            `insert into repositories(slug, bound_sha) values ($1,$2),($3,$4)
                         on conflict(slug) do update set bound_sha=excluded.bound_sha`,
            [DEFAULT_MAIN_REPO, source, DEFAULT_DOCS_REPO, docs ?? null]
        )
    }
    const cursor = async () =>
        (
            await sql.query<{ last_processed_sha: string | null }>(
                'select last_processed_sha from repositories where slug=$1',
                [DEFAULT_MAIN_REPO]
            )
        ).rows[0]!.last_processed_sha
    const ctx: JobHandlerContext = {
        runId: 1,
        signal: new AbortController().signal,
        setStep: async () => {},
    }
    return {
        sql,
        git,
        bind,
        cursor,
        ctx,
        commit: repository(repos[DEFAULT_MAIN_REPO]),
        docs: repository(repos[DEFAULT_DOCS_REPO]),
    }
}

test('all scopes must finish before the checkpoint moves, including after interrupted replay', async (t) => {
    const { sql, git, bind, cursor, ctx, commit } = await setup(t)
    const first = commit({
        'a.ts': "export const ITEMS = { copy: 'Copy' }",
        'b.ts': "export const ITEMS = { paste: 'Paste' }",
    })
    await bind(first)
    const classify = (domain_slug: string, name: string, source_sha: string) =>
        classifyCandidates(
            sql,
            git,
            {
                domain_slug,
                source_sha,
                decisions: [
                    {
                        key: 'ui:' + domain_slug + ':' + name,
                        disposition: 'public',
                        rationale: 'Registered in the command menu.',
                    },
                ],
            },
            'operator'
        )
    for (const [slug, name] of [
        ['a', 'copy'],
        ['b', 'paste'],
    ] as const) {
        await scanScope(
            sql,
            git,
            slug,
            { roots: [{ path: slug + '.ts', namespace: slug, symbols: ['ITEMS'] }] },
            'operator'
        )
        await classify(slug, name, first)
    }
    assert.equal((await replay(sql, git, first, null, ctx)).incomplete, false)
    const second = commit({ 'a.ts': "export const ITEMS = {\n copy: 'Copy',\n undo: 'Undo'\n}" })
    await bind(second)
    const controller = new AbortController()
    await assert.rejects(
        replay(sql, git, second, null, {
            ...ctx,
            signal: controller.signal,
            setStep: async (step) => {
                if (step === 'settle_tx') controller.abort()
            },
        }),
        /aborted/i
    )
    assert.equal(await cursor(), first)
    assert.equal((await sql.query('select * from candidates')).rows.length, 2)
    const pending = await replay(sql, git, second, null, ctx)
    assert.equal(pending.incomplete, true)
    assert.ok(Number(pending.pending) >= 1)
    assert.equal(await cursor(), first)
    const undecided = (
        await sql.query<{ identity: string }>("select identity from candidates where disposition='pending'")
    ).rows
    for (const row of undecided) await classify('a', row.identity.split(':')[2]!, second)
    assert.equal((await replay(sql, git, second, null, ctx)).incomplete, false)
    assert.equal(await cursor(), second)
    assert.equal((await sql.query("select id from facts where status='active'")).rows.length, 3)
    await bind(first)
    await assert.rejects(replay(sql, git, first, null, ctx))
    assert.equal(await cursor(), second)
    const third = commit({ 'b.ts': 'export const ITEMS = {}' })
    await bind(third)
    const broken = await replay(sql, git, third, null, ctx)
    assert.equal(broken.incomplete, true)
    assert.ok((broken.issues as string[]).length)
    assert.equal(await cursor(), second)
    assert.equal((await sql.query("select id from facts where status='removed'")).rows.length, 0)
})

test('moves every pin of a legacy fact, rejects shortened evidence and invalidates dependent outputs', async (t) => {
    const { sql, git, bind, cursor, ctx, commit, docs } = await setup(t)
    const first = commit({ 'a.ts': 'open()\n', 'b.ts': 'return original\n' })
    const doc = docs({ 'contents/docs/index.mdx': 'This page describes open.\n' })
    await bind(first, doc)
    const code = 'SRF-APP-0001'
    await verifyAndSettleFacts(
        sql,
        git,
        {
            commit_sha: first,
            facts: [
                {
                    code,
                    canonical_key: 'ui:open',
                    public_name: 'Open',
                    internal_name: 'open',
                    fact_type: 'surface',
                    kind: 'ui',
                    labels: ['app'],
                    pins: [
                        { path: 'a.ts', quote: 'open()', start_line: 1, end_line: 1 },
                        { path: 'b.ts', quote: 'return', start_line: 1, end_line: 1 },
                    ],
                },
            ],
        },
        'owner'
    )
    const input = {
        code,
        query: 'close',
        aliases: ['dismiss'],
        source_sha: first,
        docs_sha: doc,
        bindings: [],
        miss_reason: 'Checked the reference and both names.',
    }
    await settleBindings(sql, git, input, 'editor', true)
    await sql.query(
        `insert into doc_sections (label_id,section_key,section_kind,position,heading,body_md,fact_codes,source_sha)
        select id,'one','facts',0,'Open','Current description',array[$1::text],$2 from labels where slug='app'`,
        [code, first]
    )
    const request = await requestVerification(sql, { code }, 'owner')
    const verifier = 'fixture-reviewer@example.org'
    const { lease } = await claimVerification(sql, { id: request.id }, verifier)
    await submitVerification(
        sql,
        {
            id: request.id,
            lease,
            verdict: 'confirmed',
            verifier: 'human',
            method: 'Exercise the synthetic UI fixture',
            evidence: 'The test action showed the expected panel.',
            setup: 'Synthetic view',
            steps: ['Invoke the open action'],
            expected: 'Panel appears',
            observed: 'Panel appears',
        },
        verifier
    )
    await draftThroughQueue(
        sql,
        git,
        [code],
        'This page describes open.',
        'Choose Open to display the panel.',
        'app',
        'contents/docs/index.mdx'
    )
    const moved = commit({ 'b.ts': '// spacer\n'.repeat(510) + 'return original\n' })
    const unrelated = docs({ 'contents/docs/unrelated.mdx': 'Other text.' })
    await bind(moved, unrelated)
    const movedResult = await replay(sql, git, moved, unrelated, ctx)
    assert.equal(movedResult.incomplete, false)
    assert.equal(movedResult.docs_stale, 0)
    assert.equal(movedResult.invalidated_sections, 0)
    assert.deepEqual((await sql.query('select start_line,commit_sha from fact_pins order by path')).rows, [
        { start_line: 1, commit_sha: moved },
        { start_line: 511, commit_sha: moved },
    ])
    const newer = docs({ 'contents/docs/closes.mdx': 'Close the popup.' })
    await bind(moved, newer)
    const outdated = await replay(sql, git, moved, newer, ctx)
    assert.equal(outdated.docs_stale, 1)
    assert.equal(outdated.archived_drafts, 1)
    assert.equal(outdated.invalidated_sections, 1)
    const changed = commit({ 'b.ts': 'return different\n' })
    await bind(changed, newer)
    const result = await replay(sql, git, changed, newer, ctx)
    assert.equal(result.stale, 1)
    assert.equal(result.incomplete, true)
    assert.equal(await cursor(), moved)
    assert.equal((await sql.query('select last_seen_sha from facts')).rows[0]!.last_seen_sha, moved)
    assert.equal((await replay(sql, git, changed, newer, ctx)).incomplete, true)
    assert.equal(await cursor(), moved)
})

test('a concurrent source bump rejects the entire planned settlement', async (t) => {
    const { sql, git, bind, cursor, ctx, commit } = await setup(t)
    const first = commit({ 'a.ts': "export const ITEMS = { copy: 'Copy' }" })
    await bind(first)
    await scanScope(sql, git, 'a', { roots: [{ path: 'a.ts', symbols: ['ITEMS'] }] }, 'owner')
    const second = commit({ 'a.ts': "export const ITEMS = { changed: 'Changed' }" })
    await assert.rejects(
        replay(sql, git, first, null, {
            ...ctx,
            setStep: async (step) => {
                if (step === 'settle_tx') await bind(second)
            },
        }),
        /Catalog changed/
    )
    assert.equal(await cursor(), null)
    assert.equal((await sql.query('select source_sha from inventories')).rows[0]!.source_sha, first)
})

test('moves adjacent pins and a documentation passage, then stops on ambiguous or empty sources', async (t) => {
    const { sql, git, bind, cursor, ctx, commit, docs } = await setup(t)
    const first = commit({ 'commands.ts': 'open()\nclose()\n' })
    const path = 'contents/docs/commands.mdx'
    const excerpt = 'The open command opens the editor.'
    const doc = docs({ [path]: excerpt })
    await bind(first, doc)
    const code = 'SRF-APP-0001'
    await verifyAndSettleFacts(
        sql,
        git,
        {
            commit_sha: first,
            facts: [
                {
                    code,
                    canonical_key: 'ui:commands',
                    public_name: 'Commands',
                    internal_name: 'commands',
                    fact_type: 'surface',
                    kind: 'ui',
                    labels: ['app'],
                    pins: ['open()', 'close()'].map((quote, i) => ({
                        path: 'commands.ts',
                        quote,
                        start_line: i + 1,
                        end_line: i + 1,
                    })),
                },
            ],
        },
        'owner'
    )
    await settleBindings(
        sql,
        git,
        {
            code,
            source_sha: first,
            docs_sha: doc,
            query: 'open',
            bindings: [{ path, line: 1, excerpt, verdict: 'supports', rationale: 'Names the command and its result.' }],
        },
        'editor'
    )
    const moved = commit({ 'commands.ts': '// header\nopen()\nclose()\n' })
    const updated = docs({ [path]: '# Commands\n' + excerpt })
    await bind(moved, updated)
    assert.equal((await replay(sql, git, moved, updated, ctx)).incomplete, false)
    const { rows } = await sql.query('select start_line from fact_pins order by start_line')
    assert.deepEqual(rows, [{ start_line: 2 }, { start_line: 3 }])
    const fact = (await sql.query('select docs_line,docs_checked_sha,docs_stale from facts')).rows[0]
    assert.deepEqual(fact, { docs_line: 2, docs_checked_sha: updated, docs_stale: false })
    const ambiguous = commit({ 'commands.ts': 'open()\n// header\nclose()\nopen()\n' })
    await bind(ambiguous, updated)
    assert.equal((await replay(sql, git, ambiguous, updated, ctx)).stale, 1)
    assert.equal(await cursor(), moved)
    await sql.query('update facts set needs_recheck=false')
    const empty = commit({ 'commands.ts': '' })
    await bind(empty, updated)
    assert.equal((await replay(sql, git, empty, updated, ctx)).stale, 1)
    assert.equal(await cursor(), moved)
})
