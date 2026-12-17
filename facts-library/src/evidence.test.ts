import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from './app.js'
import { createInProcessScheduler } from './jobs.js'
import { createGitReader } from './git.js'
import { type Sql, migrate, wrapPglite } from './db.js'
import {
    evidenceTools,
    getEvidence,
    requestVerification,
    listVerifications,
    claimVerification,
    submitVerification,
} from './evidence.js'
import { handleMcpJsonRpc } from './mcp.js'

const code = 'SRF-UI-0001'
const author = 'writer@example.com'
const reviewer = 'reviewer@example.com'
const other = 'other@example.com'
const source = 'a'.repeat(40)
const docs = 'b'.repeat(40)
const review = {
    verdict: 'confirmed',
    verifier: 'agent',
    model: 'test-model',
    method: 'Read both source paths.',
    evidence: 'A click opens a panel and the keyboard handler dispatches the same action.',
} as const
const reproduction = {
    ...review,
    setup: 'New project on a local test instance.',
    steps: ['Press Command K', 'Check the focused dialog'],
    expected: 'One dialog opens',
    observed: 'One dialog opened',
    constraints: 'macOS',
}

describe('Evidence and independent verification', () => {
    let sql: Sql
    before(async () => {
        sql = wrapPglite(new PGlite())
        await migrate(sql)
        await sql.query("insert into repositories (slug) values ('PostHog/posthog')")
    })
    after(async () => sql.close())
    beforeEach(async () => {
        await sql.exec('truncate facts restart identity cascade')
        await sql.query('update repositories set bound_sha=$1', [source])
        await sql.query(
            `insert into facts (code,canonical_key,fact_type,kind,internal_name,public_name,summary,exposure,
                               first_seen_sha,last_seen_sha,updated_by,evidence_note)
             values ($1, 'ui:search', 'surface', 'ui', 'search', 'Search', 'Open search', 'public',
                     $2, $2, $3, 'Both handlers dispatch openSearch.')`,
            [code, source, author]
        )
        await sql.query(
            `insert into fact_pins (fact_id,repo,path,start_line,end_line,quote,commit_sha)
             values (1,'PostHog/posthog','panel.ts',1,1,'openSearch()', $1),
                    (1,'PostHog/posthog','shortcut.ts',2,2,'onKey(openSearch)', $1)`,
            [source]
        )
    })

    it('records only code support for reasoned facts with pins and exposes full tool schemas', async () => {
        const tools = evidenceTools(sql)
        const response = await handleMcpJsonRpc(tools, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, reviewer)
        assert.equal((response.body?.result as { tools: unknown[] }).tools.length, 5)
        assert.equal((await getEvidence(sql, code)).level, 'code_supported')
        await sql.query("update facts set evidence_note=''")
        assert.equal((await getEvidence(sql, code)).level, 'unproven')
        await sql.query("update facts set evidence_note='Needs a source'")
        await sql.query('delete from fact_pins')
        assert.equal((await getEvidence(sql, code)).level, 'unproven')
        const job = await requestVerification(sql, { code }, author)
        const { lease } = await claimVerification(sql, { id: job.id }, reviewer)
        await assert.rejects(submitVerification(sql, { ...review, id: job.id, lease }, reviewer), /source pins/)
    })

    it('allows one lease per job, rejects self-review, handles retries and expired claims', async () => {
        const { id } = await requestVerification(sql, { code }, author)
        assert.equal((await requestVerification(sql, { code }, author)).id, id)
        await assert.rejects(claimVerification(sql, { id }, author.toUpperCase()), /different reviewer/)
        const results = await Promise.allSettled(
            [reviewer, other].map((actor) => claimVerification(sql, { id }, actor))
        )
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
        const winner = results.find((r) => r.status === 'fulfilled')!.value
        const inspect = await getEvidence(sql, code)
        assert.equal(JSON.stringify(inspect).includes(winner.lease), false)
        const work = await listVerifications(sql, { status: 'claimed' })
        assert.equal(work.jobs.length, 1)
        assert.equal(JSON.stringify(work).includes(winner.lease), false)
        const oldPayload = { id, lease: winner.lease, ...review }
        await assert.rejects(submitVerification(sql, oldPayload, author), /lease or reviewer/)
        await sql.query("update verification_jobs set lease_until=now() - interval '2 seconds'")
        assert.equal((await listVerifications(sql, { status: 'queued' })).jobs.length, 1)
        await assert.rejects(submitVerification(sql, oldPayload, winner.claimed_by), /expired/)
        const { lease } = await claimVerification(sql, { id }, winner.claimed_by)
        assert.notEqual(lease, winner.lease)
        await assert.rejects(submitVerification(sql, oldPayload, winner.claimed_by), /lease or reviewer/)
        const result = await submitVerification(sql, { id, lease, ...review }, winner.claimed_by)
        assert.ok(result.submitted_at)
        assert.equal(result.report?.model, review.model)
        assert.deepEqual(await submitVerification(sql, { id, lease, ...review }, winner.claimed_by), result)
        await assert.rejects(
            submitVerification(sql, { id, lease, ...review, evidence: 'Changed' }, winner.claimed_by),
            /already been submitted/
        )
        assert.equal((await getEvidence(sql, code)).level, 'independently_reviewed')
        assert.equal((await requestVerification(sql, { code }, other)).id, id)
    })

    it('refuses confirmation when a repository moved before replay', async () => {
        const request = await requestVerification(sql, { code }, author)
        const claim = await claimVerification(sql, { id: request.id }, reviewer)
        await sql.query("update repositories set bound_sha=$1 where slug='PostHog/posthog'", ['c'.repeat(40)])
        try {
            await assert.rejects(
                submitVerification(sql, { ...review, id: request.id, lease: claim.lease }, reviewer),
                /changed|current|stale/i
            )
        } finally {
            await sql.query("update repositories set bound_sha=$1 where slug='PostHog/posthog'", [source])
        }
    })

    it('requires instructions and an actual outcome before granting reproduction', async () => {
        await sql.query('update facts set requires_reproduction=true')
        const { id, target } = await requestVerification(sql, { code }, author)
        assert.equal(target, 'reproduced')
        const { lease } = await claimVerification(sql, { id }, reviewer)
        await assert.rejects(submitVerification(sql, { id, lease, ...review, model: undefined }, reviewer), /model/)
        await assert.rejects(submitVerification(sql, { id, lease, ...review }, reviewer), /setup/)
        await assert.rejects(submitVerification(sql, { id, lease, ...reproduction, steps: [] }, reviewer))
        await submitVerification(sql, { id, lease, ...reproduction }, reviewer)
        const inspected = await getEvidence(sql, code)
        assert.equal(inspected.level, 'reproduced')
        assert.equal(inspected.current?.claimed_by, reviewer)
        assert.deepEqual(inspected.current?.report?.steps, reproduction.steps)
        await sql.query("update fact_pins set start_line=start_line+1, end_line=end_line+1, commit_sha=repeat('c',40)")
        assert.equal((await getEvidence(sql, code)).level, 'unproven')
        await sql.query("update repositories set bound_sha=repeat('c',40)")
        await sql.query("update facts set last_seen_sha=repeat('c',40)")
        assert.equal((await getEvidence(sql, code)).level, 'reproduced')
        await sql.query("update fact_pins set quote='onKey(closeSearch)' where path='shortcut.ts'")
        const changed = await getEvidence(sql, code)
        assert.equal(changed.level, 'code_supported')
        assert.equal(changed.current, null)
        assert.equal(changed.history.length, 1)
    })

    it('will not settle changed docs or stale facts and keeps unresolved checks retryable', async () => {
        await sql.query(
            `insert into doc_checks(fact_id,source_sha,docs_sha,query,hit_digest,hit_count,judged_count,checked_by)
                           values (1,$1,$2,'search',repeat('a',64),1,1,$3)`,
            [source, docs, author]
        )
        await sql.query(
            `insert into doc_bindings(fact_id,path,line,end_line,excerpt,verdict,rationale,source_sha,docs_sha,checked_by)
                         values (1,'contents/docs/search.mdx',1,1,'Press Command K','supports','Describes the shortcut',$1,$2,$3)`,
            [source, docs, author]
        )
        const { id } = await requestVerification(sql, { code }, author)
        const { lease, snapshot } = await claimVerification(sql, { id }, reviewer)
        assert.equal(snapshot.bindings.length, 1)
        await sql.query("update doc_bindings set verdict='contradicts'")
        await assert.rejects(submitVerification(sql, { id, lease, ...review }, reviewer), /Evidence changed/)
        assert.equal((await listVerifications(sql, { status: 'superseded' })).jobs.length, 1)
        const second = await requestVerification(sql, { code }, author)
        const secondClaim = await claimVerification(sql, { id: second.id }, reviewer)
        await submitVerification(
            sql,
            { ...review, id: second.id, lease: secondClaim.lease, verdict: 'inconclusive' },
            reviewer
        )
        assert.equal((await getEvidence(sql, code)).level, 'code_supported')
        const third = await requestVerification(sql, { code }, author)
        assert.notEqual(third.id, second.id)
        const page = await listVerifications(sql, { code, limit: 2 })
        assert.equal(page.next_after, second.id)
        assert.deepEqual(
            (await listVerifications(sql, { after: second.id })).jobs.map((j) => j.id),
            [third.id]
        )
        await sql.query('update facts set docs_stale=true')
        await assert.rejects(requestVerification(sql, { code }, reviewer), /current source/)
        assert.equal((await getEvidence(sql, code)).level, 'unproven')
        await sql.query('update facts set docs_stale=false, needs_recheck=true')
        await assert.rejects(claimVerification(sql, { id: third.id }, reviewer), /current source/)
    })

    it('requires a third reviewer to resolve counterevidence and preserves both audit events', async () => {
        const { id } = await requestVerification(sql, { code }, author)
        const { lease } = await claimVerification(sql, { id }, reviewer)
        const fail = { ...review, id, lease, verdict: 'contradicted' as const, evidence: 'The shortcut is disabled.' }
        await submitVerification(sql, fail, reviewer)
        const disputed = await getEvidence(sql, code)
        assert.equal(disputed.level, 'unproven')
        assert.equal(disputed.status, 'contested')
        assert.equal(disputed.dispute?.reason, fail.evidence)
        const resolve = await requestVerification(sql, { code }, author)
        await assert.rejects(claimVerification(sql, { id: resolve.id }, reviewer), /different reviewer/)
        await assert.rejects(claimVerification(sql, { id: resolve.id }, author), /different reviewer/)
        const next = await claimVerification(sql, { id: resolve.id }, other)
        const confirm = { ...review, id: resolve.id, lease: next.lease }
        await assert.rejects(submitVerification(sql, confirm, other), /resolution_note/)
        await submitVerification(sql, { ...confirm, resolution_note: 'Shown in the supported browser.' }, other)
        const ok = await getEvidence(sql, code)
        assert.equal(ok.status, 'active')
        assert.equal(ok.level, 'independently_reviewed')
        assert.equal(ok.history.length, 2)
        const audit = await sql.query('select changed_by from fact_changes order by id')
        assert.deepEqual(
            audit.rows.map((r) => r.changed_by),
            [reviewer, other]
        )
    })

})
