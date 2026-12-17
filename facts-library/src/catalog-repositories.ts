import type { Sql } from './db.js'
import {
    DEFAULT_DOCS_REPO,
    DEFAULT_MAIN_REPO,
    type GitReader,
    type RepoBindingInspection,
    assertSafeRepoSlug,
} from './git.js'
import type { RepoBindingStatus } from './catalog-types.js'

function ageDaysFromIso(iso: string | null): number | null {
    if (!iso) return null
    const ts = Date.parse(iso)
    if (!Number.isFinite(ts)) return null
    return Math.max(0, Math.floor((Date.now() - ts) / (24 * 60 * 60 * 1000)))
}

interface SavedBinding {
    slug: string
    default_branch: string
    bound_ref: string | null
    bound_sha: string | null
}

function repoStatus(
    slug: string,
    role: RepoBindingStatus['role'],
    inspection: RepoBindingInspection,
    saved?: SavedBinding
): RepoBindingStatus {
    const boundRef = saved?.bound_ref?.trim() || 'HEAD'
    const origin = Boolean(inspection.originRef && boundRef === inspection.originRef)
    const localSha = origin ? inspection.originSha : inspection.headSha
    const boundSha = saved?.bound_sha ?? localSha
    const boundDate = boundSha === localSha ? (origin ? inspection.originDate : inspection.headDate) : null
    const ageDays = ageDaysFromIso(boundDate)
    const staleReasons: string[] = []
    if (!inspection.exists) staleReasons.push('Repository checkout not configured')
    else if (inspection.remoteSha && boundSha && inspection.remoteSha !== boundSha) {
        staleReasons.push(`Behind origin/${inspection.defaultBranch} (${inspection.remoteSha.slice(0, 7)})`)
    } else if (!inspection.remoteSha && inspection.originSha && boundSha && inspection.originSha !== boundSha) {
        staleReasons.push(
            `Bound to ${boundRef}, behind local origin/${inspection.defaultBranch} (${inspection.originSha.slice(0, 7)})`
        )
    } else if (process.env.FACTS_OFFLINE !== '1' && !inspection.remoteSha && ageDays !== null && ageDays >= 2) {
        staleReasons.push(`Commit is ${ageDays}d old (remote unchecked)`)
    }
    return {
        slug,
        role,
        exists: inspection.exists,
        path: inspection.path,
        isBare: inspection.isBare,
        defaultBranch: saved?.default_branch || inspection.defaultBranch,
        boundRef,
        boundSha,
        boundDate,
        ageDays,
        originSha: inspection.originSha,
        originDate: inspection.originDate,
        remoteSha: inspection.remoteSha,
        remoteCheckedAt: inspection.remoteCheckedAt,
        remoteError: inspection.remoteError,
        freshness: !inspection.exists ? 'missing' : staleReasons.length ? 'stale' : 'fresh',
        staleReasons,
    }
}

export async function getRepoBindingsStatus(
    sql: Sql,
    git?: GitReader,
    opts: { checkRemote?: boolean; forceRemote?: boolean } = {}
): Promise<RepoBindingStatus[]> {
    if (!git) return []
    const slugs = [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO]
    const { rows } = await sql.query<SavedBinding>(
        'select slug,default_branch,bound_ref,bound_sha from repositories where slug=any($1::text[])',
        [slugs]
    )
    return Promise.all(
        slugs.map(async (slug) =>
            repoStatus(
                slug,
                slug === DEFAULT_MAIN_REPO ? 'source' : 'docs',
                await git.inspectRepoBinding(slug, opts),
                rows.find((r) => r.slug === slug)
            )
        )
    )
}

export async function refreshRepoBinding(sql: Sql, git: GitReader, repoSlug: string): Promise<RepoBindingStatus> {
    const safeSlug = assertSafeRepoSlug(repoSlug)
    const fetched = await git.fetchRepoOrigin(safeSlug)
    await sql.query(
        `insert into repositories (slug, default_branch, bound_ref, bound_sha, updated_at)
         values ($1, $2, $3, $4, now())
         on conflict (slug) do update set
             default_branch = excluded.default_branch,
             bound_ref = excluded.bound_ref,
             bound_sha = excluded.bound_sha,
             updated_at = now()`,
        [safeSlug, fetched.defaultBranch, fetched.ref, fetched.sha]
    )
    const all = await getRepoBindingsStatus(sql, git, { checkRemote: true })
    const found = all.find((b) => b.slug === safeSlug)
    if (found) return found
    return {
        slug: safeSlug,
        role: safeSlug === DEFAULT_DOCS_REPO ? 'docs' : 'source',
        exists: true,
        path: fetched.inspection.path,
        isBare: fetched.inspection.isBare,
        defaultBranch: fetched.defaultBranch,
        boundRef: fetched.ref,
        boundSha: fetched.sha,
        boundDate: fetched.date,
        ageDays: ageDaysFromIso(fetched.date),
        originSha: fetched.inspection.originSha,
        originDate: fetched.inspection.originDate,
        remoteSha: fetched.inspection.remoteSha,
        remoteCheckedAt: fetched.inspection.remoteCheckedAt,
        remoteError: fetched.inspection.remoteError,
        freshness: 'fresh',
        staleReasons: [],
    }
}
