import { createHash } from 'node:crypto'
import type { SqlTx } from './db.js'
import type { DocBinding, DocCheck } from './binding-store.js'
import { streamDocs, sha, docReader, verifyDocExcerpt } from './docs-search.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'

type Check = DocCheck & { code: string; compared_sha: string; passages: DocBinding[] }

async function nextChecks(sql: SqlTx, docsSha: string, after: string | number, domain?: string) {
    const { rows } = await sql.query<Check>(
        `select c.*, f.code, coalesce(f.docs_checked_sha,c.docs_sha) as compared_sha,
            coalesce((select jsonb_agg(b order by path,line,end_line) from doc_bindings b
                      where b.fact_id=c.fact_id and b.verdict<>'unrelated'),'[]') passages
         from doc_checks c join facts f on f.id=c.fact_id
         where c.fact_id>$3 and c.docs_sha<>$1 and f.docs_checked_sha is distinct from $1
            and f.status='active' and ($2::text is null or exists (
                 select 1 from fact_labels fl join labels l on l.id=fl.label_id
                 where fl.fact_id=f.id and l.slug=$2
            ))
         order by c.fact_id limit 200`,
        [docsSha, domain ?? null, after]
    )
    return rows
}

// Filter one pinned stream in-process. Large OR expressions combining
// single-character function names with longer aliases can stall Git grep.
async function changedHits(git: GitReader, docsSha: string, batch: Check[]) {
    const groups = batch.map((row) => ({
        row,
        digest: createHash('sha256'),
        terms: [row.query, ...row.aliases].map((s) => s.toLowerCase()),
    }))
    await streamDocs(git, docsSha, [], ({ path, text }) => {
        const lower = text.toLowerCase()
        let record: string | undefined
        for (const g of groups) {
            if (g.terms.some((t) => lower.includes(t))) g.digest.update((record ??= JSON.stringify([path, text])))
        }
    })
    return groups.filter((g) => g.row.hit_digest !== g.digest.digest('hex')).map((g) => g.row.code)
}

async function modifiedPaths(git: GitReader, from: string, to: string) {
    try {
        const files = await git.listChangedPaths(from, to, DEFAULT_DOCS_REPO)
        return new Set(files.filter((p) => p.startsWith('contents/docs/')))
    } catch (error) {
        throw new Error('Docs search failed: could not compare the pinned docs versions.', { cause: error })
    }
}

export async function changedDocsChecks(
    sql: SqlTx,
    git: GitReader,
    docsSha: string,
    domainSlug?: string,
    current?: (binding: DocBinding) => Promise<boolean>
) {
    sha.parse(docsSha)
    const stale = new Set<string>()
    const changes = new Map<string, Set<string>>()
    const read = docReader(git, docsSha)
    const verify =
        current ??
        (async (b: DocBinding) => {
            try {
                await verifyDocExcerpt(git, docsSha, b, read)
                return true
            } catch {
                return false
            }
        })
    let after: string | number = 0
    for (;;) {
        const page = await nextChecks(sql, docsSha, after, domainSlug)
        for (const { compared_sha: from } of page) {
            if (!changes.has(from)) changes.set(from, await modifiedPaths(git, from, docsSha))
        }
        const rows = page.filter((row) => changes.get(row.compared_sha)?.size)
        if (rows.length) for (const code of await changedHits(git, docsSha, rows)) stale.add(code)
        for (const row of rows) {
            if (stale.has(row.code)) continue
            for (const binding of row.passages) {
                if (!changes.get(row.compared_sha)?.has(binding.path)) continue
                if (await verify(binding)) continue
                stale.add(row.code)
                break
            }
        }
        if (page.length < 200) break
        after = page.at(-1)!.fact_id
    }
    return [...stale].sort()
}
