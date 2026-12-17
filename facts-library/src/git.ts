import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { bindingReader } from './git-bindings.js'
import { contentReader } from './git-content.js'
import {
    DEFAULT_DOCS_REPO,
    DEFAULT_MAIN_REPO,
    GitValidationError,
    assertOnline,
    assertSafeRef,
    assertSafeRepoSlug,
    assertValidSha,
    runGit,
} from './git-command.js'

export {
    DEFAULT_DOCS_REPO,
    DEFAULT_MAIN_REPO,
    GitValidationError,
    assertSafeRef,
    assertSafeRepoPath,
    assertSafeRepoSlug,
    assertValidSha,
} from './git-command.js'

export interface ReadLinesResult {
    repo: string
    path: string
    sha: string
    startLine: number
    endLine: number
    totalLines: number
    text: string
    lines: Array<{ line: number; text: string }>
}

export interface GitSearchMatch {
    path: string
    line: number
    text: string
}

export interface GitLogCommit {
    sha: string
    subject: string
    files: string[]
}

export interface RepoBindingInspection {
    slug: string
    exists: boolean
    path: string | null
    isBare: boolean
    defaultBranch: string
    headSha: string | null
    headDate: string | null
    originRef: string | null
    originSha: string | null
    originDate: string | null
    remoteSha: string | null
    remoteCheckedAt: string | null
    remoteError: string | null
}

export interface GitReader {
    hasRepo(repo?: string): boolean
    resolveRepoDir(repo?: string): string
    ensureBareMirror(repo: string, remoteUrl: string): Promise<string>
    resolveHeadSha(repo?: string, ref?: string): Promise<string>
    inspectRepoBinding(
        repo?: string,
        opts?: { checkRemote?: boolean; forceRemote?: boolean }
    ): Promise<RepoBindingInspection>
    fetchRepoOrigin(repo?: string): Promise<{
        slug: string
        ref: string
        sha: string
        date: string | null
        defaultBranch: string
        inspection: RepoBindingInspection
    }>
    listFilesAtSha(sha: string, pathPrefix?: string, repo?: string): Promise<string[]>
    readLinesAtSha(
        sha: string,
        relPath: string,
        startLine: number,
        endLine: number,
        repo?: string
    ): Promise<ReadLinesResult>
    searchAtSha(sha: string, pattern: string, paths?: string[], repo?: string): Promise<GitSearchMatch[]>
    fileExistsAtSha(sha: string, relPath: string, repo?: string): Promise<boolean>
    listChangedPaths(fromSha: string, toSha: string, repo?: string): Promise<string[]>
    logRangeAtSha(fromSha: string, toSha: string, repo?: string): Promise<GitLogCommit[]>
    diffAtSha(fromSha: string, toSha: string, paths?: string[], repo?: string): Promise<string>
}

export interface GitReaderConfig {
    mirrorsDir?: string
    repos?: Record<string, string>
    posthogRepoPath?: string
    posthogDocsRepoPath?: string
}

function mirrorPathFor(mirrorsDir: string, repo: string): string {
    const safeSlug = assertSafeRepoSlug(repo).replace('/', '__')
    return resolve(mirrorsDir, `${safeSlug}.git`)
}

export function createGitReader(config: GitReaderConfig = {}): GitReader {
    const mirrorsDir = resolve(config.mirrorsDir ?? process.env.FACTS_REPOS_DIR ?? './.repos')
    const explicit = new Map<string, string>()

    for (const [slug, dir] of Object.entries(config.repos ?? {})) {
        explicit.set(assertSafeRepoSlug(slug), resolve(dir))
    }

    const posthogEnv = config.posthogRepoPath ?? process.env.POSTHOG_REPO_PATH
    if (posthogEnv && !explicit.has(DEFAULT_MAIN_REPO)) {
        explicit.set(DEFAULT_MAIN_REPO, resolve(posthogEnv))
    }

    const docsEnv = config.posthogDocsRepoPath ?? process.env.POSTHOG_DOCS_REPO_PATH
    if (docsEnv && !explicit.has(DEFAULT_DOCS_REPO)) {
        explicit.set(DEFAULT_DOCS_REPO, resolve(docsEnv))
    }

    function resolveRepoDir(repo = DEFAULT_MAIN_REPO): string {
        const slug = assertSafeRepoSlug(repo)
        const direct = explicit.get(slug)
        if (direct && existsSync(direct)) return direct
        const bare = mirrorPathFor(mirrorsDir, slug)
        if (existsSync(bare)) return bare
        throw new GitValidationError(
            `Repository checkout not found for ${slug}. Set POSTHOG_REPO_PATH / POSTHOG_DOCS_REPO_PATH or create a bare mirror under ${mirrorsDir}.`
        )
    }

    function hasRepo(repo = DEFAULT_MAIN_REPO): boolean {
        try {
            resolveRepoDir(repo)
            return true
        } catch {
            return false
        }
    }

    async function ensureBareMirror(repo: string, remoteUrl: string): Promise<string> {
        assertOnline()
        const slug = assertSafeRepoSlug(repo)
        if (!/^https:\/\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._/-]+)?$/.test(remoteUrl)) {
            throw new GitValidationError(`Unsafe remote URL rejected for bare mirror: ${remoteUrl}`)
        }
        const target = mirrorPathFor(mirrorsDir, slug)
        mkdirSync(mirrorsDir, { recursive: true })
        if (existsSync(target)) {
            await runGit(target, ['fetch', '--prune', 'origin'])
            return target
        }
        await runGit(mirrorsDir, ['clone', '--bare', '--filter=blob:none', '--', remoteUrl, target])
        return target
    }

    async function resolveHeadSha(repo = DEFAULT_MAIN_REPO, ref = 'HEAD'): Promise<string> {
        const safeRef = assertSafeRef(ref)
        const cwd = resolveRepoDir(repo)
        const { stdout } = await runGit(cwd, ['rev-parse', '--verify', `${safeRef}^{commit}`])
        return assertValidSha(stdout.trim())
    }

    return {
        hasRepo,
        resolveRepoDir,
        ensureBareMirror,
        resolveHeadSha,
        ...bindingReader(resolveRepoDir),
        ...contentReader(resolveRepoDir),
    }
}
