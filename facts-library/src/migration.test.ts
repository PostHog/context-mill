import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { migrate, wrapPglite } from './db.js'
import { allocateCode } from './discovery.js'
import { draftTarget } from './publication.js'

test('upgrade quarantines unchecked docs once without losing historical work or resetting identifiers', async (t) => {
    const sql = wrapPglite(new PGlite())
    t.after(() => sql.close())
    await migrate(sql)
    // Emulate the pre-binding release in this transient database. CI need not have Git history.
    await sql.exec(`
        drop trigger tracked_document on doc_changes;
        drop table doc_bindings,doc_checks;
        drop sequence fact_code_seq;
        insert into repositories(slug,last_processed_sha) values('PostHog/posthog',repeat('a',40));
        insert into labels(slug,tier,tracked) values('editor','platform',true);
        insert into facts(code,canonical_key,fact_type,kind,internal_name,public_name,exposure,
            first_seen_sha,last_seen_sha,docs_status,docs_path,docs_line,docs_excerpt)
        select code,code,'surface','ui','item','Item','public',repeat('a',40),repeat('a',40),
            state,'contents/docs/editor.mdx',1,'Legacy quotation'
        from (values ('SRF-REG-000001','covered'),('SRF-REG-000044','miss')) f(code,state);
        insert into fact_labels(fact_id,label_id,assigned_by) select f.id,l.id,'human' from facts f cross join labels l where l.slug='editor';
        insert into job_runs(queue,payload,requested_by,priority)
            values ('replay_diffs','{"q":1}','one',10),('replay_diffs','{"q":1}','two',50),
                   ('replay_diffs','{"q":2}','three',10);
        insert into doc_changes(domain_slug,target_path,fact_codes,patch_diff,created_by)
            values ('editor','contents/docs/editor.mdx',array['SRF-REG-000044'],'+ <!-- facts: SRF-REG-000044 -->','worker');
    `)
    await migrate(sql)
    const { rows: claims } = await sql.query('select docs_status,docs_stale,docs_excerpt from facts')
    assert.equal(claims.length, 2)
    for (const row of claims)
        assert.deepEqual(row, { docs_status: 'unknown', docs_stale: true, docs_excerpt: 'Legacy quotation' })
    const { rows: jobs } = await sql.query('select status from job_runs order by id')
    assert.deepEqual(
        jobs.map((j) => j.status),
        ['incomplete', 'queued', 'queued']
    )
    assert.equal((await sql.query('select status from doc_changes')).rows[0]?.status, 'archived')
    assert.equal(
        (await sql.query('select last_processed_sha from repositories')).rows[0]?.last_processed_sha,
        'a'.repeat(40)
    )
    assert.equal(await allocateCode(sql, 'FCT'), 'FCT-REG-000045')
    await assert.rejects(draftTarget(sql, 'editor', ['SRF-REG-000044'], 'contents/docs/editor.mdx'))

    await sql.exec(`
        insert into doc_checks(fact_id,source_sha,docs_sha,query,hit_digest,hit_count,judged_count,checked_by)
            values (1,repeat('a',40),repeat('b',40),'editor',repeat('c',64),1,1,'reviewer');
        insert into doc_bindings(fact_id,path,line,end_line,excerpt,verdict,rationale,source_sha,docs_sha,checked_by)
            values (1,'contents/docs/editor.mdx',1,1,'Editor view','supports','Names the editor',
                    repeat('a',40),repeat('b',40),'reviewer');
        update facts set docs_stale=false,docs_status='covered',docs_checked_sha=repeat('b',40) where id=1;
    `)
    await assert.rejects(
        sql.query(`insert into doc_changes(domain_slug,target_path,fact_codes,patch_diff,created_by)
            values ('editor','contents/docs/editor.mdx',array['SRF-REG-000044'],'+ Checked text','reviewer')`),
        /matching draft worker/
    )
    await migrate(sql)
    assert.equal(await allocateCode(sql, 'SRF'), 'SRF-REG-000046')
    const {
        rows: [current],
    } = await sql.query('select docs_status,docs_stale from facts where id=1')
    assert.deepEqual(current, { docs_status: 'covered', docs_stale: false })
    assert.equal((await sql.query('select excerpt from doc_bindings')).rows[0]?.excerpt, 'Editor view')
    assert.equal((await sql.query('select status from doc_changes where id=2')).rows.length, 0)
})
