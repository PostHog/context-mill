import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { migrate, wrapPglite } from './db.js'
import { createGitReader, DEFAULT_MAIN_REPO } from './git.js'
import { createInProcessScheduler } from './jobs.js'
import { createFactsTools } from './tools.js'
import { createApp } from './app.js'
import { registerJobHandlers } from './agent.js'

test('discover, explain every exclusion and replay a removal without moving another domain’s cursor', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'registry-'))
    const gitCmd = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
    gitCmd('init', '-b', 'main')
    const commit = (body: string) => {
        writeFileSync(join(dir, 'commands.ts'), body)
        gitCmd('add', 'commands.ts')
        gitCmd(
            '-c',
            'user.name=Test',
            '-c',
            'user.email=test@example.org',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-m',
            'edit'
        )
        return gitCmd('rev-parse', 'HEAD')
    }
    const first = commit("export const ACTIONS = {\n  open: 'Read',\n  erase: 'Staff',\n  copy: 'Duplicate',\n}")
    const sql = wrapPglite(new PGlite())
    const git = createGitReader({ repos: { [DEFAULT_MAIN_REPO]: dir } })
    const jobs = createInProcessScheduler(sql)
    t.after(async () => {
        await jobs.stop()
        await sql.close()
        rmSync(dir, { force: true, recursive: true })
    })
    await migrate(sql)
    const tools = createFactsTools({ sql, jobs, git })
    registerJobHandlers(jobs, { sql, git, tools, llmClient: null })
    const app = createApp({ sql, jobs, git, auth: { nodeEnv: 'development', devEmail: 'editor@example.org' } })
    async function call(name: string, args: unknown) {
        const response = await app.request('/mcp', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        })
        const result = (await response.json()) as any
        assert.ok(result.result && !result.result.isError, JSON.stringify(result))
        return result.result.structuredContent
    }
    const scope = { roots: [{ path: 'commands.ts', symbols: ['ACTIONS'], namespace: 'actions' }] }
    await sql.query('insert into repositories (slug,bound_sha) values ($1,$2)', [DEFAULT_MAIN_REPO, first])
    const domain_slug = 'actions'
    const scan = await call('scan_scope', { domain_slug, scope })
    assert.equal(scan.pending, 3)
    const tracked = await app.request('/api/domains/actions/track', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
    })
    assert.equal(tracked.status, 200)
    const page = await call('list_candidates', { domain_slug, limit: 2 })
    assert.equal(page.items.length, 2)
    assert.equal(page.total, 3)
    const decisions = ['open', 'erase', 'copy'].map((key) => ({
        key: 'ui:actions:' + key,
        disposition: key === 'erase' ? 'staff_only' : 'public',
        rationale: 'Pinned command has explicit registration',
    }))
    assert.equal((await call('classify_candidates', { domain_slug, source_sha: first, decisions })).pending, 0)
    const cursor = async () =>
        (
            await sql.query<{ last_processed_sha: string | null }>(
                'select last_processed_sha from repositories where slug=$1',
                [DEFAULT_MAIN_REPO]
            )
        ).rows[0]!.last_processed_sha
    assert.equal(await cursor(), null)
    await assert.rejects(
        call('scan_scope', { domain_slug, scope: { roots: [{ ...scope.roots[0], include: ['open'] }] } }),
        /Keep all existing roots/
    )
    assert.equal((await call('list_candidates', { domain_slug })).total, 3)
    const second = commit("// moved\nexport const ACTIONS = {\n  open: 'Read',\n  erase: 'Staff',\n}")
    await sql.query('update repositories set bound_sha=$1 where slug=$2', [second, DEFAULT_MAIN_REPO])
    await jobs.enqueue('replay_diffs', { to_sha: second }, 'reviewer')
    await jobs.stop()
    const replay = (await jobs.listRecent())[0]!
    assert.equal(replay.status, 'completed', JSON.stringify(replay))
    assert.equal(await cursor(), second)
    const { rows } = await sql.query('select public_name,status,needs_recheck from facts order by public_name')
    assert.deepEqual(
        rows.map((r) => [r.public_name, r.status, r.needs_recheck]),
        [
            ['copy', 'removed', false],
            ['erase', 'active', false],
            ['open', 'active', false],
        ]
    )
})
