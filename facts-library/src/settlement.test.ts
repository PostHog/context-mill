import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { migrate, type Sql, wrapPglite } from './db.js'
import { createGitReader, DEFAULT_MAIN_REPO } from './git.js'
import { verifyAndSettleFacts } from './settlement.js'
import type { SettleFactsInput } from './settlement-schema.js'

const sha = 'a'.repeat(40)
const previous = 'b'.repeat(40)
type Fact = SettleFactsInput['facts'][number]
const pin = { path: 'src/commands.ts', start_line: 2, end_line: 2, quote: 'showSearch()' }
const surface: Fact = {
    code: 'SRF-UI-0001',
    canonical_key: 'ui:commands:search',
    kind: 'ui',
    fact_type: 'surface',
    public_name: 'Search',
    internal_name: 'showSearch',
    summary: 'Opens the search panel',
    evidence_note: 'The command calls showSearch.',
    labels: ['commands'],
    pins: [pin],
}
const child: Fact = {
    ...surface,
    code: 'FCT-UI-0002',
    canonical_key: 'ui:commands:search:default',
    fact_type: 'behavior',
    parent_surface_code: surface.code,
}

describe('Transactional fact settlement', () => {
    let sql: Sql
    const git = createGitReader()
    const settle = (...facts: Fact[]) => verifyAndSettleFacts(sql, git, { commit_sha: sha, facts }, 'reviewer')
    before(async () => {
        sql = wrapPglite(new PGlite())
        await migrate(sql)
        for (const domain of ['commands']) await startTracking(sql, domain, 'test')
        await sql.query('insert into repositories(slug,bound_sha,last_processed_sha) values($1,$2,$3)', [
            DEFAULT_MAIN_REPO,
            sha,
            previous,
        ])
    })
    after(async () => sql.close())
    beforeEach(async () => {
        await sql.exec('truncate facts restart identity cascade')
        await sql.query('update repositories set bound_sha=$1', [sha])
        git.readLinesAtSha = async (sha, path, startLine, endLine) => ({
            sha,
            repo: DEFAULT_MAIN_REPO,
            path,
            startLine,
            endLine,
            totalLines: 6,
            text: pin.quote,
            lines: [{ line: startLine, text: pin.quote }],
        })
    })

    it('rejects guesses about docs and duplicate evidence before writing anything', async () => {
        for (const docs_status of ['miss', 'covered'] as const) {
            await assert.rejects(
                settle({
                    ...surface,
                    docs_status,
                    docs_path: 'contents/docs/search.md',
                    docs_line: 1,
                    docs_excerpt: 'Search',
                }),
                /settle_bindings/
            )
        }
        await assert.rejects(settle({ ...surface, docs_checked_sha: sha }), /settle_bindings/)
        await assert.rejects(settle({ ...surface, pins: [pin, pin] }), /Duplicate source span/)
        await assert.rejects(settle(surface, surface), /Duplicate code/)
        await assert.rejects(settle({ ...surface, pins: [{ ...pin, commit_sha: previous }] }), /bound commit/)
        await assert.rejects(settle({ ...surface, pins: [{ ...pin, end_line: 6 }] }), /Verbatim quote/)
        await assert.rejects(settle({ ...surface, status: 'removed', pins: [] }), /inventory sync/)
        assert.equal((await sql.query('select 1 from facts')).rows.length, 0)
    })

    it('rechecks the source revision under lock and never advances the sync cursor', async () => {
        const read = git.readLinesAtSha
        git.readLinesAtSha = async (...args) => {
            const lines = await read(...args)
            await sql.query('update repositories set bound_sha=$1', [previous])
            return lines
        }
        await assert.rejects(settle(surface), /changed during settlement/)
        assert.equal((await sql.query('select 1 from facts')).rows.length, 0)
        assert.equal(
            (await sql.query('select last_processed_sha from repositories')).rows[0]?.last_processed_sha,
            previous
        )
    })

    it('rejects promotion of hidden parents and rolls back the whole batch', async () => {
        await assert.rejects(settle(child, { ...surface, exposure: 'staff_only' }), /may not promote/)
        assert.equal((await sql.query('select 1 from facts')).rows.length, 0)
        assert.equal((await settle(child, surface)).added, 2)
        await assert.rejects(settle({ ...child, code: 'FCT-UI-0003' }), /immutable/)
        await sql.query("update facts set status='contested' where code=$1", [child.code])
        await assert.rejects(settle(child), /independent resolution/)
        assert.equal(
            (await sql.query('select last_processed_sha from repositories')).rows[0]?.last_processed_sha,
            previous
        )
    })

    it('pins the first checkout before attaching a child to a surface from the same batch', async () => {
        await sql.query('update repositories set bound_sha=null where slug=$1', [DEFAULT_MAIN_REPO])
        const checkout = { ...git, resolveHeadSha: async () => sha }
        const batch = { commit_sha: sha, facts: [child, surface] }
        assert.equal((await verifyAndSettleFacts(sql, checkout, batch, 'reviewer')).added, 2)
        const { rows } = await sql.query(
            'select p.commit_sha from fact_pins p join repositories r on r.slug=p.repo and r.bound_sha=p.commit_sha'
        )
        assert.deepEqual(rows, [{ commit_sha: sha }, { commit_sha: sha }])
    })

    it('blocks a new child after a source rebind until its parent is current', async () => {
        await sql.query('update repositories set bound_sha=$1', [previous])
        await verifyAndSettleFacts(sql, git, { commit_sha: previous, facts: [surface] }, 'reviewer')
        await sql.query('update repositories set bound_sha=$1', [sha])
        await assert.rejects(settle(child), /current source/)
        await sql.query('update fact_pins set commit_sha=$1', [sha])
        await assert.rejects(settle(child), /current source/)
        assert.deepEqual((await sql.query('select code from facts')).rows, [{ code: surface.code }])
        const result = await settle(child, surface)
        assert.equal(result.added, 1)
        assert.equal(result.updated, 1)
    })

    it('requires every parent pin to match its repository before attaching a child', async () => {
        const second = { ...pin, start_line: 3, end_line: 3 }
        await settle({ ...surface, pins: [pin, second] })
        await sql.query('update fact_pins set commit_sha=$1 where start_line=3', [previous])
        await assert.rejects(settle(child), /current source/)
        await sql.query('delete from fact_pins')
        await assert.rejects(settle(child), /current source/)
        assert.equal((await sql.query('select 1 from fact_changes')).rows.length, 1)
    })

    it('preserves judgments across line moves and invalidates them when the claim changes', async () => {
        await settle(surface)
        await sql.query(
            `insert into doc_checks(fact_id,source_sha,docs_sha,query,hit_digest,hit_count,judged_count,checked_by)
                           values(1,$1,$1,'search',repeat('d',64),1,1,'reviewer')`,
            [sha]
        )
        await sql.query(
            `insert into doc_bindings(fact_id,path,line,end_line,excerpt,verdict,rationale,source_sha,docs_sha,checked_by)
                          values(1,'contents/docs/search.md',22,22,'Offer search','supports','Explains search',$1,$1,'reviewer')`,
            [sha]
        )
        await sql.query("update facts set docs_status='covered',docs_checked_sha=$1", [sha])
        const moved = { ...surface, pins: [{ ...pin, start_line: 3, end_line: 3 }] }
        await settle(moved)
        const read = async () => (await sql.query('select docs_status,docs_stale,evidence_note from facts')).rows[0]
        assert.equal((await read())?.docs_status, 'covered')
        const { evidence_note, ...updated } = moved
        await settle({ ...updated, summary: 'Changed behavior' })
        assert.deepEqual(await read(), { docs_status: 'unknown', docs_stale: true, evidence_note: '' })
        assert.equal((await sql.query('select 1 from doc_bindings')).rows.length, 0)
    })
})
