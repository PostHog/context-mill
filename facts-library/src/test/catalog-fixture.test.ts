import { startTracking } from '../tracking.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { registerJobHandlers } from '../agent.js'
import { createApp } from '../app.js'
import { settleBindings } from '../bindings.js'
import { migrate, wrapPglite, type Sql } from '../db.js'
import { createGitReader, DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO } from '../git.js'
import { createInProcessScheduler } from '../jobs.js'
import { createFactsTools } from '../tools.js'
import { type SettleFactsInput, verifyAndSettleFacts } from '../verify.js'

export const actor = 'editor@example.org'
export const headers = { 'x-auth-request-email': actor, 'content-type': 'application/json' }
export const docsPath = 'contents/docs/sql/clickhouse-functions.mdx'
export const docsLine = 'The SQL editor supports arrayReverseSort.'
export const arraysPath = 'posthog/hogql/functions/clickhouse/arrays.py'
export const stringsPath = 'posthog/hogql/functions/clickhouse/strings.py'
const reverseRow = '"arrayReverseSort": HogQLFunctionMeta("arraySort", 1, 2),'
const queryRow = '"extractUrlParameter": HogQLFunctionMeta("extractURLParameter", 2, 2),'

export function patch(before: string, after: string) {
    return ['--- a/' + docsPath, '+++ b/' + docsPath, '@@ -1 +1 @@', '-' + before, '+' + after].join('\n')
}

export function run(cwd: string, ...args: string[]) {
    return execFileSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args],
        { cwd, encoding: 'utf8' }
    ).trim()
}

export function initFixtureRepo(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'hogref-fixture-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    run(dir, 'init', '-q', '-b', 'main')
    mkdirSync(join(dir, 'contents/docs/sql'), { recursive: true })
    writeFileSync(join(dir, docsPath), docsLine + '\n')
    mkdirSync(join(dir, 'posthog/hogql/functions/clickhouse'), { recursive: true })
    writeFileSync(
        join(dir, arraysPath),
        [
            'HOGQL_ARRAY_FUNCTIONS = {',
            '    "arraySort": HogQLFunctionMeta("arraySort", 1, 2),',
            '    ' + reverseRow,
            '}',
            '',
        ].join('\n')
    )
    run(dir, 'add', '.')
    run(dir, 'commit', '-qm', 'array functions')
    const sha1 = run(dir, 'rev-parse', 'HEAD')
    writeFileSync(join(dir, stringsPath), ['HOGQL_STRING_FUNCTIONS = {', '    ' + queryRow, '}', ''].join('\n'))
    run(dir, 'add', '.')
    run(dir, 'commit', '-qm', 'string functions')
    return { dir, sha1, sha2: run(dir, 'rev-parse', 'HEAD') }
}

export async function bindFixture(sql: Sql, source: string, docs: string) {
    await sql.query(
        'insert into repositories(slug,bound_sha) values ($1,$2),($3,$4) on conflict(slug) do update set bound_sha=excluded.bound_sha',
        [DEFAULT_MAIN_REPO, source, DEFAULT_DOCS_REPO, docs]
    )
}

export async function setup(t: TestContext, docsDir?: string, modelAvailable = true) {
    const fixture = initFixtureRepo(t)
    const sql = wrapPglite(new PGlite())
    const jobs = createInProcessScheduler(sql)
    t.after(async () => {
        await jobs.stop()
        await sql.close()
    })
    await migrate(sql)
    if (!docsDir) await bindFixture(sql, fixture.sha2, fixture.sha2)
    const git = createGitReader({
        repos: { [DEFAULT_MAIN_REPO]: fixture.dir, [DEFAULT_DOCS_REPO]: docsDir ?? fixture.dir },
    })
    const tools = createFactsTools({ sql, jobs, git })
    registerJobHandlers(jobs, { sql, git, tools, llmClient: null })
    const app = createApp({ sql, jobs, git, modelAvailable, auth: { nodeEnv: 'production' } })
    const page = async (path: string) => (await app.request(path, { headers })).text()
    const post = (path: string, body = '{}', extra: Record<string, string> = {}) =>
        app.request('http://localhost' + path, {
            method: 'POST',
            headers: { ...headers, origin: 'http://localhost', ...extra },
            body,
        })
    const settle = (...facts: SettleFactsInput['facts']) =>
        verifyAndSettleFacts(sql, git, { commit_sha: fixture.sha2, facts }, actor)
    return { fixture, sql, jobs, git, tools, app, page, post, settle }
}

export async function trackedFixture(t: TestContext, domains = ['hogql'], modelAvailable = true) {
    const fixture = await setup(t, undefined, modelAvailable)
    for (const domain of domains) await startTracking(fixture.sql, domain, actor)
    return fixture
}

export type Fixture = Awaited<ReturnType<typeof setup>>

export async function recordGap({ sql, git, fixture }: Fixture, code: string) {
    return settleBindings(
        sql,
        git,
        {
            code,
            source_sha: fixture.sha2,
            docs_sha: fixture.sha2,
            query: 'arrayReverseSort',
            bindings: [
                {
                    path: docsPath,
                    line: 1,
                    excerpt: docsLine,
                    verdict: 'unrelated',
                    rationale: 'The page names the function but never explains the number of arguments.',
                },
            ],
            miss_reason: 'The function signature is missing from the SQL reference.',
        },
        'reviewer@example.org'
    )
}

export const reverse = {
    labels: ['hogql'],
    requires_reproduction: false,
    code: 'SRF-HQL-0151',
    canonical_key: 'hogql:fn:arrayReverseSort',
    fact_type: 'surface',
    kind: 'hogql',
    internal_name: 'HOGQL_ARRAY_FUNCTIONS',
    public_name: 'arrayReverseSort(arr[, fn])',
    summary: 'The registry declares arrayReverseSort.',
    evidence_note: 'The cited function registration declares the accepted parameters.',
    pins: [{ path: arraysPath, symbol: 'HOGQL_ARRAY_FUNCTIONS', quote: reverseRow, start_line: 3, end_line: 3 }],
} satisfies SettleFactsInput['facts'][number]

export const extract = {
    ...reverse,
    code: 'SRF-HQL-0913',
    canonical_key: 'hogql:fn:extractUrlParameter',
    internal_name: 'HOGQL_STRING_FUNCTIONS',
    public_name: 'extractUrlParameter(url, name)',
    summary: 'The registry declares extractUrlParameter.',
    pins: [{ path: stringsPath, quote: queryRow, start_line: 2, end_line: 2 }],
} satisfies SettleFactsInput['facts'][number]

export const behavior = {
    ...reverse,
    code: 'FCT-HQL-0151',
    canonical_key: 'hogql:behavior:arrayReverseSort-args',
    fact_type: 'behavior',
    parent_surface_code: reverse.code,
    internal_name: 'arrayReverseSort',
    public_name: 'arrayReverseSort arity 1..2',
    summary: 'Accepts 1 to 2 arguments and lowers to arraySort.',
    pins: [{ path: arraysPath, quote: 'HogQLFunctionMeta("arraySort", 1, 2)', start_line: 3, end_line: 3 }],
} satisfies SettleFactsInput['facts'][number]
