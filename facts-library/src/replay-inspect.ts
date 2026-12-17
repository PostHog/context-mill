import { gitLookups, reanchor, type Pin } from './catalog-anchors.js'
import { changedDocsChecks } from './bindings.js'
import type { Sql, SqlTx } from './db.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import type { Scope } from './inventory.js'

type Fact = {
    id: string
    code: string
    pins: (Pin & { id: number })[]
    needs_recheck: boolean
    docs_checked_sha: string | null
    docs_status: string
    docs_path: string | null
    docs_line: number | null
    docs_excerpt: string
    has_check: boolean
}

// Read every domain, including legacy facts. A new scan or settlement while Git
// work runs invalidates this snapshot, so an older replay cannot overwrite it.
export async function snapshot(sql: SqlTx) {
    const { rows: repos } = await sql.query<{
        slug: string
        bound_sha: string | null
        last_processed_sha: string | null
    }>('select slug,bound_sha,last_processed_sha from repositories order by slug')
    const { rows: scopes } = await sql.query<{ domain_slug: string; scope: Scope }>(
        'select domain_slug,scope,scanned_at::text from inventories order by domain_slug'
    )
    const { rows: facts } = await sql.query<Fact>(
        `select f.id, f.code, f.updated_at::text, f.needs_recheck, f.docs_stale, f.docs_status,
                f.docs_path, f.docs_line, f.docs_excerpt, f.docs_checked_sha, c.fact_id is not null as has_check,
                coalesce((select jsonb_agg(p order by p.id) from fact_pins p where p.fact_id=f.id), '[]') pins
           from facts f left join doc_checks c on c.fact_id=f.id where f.status in ('active','contested') order by f.id`
    )
    const { rows: drafts } = await sql.query<{ id: string; target_path: string; target_sha: string | null }>(
        "select id,target_path,target_sha from doc_changes where status='ready' order by id"
    )
    return { repos, scopes, facts, drafts }
}

export type Snapshot = Awaited<ReturnType<typeof snapshot>>

async function inspectSource(state: Snapshot, lookup: ReturnType<typeof gitLookups>, signal: AbortSignal) {
    const versions = new Map(state.repos.map((r) => [r.slug, r.bound_sha]))
    const stale: string[] = []
    const changes: { id: number; line: number; sha: string }[] = []
    for (const fact of state.facts) {
        signal.throwIfAborted()
        if (!fact.needs_recheck) {
            const pins = []
            for (const pin of fact.pins) {
                const target = versions.get(pin.repo)
                if (!target) break
                const line = await reanchor(pin, target, lookup)
                if (!line) break
                pins.push({ id: pin.id, line, sha: target })
            }
            if (!pins.length || pins.length !== fact.pins.length) stale.push(fact.id)
            else changes.push(...pins.filter((p, i) => p.sha !== fact.pins[i]!.commit_sha))
        }
    }
    return { changes, stale }
}

async function inspectDocs(sql: Sql, state: Snapshot, git: GitReader, docsSha: string | null, signal: AbortSignal) {
    const lookup = gitLookups(git)
    const docsChanged: string[] = []
    const docLines: { id: string; line: number }[] = []
    const archive: string[] = []
    if (!docsSha) return { docsChanged, docLines, archive }
    // Keep historical binding receipts at the exact SHA the reviewer saw.
    // Only the current catalog projection follows a unique line move.
    const movedLine = (path: string, start: number, excerpt: string, from: string) =>
        reanchor(
            {
                repo: DEFAULT_DOCS_REPO,
                path,
                quote: excerpt,
                commit_sha: from,
                start_line: start,
                end_line: start + excerpt.split('\n').length - 1,
            },
            docsSha,
            lookup
        )
    const changed = await changedDocsChecks(sql, git, docsSha, undefined, async (b) => {
        signal.throwIfAborted()
        return !!(await movedLine(b.path, b.line, b.excerpt, b.docs_sha))
    })
    const affected = new Set(changed)
    for (const fact of state.facts) {
        signal.throwIfAborted()
        if (affected.has(fact.code) || fact.docs_checked_sha === docsSha) continue
        if (fact.docs_path && fact.docs_line && fact.docs_excerpt && fact.docs_checked_sha) {
            const line = await movedLine(fact.docs_path, fact.docs_line, fact.docs_excerpt, fact.docs_checked_sha)
            if (!line) affected.add(fact.code)
            else if (line !== fact.docs_line) docLines.push({ id: fact.id, line })
        } else if (!fact.has_check && fact.docs_status !== 'unknown') {
            affected.add(fact.code)
        }
    }
    docsChanged.push(...affected)
    for (const draft of state.drafts) {
        signal.throwIfAborted()
        if (
            !draft.target_sha ||
            (await lookup.changed(DEFAULT_DOCS_REPO, draft.target_sha, docsSha, draft.target_path))
        ) {
            archive.push(draft.id)
        }
    }
    return { docsChanged, docLines, archive }
}

export async function inspectPins(
    sql: Sql,
    state: Snapshot,
    git: GitReader,
    docsSha: string | null,
    signal: AbortSignal
) {
    const source = await inspectSource(state, gitLookups(git), signal)
    const documents = await inspectDocs(sql, state, git, docsSha, signal)
    return { ...source, ...documents }
}

export type PinPlan = Awaited<ReturnType<typeof inspectPins>>
