import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from './app.js'
import { type Sql, migrate, wrapPglite } from './db.js'
import {
    DecisionValidationError,
    evaluateDecisions,
    listDecisions,
    matchGlob,
    setDecisionStatus,
    upsertDecision,
} from './decisions.js'
import { createInProcessScheduler } from './jobs.js'

const VALID_SHA = '71977d835f51f821f0bc4bceb43228230eadf719'

describe('Facts Library Slice 2: Triggered Decisions engine, /mcp JSON-RPC, and /decisions UI', () => {
    let pglite: PGlite
    let sql: Sql

    beforeEach(async () => {
        pglite = new PGlite()
        sql = wrapPglite(pglite)
        await migrate(sql)
    })

    afterEach(async () => {
        await sql.close()
    })

    it('matches * and ** globs with strict slash boundaries', () => {
        assert.equal(matchGlob('SRF-HQL-*', 'SRF-HQL-0001'), true)
        assert.equal(matchGlob('posthog/hogql/*.py', 'posthog/hogql/parser.py'), true)
        assert.equal(matchGlob('posthog/hogql/*.py', 'posthog/hogql/functions/core.py'), false)
        assert.equal(matchGlob('posthog/hogql/**', 'posthog/hogql/functions/core.py'), true)
        assert.equal(matchGlob('**/hogql/*.py', 'hogql/parser.py'), true)
        assert.equal(matchGlob('**/hogql/*.py', 'a/b/hogql/parser.py'), true)
        assert.equal(matchGlob('**/hogql/*.py', 'xhogql/parser.py'), false)
    })

    it('resolves Tier-1 matched rules, priority overrides, equal-priority conflicts, and Tier-2 cold-start catalog', async () => {
        await upsertDecision(
            sql,
            {
                id: 'D-001',
                title: 'Global Pin Rule',
                kind: 'rule',
                status: 'active',
                priority: 100,
                scope_summary: 'Every fact requires a verbatim source quote',
                triggers: { always: true, match: 'any' },
                apply: {},
                body_md: 'Cite exact file lines.',
            },
            'editor@example.org'
        )
        await upsertDecision(
            sql,
            {
                id: 'D-004',
                title: 'HogQL Platform Domain',
                kind: 'grouping',
                status: 'active',
                priority: 60,
                scope_summary: 'HogQL functions, tables, and SQL editor',
                triggers: {
                    match: 'any',
                    always: false,
                    kinds: ['hogql'],
                    paths: ['posthog/hogql/**'],
                    id_patterns: ['*-HQL-*'],
                },
                apply: { add_labels: ['hogql'], label_tier: 'platform', set_exposure: 'public' },
                body_md: 'Exclude commented-out ClickHouse functions.',
            },
            'editor@example.org'
        )
        await upsertDecision(
            sql,
            {
                id: 'D-005',
                title: 'HogQL Internal Debug Tables',
                kind: 'grouping',
                status: 'active',
                priority: 60,
                scope_summary: 'Equal-priority conflicting exposure rule for system tables',
                triggers: {
                    match: 'all',
                    always: false,
                    kinds: ['hogql'],
                    key_patterns: ['hogql:table:system.*'],
                },
                apply: { set_exposure: 'internal' },
                body_md: 'System tables are internal.',
            },
            'editor@example.org'
        )

        const active = await listDecisions(sql, { status: 'active' })

        // Tier 1 with equal-priority conflict on set_exposure (both D-004 and D-005 have priority 60)
        const conflictRes = evaluateDecisions(
            { kind: 'hogql', canonical_key: 'hogql:table:system.numbers', labels: [], paths: [] },
            active
        )
        assert.equal(conflictRes.tier, 'matched')
        assert.equal(conflictRes.matched.length, 3)
        assert.equal(conflictRes.applied.labels[0]?.slug, 'hogql')
        assert.equal(conflictRes.applied.labels[0]?.tier, 'platform')
        assert.equal(conflictRes.conflicts.length, 1)
        assert.deepEqual(conflictRes.conflicts[0]?.decisions, ['D-004', 'D-005'])
        assert.equal(conflictRes.catalog.length, 0)

        // Tier 2 cold-start catalog when touching an unfamiliar file
        const coldRes = evaluateDecisions(
            { kind: 'toolbar', canonical_key: 'toolbar:button', labels: [], paths: ['frontend/src/toolbar/index.tsx'] },
            active
        )
        assert.equal(coldRes.tier, 'cold_start_index')
        assert.equal(coldRes.matched.length, 1) // only D-001 (always: true)
        assert.equal(coldRes.catalog.length, 2) // compact 1-line entries for D-004 and D-005
    })

    it('enforces trigger presence, <= 5 active always:true cap, and immutable decision_revisions', async () => {
        // Grouping decision without triggers can be saved as proposed, but cannot be activated.
        await upsertDecision(
            sql,
            {
                id: 'D-099',
                title: 'Empty Grouping Draft',
                kind: 'grouping',
                status: 'proposed',
                priority: 50,
                scope_summary: 'Incomplete draft',
            },
            'agent@example.org'
        )
        await assert.rejects(setDecisionStatus(sql, 'D-099', 'active', 'editor@example.org'), DecisionValidationError)

        // Seed 5 active always:true decisions -> 6th activation is deterministically rejected.
        for (let i = 1; i <= 5; i += 1) {
            await upsertDecision(
                sql,
                {
                    id: `D-10${i}`,
                    title: `Global Rule ${i}`,
                    kind: 'rule',
                    status: 'active',
                    priority: 50,
                    scope_summary: `Global rule ${i}`,
                    triggers: { always: true, match: 'any' },
                },
                'editor@example.org'
            )
        }

        await upsertDecision(
            sql,
            {
                id: 'D-106',
                title: 'Global Rule 6',
                kind: 'rule',
                status: 'proposed',
                priority: 50,
                scope_summary: 'Exceeds always budget',
                triggers: { always: true, match: 'any' },
            },
            'agent@example.org'
        )
        await assert.rejects(
            setDecisionStatus(sql, 'D-106', 'active', 'editor@example.org'),
            /Active always:true decision cap \(5\) reached/
        )

        // Superseding D-101 frees a slot so D-106 can activate, recording every revision.
        await setDecisionStatus(sql, 'D-101', 'superseded', 'editor@example.org')
        await setDecisionStatus(sql, 'D-106', 'active', 'editor@example.org')

        const { rows: revs } = await sql.query<{ status: string; changed_by: string }>(
            `select status, changed_by from decision_revisions where decision_id = 'D-106' order by id asc`
        )
        assert.deepEqual(revs, [
            { status: 'proposed', changed_by: 'agent@example.org' },
            { status: 'active', changed_by: 'editor@example.org' },
        ])
    })

    it('serves gated stateless Streamable HTTP /mcp tools and /decisions UI actions', async () => {
        const jobs = createInProcessScheduler(sql)
        const app = createApp({ sql, jobs, auth: { nodeEnv: 'production' } })
        const headers = {
            'x-auth-request-email': 'editor@example.org',
            'content-type': 'application/json',
        }

        // Unauthenticated /mcp -> 401; GET /mcp -> 405; text/plain POST /mcp -> 415
        assert.equal(
            (
                await app.request('/mcp', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
                })
            ).status,
            401
        )
        assert.equal(
            (await app.request('/mcp', { headers: { 'x-auth-request-email': 'editor@example.org' } })).status,
            405
        )
        assert.equal(
            (
                await app.request('http://localhost/mcp', {
                    method: 'POST',
                    headers: {
                        'x-auth-request-email': 'editor@example.org',
                        'content-type': 'text/plain',
                        origin: 'http://localhost',
                    },
                    body: '{}',
                })
            ).status,
            415
        )

        // 1. initialize + notifications/initialized + tools/list
        const initRes = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26' },
            }),
        })
        assert.equal(initRes.status, 200)
        const initBody = (await initRes.json()) as { result: { protocolVersion: string; instructions: string } }
        assert.equal(initBody.result.protocolVersion, '2025-03-26')
        assert.match(initBody.result.instructions, /resolve_decisions/)

        const notifRes = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        })
        assert.equal(notifRes.status, 202)

        const listRes = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        })
        const listBody = (await listRes.json()) as {
            result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }
        }
        const registered = listBody.result.tools.map((t) => t.name)
        assert.equal(new Set(registered).size, registered.length)
        for (const name of [
            'scan_scope',
            'classify_candidates',
            'list_candidates',
            'inspect_evidence',
            'submit_verification',
            'search_docs',
            'get_bindings',
            'settle_bindings',
            'settle_facts',
            'list_decisions',
            'control_work_queue',
        ])
            assert.ok(registered.includes(name), name)
        assert.equal('$schema' in (listBody.result.tools[0]?.inputSchema ?? {}), false)

        // 2. Propose D-010 via MCP upsert_decision (defaults to status: 'proposed')
        const proposeRes = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 3,
                method: 'tools/call',
                params: {
                    name: 'upsert_decision',
                    arguments: {
                        id: 'D-010',
                        title: 'HogQL Entrypoints <script>',
                        kind: 'entrypoint',
                        scope_summary: 'posthog/hogql/functions/mapping.py and database/database.py',
                        triggers: { paths: ['posthog/hogql/**'] },
                        apply: { add_labels: ['hogql'], label_tier: 'platform' },
                        body_md: 'Read HOGQL_CLICKHOUSE_FUNCTIONS and create_hogql_database.',
                    },
                },
            }),
        })
        const proposeBody = (await proposeRes.json()) as {
            result: { isError?: boolean; structuredContent: { decision: { status: string } } }
        }
        assert.equal(proposeBody.result.isError, undefined)
        assert.equal(proposeBody.result.structuredContent.decision.status, 'proposed')

        // 3. Render /proposals HTML -> escaped title + Approve & queue form -> 1-click Activate (303)
        const legacyRedirect = await app.request('/decisions', { headers })
        assert.equal(legacyRedirect.status, 302)
        assert.equal(legacyRedirect.headers.get('location'), '/proposals')

        const htmlBefore = await (await app.request('/proposals?status=proposed', { headers })).text()
        assert.ok(htmlBefore.includes('HogQL Entrypoints &lt;script&gt;'))
        assert.ok(htmlBefore.includes('pill-proposed'))

        const revision = htmlBefore.match(/name="revision" value="([a-f0-9]+)"/)?.[1]
        assert.ok(revision)
        const activateForm = await app.request('http://localhost/api/decisions/D-010/status', {
            method: 'POST',
            headers: {
                'x-auth-request-email': 'editor@example.org',
                'content-type': 'application/x-www-form-urlencoded',
                origin: 'http://localhost',
            },
            body: 'status=active&revision=' + revision,
        })
        assert.equal(activateForm.status, 303)

        // 4. Seed a HogQL surface fact and query it via MCP query_facts + resolve_decisions
        await sql.query(`insert into repositories (slug) values ('PostHog/posthog')`)
        const { rows: labelRows } = await sql.query<{ id: number }>(`select id from labels where slug = 'hogql'`)
        await startTracking(sql, 'hogql', 'test')
        const factRows = await sql.withTransaction(async (tx) => {
            const { rows: factRows } = await tx.query<{ id: number }>(
                `insert into facts (code, canonical_key, fact_type, kind, internal_name, public_name, summary, exposure, first_seen_sha, last_seen_sha, updated_by)
                 values ('SRF-HQL-0001', 'hogql:fn:arrayReverseSort', 'surface', 'hogql', 'arrayReverseSort', 'arrayReverseSort', 'Sorts array elements in reverse order', 'public', $1, $1, 'editor@example.org')
                 returning id`,
                [VALID_SHA]
            )
            await tx.query(
                `insert into fact_labels (fact_id, label_id, assigned_by, decision_id) values ($1, $2, 'deterministic', 'D-010')`,
                [factRows[0]!.id, labelRows[0]!.id]
            )
            return factRows
        })
        await sql.query(
            `insert into fact_pins (fact_id, repo, path, symbol, quote, start_line, end_line, commit_sha)
             values ($1, 'PostHog/posthog', 'posthog/hogql/functions/clickhouse/arrays.py', 'HOGQL_ARRAY_FUNCTIONS', '\"arrayReverseSort\": HogQLFunctionMeta(\"arrayReverseSort\", 1, 2)', 151, 151, $2)`,
            [factRows[0]!.id, VALID_SHA]
        )

        const queryRes = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 4,
                method: 'tools/call',
                params: { name: 'query_facts', arguments: { q: 'arrayReverseSort', label: 'hogql' } },
            }),
        })
        const queryBody = (await queryRes.json()) as {
            result: { structuredContent: { count: number; facts: Array<{ code: string; pins: unknown[] }> } }
        }
        assert.equal(queryBody.result.structuredContent.count, 1)
        assert.equal(queryBody.result.structuredContent.facts[0]?.code, 'SRF-HQL-0001')
        assert.equal(queryBody.result.structuredContent.facts[0]?.pins.length, 1)

        // 5. Invalid tool arguments return MCP isError: true with actionable message
        const badCall = await app.request('/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 5,
                method: 'tools/call',
                params: { name: 'upsert_decision', arguments: { id: 'BAD-ID' } },
            }),
        })
        const badBody = (await badCall.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }
        assert.equal(badBody.result.isError, true)
        assert.match(badBody.result.content[0]?.text ?? '', /Validation failed/)
    })
})
