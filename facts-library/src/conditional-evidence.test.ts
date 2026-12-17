import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from './app.js'
import { claimVerification, requestVerification } from './evidence.js'
import { draftTarget } from './publication.js'
import { actor, behavior, docsPath, headers, recordGap, reverse, trackedFixture } from './test/catalog-fixture.test.js'

test('a missing requirement and a permission-dependent claim both block drafts', async (t) => {
    const f = await trackedFixture(t)
    const unassessed = { ...behavior, requires_reproduction: undefined }
    await f.settle(reverse, unassessed)
    await recordGap(f, behavior.code)
    const draft = () => draftTarget(f.sql, 'hogql', [behavior.code], docsPath)
    await assert.rejects(draft, /Insufficient evidence/)
    const job = await requestVerification(f.sql, { code: behavior.code }, actor)
    assert.equal(job.target, 'reproduced')
    await assert.rejects(claimVerification(f.sql, { id: job.id }, actor), /different reviewer/)
    await assert.rejects(draft, /Insufficient evidence/)
    const second = {
        ...behavior,
        code: 'FCT-HQL-0199',
        canonical_key: 'access:notes',
        summary: 'Only workspace owners may modify this notebook.',
        requires_reproduction: false,
    }
    await f.settle(second)
    await recordGap(f, second.code)
    await assert.rejects(draftTarget(f.sql, 'hogql', [second.code], docsPath), /Insufficient evidence/)
    const req = await requestVerification(f.sql, { code: second.code }, actor)
    assert.equal(req.target, 'reproduced')
    await assert.rejects(draftTarget(f.sql, 'hogql', [second.code], docsPath), /Insufficient evidence/)
    assert.equal((await f.sql.query('select * from doc_changes')).rows.length, 0)
})
test('a header cannot give the local developer a second reviewer identity', async (t) => {
    const f = await trackedFixture(t)
    const app = createApp({ ...f, auth: { nodeEnv: 'development', devEmail: actor } })
    assert.equal((await app.request('/catalog', { headers })).status, 200)
    assert.equal(
        (await app.request('/catalog', { headers: { ...headers, 'x-auth-request-email': 'different@example.org' } }))
            .status,
        401
    )
})
