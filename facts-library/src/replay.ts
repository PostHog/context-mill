import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Sql, SqlTx } from './db.js'
import { storeInventory } from './inventory-store.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader, assertValidSha } from './git.js'
import { inventory, type Inventory, type Scope } from './inventory.js'
import type { JobHandlerContext } from './jobs.js'

import { snapshot, inspectPins, type PinPlan, type Snapshot } from './replay-inspect.js'

const runGit = promisify(execFile)

async function refreshSource(tx: SqlTx, plan: PinPlan, sourceSha: string) {
    // Reinsert moved spans together so adjacent pins can trade line numbers
    // without temporarily colliding on their unique fact/path/range constraint.
    if (plan.changes.length) {
        await tx.query(
            `with moves as (
            select * from jsonb_to_recordset($1::jsonb) as m(id bigint, line int, sha text)
        ), moved as (
            delete from fact_pins p using moves m,facts f where p.id=m.id and f.id=p.fact_id
            and f.status in ('active','contested') and not f.needs_recheck returning p.*
        ) insert into fact_pins(id,fact_id,repo,path,symbol,quote,start_line,end_line,commit_sha)
          overriding system value
          select p.id,p.fact_id,p.repo,p.path,p.symbol,p.quote,m.line,m.line+p.end_line-p.start_line,m.sha
          from moved p join moves m on m.id=p.id`,
            [JSON.stringify(plan.changes)]
        )
    }
    await tx.query(
        `update facts set needs_recheck=true where status in ('active','contested') and id=any($1::bigint[])`,
        [plan.stale]
    )
    await tx.query(`update facts f set needs_recheck=true from facts parent
        where f.parent_surface_id=parent.id and f.status='active' and (parent.needs_recheck or parent.status<>'active')`)
    await tx.query(
        `update facts set last_seen_sha=$1
        where status in ('active','contested') and not needs_recheck and last_seen_sha<>$1`,
        [sourceSha]
    )
}

async function refreshDocs(tx: SqlTx, plan: PinPlan, docsSha: string) {
    await tx.query(`update facts set docs_stale=true where status='active' and code=any($1::text[])`, [
        plan.docsChanged,
    ])
    if (plan.docLines.length)
        await tx.query(
            `update facts f set docs_line=m.line from jsonb_to_recordset($1::jsonb) as m(id bigint, line int)
             where f.id=m.id and f.status='active' and not f.docs_stale and not f.needs_recheck`,
            [JSON.stringify(plan.docLines)]
        )
    await tx.query(
        `update facts set docs_checked_sha=$1 where status='active' and docs_checked_sha<>$1
            and not needs_recheck and not docs_stale`,
        [docsSha]
    )
}

async function invalidateOutputs(tx: SqlTx, plan: PinPlan) {
    const { rows } = await tx.query<{ code: string }>(
        "select code from facts where status<>'active' or needs_recheck or docs_stale or exposure<>'public'"
    )
    const unsafe = rows.map((row) => row.code)
    const sections = await tx.query('delete from doc_sections where fact_codes && $1::text[] returning id', [unsafe])
    const drafts = await tx.query(
        `update doc_changes set status='archived' where status='ready'
        and (fact_codes && $1::text[] or id=any($2::bigint[])) returning id`,
        [unsafe, plan.archive]
    )
    return { invalidated_sections: sections.rows.length, archived_drafts: drafts.rows.length }
}

async function validateVersions(git: GitReader, state: Snapshot, sourceSha: string, docsSha: string | null) {
    const source = state.repos.find((r) => r.slug === DEFAULT_MAIN_REPO)
    const docs = state.repos.find((r) => r.slug === DEFAULT_DOCS_REPO)
    if (source?.bound_sha !== assertValidSha(sourceSha) || (docs?.bound_sha ?? null) !== docsSha) {
        throw new Error('Repository binding changed. Restart sync.')
    }
    await git.resolveHeadSha(DEFAULT_MAIN_REPO, sourceSha)
    if (docsSha) await git.resolveHeadSha(DEFAULT_DOCS_REPO, assertValidSha(docsSha))
    const from = source.last_processed_sha
    if (from && from !== sourceSha) {
        await runGit('git', ['merge-base', '--is-ancestor', assertValidSha(from), sourceSha], {
            cwd: git.resolveRepoDir(DEFAULT_MAIN_REPO),
            timeout: 30_000,
        })
    }
    return from
}

type Scan = { domain_slug: string; scope: Scope; scan: Inventory }

async function finishSync(tx: SqlTx, scans: Scan[], sourceSha: string, from: string | null) {
    const { rows } = await tx.query<{ total: number; pending: number; stale: number; docs_stale: number }>(
        `select count(*)::int total, count(*) filter (where disposition='pending')::int pending,
                (select count(*)::int from facts where status in ('active','contested') and exposure in ('public','flag_gated') and needs_recheck) stale,
                (select count(*)::int from facts where status='active' and docs_stale) docs_stale
             from candidates where disposition<>'removed'`
    )
    const counts = rows[0]!
    const issues = scans.flatMap((s) => s.scan.issues)
    const incomplete = !!(counts.pending || counts.stale || issues.length)
    if (!incomplete) {
        const advanced = await tx.query(
            `update repositories set last_processed_sha=$1,updated_at=now()
                where slug=$2 and bound_sha=$1 and last_processed_sha is not distinct from $3 returning slug`,
            [sourceSha, DEFAULT_MAIN_REPO, from]
        )
        if (!advanced.rows.length) throw new Error('Sync checkpoint changed. Retry.')
    }
    return {
        ...counts,
        issues,
        incomplete,
        reason: incomplete
            ? 'Review pending candidates, scan errors or changed source evidence before advancing.'
            : undefined,
    }
}

export async function replay(
    sql: Sql,
    git: GitReader,
    sourceSha: string,
    docsSha: string | null,
    ctx: JobHandlerContext
): Promise<Record<string, unknown>> {
    ctx.signal.throwIfAborted()
    await ctx.setStep('pack_pr_range')
    const state = await snapshot(sql)
    const from = await validateVersions(git, state, sourceSha, docsSha)
    if (!state.scopes.length && !state.facts.length)
        return { incomplete: true, reason: 'No domains or active facts to sync' }

    await ctx.setStep('map_diff')
    const scans: Scan[] = []
    for (const row of state.scopes) {
        ctx.signal.throwIfAborted()
        scans.push({ ...row, scan: await inventory(git, sourceSha, row.scope) })
    }
    await ctx.setStep('verify_pins_and_rules')
    const plan = await inspectPins(sql, state, git, docsSha, ctx.signal)
    await ctx.setStep('settle_tx')
    return sql.withTransaction(async (tx) => {
        ctx.signal.throwIfAborted()
        // Hold the write lock only for the compare-and-set, never for Git reads.
        await tx.query(
            'lock table repositories,inventories,candidates,facts,fact_pins,doc_checks,doc_bindings,doc_changes in share row exclusive mode'
        )
        if (JSON.stringify(state) !== JSON.stringify(await snapshot(tx)))
            throw new Error('Catalog changed during sync. Retry.')
        for (const row of scans) {
            ctx.signal.throwIfAborted()
            await storeInventory(tx, row.domain_slug, row.scope, sourceSha, row.scan, 'sync/' + ctx.runId)
        }
        await refreshSource(tx, plan, sourceSha)
        if (docsSha) await refreshDocs(tx, plan, docsSha)
        const invalidated = await invalidateOutputs(tx, plan)
        const result = await finishSync(tx, scans, sourceSha, from)
        ctx.signal.throwIfAborted()
        return { from_sha: from, to_sha: sourceSha, domains: scans.length, ...result, ...invalidated }
    })
}
