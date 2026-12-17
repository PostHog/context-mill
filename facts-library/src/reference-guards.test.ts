import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { settleBindings } from './bindings.js'
import { getDomainCatalogData } from './catalog-domain.js'
import { draftTarget } from './publication.js'
import {
    behavior,
    docsLine,
    docsPath,
    extract,
    headers,
    recordGap,
    reverse,
    setup,
} from './test/catalog-fixture.test.js'
import { verifyAndSettleDocSection } from './verify.js'

async function reference(t: TestContext) {
    const f = await setup(t)
    const { sql, app, page, fixture } = f
    await f.settle({ ...reverse, labels: ['hogql'] }, { ...behavior, labels: ['hogql'] })
    await recordGap(f, behavior.code)
    await sql.query("update labels set tracked=true where slug='hogql'")
    const section = {
        domain_slug: 'hogql',
        section_key: 'arity',
        section_kind: 'facts' as const,
        position: 1,
        source_sha: fixture.sha2,
        heading: 'Accepted arguments',
        body_md: 'You can pass one or two arguments.\n<!-- facts: ' + behavior.code + ' -->',
    }
    await verifyAndSettleDocSection(sql, section)
    const visible = async (expected: boolean) => {
        const url = '/api/domains/hogql/reference.md'
        const download = await app.request(url, { headers })
        assert.equal(download.status, expected ? 200 : 422)
        assert.equal((await download.text()).includes(section.heading), expected)
        const html = await page('/catalog/hogql?tab=reference')
        assert.equal(html.includes(section.heading), expected)
        assert.equal(html.includes('Download .md'), expected)
        assert.equal(html.includes('Export .md'), expected)
        assert.equal(html.includes('Reference paused.'), !expected)
        const data = await getDomainCatalogData(sql, { domainSlug: 'hogql', tab: 'reference' })
        assert.equal(data.sections.length, expected ? 1 : 0)
        assert.equal(data.selectedSection?.heading, expected ? section.heading : undefined)
        assert.equal(data.sectionBackingFacts.length, expected ? 1 : 0)
    }
    const draft = () => draftTarget(sql, 'hogql', [behavior.code], docsPath)
    return { ...f, visible, draft, section }
}

test('one stale or missing pin on a parent blocks the child in references and drafts until repaired', async (t) => {
    const { sql, git, fixture, settle, visible, draft, section } = await reference(t)
    await visible(true)
    const stale = async () => {
        await visible(false)
        await assert.rejects(draft(), /current/)
        await assert.rejects(verifyAndSettleDocSection(sql, section), /current/)
    }
    const pins = 'fact_id=(select id from facts where code=$1)'
    await sql.query(`update fact_pins set commit_sha=$2 where ${pins}`, [reverse.code, fixture.sha1])
    await stale()
    await sql.query(`update fact_pins set commit_sha=$2 where ${pins}`, [reverse.code, fixture.sha2])
    await visible(true)
    await sql.query(`update fact_pins set commit_sha=$2 where ${pins}`, [behavior.code, fixture.sha1])
    await stale()
    await sql.query(`update fact_pins set commit_sha=$2 where ${pins}`, [behavior.code, fixture.sha2])
    await sql.query(
        `insert into fact_pins(fact_id, repo, path, quote, start_line, end_line, commit_sha)
         select fact_id, repo, path, quote, 2, 2, $2 from fact_pins where ${pins}`,
        [reverse.code, fixture.sha1]
    )
    await stale()
    await sql.query(`delete from fact_pins where ${pins}`, [reverse.code])
    await stale()
    await settle({ ...reverse, labels: ['hogql'] })
    await visible(false)
    await settleBindings(
        sql,
        git,
        {
            code: reverse.code,
            source_sha: fixture.sha2,
            docs_sha: fixture.sha2,
            query: 'arrayReverseSort',
            bindings: [
                {
                    path: docsPath,
                    line: 1,
                    excerpt: docsLine,
                    verdict: 'supports',
                    rationale: 'The page names the function and confirms its availability.',
                },
            ],
        },
        'reviewer@example.org'
    )
    await visible(true)
    assert.equal((await draft()).target_path, docsPath)
})

test('parent review, version, and access changes cannot be bypassed by a child with a code note', async (t) => {
    const { sql, fixture, visible, draft } = await reference(t)
    for (const change of [
        'docs_stale=true',
        'needs_recheck=true',
        "exposure='internal'",
        'requires_reproduction=true',
        "evidence_note=''",
        "last_seen_sha=repeat('a',40)",
        "docs_checked_sha=repeat('a',40)",
    ]) {
        await sql.query(`update facts set ${change} where code=$1`, [reverse.code])
        await visible(false)
        await assert.rejects(draft(), /current|evidence/)
        await sql.query(
            `update facts set docs_stale=false, needs_recheck=false, exposure='public',
             requires_reproduction=false, evidence_note=$2, last_seen_sha=$3, docs_checked_sha=null where code=$1`,
            [reverse.code, reverse.evidence_note, fixture.sha2]
        )
    }
    await visible(true)
})

test('a name newly classified as restricted cannot leak from cached reference text', async (t) => {
    const { sql, settle, visible } = await reference(t)
    await sql.query("update doc_sections set body_md='Try _HiddenCanaryTag_.' || body_md")
    await visible(true)
    await settle({ ...extract, labels: ['hogql'], exposure: 'staff_only', internal_name: 'HiddenCanaryTag' })
    await visible(false)
})

test('a cached citation cannot silently be reassigned to another public fact', async (t) => {
    const { sql, visible } = await reference(t)
    await sql.query('update doc_sections set fact_codes=array[$1]::text[]', [reverse.code])
    await visible(false)
})
