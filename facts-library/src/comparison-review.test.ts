import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { registerJobHandlers, type LlmClient } from './agent.js'
import { bindFixture, docsPath, run, trackedFixture } from './test/catalog-fixture.test.js'
import { draftTarget, publicFacts } from './publication.js'
import { getBindings } from './bindings.js'
import { decisionDigest, listCandidates } from './discovery.js'
import { relatedCandidates } from './peer-approval.js'

const sentence = 'Use `sizeSmall`, `sizeLarge` for small, medium or large respectively.'
const form = { 'content-type': 'application/x-www-form-urlencoded' }

function simulation(): LlmClient {
    return {
        provider: 'fixture',
        async complete(request) {
            assert.equal('tools' in request, false)
            const input = JSON.parse(request.input)
            if (input.candidates)
                return {
                    decisions: input.candidates.map((c: { index: number; name: string }) => ({
                        index: c.index,
                        disposition: 'public',
                        public_name: c.name,
                        feature_flags: [],
                        is_plan_gated: false,
                        is_cloud_only: false,
                        rationale: 'The size control exposes this option.',
                    })),
                }
            if (input.choices) {
                assert.deepEqual(input.choices, ['sizeMedium'])
                return { index: 0, reason: 'The middle value is missing its own named operation.' }
            }
            if (input.spans) {
                assert.equal(input.spans.length, 3)
                return {
                    facts: [
                        {
                            attribute: 'declaration_set',
                            basis: 'declaration_set',
                            summary: 'The controls have distinct names.',
                            rationale: 'All names occur in the same menu.',
                            evidence: [0, 1, 2],
                            requires_reproduction: false,
                        },
                    ],
                }
            }
            if (input.hits) {
                assert.equal(input.hits.length, 1)
                assert.equal(input.hits[0].text, sentence)
                assert.ok(!input.hits[0].text.includes('sizeMedium'))
                return {
                    judgments: [
                        {
                            index: 0,
                            verdict: 'contradicts',
                            start_line: 1,
                            end_line: 2,
                            rationale: 'Only two names appear for three sizes.',
                        },
                    ],
                }
            }
            if (input.file)
                return {
                    before: sentence,
                    after: 'Select `sizeMedium` for the medium size.',
                    brief: 'Correct the sizes.',
                }
            throw new Error('Unexpected task')
        },
    }
}

async function setupComparison(t: TestContext) {
    const f = await trackedFixture(t, ['sizes'])
    const { sql, git, jobs, tools, fixture } = f
    writeFileSync(
        join(fixture.dir, 'sizes.py'),
        'ITEMS = {\n "sizeSmall": Item(),\n "sizeMedium": Item(),\n "sizeLarge": Item(),\n}\n'
    )
    writeFileSync(join(fixture.dir, docsPath), '## Size controls\n' + sentence + '\n')
    run(fixture.dir, 'add', '.')
    run(fixture.dir, 'commit', '-qm', 'Add choices')
    const sha = run(fixture.dir, 'rev-parse', 'HEAD')
    await bindFixture(sql, sha, sha)
    registerJobHandlers(jobs, { sql, git, tools, llmClient: simulation() })
    const resume = async () => {
        await jobs.start()
        await jobs.stop()
        return (await jobs.listRecent())[0]!
    }
    const scope = { roots: [{ path: 'sizes.py', symbols: ['ITEMS'] }] }
    await jobs.enqueue('discover_surfaces', { domain_slug: 'sizes', scope, classify: true }, 'operator')
    await jobs.stop()
    const [job] = await jobs.listRecent()
    assert.equal(job?.status, 'incomplete', job?.error ?? 'Missing job')
    const list = await listCandidates(sql, 'sizes', '', 50, false, '', 'comparisons')
    assert.equal(list.items.length, 1, job?.error ?? 'Missing comparison')
    const main = list.items[0]!
    assert.equal(main.details.name, 'sizeMedium')
    const simple = { key: main.identity, sha, review: decisionDigest(main) }
    const accept = async (fields: Record<string, string>) =>
        f.post('/api/inventory/sizes/accept', new URLSearchParams(fields).toString(), form)
    return { ...f, resume, main, sha, accept, simple }
}

test('a pending neighbor stays private, even with a public suggestion', async (t) => {
    const f = await setupComparison(t)
    const response = await f.accept(f.simple)
    assert.equal(response.status, 303, await response.text())
    const job = await f.resume()
    assert.equal(job.status, 'incomplete', job.error ?? 'Worker should block')
    const surface = (await f.sql.query<{ code: string }>('select code from facts')).rows
    assert.equal(surface.length, 1)
    await assert.rejects(relatedCandidates(f.sql, 'sizes', surface[0]!.code), /Review all related/)
    assert.equal((await f.sql.query('select id from doc_changes')).rows.length, 0)
})

test('a comparison checks every approval and withdraws the claim and draft if any peer loses access', async (t) => {
    const f = await setupComparison(t)
    const html = await f.page('/proposals/surfaces/sizes/comparison?key=' + encodeURIComponent(f.main.identity))
    const names = Array.from(html.matchAll(/name="(approve-[a-f0-9]{64})"/g), (m) => m[1]!)
    assert.equal(names.length, 3)
    const initial = { group: 'yes', key: f.main.identity, sha: f.sha }
    assert.equal((await f.accept({ ...initial, [names[0]!]: 'yes' })).status, 409)
    assert.equal((await f.sql.query('select id from facts')).rows.length, 0)
    const response = await f.accept({ ...initial, ...Object.fromEntries(names.map((key) => [key, 'yes'])) })
    assert.equal(response.status, 303, await response.text())
    const job = await f.resume()
    assert.equal(job.status, 'incomplete', job.error ?? 'Contradictions require review')
    const {
        rows: [row],
    } = await f.sql.query<{ code: string }>("select code from facts where fact_type='behavior'")
    assert.ok(row, job.error ?? 'No worker claim')
    const claim = await f.sql.query('select internal_name from facts where code=$1', [row.code])
    assert.equal(claim.rows[0]?.internal_name, 'declaration-set')
    const bindings = await getBindings(f.sql, row.code)
    assert.equal(bindings.bindings.length, 1)
    assert.equal(bindings.bindings[0]!.excerpt, '## Size controls\n' + sentence)
    assert.equal(bindings.bindings[0]!.verdict, 'contradicts')
    const payload = { domain_slug: 'sizes', target_path: docsPath, fact_codes: [row.code] }
    const queued = await f.post('/api/doc-fixes', JSON.stringify(payload))
    assert.equal(queued.status, 201, await queued.text())
    const draft = await f.resume()
    assert.equal(draft.status, 'completed', draft.error ?? 'No patch')
    const inspect = async () => JSON.parse(await f.page('/api/domains/sizes/lineage'))
    const ledger = await inspect()
    const fact = ledger.facts.find((x: { code: string }) => x.code === row.code)
    assert.equal(String(fact.job_run_id), String(job.id))
    assert.equal(String(fact.docs_job_id), String(job.id))
    assert.equal(String(ledger.drafts[0].job_run_id), String(draft.id))
    assert.equal(ledger.drafts[0].status, 'ready')
    await f.sql.query("update facts set exposure='internal' where public_name='sizeLarge' and fact_type='surface'")
    await assert.rejects(publicFacts(f.sql, 'sizes', [row.code]), /related surface|current/)
    await assert.rejects(draftTarget(f.sql, 'sizes', [row.code], docsPath))
    assert.equal((await inspect()).drafts[0].status, 'archived')
    assert.equal(
        (await f.sql.query('select needs_recheck from facts where code=$1', [row.code])).rows[0]?.needs_recheck,
        true
    )
})
