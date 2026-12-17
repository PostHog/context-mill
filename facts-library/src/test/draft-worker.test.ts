import assert from 'node:assert/strict'
import type { Sql } from '../db.js'
import type { GitReader } from '../git.js'
import { draft } from '../draft.js'
import { queueDraft } from '../docs-tools.js'
import { createInProcessScheduler } from '../jobs.js'
import type { DocChangeRow } from '../verify.js'
import { actor, docsPath } from './catalog-fixture.test.js'

// A unit-test provider supplies the model response. Queue IDs, claim checks,
// target version, patch construction and persistence all go through the worker.
export async function draftThroughQueue(
    sql: Sql,
    git: GitReader,
    codes: string[],
    before: string,
    after: string,
    domain = 'hogql',
    path = docsPath
) {
    const jobs = createInProcessScheduler(sql)
    const stub = {
        provider: 'fixture',
        async complete() {
            return { text: JSON.stringify({ before, after, brief: 'Correct the example.' }), toolCalls: [] }
        },
    }
    jobs.register('draft_docs_fix', (p, ctx) => draft(sql, git, stub, p, ctx))
    const { job } = await queueDraft(
        sql,
        jobs,
        git,
        { domain_slug: domain, target_path: path, fact_codes: codes },
        actor
    )
    await jobs.stop()
    // A concurrent caller may have joined another scheduler's in-flight job.
    for (let i = 0; i < 100; i++) {
        const state = await sql.query("select 1 from job_runs where id=$1 and status in ('queued','running')", [job.id])
        if (!state.rows.length) break
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const {
        rows: [completed],
    } = await sql.query<{ status: string; error: string | null; result: { doc_change_id: number } }>(
        'select status,error,result from job_runs where id=$1',
        [job.id]
    )
    assert.equal(completed?.status, 'completed', completed?.error ?? 'No draft returned')
    const {
        rows: [row],
    } = await sql.query<DocChangeRow>('select * from doc_changes where id=$1', [completed.result.doc_change_id])
    assert.ok(row?.job_run_id)
    return row
}
