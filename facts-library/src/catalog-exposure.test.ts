import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup, headers, extract, arraysPath } from './test/catalog-fixture.test.js'

test('internal topics stay opt-in and never enter the public reference or tracked jobs', async (t) => {
    const { sql, app, jobs, settle } = await setup(t)
    await settle(
        {
            code: 'SRF-HQL-0980',
            canonical_key: 'hogql:fn:arraySort',
            fact_type: 'surface',
            kind: 'hogql',
            internal_name: 'arraySort',
            public_name: 'arraySort(arr)',
            summary: 'Sorts an array',
            labels: ['hogql'],
            evidence_note: 'The registered argument range matches the public signature.',
            pins: [
                {
                    path: arraysPath,
                    quote: '"arraySort": HogQLFunctionMeta("arraySort", 1, 2),',
                    start_line: 2,
                    end_line: 2,
                },
            ],
        },
        {
            ...extract,
            code: 'SRF-HQL-0981',
            canonical_key: 'hogql:internal:string-registry',
            public_name: 'Internal String Resolver Dict',
            summary: 'Internal resolver mapping dict',
            exposure: 'internal',
            labels: ['hogql'],
        }
    )
    // Preserve a legacy internal miss to verify it stays out of visible counts.
    await sql.query(`update facts set docs_status='miss' where code='SRF-HQL-0981'`)
    // Untracked Catalog hides internal surfaces by default and shows opt-in Internal (1).
    const untrackedHtml = await (await app.request('/catalog/hogql', { headers })).text()
    assert.ok(untrackedHtml.includes('arraySort(arr)'))
    assert.ok(!untrackedHtml.includes('Internal String Resolver Dict'))
    assert.ok(untrackedHtml.includes('Internal (1)'))
    assert.ok(untrackedHtml.includes('All 1'))
    assert.ok(untrackedHtml.includes('Unchecked (1)'))
    // Copy /mcp ref includes endpoint URL, exposure, and curl fallback.
    assert.ok(untrackedHtml.includes('http://127.0.0.1:4321/mcp'))
    assert.ok(untrackedHtml.includes('exposure: public'))
    assert.ok(untrackedHtml.includes('curl -s http://127.0.0.1:4321/mcp'))

    // Opt-in ?filter=internal displays internal rows without a Fix this miss button.
    const untrackedInternalHtml = await (await app.request('/catalog/hogql?filter=internal', { headers })).text()
    assert.ok(untrackedInternalHtml.includes('Internal String Resolver Dict'))
    assert.ok(untrackedInternalHtml.includes('internal · hidden from docs'))
    assert.ok(!untrackedInternalHtml.includes('Fix this miss (SRF-HQL-0981)'))

    // Track fan-out queues crawl_behavior only for arrays.py, skipping internal-only strings.py.
    await jobs.pausePool(true)
    const trackRes = await app.request('http://localhost/api/domains/hogql/track', {
        method: 'POST',
        headers: { ...headers, origin: 'http://localhost' },
        body: '{}',
    })
    assert.equal(trackRes.status, 200)
    const queuedCrawls = await jobs.listRecent(20, { queue: 'crawl_behavior', status: 'queued' })
    assert.equal(queuedCrawls.length, 1)
    assert.ok(queuedCrawls[0]?.scope_label.includes('arrays.py'))

    // Tracked Catalog hides internal surface and does not count it in Gaps.
    const trackedHtml = await (await app.request('/catalog/hogql', { headers })).text()
    assert.ok(trackedHtml.includes('arraySort(arr)'))
    assert.ok(!trackedHtml.includes('Internal String Resolver Dict'))
    assert.ok(trackedHtml.includes('Gaps (0)'))
    assert.ok(trackedHtml.includes('Internal (1)'))

    // Deterministic compile_reference excludes internal facts.
    await jobs.cancelJob(Number(queuedCrawls[0]!.id))
    await jobs.pausePool(false)
    await jobs.stop()
    const { rows: sections } = await sql.query<{ fact_codes: string[] }>(`select fact_codes from doc_sections`)
    assert.equal(sections.length, 1)
    assert.deepEqual(sections[0]?.fact_codes, ['SRF-HQL-0980'])
})
