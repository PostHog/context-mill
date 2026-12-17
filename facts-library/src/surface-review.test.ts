import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup, headers, arraysPath } from './test/catalog-fixture.test.js'
import { DEFAULT_MAIN_REPO } from './git.js'

test('Proposals owns pending decisions, and Catalog groups confirmed facts before tracking', async (t) => {
    const { sql, git, app, post } = await setup(t, undefined, false)
    const sha = await git.resolveHeadSha()
    await sql.query('insert into repositories(slug,bound_sha) values($1,$2) on conflict do nothing', [
        DEFAULT_MAIN_REPO,
        sha,
    ])
    const form = { 'content-type': 'application/x-www-form-urlencoded' }
    const scope = { roots: [{ path: arraysPath, kind: 'hogql', namespace: 'fn', symbols: ['HOGQL_ARRAY_FUNCTIONS'] }] }
    const scan = await post(
        '/api/inventory',
        new URLSearchParams({ domain: 'SQL', scope: JSON.stringify(scope) }).toString(),
        form
    )
    assert.equal(scan.status, 303)
    assert.equal(scan.headers.get('location'), '/proposals/surfaces/sql')
    const html = async (path: string) => (await app.request(path, { headers })).text()
    const preview = await html('/proposals/surfaces/sql')
    assert.match(preview, /Track Sql/)
    assert.doesNotMatch(preview, /Save decision/)
    assert.equal((await post('/api/domains/sql/track')).status, 200)
    const detail = await html('/proposals/surfaces/sql')
    assert.match(detail, /Copy discovery prompt/)
    assert.match(detail, /action="\/api\/inventory\/sql\/decision"/)
    assert.ok(detail.includes('name="sha" value="' + sha + '"'))
    const proposed = await html('/proposals')
    assert.match(proposed, /2 to review/)
    assert.match(proposed, /\/proposals\/surfaces\/sql/)
    assert.doesNotMatch(await html('/catalog'), /arrayReverseSort/)
    const hold = new URLSearchParams({
        sha,
        key: 'hogql:fn:arrayReverseSort',
        disposition: 'pending',
        rationale: 'An allowlist needs confirmation <before> release.',
    })
    assert.equal((await post('/api/inventory/sql/decision', hold.toString(), form)).status, 303)
    assert.match(
        await html('/proposals/surfaces/sql?filter=pending'),
        /An allowlist needs confirmation &lt;before&gt; release/
    )
    assert.match(await html('/proposals'), /2 to review/)
    assert.doesNotMatch(await html('/catalog'), /arrayReverseSort|allowlist/)
    hold.set('disposition', 'public')
    hold.set('flags', 'needs-review')
    assert.equal((await post('/api/inventory/sql/decision', hold.toString(), form)).status, 400)
    for (const [key, access] of [
        ['arraySort', 'public'],
        ['arrayReverseSort', 'staff_only'],
    ] as const) {
        const formBody = new URLSearchParams({
            sha,
            key: 'hogql:fn:' + key,
            public_name: key,
            disposition: access,
            rationale: 'Tested the caller and its guard.',
        })
        const res = await post('/api/inventory/sql/decision', formBody.toString(), form)
        assert.equal(res.status, 303, await res.text())
    }
    assert.doesNotMatch(await html('/proposals/surfaces/sql'), /An allowlist needs confirmation/)
    const catalog = await html('/catalog/sql')
    assert.match(catalog, /Surfaces &amp; Facts/)
    assert.match(catalog, /class="surf-card/)
    assert.match(catalog, /arraySort/)
    assert.doesNotMatch(
        catalog,
        /arrayReverseSort|Review each registration|\/inventory|tab=proposals|Scan registrations|Copy discovery prompt/
    )
    const review = await html('/proposals/surfaces/sql?filter=hidden')
    assert.match(review, /filter=internal&amp;fact=SRF-REG-/)
    assert.match(await html('/catalog/sql?filter=internal'), /arrayReverseSort/)
})
