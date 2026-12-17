import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replay } from './replay.js'
import { claimVerification, getEvidence, requestVerification, submitVerification } from './evidence.js'
import { verifiedLevels } from './evidence-store.js'
import { contestFact } from './fact-tools.js'
import { renderProof, renderReviews } from './proof-view.js'
import {
    actor,
    arraysPath,
    behavior,
    bindFixture,
    extract,
    recordGap,
    reverse,
    run,
    trackedFixture,
} from './test/catalog-fixture.test.js'
import { verifyAndSettleFacts } from './verify.js'

const editor = 'correction@example.org'
const challenger = 'question@example.org'
const reviewer = 'independent@example.org'
const report = {
    verifier: 'human',
    verdict: 'confirmed',
    method: 'Compared the declared arguments with the source.',
    evidence: 'The registration accepts one to two inputs.',
} as const
const code = behavior.code

test('an unchanged save cannot turn a source author or a challenger into an independent reviewer', async (t) => {
    const { sql, git, fixture, settle } = await trackedFixture(t)
    await settle(reverse, behavior)
    const reason = 'Please check the second argument.'
    await contestFact(sql, { code, reason }, challenger)
    await verifyAndSettleFacts(
        sql,
        git,
        { commit_sha: fixture.sha2, facts: [{ ...behavior, status: 'contested' }] },
        editor
    )
    const state = await getEvidence(sql, code)
    assert.equal(state.dispute?.actor, challenger)
    assert.equal(state.dispute?.reason, reason)
    const { id } = await requestVerification(sql, { code }, editor)
    for (const writer of [actor.toUpperCase(), editor, challenger]) {
        await assert.rejects(claimVerification(sql, { id }, writer), /different reviewer/)
    }
    const { lease } = await claimVerification(sql, { id }, reviewer)
    await assert.rejects(submitVerification(sql, { ...report, id, lease }, reviewer), /resolution_note/)
    await submitVerification(
        sql,
        { ...report, id, lease, resolution_note: 'Both limits are in the same registration.' },
        reviewer
    )
    assert.equal((await getEvidence(sql, code)).level, 'independently_reviewed')
    for (const html of [await renderProof(sql, code), await renderReviews(sql)]) {
        assert.ok(html.includes('Requested by ' + editor))
        assert.ok(html.includes('Submitted by ' + reviewer))
    }
})

test('a pending reviewer who re-saves the same claim cannot submit a review under the old lease', async (t) => {
    const { sql, git, fixture, settle } = await trackedFixture(t)
    await settle(reverse, behavior)
    const { id } = await requestVerification(sql, { code }, actor)
    const { lease } = await claimVerification(sql, { id }, reviewer)
    for (const writer of [reviewer, editor]) {
        await verifyAndSettleFacts(sql, git, { commit_sha: fixture.sha2, facts: [behavior] }, writer)
    }
    await assert.rejects(submitVerification(sql, { ...report, id, lease }, reviewer), /different reviewer/)
    assert.equal((await getEvidence(sql, code)).current, null)
})

test('correcting a disputed claim permits fresh independent review without restoring obsolete docs judgments', async (t) => {
    const f = await trackedFixture(t)
    const { sql, git, fixture } = f
    await f.settle(reverse, behavior)
    await recordGap(f, code)
    await contestFact(sql, { code, reason: 'Clarify the argument range.' }, challenger)
    const previous = await requestVerification(sql, { code }, actor)
    const prior = await claimVerification(sql, { id: previous.id }, reviewer)
    const correction = { ...behavior, status: 'contested' as const, summary: 'Accepts either one or two arguments.' }
    await verifyAndSettleFacts(sql, git, { commit_sha: fixture.sha2, facts: [correction] }, editor)
    const state = await getEvidence(sql, code)
    assert.equal(state.dispute?.actor, challenger)
    assert.equal(state.needs_recheck, false)
    assert.equal(state.search, null)
    assert.equal(state.status, 'contested')
    const resolution_note = 'The new wording matches the one-to-two range.'
    await assert.rejects(
        submitVerification(sql, { ...report, id: prior.id, lease: prior.lease, resolution_note }, reviewer),
        /Evidence changed/
    )
    const { id } = await requestVerification(sql, { code }, actor)
    assert.notEqual(id, previous.id)
    await assert.rejects(claimVerification(sql, { id }, actor), /different reviewer/)
    const { lease } = await claimVerification(sql, { id }, reviewer)
    await assert.rejects(
        submitVerification(sql, { ...report, id, lease, resolution_note }, reviewer),
        /reproduction requires/
    )
    await submitVerification(
        sql,
        {
            ...report,
            id,
            lease,
            resolution_note,
            setup: 'Synthetic test client',
            steps: ['Provide one argument', 'Provide two arguments'],
            expected: 'Both forms parse',
            observed: 'Both forms parse',
        },
        reviewer
    )
    const resolved = await getEvidence(sql, code)
    assert.equal(resolved.status, 'active')
    assert.equal(resolved.claim.docs_status, 'unknown')
    assert.equal(resolved.level, 'reproduced')
})

test('parent source freshness gates both detailed and bulk reads, claims, and submissions', async (t) => {
    const { sql, fixture, settle } = await trackedFixture(t)
    await settle(reverse, behavior)
    const { id } = await requestVerification(sql, { code }, actor)
    const { lease } = await claimVerification(sql, { id }, reviewer)
    const { id: more } = await requestVerification(sql, { code, target: 'reproduced' }, actor)
    const gate = async () => {
        assert.equal((await getEvidence(sql, code)).level, 'unproven')
        assert.equal((await verifiedLevels(sql, [code])).size, 0)
        await assert.rejects(claimVerification(sql, { id: more }, editor), /current source|Evidence changed/)
        await assert.rejects(requestVerification(sql, { code }, actor), /current source/)
    }
    await sql.query('update facts set needs_recheck=true where code=$1', [reverse.code])
    await gate()
    await assert.rejects(submitVerification(sql, { ...report, id, lease }, reviewer), /Evidence changed/)
    await sql.query('update facts set needs_recheck=false where code=$1', [reverse.code])
    await submitVerification(sql, { ...report, id, lease }, reviewer)
    assert.equal((await verifiedLevels(sql, [code])).get(code), 'independently_reviewed')
    const pins = 'fact_id=(select id from facts where code=$1)'
    await sql.query(`update fact_pins set commit_sha=$2 where ${pins}`, [reverse.code, fixture.sha1])
    await gate()
    await sql.query(`update fact_pins set commit_sha=$2,start_line=start_line+1,end_line=end_line+1 where ${pins}`, [
        reverse.code,
        fixture.sha2,
    ])
    assert.equal((await getEvidence(sql, code)).level, 'independently_reviewed')
    await sql.query("update facts set status='contested' where code=$1", [reverse.code])
    await gate()
    await sql.query("update facts set status='active' where code=$1", [reverse.code])
    await sql.query(`delete from fact_pins where ${pins}`, [reverse.code])
    await gate()
})

test('a deferred dispute cannot reinstate removed source after replay advances a sibling', async (t) => {
    const { sql, git, fixture, settle } = await trackedFixture(t)
    await settle(reverse, extract)
    const code = reverse.code
    await contestFact(sql, { code, reason: 'Recheck the registered function.' }, challenger)
    const { id } = await requestVerification(sql, { code }, actor)
    const { lease } = await claimVerification(sql, { id }, reviewer)
    writeFileSync(join(fixture.dir, arraysPath), 'HOGQL_ARRAY_FUNCTIONS = {}\n')
    run(fixture.dir, 'add', arraysPath)
    run(fixture.dir, 'commit', '-qm', 'remove the disputed registration')
    const next = run(fixture.dir, 'rev-parse', 'HEAD')
    await bindFixture(sql, next, fixture.sha2)
    await replay(sql, git, next, fixture.sha2, {
        runId: 1,
        signal: new AbortController().signal,
        setStep: async () => {},
    })
    assert.equal((await getEvidence(sql, extract.code)).source_sha, next)
    await assert.rejects(
        submitVerification(
            sql,
            { ...report, id, lease, resolution_note: 'The earlier version looked correct.' },
            reviewer
        ),
        /Evidence changed/
    )
    const unresolved = await getEvidence(sql, code)
    assert.equal(unresolved.status, 'contested')
    assert.equal(unresolved.needs_recheck, true)
    assert.equal(unresolved.level, 'unproven')
})
