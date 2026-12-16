import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import {
    AgentConfigError,
    JOB_TOOL_ALLOWLIST,
    type LlmClient,
    buildAnthropicMessages,
    registerJobHandlers,
    runAgentToolLoop,
} from './agent.js'
import { createApp } from './app.js'
import { type Sql, migrate, wrapPglite } from './db.js'
import { upsertDecision } from './decisions.js'
import { GitValidationError, createGitReader } from './git.js'
import { createInProcessScheduler } from './jobs.js'
import { createFactsTools } from './tools.js'
import { VerificationError, verifyAndSettleDocChange, verifyAndSettleFacts } from './verify.js'

function initFixtureRepo(): { dir: string; sha1: string; sha2: string } {
    const dir = mkdtempSync(join(tmpdir(), 'hogref-fixture-'))
    const git = (args: string[]) =>
        execFileSync('git', args, {
            cwd: dir,
            encoding: 'utf8',
            env: {
                ...process.env,
                GIT_AUTHOR_NAME: 'Test',
                GIT_AUTHOR_EMAIL: 'test@posthog.com',
                GIT_COMMITTER_NAME: 'Test',
                GIT_COMMITTER_EMAIL: 'test@posthog.com',
            },
        }).trim()

    git(['init', '-b', 'main'])
    git(['config', 'commit.gpgsign', 'false'])
    mkdirSync(join(dir, 'posthog/hogql/functions/clickhouse'), { recursive: true })
    writeFileSync(
        join(dir, 'posthog/hogql/functions/clickhouse/arrays.py'),
        [
            'HOGQL_ARRAY_FUNCTIONS = {',
            '    "arraySort": HogQLFunctionMeta("arraySort", 1, 2),',
            '    "arrayReverseSort": HogQLFunctionMeta("arraySort", 1, 2),',
            '}',
            '',
        ].join('\n')
    )
    git(['add', '.'])
    git(['commit', '-m', 'initial hogql array functions'])
    const sha1 = git(['rev-parse', 'HEAD'])

    writeFileSync(
        join(dir, 'posthog/hogql/functions/clickhouse/strings.py'),
        [
            'HOGQL_STRING_FUNCTIONS = {',
            '    "extractUrlParameter": HogQLFunctionMeta("extractURLParameter", 2, 2),',
            '}',
            '',
        ].join('\n')
    )
    git(['add', '.'])
    git(['commit', '-m', 'add string function registry'])
    const sha2 = git(['rev-parse', 'HEAD'])

    return { dir, sha1, sha2 }
}

describe('Facts Library Slice 3: Git verification, single-worker queue, Catalog/Proposals/Queue UI, and Targeted Docs Fix', () => {
    let pglite: PGlite
    let sql: Sql
    let fixture: { dir: string; sha1: string; sha2: string }

    beforeEach(async () => {
        pglite = new PGlite()
        sql = wrapPglite(pglite)
        await migrate(sql)
        fixture = initFixtureRepo()
    })

    afterEach(async () => {
        await sql.close()
        rmSync(fixture.dir, { recursive: true, force: true })
    })

    it('reads pinned git slices safely and rejects path traversal, leading-dash flags, and invalid SHAs', async () => {
        const git = createGitReader({ repos: { 'PostHog/posthog': fixture.dir } })
        assert.equal(git.hasRepo('PostHog/posthog'), true)
        assert.equal(await git.resolveHeadSha('PostHog/posthog'), fixture.sha2)

        const files = await git.listFilesAtSha(fixture.sha2, 'posthog/hogql')
        assert.deepEqual(files, [
            'posthog/hogql/functions/clickhouse/arrays.py',
            'posthog/hogql/functions/clickhouse/strings.py',
        ])

        const slice = await git.readLinesAtSha(
            fixture.sha2,
            'posthog/hogql/functions/clickhouse/arrays.py',
            2,
            3
        )
        assert.match(slice.text, /"arrayReverseSort": HogQLFunctionMeta/)

        const matches = await git.searchAtSha(fixture.sha2, 'extractUrlParameter', ['posthog/hogql'])
        assert.equal(matches.length, 1)
        assert.equal(matches[0]?.line, 2)

        const commits = await git.logRangeAtSha(fixture.sha1, fixture.sha2)
        assert.equal(commits.length, 1)
        assert.equal(commits[0]?.sha, fixture.sha2)
        assert.deepEqual(commits[0]?.files, ['posthog/hogql/functions/clickhouse/strings.py'])

        await assert.rejects(
            git.readLinesAtSha(fixture.sha2, '../etc/passwd', 1, 2),
            GitValidationError
        )
        await assert.rejects(
            git.readLinesAtSha(fixture.sha2, '-c', 1, 2),
            GitValidationError
        )
        await assert.rejects(
            git.readLinesAtSha('not-a-sha', 'posthog/hogql/functions/clickhouse/arrays.py', 1, 2),
            GitValidationError
        )
        await assert.rejects(
            git.resolveHeadSha('PostHog/posthog', '--exec=evil'),
            GitValidationError
        )
    })

    it('verifies verbatim git quotes, blocks mismatches/conflicts/unflagged gates, and settles via /mcp settle_facts', async () => {
        const git = createGitReader({ repos: { 'PostHog/posthog': fixture.dir } })
        const jobs = createInProcessScheduler(sql)
        const app = createApp({ sql, jobs, git, auth: { nodeEnv: 'production' } })
        const headers = {
            'x-auth-request-email': 'vincent@posthog.com',
            'content-type': 'application/json',
        }

        await upsertDecision(
            sql,
            {
                id: 'D-002',
                title: 'HogQL Platform Domain',
                kind: 'grouping',
                status: 'active',
                priority: 60,
                scope_summary: 'Assigns HogQL functions under Platform-wide / HogQL',
                triggers: { paths: ['posthog/hogql/**'] },
                apply: { add_labels: ['hogql'], label_tier: 'platform', set_exposure: 'public' },
            },
            'vincent@posthog.com'
        )

        // 1. Valid verbatim quote settles both parent surface and child behavior in one transaction via /mcp.
        const settleRes = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: {
                    name: 'settle_facts',
                    arguments: {
                        repo: 'PostHog/posthog',
                        commit_sha: fixture.sha2,
                        facts: [
                            {
                                code: 'SRF-HQL-0151',
                                canonical_key: 'hogql:fn:arrayReverseSort',
                                fact_type: 'surface',
                                kind: 'hogql',
                                internal_name: 'HOGQL_ARRAY_FUNCTIONS',
                                public_name: 'arrayReverseSort(arr[, fn])',
                                summary: 'Array reverse sort function registered in HogQL',
                                pins: [
                                    {
                                        path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                        symbol: 'HOGQL_ARRAY_FUNCTIONS',
                                        quote: '"arrayReverseSort": HogQLFunctionMeta("arraySort", 1, 2),',
                                        start_line: 3,
                                        end_line: 3,
                                    },
                                ],
                            },
                            {
                                code: 'FCT-HQL-0151',
                                canonical_key: 'hogql:behavior:arrayReverseSort-lowering',
                                fact_type: 'behavior',
                                parent_surface_code: 'SRF-HQL-0151',
                                kind: 'hogql',
                                internal_name: 'arrayReverseSort',
                                public_name: 'arrayReverseSort lowers to arraySort',
                                summary: 'Currently lowers to ClickHouse arraySort (1..2 args).',
                                pins: [
                                    {
                                        path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                        symbol: 'HOGQL_ARRAY_FUNCTIONS',
                                        quote: 'HogQLFunctionMeta("arraySort", 1, 2)',
                                        start_line: 3,
                                        end_line: 3,
                                    },
                                ],
                            },
                        ],
                    },
                },
            }),
        })
        const settleBody = (await settleRes.json()) as {
            result: { isError?: boolean; structuredContent: { settled_count: number; added: number; applied_decisions: string[] } }
        }
        assert.equal(settleBody.result.isError, undefined)
        assert.equal(settleBody.result.structuredContent.settled_count, 2)
        assert.equal(settleBody.result.structuredContent.added, 2)
        assert.deepEqual(settleBody.result.structuredContent.applied_decisions, ['D-002'])

        // 2. Mismatched verbatim quote is deterministically rejected.
        await assert.rejects(
            verifyAndSettleFacts(
                sql,
                git,
                {
                    commit_sha: fixture.sha2,
                    facts: [
                        {
                            code: 'SRF-HQL-0999',
                            canonical_key: 'hogql:fn:fake',
                            fact_type: 'surface',
                            kind: 'hogql',
                            internal_name: 'fake',
                            public_name: 'fake()',
                            pins: [
                                {
                                    path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                    quote: 'THIS LINE DOES NOT EXIST',
                                    start_line: 1,
                                    end_line: 3,
                                },
                            ],
                        },
                    ],
                },
                'vincent@posthog.com'
            ),
            /Verbatim quote mismatch/
        )

        // 3. Equal-priority decision conflict blocks settlement.
        await upsertDecision(
            sql,
            {
                id: 'D-003',
                title: 'Conflicting Exposure Rule',
                kind: 'rule',
                status: 'active',
                priority: 60,
                scope_summary: 'Conflicting internal exposure on HogQL paths',
                triggers: { paths: ['posthog/hogql/**'] },
                apply: { set_exposure: 'internal' },
            },
            'vincent@posthog.com'
        )
        await assert.rejects(
            verifyAndSettleFacts(
                sql,
                git,
                {
                    commit_sha: fixture.sha2,
                    facts: [
                        {
                            code: 'SRF-HQL-0913',
                            canonical_key: 'hogql:fn:extractUrlParameter',
                            fact_type: 'surface',
                            kind: 'hogql',
                            internal_name: 'extractURLParameter',
                            public_name: 'extractUrlParameter(url, name)',
                            pins: [
                                {
                                    path: 'posthog/hogql/functions/clickhouse/strings.py',
                                    quote: '"extractUrlParameter": HogQLFunctionMeta("extractURLParameter", 2, 2),',
                                    start_line: 2,
                                    end_line: 2,
                                },
                            ],
                        },
                    ],
                },
                'vincent@posthog.com'
            ),
            /Equal-priority decision conflict/
        )
    })

    it('drains single-worker pool sequentially, respects Pause pool, Run next priority, Cancel, and live step updates', async () => {
        const jobs = createInProcessScheduler(sql)
        let runningNow = 0
        let maxConcurrent = 0
        const executedOrder: string[] = []
        const observedSteps: string[] = []

        jobs.register('crawl_behavior', async (payload, ctx) => {
            runningNow += 1
            maxConcurrent = Math.max(maxConcurrent, runningNow)
            const tag = String(payload.tag)
            await ctx.setStep('agent_extract')
            const { rows } = await sql.query<{ step: string }>(`select step from job_runs where id = $1`, [ctx.runId])
            observedSteps.push(rows[0]?.step ?? '')
            await new Promise((r) => setTimeout(r, 20))
            await ctx.setStep('settle_tx')
            executedOrder.push(tag)
            runningNow -= 1
            return { tag }
        })

        // Pause pool before enqueuing 3 jobs.
        const pausedState = await jobs.pausePool(true)
        assert.equal(pausedState.paused, true)

        const j1 = await jobs.enqueue('crawl_behavior', { tag: 'first' }, 'vincent@posthog.com', { scopeLabel: 'first' })
        const j2 = await jobs.enqueue('crawl_behavior', { tag: 'second' }, 'vincent@posthog.com', { scopeLabel: 'second' })
        const j3 = await jobs.enqueue('crawl_behavior', { tag: 'third' }, 'vincent@posthog.com', { scopeLabel: 'third' })

        // Wait briefly and confirm nothing ran while paused.
        await new Promise((r) => setTimeout(r, 40))
        assert.deepEqual(executedOrder, [])

        // Prioritize j2 to run next, and cancel j3.
        const boosted = await jobs.prioritizeJob(Number(j2.id))
        assert.ok((boosted?.priority ?? 0) > j1.priority)
        const cancelled = await jobs.cancelJob(Number(j3.id))
        assert.equal(cancelled?.status, 'cancelled')

        // Resume pool -> drains j2 then j1 strictly 1 at a time, skipping j3.
        await jobs.pausePool(false)
        await jobs.stop()

        assert.equal(maxConcurrent, 1)
        assert.deepEqual(executedOrder, ['second', 'first'])
        assert.deepEqual(observedSteps, ['agent_extract', 'agent_extract'])

        const all = await jobs.listRecent(10)
        const byId = new Map(all.map((r) => [Number(r.id), r]))
        assert.equal(byId.get(Number(j2.id))?.status, 'completed')
        assert.equal(byId.get(Number(j2.id))?.step, 'completed')
        assert.equal(byId.get(Number(j1.id))?.status, 'completed')
        assert.equal(byId.get(Number(j3.id))?.status, 'cancelled')
    })

    it('fans out atomic jobs on Proposal Approve & queue and Track domain, enforces doc-fix citations, and renders 3-tab UI with CSRF', async () => {
        const git = createGitReader({ repos: { 'PostHog/posthog': fixture.dir } })
        const jobs = createInProcessScheduler(sql)
        const tools = createFactsTools({ sql, jobs, git })
        registerJobHandlers(jobs, { sql, git, tools, llmClient: null })

        // Pause pool so we can inspect fanned-out atomic units cleanly before draining.
        await jobs.pausePool(true)

        const app = createApp({ sql, jobs, git, auth: { nodeEnv: 'production' } })
        const actorHeaders = { 'x-auth-request-email': 'vincent@posthog.com' }

        // 1. Propose an entrypoint Decision with 2 paths and approve via Approve & queue -> fans out 2 discover_surfaces jobs.
        await upsertDecision(
            sql,
            {
                id: 'D-010',
                title: 'HogQL ClickHouse Functions',
                kind: 'entrypoint',
                status: 'proposed',
                priority: 60,
                scope_summary: 'Arrays and Strings ClickHouse mappings',
                triggers: {
                    paths: [
                        'posthog/hogql/functions/clickhouse/arrays.py',
                        'posthog/hogql/functions/clickhouse/strings.py',
                    ],
                },
                apply: { add_labels: ['hogql'], label_tier: 'platform' },
                body_md: 'Read HOGQL_ARRAY_FUNCTIONS and HOGQL_STRING_FUNCTIONS.',
            },
            'agent@posthog.com'
        )

        const approveRes = await app.request('http://localhost/api/decisions/D-010/status', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'application/x-www-form-urlencoded',
                origin: 'http://localhost',
            },
            body: 'status=active&enqueue=1',
        })
        assert.equal(approveRes.status, 303)
        assert.equal(approveRes.headers.get('location'), '/queue')

        const queuedAfterApprove = await jobs.listRecent(20, { queue: 'discover_surfaces', status: 'queued' })
        assert.equal(queuedAfterApprove.length, 2)

        // 2. Settle 2 verified surfaces across 2 distinct files so Track HogQL fans out 2 crawl_behavior + 1 compile_reference.
        await verifyAndSettleFacts(
            sql,
            git,
            {
                commit_sha: fixture.sha2,
                facts: [
                    {
                        code: 'SRF-HQL-0151',
                        canonical_key: 'hogql:fn:arrayReverseSort',
                        fact_type: 'surface',
                        kind: 'hogql',
                        internal_name: 'HOGQL_ARRAY_FUNCTIONS',
                        public_name: 'arrayReverseSort(arr[, fn])',
                        summary: 'Array reverse sort function',
                        pins: [
                            {
                                path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                quote: '"arrayReverseSort": HogQLFunctionMeta("arraySort", 1, 2),',
                                start_line: 3,
                                end_line: 3,
                            },
                        ],
                    },
                    {
                        code: 'SRF-HQL-0913',
                        canonical_key: 'hogql:fn:extractUrlParameter',
                        fact_type: 'surface',
                        kind: 'hogql',
                        internal_name: 'HOGQL_STRING_FUNCTIONS',
                        public_name: 'extractUrlParameter(url, name)',
                        summary: 'Extracts a named query parameter from URL',
                        pins: [
                            {
                                path: 'posthog/hogql/functions/clickhouse/strings.py',
                                quote: '"extractUrlParameter": HogQLFunctionMeta("extractURLParameter", 2, 2),',
                                start_line: 2,
                                end_line: 2,
                            },
                        ],
                    },
                ],
            },
            'vincent@posthog.com'
        )

        // Check Untracked Catalog view before tracking.
        const rootRedirect = await app.request('/', { headers: actorHeaders })
        assert.equal(rootRedirect.status, 302)
        assert.equal(rootRedirect.headers.get('location'), '/catalog')

        const untrackedHtml = await (await app.request('/catalog/hogql', { headers: actorHeaders })).text()
        assert.ok(untrackedHtml.includes('Untracked · surface inventory only'))
        assert.ok(untrackedHtml.includes('Track HogQL'))
        assert.ok(untrackedHtml.includes('SRF-HQL-0151'))

        // Cross-origin Track request -> 403; text/plain -> 415.
        assert.equal(
            (
                await app.request('http://localhost/api/domains/hogql/track', {
                    method: 'POST',
                    headers: {
                        ...actorHeaders,
                        'content-type': 'application/json',
                        origin: 'https://evil.example',
                    },
                    body: '{}',
                })
            ).status,
            403
        )
        assert.equal(
            (
                await app.request('http://localhost/api/domains/hogql/track', {
                    method: 'POST',
                    headers: {
                        ...actorHeaders,
                        'content-type': 'text/plain',
                        origin: 'http://localhost',
                    },
                    body: '{}',
                })
            ).status,
            415
        )

        // Track HogQL -> flips tracked = true & fans out 2 crawl_behavior + 1 compile_reference.
        const trackRes = await app.request('http://localhost/api/domains/hogql/track', {
            method: 'POST',
            headers: {
                ...actorHeaders,
                'content-type': 'application/json',
                origin: 'http://localhost',
            },
            body: '{}',
        })
        assert.equal(trackRes.status, 200)
        const trackBody = (await trackRes.json()) as {
            domain: { slug: string; tracked: boolean }
            enqueued: Array<{ queue: string }>
        }
        assert.equal(trackBody.domain.tracked, true)
        assert.equal(trackBody.enqueued.filter((j) => j.queue === 'crawl_behavior').length, 2)
        assert.equal(trackBody.enqueued.filter((j) => j.queue === 'compile_reference').length, 1)

        // 3. Deterministic 1-to-2-gap Targeted Docs Fix validation.
        await assert.rejects(
            verifyAndSettleDocChange(
                sql,
                {
                    domain_slug: 'hogql',
                    target_path: 'contents/docs/sql/clickhouse-functions.mdx',
                    fact_codes: ['SRF-HQL-0151', 'SRF-HQL-9999'],
                    patch_diff: '+ <!-- facts: SRF-HQL-0151, SRF-HQL-9999 -->\n+ line',
                },
                'vincent@posthog.com'
            ),
            VerificationError
        )
        await assert.rejects(
            verifyAndSettleDocChange(
                sql,
                {
                    domain_slug: 'hogql',
                    target_path: 'contents/docs/sql/clickhouse-functions.mdx',
                    fact_codes: ['SRF-HQL-0151', 'SRF-HQL-0913'],
                    patch_diff: '+ <!-- facts: SRF-HQL-0151 -->\n+ omits second code',
                },
                'vincent@posthog.com'
            ),
            /does not cite driving fact code/
        )

        const docFix = await verifyAndSettleDocChange(
            sql,
            {
                domain_slug: 'hogql',
                target_path: 'contents/docs/sql/clickhouse-functions.mdx',
                fact_codes: ['SRF-HQL-0151', 'SRF-HQL-0913'],
                patch_diff: [
                    '- | `arrayReverseSort(arr)` | Old note |',
                    '+ <!-- facts: SRF-HQL-0151, SRF-HQL-0913 -->',
                    '+ | `arrayReverseSort(arr[, fn])` | Verified behavior |',
                    '+ | `extractUrlParameter(url, name)` | Extracts query param |',
                ].join('\n'),
                pr_brief_md: 'Minimal 2-fact patch for HogQL ClickHouse functions.',
            },
            'vincent@posthog.com'
        )

        // Render Targeted Docs Fix page, Work Queue SVG page, Proposals page, and Tracked Reference page.
        const fixHtml = await (
            await app.request(`/catalog/hogql/fixes/${docFix.id}`, { headers: actorHeaders })
        ).text()
        assert.ok(fixHtml.includes('1-Miss Docs Fix · HogQL'))
        assert.ok(fixHtml.includes('contents/docs/sql/clickhouse-functions.mdx'))
        assert.ok(fixHtml.includes('2/2 facts cited'))

        const queueHtml = await (await app.request('/queue', { headers: actorHeaders })).text()
        assert.ok(queueHtml.includes('Resume queue'))
        assert.ok(queueHtml.includes('Run next'))
        assert.ok(queueHtml.includes('Domain: All'))
        assert.ok(queueHtml.includes('Triggered From'))
        assert.ok(!queueHtml.includes('1. Platform Workflows'))

        const syncUnauth = await app.request('/sync')
        assert.equal(syncUnauth.status, 401)
        const syncHtml = await (await app.request('/sync', { headers: actorHeaders })).text()
        assert.ok(syncHtml.includes('Sync main now'))
        assert.ok(syncHtml.includes('Recent Sync Ticks'))

        // In-app /guide route is removed; operator docs live in facts-library/README.md.
        assert.equal((await app.request('/guide', { headers: actorHeaders })).status, 404)

        const proposalsHtml = await (
            await app.request('/proposals?status=active', { headers: actorHeaders })
        ).text()
        assert.ok(proposalsHtml.includes('D-010 · HogQL ClickHouse Functions'))
        assert.ok(proposalsHtml.includes('paths ·'))

        // 4. Agent loop reports deterministic LLM_UNCONFIGURED when unconfigured, and runs tools when client is supplied.
        await assert.rejects(
            runAgentToolLoop({
                client: null,
                tools,
                systemPrompt: 'sys',
                userPrompt: 'usr',
                actor: 'agent@posthog.com',
            }),
            AgentConfigError
        )

        let turn = 0
        const mockClient: LlmClient = {
            provider: 'mock',
            async complete() {
                turn += 1
                if (turn === 1) {
                    return {
                        text: '',
                        toolCalls: [{ id: 'c1', name: 'list_decisions', arguments: { status: 'active' } }],
                    }
                }
                return { text: 'done', toolCalls: [] }
            },
        }
        const loopResult = await runAgentToolLoop({
            client: mockClient,
            tools,
            systemPrompt: 'sys',
            userPrompt: 'usr',
            actor: 'agent@posthog.com',
        })
        assert.equal(loopResult.turns, 2)
        assert.equal(loopResult.toolCallsExecuted, 1)
        assert.equal(loopResult.finalText, 'done')

        // Coalesces multiple parallel tool_result turns into a single Anthropic user message.
        const built = buildAnthropicMessages([
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'go' },
            {
                role: 'assistant',
                content: '',
                toolCalls: [
                    { id: 't1', name: 'list_decisions', arguments: {} },
                    { id: 't2', name: 'query_facts', arguments: {} },
                ],
            },
            { role: 'tool', toolCallId: 't1', content: '{"count":0}' },
            { role: 'tool', toolCallId: 't2', content: '{"count":0}' },
        ])
        assert.equal(built.system, 'sys')
        assert.equal(built.anthropicMessages.length, 3)
        assert.equal(built.anthropicMessages[2]!.role, 'user')
        const toolBlocks = built.anthropicMessages[2]!.content as Array<{ type: string; tool_use_id: string }>
        assert.equal(toolBlocks.length, 2)
        assert.equal(toolBlocks[0]!.tool_use_id, 't1')
        assert.equal(toolBlocks[1]!.tool_use_id, 't2')

        // Background workers must never receive job-queueing, pool-control, or decision-activation tools.
        for (const [jobKind, allowed] of Object.entries(JOB_TOOL_ALLOWLIST)) {
            const set = new Set<string>(allowed)
            assert.ok(!set.has('queue_targeted_doc_fix'), `${jobKind} must not have queue_targeted_doc_fix`)
            assert.ok(!set.has('enqueue_job'), `${jobKind} must not have enqueue_job`)
            assert.ok(!set.has('control_work_queue'), `${jobKind} must not have control_work_queue`)
            assert.ok(!set.has('set_decision_status'), `${jobKind} must not have set_decision_status`)
        }

        await jobs.stop()
    })

    it('runs compile_reference & draft_docs_fix handlers end-to-end and serves /mcp contest_fact, queue_targeted_doc_fix, and control_work_queue', async () => {
        const git = createGitReader({ repos: { 'PostHog/posthog': fixture.dir } })
        const jobs = createInProcessScheduler(sql)
        const tools = createFactsTools({ sql, jobs, git })
        registerJobHandlers(jobs, { sql, git, tools, llmClient: null })

        const app = createApp({ sql, jobs, git, auth: { nodeEnv: 'production' } })
        const headers = {
            'x-auth-request-email': 'vincent@posthog.com',
            'content-type': 'application/json',
        }

        await upsertDecision(
            sql,
            {
                id: 'D-020',
                title: 'HogQL Grouping',
                kind: 'grouping',
                status: 'active',
                priority: 50,
                scope_summary: 'Groups HogQL functions',
                triggers: { paths: ['posthog/hogql/**'] },
                apply: { add_labels: ['hogql'], label_tier: 'platform' },
            },
            'vincent@posthog.com'
        )

        // Reject flag_gated without feature_flags and path traversal in pin path.
        await assert.rejects(
            verifyAndSettleFacts(
                sql,
                git,
                {
                    commit_sha: fixture.sha2,
                    facts: [
                        {
                            code: 'SRF-HQL-0301',
                            canonical_key: 'hogql:fn:gated',
                            fact_type: 'surface',
                            kind: 'hogql',
                            internal_name: 'arraySort',
                            public_name: 'arraySort',
                            exposure: 'flag_gated',
                            feature_flags: [],
                            pins: [
                                {
                                    path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                    quote: '"arraySort": HogQLFunctionMeta("arraySort", 1, 2),',
                                    start_line: 2,
                                    end_line: 2,
                                },
                            ],
                        },
                    ],
                },
                'vincent@posthog.com'
            ),
            /flag_gated without non-empty feature_flags/
        )

        await assert.rejects(
            verifyAndSettleFacts(
                sql,
                git,
                {
                    commit_sha: fixture.sha2,
                    facts: [
                        {
                            code: 'SRF-HQL-0302',
                            canonical_key: 'hogql:fn:escape',
                            fact_type: 'surface',
                            kind: 'hogql',
                            internal_name: 'escape',
                            public_name: 'escape',
                            pins: [
                                {
                                    path: '../secret.txt',
                                    quote: 'x',
                                    start_line: 1,
                                    end_line: 1,
                                },
                            ],
                        },
                    ],
                },
                'vincent@posthog.com'
            ),
            GitValidationError
        )

        // Settle verified surface + child behavior, mark domain tracked, run compile_reference & draft_docs_fix.
        await verifyAndSettleFacts(
            sql,
            git,
            {
                commit_sha: fixture.sha2,
                facts: [
                    {
                        code: 'SRF-HQL-0151',
                        canonical_key: 'hogql:fn:arrayReverseSort',
                        fact_type: 'surface',
                        kind: 'hogql',
                        internal_name: 'HOGQL_ARRAY_FUNCTIONS',
                        public_name: 'arrayReverseSort(arr[, fn])',
                        summary: 'Reverse sort array function',
                        docs_status: 'covered',
                        docs_path: 'contents/docs/sql/clickhouse-functions.mdx',
                        docs_line: 185,
                        pins: [
                            {
                                path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                quote: '"arrayReverseSort": HogQLFunctionMeta("arraySort", 1, 2),',
                                start_line: 3,
                                end_line: 3,
                            },
                        ],
                    },
                    {
                        code: 'FCT-HQL-0151',
                        canonical_key: 'hogql:behavior:arrayReverseSort-args',
                        fact_type: 'behavior',
                        parent_surface_code: 'SRF-HQL-0151',
                        kind: 'hogql',
                        internal_name: 'arrayReverseSort',
                        public_name: 'arrayReverseSort arity 1..2',
                        summary: 'Accepts 1 to 2 arguments and lowers to arraySort.',
                        docs_status: 'miss',
                        docs_path: 'contents/docs/sql/clickhouse-functions.mdx',
                        docs_line: 185,
                        docs_excerpt: '- | `arrayReverseSort(arr)` | Sorts descending. |',
                        pins: [
                            {
                                path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                quote: 'HogQLFunctionMeta("arraySort", 1, 2)',
                                start_line: 3,
                                end_line: 3,
                            },
                        ],
                    },
                ],
            },
            'vincent@posthog.com'
        )
        // Reject reusing an existing code for a different canonical_key (prevent silent fact overwrite).
        await assert.rejects(
            verifyAndSettleFacts(
                sql,
                git,
                {
                    commit_sha: fixture.sha2,
                    facts: [
                        {
                            code: 'FCT-HQL-0151',
                            canonical_key: 'hogql:behavior:different-fact-reusing-code',
                            fact_type: 'behavior',
                            parent_surface_code: 'SRF-HQL-0151',
                            kind: 'hogql',
                            internal_name: 'arraySort',
                            public_name: 'different fact colliding code',
                            pins: [
                                {
                                    path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                    quote: '"arraySort": HogQLFunctionMeta("arraySort", 1, 2),',
                                    start_line: 2,
                                    end_line: 2,
                                },
                            ],
                        },
                    ],
                },
                'vincent@posthog.com'
            ),
            /Code collision: FCT-HQL-0151 already belongs to canonical_key.*Use FCT-HQL-0152/
        )

        await sql.query(`update labels set tracked = true where slug = 'hogql'`)

        await jobs.enqueue('compile_reference', { domain_slug: 'hogql', deterministic: true }, 'vincent@posthog.com')
        await jobs.enqueue(
            'draft_docs_fix',
            {
                domain_slug: 'hogql',
                fact_codes: ['FCT-HQL-0151'],
                target_path: 'contents/docs/sql/clickhouse-functions.mdx',
                patch_diff: '+ <!-- facts: FCT-HQL-0151 -->\n+ Accepts 1 to 2 arguments.',
            },
            'vincent@posthog.com'
        )
        await jobs.stop()

        const refMd = await (
            await app.request('/api/domains/hogql/reference.md', { headers })
        ).text()
        assert.match(refMd, /# HogQL Reference/)
        assert.match(refMd, /<!-- facts: FCT-HQL-0151 -->/)

        const trackedHtml = await (
            await app.request('/catalog/hogql', { headers })
        ).text()
        assert.ok(trackedHtml.includes('class="surf-card has-miss"'))
        assert.ok(trackedHtml.includes('class="fact-row selected"'))
        assert.ok(trackedHtml.includes('Fix this miss (FCT-HQL-0151)'))
        assert.ok(trackedHtml.includes('Rescan HogQL'))
        assert.ok(trackedHtml.includes('+ Add via /mcp'))
        assert.ok(trackedHtml.includes('Current posthog.com'))

        // Pending proposal targeting hogql surfaces in its own Proposals subtab next to Fixes (not inline in Surfaces & Facts).
        await upsertDecision(
            sql,
            {
                id: 'D-021',
                title: 'HogQL Date Functions Entrypoint',
                kind: 'entrypoint',
                status: 'proposed',
                priority: 60,
                scope_summary: 'Scan HogQL date function mappings',
                triggers: { paths: ['posthog/hogql/functions/clickhouse/arrays.py'] },
                apply: { add_labels: ['hogql'], label_tier: 'platform' },
            },
            'agent@posthog.com'
        )
        const trackedSurfacesHtml = await (await app.request('/catalog/hogql', { headers })).text()
        assert.ok(!trackedSurfacesHtml.includes('Pending HogQL proposals (1)'))
        assert.ok(trackedSurfacesHtml.includes('/catalog/hogql?tab=proposals'))
        assert.ok(trackedSurfacesHtml.includes('Proposals <span class="badge-count">1</span>'))

        const trackedProposalsHtml = await (await app.request('/catalog/hogql?tab=proposals', { headers })).text()
        assert.ok(trackedProposalsHtml.includes('Pending HogQL proposals (1)'))
        assert.ok(trackedProposalsHtml.includes('D-021 · HogQL Date Functions Entrypoint'))

        // Rescan HogQL fans out crawl_behavior + compile_reference jobs.
        await jobs.pausePool(true)
        const rescanRes = await app.request('http://localhost/api/domains/hogql/rescan', {
            method: 'POST',
            headers: {
                'x-auth-request-email': 'vincent@posthog.com',
                'content-type': 'application/json',
                origin: 'http://localhost',
            },
            body: '{}',
        })
        assert.equal(rescanRes.status, 200)
        const rescanBody = (await rescanRes.json()) as { enqueued: Array<{ queue: string }> }
        assert.ok(rescanBody.enqueued.some((j) => j.queue === 'crawl_behavior'))
        assert.ok(rescanBody.enqueued.some((j) => j.queue === 'compile_reference'))
        await jobs.pausePool(false)

        const refHtml = await (
            await app.request('/catalog/hogql?tab=reference', { headers })
        ).text()
        assert.ok(refHtml.includes('Compiled Reference'))
        assert.ok(refHtml.includes('Download .md'))

        // UI form POST enforces strictly 1 fix for 1 miss (rejects multi-fact bundling).
        const bundledFormFix = await app.request('http://localhost/api/doc-fixes', {
            method: 'POST',
            headers: {
                'x-auth-request-email': 'vincent@posthog.com',
                'content-type': 'application/x-www-form-urlencoded',
                origin: 'http://localhost',
            },
            body: 'domain_slug=hogql&fact_codes=SRF-HQL-0151,FCT-HQL-0151',
        })
        assert.equal(bundledFormFix.status, 400)

        const changelogHtml = await (
            await app.request('/catalog/hogql?tab=changelog', { headers })
        ).text()
        assert.ok(changelogHtml.includes('Fact Change History'))

        // Exercise /mcp control_work_queue, queue_targeted_doc_fix, and contest_fact.
        const mcpCall = async (id: number, name: string, args: Record<string, unknown>) => {
            const res = await app.request('/mcp', {
                method: 'POST',
                headers,
                body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
            })
            return (await res.json()) as { result: { isError?: boolean; structuredContent: Record<string, any> } }
        }

        const pauseOut = await mcpCall(10, 'control_work_queue', { action: 'pause' })
        assert.equal(pauseOut.result.structuredContent.pool.paused, true)

        const queueFixOut = await mcpCall(11, 'queue_targeted_doc_fix', {
            domain_slug: 'hogql',
            fact_codes: ['FCT-HQL-0151'],
            target_path: 'contents/docs/sql/clickhouse-functions.mdx',
        })
        assert.equal(queueFixOut.result.isError, undefined)
        const queuedJobId = Number(queueFixOut.result.structuredContent.job.id)

        const prioOut = await mcpCall(12, 'control_work_queue', { action: 'prioritize', job_id: queuedJobId })
        assert.ok(prioOut.result.structuredContent.job.priority >= 100)

        const cancelOut = await mcpCall(13, 'control_work_queue', { action: 'cancel', job_id: queuedJobId })
        assert.equal(cancelOut.result.structuredContent.job.status, 'cancelled')

        const contestOut = await mcpCall(14, 'contest_fact', {
            code: 'FCT-HQL-0151',
            reason: 'PR #146819 changed target lowering',
        })
        assert.equal(contestOut.result.structuredContent.fact.status, 'contested')

        const proposalsWithContested = await (await app.request('/proposals', { headers })).text()
        assert.ok(proposalsWithContested.includes('Contested Facts (1)'))
        assert.ok(proposalsWithContested.includes('FCT-HQL-0151'))
    })

    it('detects stale repo bindings against origin and bumps bound_ref via /api/repos/refresh without touching local HEAD', async () => {
        const tmpRoot = mkdtempSync(join(tmpdir(), 'hogref-binding-'))
        const gitEnv = {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@posthog.com',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@posthog.com',
        }
        const run = (cwd: string, args: string[]) =>
            execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).trim()

        try {
            const originDir = join(tmpRoot, 'docs-origin.git')
            const seedDir = join(tmpRoot, 'docs-seed')
            const localDir = join(tmpRoot, 'docs-local')
            mkdirSync(originDir)
            mkdirSync(seedDir)
            run(originDir, ['init', '--bare', '-b', 'main'])
            run(seedDir, ['init', '-b', 'main'])
            run(seedDir, ['config', 'commit.gpgsign', 'false'])
            writeFileSync(join(seedDir, 'clickhouse-functions.mdx'), '# Old path\n')
            run(seedDir, ['add', '.'])
            run(seedDir, ['commit', '-m', 'initial'])
            const shaOld = run(seedDir, ['rev-parse', 'HEAD'])
            run(seedDir, ['remote', 'add', 'origin', originDir])
            run(seedDir, ['push', '-u', 'origin', 'main'])

            // Clone local checkout at shaOld, inject a stale deleted-branch refspec into remote.origin.fetch,
            // then advance origin to shaNew.
            run(tmpRoot, ['clone', originDir, localDir])
            run(localDir, [
                'config',
                '--replace-all',
                'remote.origin.fetch',
                '+refs/heads/posthog/deleted-pr-branch:refs/remotes/origin/posthog/deleted-pr-branch',
            ])
            writeFileSync(join(seedDir, 'functions.mdx'), '# Renamed path\n')
            run(seedDir, ['add', '.'])
            run(seedDir, ['commit', '-m', 'rename clickhouse-functions to functions'])
            const shaNew = run(seedDir, ['rev-parse', 'HEAD'])
            run(seedDir, ['push', 'origin', 'main'])

            const git = createGitReader({
                repos: {
                    'PostHog/posthog': fixture.dir,
                    'PostHog/posthog.com': localDir,
                },
            })
            const jobs = createInProcessScheduler(sql)
            const tools = createFactsTools({ sql, jobs, git })
            const mockClient: LlmClient = {
                provider: 'mock:test',
                async complete() {
                    return { text: 'done', toolCalls: [] }
                },
            }
            registerJobHandlers(jobs, { sql, git, tools, llmClient: mockClient })
            const app = createApp({ sql, jobs, git, auth: { nodeEnv: 'production' } })
            const headers = {
                'x-auth-request-email': 'vincent@posthog.com',
                'content-type': 'application/json',
            }

            // Before refresh: /sync flags PostHog/posthog.com as stale behind origin/main.
            const beforeSync = await (await app.request('/sync', { headers })).text()
            assert.ok(beforeSync.includes('1 stale binding · Update'))
            assert.ok(beforeSync.includes('Repository Bindings'))
            assert.ok(beforeSync.includes(`Behind origin/main (${shaNew.slice(0, 7)})`))
            assert.ok(beforeSync.includes('Fetch &amp; bump to origin/main'))

            // Refresh via POST /api/repos/refresh ignores broken single-branch refspecs and bumps bound_ref
            // to refs/remotes/origin/main without moving local HEAD.
            const refreshRes = await app.request('http://localhost/api/repos/refresh', {
                method: 'POST',
                headers: { ...headers, origin: 'http://localhost' },
                body: JSON.stringify({ repo: 'PostHog/posthog.com' }),
            })
            assert.equal(refreshRes.status, 200)
            const refreshBody = (await refreshRes.json()) as {
                refreshed: Array<{ slug: string; boundRef: string; boundSha: string; freshness: string }>
            }
            assert.equal(refreshBody.refreshed[0]?.boundRef, 'refs/remotes/origin/main')
            assert.equal(refreshBody.refreshed[0]?.boundSha, shaNew)
            assert.equal(refreshBody.refreshed[0]?.freshness, 'fresh')

            // Local working tree HEAD was never mutated.
            assert.equal(run(localDir, ['rev-parse', 'HEAD']), shaOld)

            // After refresh: /sync collapses Repository Bindings to a quiet 1-line fresh strip.
            const afterSync = await (await app.request('/sync', { headers })).text()
            assert.ok(!afterSync.includes('1 stale binding · Update'))
            assert.ok(!afterSync.includes('Fetch &amp; bump to origin/main'))
            assert.ok(afterSync.includes(`origin/main @ ${shaNew.slice(0, 7)}`))

            // Push a third commit to origin and prove jobs auto-fetch origin/main without manual refresh.
            writeFileSync(join(seedDir, 'functions.mdx'), '# Updated third commit\n')
            run(seedDir, ['add', '.'])
            run(seedDir, ['commit', '-m', 'update functions.mdx'])
            const shaThird = run(seedDir, ['rev-parse', 'HEAD'])
            run(seedDir, ['push', 'origin', 'main'])

            await jobs.enqueue(
                'propose_entrypoints',
                { repo: 'PostHog/posthog.com' },
                'vincent@posthog.com'
            )
            await jobs.stop()

            const { rows: updatedRepoRows } = await sql.query<{ bound_sha: string; bound_ref: string }>(
                `select bound_sha, bound_ref from repositories where slug = 'PostHog/posthog.com'`
            )
            assert.equal(updatedRepoRows[0]?.bound_ref, 'refs/remotes/origin/main')
            assert.equal(updatedRepoRows[0]?.bound_sha, shaThird)
            assert.equal(run(localDir, ['rev-parse', 'HEAD']), shaOld)

            // Deterministically detect stale facts & drafted fixes when docs_path is removed/renamed
            // vs zero false positives on unrelated commits.
            await upsertDecision(
                sql,
                {
                    id: 'D-090',
                    title: 'HogQL Grouping',
                    kind: 'grouping',
                    status: 'active',
                    priority: 50,
                    scope_summary: 'Group HogQL',
                    triggers: { paths: ['posthog/hogql/**'] },
                    apply: { add_labels: ['hogql'], label_tier: 'platform' },
                },
                'vincent@posthog.com'
            )
            await verifyAndSettleFacts(
                sql,
                git,
                {
                    commit_sha: fixture.sha2,
                    facts: [
                        {
                            code: 'SRF-HQL-0900',
                            canonical_key: 'hogql:fn:arraySort',
                            fact_type: 'surface',
                            kind: 'hogql',
                            internal_name: 'arraySort',
                            public_name: 'arraySort',
                            docs_status: 'covered',
                            docs_path: 'functions.mdx',
                            docs_line: 1,
                            docs_checked_sha: shaThird,
                            pins: [
                                {
                                    path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                    quote: '"arraySort": HogQLFunctionMeta("arraySort", 1, 2),',
                                    start_line: 2,
                                    end_line: 2,
                                },
                            ],
                        },
                        {
                            code: 'FCT-HQL-0901',
                            canonical_key: 'hogql:behavior:stale-doc-path',
                            fact_type: 'behavior',
                            parent_surface_code: 'SRF-HQL-0900',
                            kind: 'hogql',
                            internal_name: 'arrayReverseSort',
                            public_name: 'arrayReverseSort old doc path',
                            docs_status: 'miss',
                            docs_path: 'clickhouse-functions.mdx',
                            docs_line: 1,
                            docs_checked_sha: shaOld,
                            pins: [
                                {
                                    path: 'posthog/hogql/functions/clickhouse/arrays.py',
                                    quote: '"arrayReverseSort": HogQLFunctionMeta("arraySort", 1, 2),',
                                    start_line: 3,
                                    end_line: 3,
                                },
                            ],
                        },
                    ],
                },
                'vincent@posthog.com'
            )
            await sql.query(`update labels set tracked = true where slug = 'hogql'`)
            const savedFix = await verifyAndSettleDocChange(
                sql,
                {
                    domain_slug: 'hogql',
                    target_path: 'clickhouse-functions.mdx',
                    target_sha: shaOld,
                    fact_codes: ['FCT-HQL-0901'],
                    patch_diff: '+ <!-- facts: FCT-HQL-0901 -->\n+ fix',
                },
                'vincent@posthog.com'
            )

            // Now remove clickhouse-functions.mdx and add an unrelated file in a fourth commit on origin.
            run(seedDir, ['rm', 'clickhouse-functions.mdx'])
            writeFileSync(join(seedDir, 'unrelated.mdx'), '# Unrelated page\n')
            run(seedDir, ['add', '.'])
            run(seedDir, ['commit', '-m', 'remove old clickhouse-functions.mdx and add unrelated'])
            const shaFourth = run(seedDir, ['rev-parse', 'HEAD'])
            run(seedDir, ['push', 'origin', 'main'])

            await app.request('http://localhost/api/repos/refresh', {
                method: 'POST',
                headers: { ...headers, origin: 'http://localhost' },
                body: JSON.stringify({ repo: 'PostHog/posthog.com' }),
            })

            // FCT-HQL-0901 is stale (clickhouse-functions.mdx missing), while SRF-HQL-0900 (functions.mdx unchanged) is NOT stale!
            const staleCatalogHtml = await (
                await app.request('/catalog/hogql?fact=FCT-HQL-0901', { headers })
            ).text()
            assert.ok(staleCatalogHtml.includes('Stale (1)'))
            assert.ok(staleCatalogHtml.includes('Re-check stale (1)'))
            assert.ok(
                staleCatalogHtml.includes(
                    `Docs file moved or deleted (clickhouse-functions.mdx missing at ${shaFourth.slice(0, 7)})`
                )
            )

            const staleFixHtml = await (
                await app.request(`/catalog/hogql/fixes/${savedFix.id}`, { headers })
            ).text()
            assert.ok(staleFixHtml.includes('Patch out of date'))
            assert.ok(
                staleFixHtml.includes(
                    `Target file moved or deleted (clickhouse-functions.mdx missing at ${shaFourth.slice(0, 7)})`
                )
            )

            // Re-check stale queues crawl_behavior only for the stale file.
            await jobs.pausePool(true)
            const recheckRes = await app.request('http://localhost/api/domains/hogql/recheck-stale', {
                method: 'POST',
                headers: { ...headers, origin: 'http://localhost' },
                body: '{}',
            })
            assert.equal(recheckRes.status, 200)
            const recheckBody = (await recheckRes.json()) as {
                staleFacts: number
                enqueued: Array<{ queue: string; scope_label: string }>
            }
            assert.equal(recheckBody.staleFacts, 1)
            assert.ok(recheckBody.enqueued.some((j) => j.queue === 'crawl_behavior' && j.scope_label.includes('arrays.py')))
            await jobs.pausePool(false)
        } finally {
            rmSync(tmpRoot, { recursive: true, force: true })
        }
    })
})
