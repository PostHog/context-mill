import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getProposalsPageData } from './catalog-pages.js'
import {
    evaluateDecisions,
    listDecisions,
    setDecisionStatus,
    upsertDecision,
    type UpsertDecisionInput,
} from './decisions.js'
import {
    actor,
    behavior,
    extract,
    reverse,
    trackedFixture,
    stringsPath,
    type Fixture,
} from './test/catalog-fixture.test.js'

function rule(f: Fixture, id: string, fields: Partial<UpsertDecisionInput>) {
    return upsertDecision(
        f.sql,
        {
            id,
            kind: 'rule',
            title: 'Access rule ' + id,
            scope_summary: 'Check function exposure',
            triggers: { kinds: ['hogql'] },
            ...fields,
        },
        actor
    )
}

async function preview(f: Fixture, filter = 'proposed') {
    const { decisions } = await getProposalsPageData(f.sql, filter)
    return Object.fromEntries(decisions.map((d) => [d.decision.id, [d.matchingFactCount, d.conflictCount]]))
}

test('all trigger types use the fact itself, including secondary pins, and never count proposed output labels', async (t) => {
    const f = await trackedFixture(t, ['hogql', 'alt', 'source', 'destination', 'past', 'specific'])
    await f.settle(
        { ...reverse, labels: ['source', 'alt'], pins: [...reverse.pins, ...extract.pins] },
        { ...extract, labels: ['destination'] },
        { ...behavior, labels: ['destination'] }
    )
    await rule(f, 'D-001', {
        triggers: {
            match: 'all',
            paths: ['posthog/**/strings.py'],
            id_patterns: ['SRF-HQL-*'],
            kinds: ['hogql'],
            key_patterns: ['hogql:fn:array*'],
            labels: ['source'],
        },
        apply: { add_labels: ['destination'] },
    })
    await rule(f, 'D-002', { triggers: { match: 'any', paths: ['nowhere/**'], labels: ['source', 'alt'] } })
    await rule(f, 'D-003', { triggers: { match: 'all', kinds: ['api'], paths: [stringsPath] } })
    await rule(f, 'D-004', { triggers: { paths: ['posthog/**'] } })
    await rule(f, 'D-005', { triggers: { labels: ['destination'] } })
    const result = await preview(f)
    assert.deepEqual(result, { 'D-001': [1, 0], 'D-002': [1, 0], 'D-003': [0, 0], 'D-004': [3, 0], 'D-005': [2, 0] })
    assert.deepEqual(await preview(f), result)
    assert.equal((await listDecisions(f.sql, { status: 'active' })).length, 0)
    await f.sql.query('update facts set last_seen_sha=$1 where code=$2', [f.fixture.sha1, reverse.code])
    assert.deepEqual((await preview(f))['D-004'], [1, 0], 'Stale surfaces and their children are outside the preview')
    assert.equal((await f.sql.query('select id from decision_revisions')).rows.length, 5)
})

test('only competing winners on the same fact count, once per active rule across fields and facts', async (t) => {
    const f = await trackedFixture(t, ['hogql', 'alt', 'source', 'destination', 'past', 'specific'])
    await f.settle(reverse, extract)
    await rule(f, 'D-010', { status: 'active', apply: { set_exposure: 'public', set_release_stage: 'ga' } })
    await rule(f, 'D-011', { status: 'active', triggers: { kinds: ['mcp'] }, apply: { set_exposure: 'public' } })
    await rule(f, 'D-012', { status: 'active', priority: 100, apply: { add_labels: ['specific'] } })
    await rule(f, 'D-013', { apply: { set_exposure: 'internal', set_release_stage: 'beta' } })
    await rule(f, 'D-014', { apply: { set_exposure: 'public', set_release_stage: 'ga' } })
    await rule(f, 'D-015', { priority: 40, apply: { set_exposure: 'internal' } })
    await rule(f, 'D-016', { priority: 90, apply: { set_exposure: 'internal' } })
    assert.deepEqual(await preview(f), { 'D-013': [2, 1], 'D-014': [2, 0], 'D-015': [2, 0], 'D-016': [2, 0] })
    assert.deepEqual((await preview(f, 'active'))['D-010'], [2, 0])
    await rule(f, 'D-017', { status: 'active', priority: 70, apply: { set_exposure: 'public' } })
    assert.deepEqual((await preview(f))['D-013'], [2, 1], 'Release stage still conflicts')
    await rule(f, 'D-018', { status: 'active', priority: 70, apply: { set_release_stage: 'ga' } })
    assert.deepEqual((await preview(f))['D-013'], [2, 0])
    const rules = await listDecisions(f.sql)
    const applied = evaluateDecisions(
        { kind: 'hogql', labels: [], paths: [] },
        rules.map((d) => (d.id === 'D-013' ? { ...d, status: 'active' } : d))
    )
    assert.deepEqual(applied.conflicts, [])
})

test('a pending decision cannot inherit a stale label or conflict with an unrelated active dispute', async (t) => {
    const f = await trackedFixture(t, ['hogql', 'alt', 'source', 'destination', 'past', 'specific'])
    await rule(f, 'D-020', { status: 'active', apply: { add_labels: ['past'] } })
    await f.settle(reverse, extract)
    await rule(f, 'D-021', { triggers: { labels: ['past'] }, apply: { set_exposure: 'public' } })
    assert.deepEqual((await preview(f))['D-021'], [2, 0])
    await setDecisionStatus(f.sql, 'D-020', 'superseded', actor)
    await rule(f, 'D-022', { status: 'active', apply: { set_exposure: 'public' } })
    await rule(f, 'D-023', { status: 'active', apply: { set_exposure: 'internal' } })
    await rule(f, 'D-024', { apply: { set_release_stage: 'beta' } })
    await rule(f, 'D-025', { apply: { set_exposure: 'public' } })
    assert.deepEqual(await preview(f), { 'D-021': [0, 0], 'D-024': [2, 0], 'D-025': [2, 1] })
    await setDecisionStatus(f.sql, 'D-023', 'superseded', actor)
    assert.deepEqual((await preview(f))['D-025'], [2, 0])
})

test('an uncapped preview excludes pending, stale, removed and contested source facts', async (t) => {
    const f = await trackedFixture(t, ['hogql', 'alt', 'source', 'destination', 'past', 'specific'])
    await rule(f, 'D-030', { triggers: { always: true } })
    await f.sql.withTransaction(async (tx) => {
        const tracked = await startTracking(tx, 'hogql', 'test')
        await tx.query(
            `insert into facts(code,canonical_key,fact_type,kind,internal_name,public_name,exposure,
                            first_seen_sha,last_seen_sha,status,needs_recheck,removed_at)
         select 'SRF-HQL-'||n::text,'key'||n,'surface','hogql','item','name','public',
                $1,case when n=1000 then $2 else $1 end,
                case n when 1001 then 'proposed' when 1002 then 'removed' when 1003 then 'contested' else 'active' end,
                n=1004, case when n=1002 then now() end from generate_series(1000,2005) n`,
            [f.fixture.sha2, f.fixture.sha1]
        )
        await tx.query("insert into fact_labels(fact_id,label_id,assigned_by) select id,$1,'human' from facts", [
            tracked.id,
        ])
    })
    assert.deepEqual((await preview(f))['D-030'], [1001, 0])
    await f.sql.query("update facts set status='contested' where status='active' and code>='SRF-HQL-1975'")
    assert.equal((await getProposalsPageData(f.sql)).contestedFacts.length, 32)
})

test('a lower-priority rule cannot hide a public family, but removing the winner applies the remaining restriction', async (t) => {
    const f = await trackedFixture(t, ['hogql', 'alt', 'source', 'destination', 'past', 'specific'])
    await f.settle(reverse, behavior)
    await rule(f, 'D-080', { status: 'active', priority: 90, apply: { set_exposure: 'public' } })
    await rule(f, 'D-081', { status: 'active', priority: 10, apply: { set_exposure: 'internal' } })
    const exposure = async () =>
        (await f.sql.query<{ exposure: string }>('select exposure from facts')).rows.map((row) => row.exposure)
    assert.deepEqual(await exposure(), ['public', 'public'])
    await setDecisionStatus(f.sql, 'D-080', 'superseded', actor)
    assert.deepEqual(await exposure(), ['internal', 'internal'])
})
