import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GitValidationError, createGitReader } from './git.js'
import { upsertDecision } from './decisions.js'
import { trackedFixture, headers, reverse, extract, behavior, initFixtureRepo } from './test/catalog-fixture.test.js'

test('read and validate pinned file slices, searches and commit history', async (t) => {
    const fixture = initFixtureRepo(t)
    const git = createGitReader({ repos: { 'PostHog/posthog': fixture.dir } })
    assert.equal(git.hasRepo('PostHog/posthog'), true)
    assert.equal(await git.resolveHeadSha('PostHog/posthog'), fixture.sha2)

    const files = await git.listFilesAtSha(fixture.sha2, 'posthog/hogql')
    assert.deepEqual(files, [
        'posthog/hogql/functions/clickhouse/arrays.py',
        'posthog/hogql/functions/clickhouse/strings.py',
    ])

    const slice = await git.readLinesAtSha(fixture.sha2, 'posthog/hogql/functions/clickhouse/arrays.py', 2, 3)
    assert.match(slice.text, /"arrayReverseSort": HogQLFunctionMeta/)

    const matches = await git.searchAtSha(fixture.sha2, 'extractUrlParameter', ['posthog/hogql'])
    assert.equal(matches.length, 1)
    assert.equal(matches[0]?.line, 2)

    const commits = await git.logRangeAtSha(fixture.sha1, fixture.sha2)
    assert.equal(commits.length, 1)
    assert.equal(commits[0]?.sha, fixture.sha2)
    assert.deepEqual(commits[0]?.files, ['posthog/hogql/functions/clickhouse/strings.py'])

    await assert.rejects(git.readLinesAtSha(fixture.sha2, '../etc/passwd', 1, 2), GitValidationError)
    await assert.rejects(git.readLinesAtSha(fixture.sha2, '-c', 1, 2), GitValidationError)
    await assert.rejects(
        git.readLinesAtSha('not-a-sha', 'posthog/hogql/functions/clickhouse/arrays.py', 1, 2),
        GitValidationError
    )
    await assert.rejects(git.resolveHeadSha('PostHog/posthog', '--exec=evil'), GitValidationError)
})

test('MCP settles a related pair with one decision and rejects conflicting rules', async (t) => {
    const { app, fixture, sql, settle } = await trackedFixture(t)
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
        'editor@example.org'
    )

    const settleRes = await app.request('/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
                name: 'settle_facts',
                arguments: { repo: 'PostHog/posthog', commit_sha: fixture.sha2, facts: [reverse, behavior] },
            },
        }),
    })
    const settleBody = (await settleRes.json()) as {
        result: {
            isError?: boolean
            structuredContent: { settled_count: number; added: number; applied_decisions: string[] }
        }
    }
    assert.equal(settleBody.result.isError, undefined)
    assert.equal(settleBody.result.structuredContent.settled_count, 2)
    assert.equal(settleBody.result.structuredContent.added, 2)
    assert.deepEqual(settleBody.result.structuredContent.applied_decisions, ['D-002'])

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
        'editor@example.org'
    )

    await assert.rejects(settle(extract), /Equal-priority decision conflict/)
})

test('invalid evidence, missing gates, path traversal and code collisions never settle', async (t) => {
    const { settle } = await trackedFixture(t)
    await assert.rejects(
        settle({ ...reverse, pins: [{ ...reverse.pins[0]!, quote: 'THIS LINE DOES NOT EXIST' }] }),
        /Verbatim quote mismatch/
    )
    await assert.rejects(
        settle({ ...reverse, exposure: 'public', feature_flags: ['requires-access'] }),
        /cannot require feature flags/
    )
    await assert.rejects(
        settle({ ...reverse, exposure: 'flag_gated', feature_flags: [] }),
        /flag_gated without non-empty feature_flags/
    )
    await assert.rejects(
        settle({ ...reverse, pins: [{ ...reverse.pins[0]!, path: '../secret.txt' }] }),
        GitValidationError
    )
    await settle(reverse, behavior)
    await assert.rejects(
        settle({ ...behavior, canonical_key: 'hogql:behavior:other' }),
        /Code collision: FCT-HQL-0151 already belongs to canonical_key.*Use FCT-HQL-0152/
    )
})
