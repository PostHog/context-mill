import { verifiedDraftIds } from './draft-origin.js'
import { basename } from 'node:path'
import { gitLookups, reanchor, type Pin } from './catalog-anchors.js'
import type { CatalogFactItem, DocChangeItem } from './catalog-types.js'
import type { Sql } from './db.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import type { DocChangeRow } from './verify.js'

type Check = ReturnType<typeof gitLookups>
type PinRow = { fact_id: string; symbol: string; bound_sha: string | null } & Pin

async function boundVersions(sql: Sql) {
    const { rows } = await sql.query<{ slug: string; bound_sha: string }>(
        'select slug,bound_sha from repositories where bound_sha is not null'
    )
    return new Map(rows.map((row) => [row.slug, row.bound_sha]))
}

async function sourceReason(pin: Pin, sha: string, lookup: Check): Promise<string | null> {
    if (pin.commit_sha === sha) return null
    try {
        if (await reanchor(pin, sha, lookup)) return null
        return `Code changed in ${basename(pin.path)} (${pin.commit_sha.slice(0, 7)} -> ${sha.slice(0, 7)})`
    } catch {
        return `Could not verify source ${pin.repo}/${pin.path} at ${sha.slice(0, 7)}`
    }
}

async function docsReason(fact: CatalogFactItem, sha: string, git: GitReader, lookup: Check): Promise<string | null> {
    if (fact.docs_status === 'unknown' || fact.docs_checked_sha === sha) return null
    const path = fact.docs_path
    if (!fact.docs_checked_sha) return `Docs checked before SHA tracking (re-check at ${sha.slice(0, 7)})`
    // Replay compares the full hit set for a negative search. An unrelated page
    // changing between syncs says nothing about a miss with no target passage.
    if (!path) return null
    try {
        if (!(await lookup.changed(DEFAULT_DOCS_REPO, fact.docs_checked_sha, sha, path))) return null
        if (!(await git.fileExistsAtSha(sha, path, DEFAULT_DOCS_REPO))) {
            return `Docs file moved or deleted (${path} missing at ${sha.slice(0, 7)})`
        }
        if (fact.docs_excerpt && fact.docs_line) {
            const line = await reanchor(
                {
                    repo: DEFAULT_DOCS_REPO,
                    path,
                    commit_sha: fact.docs_checked_sha,
                    quote: fact.docs_excerpt,
                    start_line: fact.docs_line,
                    end_line: fact.docs_line + fact.docs_excerpt.split('\n').length - 1,
                },
                sha,
                lookup
            )
            if (line) return null
        }
        return `Docs updated in ${basename(path)} (${fact.docs_checked_sha.slice(0, 7)} -> ${sha.slice(0, 7)})`
    } catch {
        return `Could not verify docs ${path} at ${sha.slice(0, 7)}`
    }
}

export async function loadFactEvidence(sql: Sql, facts: CatalogFactItem[], git?: GitReader) {
    if (!facts.length) return
    const [versions, { rows }] = await Promise.all([
        boundVersions(sql),
        sql.query<PinRow>(
            `with locations as (
                select p.id, p.fact_id, p.repo, p.path, p.symbol, p.quote, p.start_line, p.end_line, p.commit_sha,
                       min(p.id) over (partition by p.fact_id) as first_id
                from fact_pins p where p.fact_id=any($1::bigint[])
            )
            select p.fact_id,p.repo,p.path,p.symbol,p.quote,p.start_line,p.end_line,p.commit_sha,r.bound_sha
            from locations p left join repositories r on r.slug=p.repo
            where p.id=p.first_id or p.commit_sha is distinct from r.bound_sha
            order by p.fact_id,p.id`,
            [facts.map((f) => f.id)]
        ),
    ])
    const byId = new Map(facts.map((f) => [f.id, f]))
    const lookup = git && gitLookups(git)
    for (const f of facts) {
        if (f.needs_recheck) f.stale_reasons.push('Source evidence needs review')
        if (f.docs_stale) f.stale_reasons.push('The relevant documentation changed')
    }
    // Only the preview and pins from an older revision need to leave the database.
    for (const { fact_id, bound_sha: sha, ...pin } of rows) {
        const fact = byId.get(Number(fact_id))!
        fact.pin ??= pin
        if (!lookup || !sha || fact.needs_recheck) continue
        const reason = await sourceReason(pin, sha, lookup)
        if (reason && !fact.stale_reasons.includes(reason)) fact.stale_reasons.push(reason)
    }
    const docsSha = versions.get(DEFAULT_DOCS_REPO)
    for (const fact of facts) {
        if (!fact.pin && fact.status === 'active') fact.stale_reasons.push('Missing source evidence')
        if (git && lookup && docsSha && !fact.docs_stale) {
            const reason = await docsReason(fact, docsSha, git, lookup)
            if (reason) fact.stale_reasons.push(reason)
        }
        fact.is_stale = fact.stale_reasons.length > 0
    }
}

export async function annotateDocChangesStaleness(
    sql: Sql,
    git: GitReader | undefined,
    changes: DocChangeRow[]
): Promise<DocChangeItem[]> {
    if (!changes.length) return []
    const [versions, verified] = await Promise.all([boundVersions(sql), verifiedDraftIds(sql, changes)])
    const target = versions.get(DEFAULT_DOCS_REPO)
    const lookup = git && gitLookups(git)
    const results: DocChangeItem[] = []
    for (const d of changes) {
        const reasons: string[] = []
        if (d.status === 'ready' && !verified.has(String(d.id)))
            reasons.push('The originating worker output could not be verified.')
        if (d.status === 'archived') reasons.push('The draft was archived')
        if (git && lookup && target && d.target_repo === DEFAULT_DOCS_REPO && d.target_sha !== target) {
            try {
                if (!(await git.fileExistsAtSha(target, d.target_path, d.target_repo))) {
                    reasons.push(`Target file moved or deleted (${d.target_path} missing at ${target.slice(0, 7)})`)
                } else if (!d.target_sha) {
                    reasons.push(`Drafted before docs SHA tracking (verify against ${target.slice(0, 7)})`)
                } else if (await lookup.changed(d.target_repo, d.target_sha, target, d.target_path)) {
                    reasons.push(`Target file modified since ${d.target_sha.slice(0, 7)} (now ${target.slice(0, 7)})`)
                }
            } catch {
                reasons.push(`Could not verify target ${d.target_path} at ${target.slice(0, 7)}`)
            }
        }
        results.push({ ...d, is_stale: reasons.length > 0, stale_reasons: reasons })
    }
    return results
}
