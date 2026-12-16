import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const SHA_RE = /^[0-9a-f]{40}$/
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const REF_RE = /^[A-Za-z0-9._/-]{1,128}$/

export const DEFAULT_MAIN_REPO = 'PostHog/posthog'
export const DEFAULT_DOCS_REPO = 'PostHog/posthog.com'

export class GitValidationError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'GitValidationError'
    }
}

export function assertValidSha(sha: string): string {
    const trimmed = sha.trim()
    if (!SHA_RE.test(trimmed)) {
        throw new GitValidationError(`Invalid 40-hex git commit SHA: ${sha}`)
    }
    return trimmed
}

export function assertSafeRepoSlug(slug: string): string {
    const trimmed = slug.trim()
    if (!REPO_SLUG_RE.test(trimmed)) {
        throw new GitValidationError(`Invalid repository slug: ${slug}`)
    }
    return trimmed
}

export function assertSafeRepoPath(relPath: string): string {
    const cleaned = relPath.trim()
    if (!cleaned) {
        throw new GitValidationError('Repository path must not be empty')
    }
    if (
        cleaned.startsWith('/') ||
        cleaned.startsWith('-') ||
        cleaned.includes('\\') ||
        cleaned.includes('\0') ||
        cleaned.includes('\n') ||
        cleaned.includes('\r')
    ) {
        throw new GitValidationError(`Unsafe repository path rejected: ${relPath}`)
    }
    const parts = cleaned.split('/')
    for (const part of parts) {
        if (part === '' || part === '.' || part === '..') {
            throw new GitValidationError(`Path traversal or empty segment rejected: ${relPath}`)
        }
    }
    return cleaned
}

export function assertSafeRef(ref: string): string {
    const trimmed = ref.trim()
    if (
        !REF_RE.test(trimmed) ||
        trimmed.startsWith('-') ||
        trimmed.startsWith('/') ||
        trimmed.endsWith('/') ||
        trimmed.includes('..') ||
        trimmed.includes('//')
    ) {
        throw new GitValidationError(`Unsafe git ref rejected: ${ref}`)
    }
    return trimmed
}

function runGit(
    cwd: string,
    args: string[],
    options: { allowExitCodes?: number[]; maxBuffer?: number; timeoutMs?: number } = {}
): Promise<{ stdout: string; stderr: string; code: number }> {
    const allow = new Set([0, ...(options.allowExitCodes ?? [])])
    return new Promise((resolvePromise, reject) => {
        execFile(
            'git',
            args,
            {
                cwd,
                encoding: 'utf8',
                maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
                timeout: options.timeoutMs,
            },
            (err, stdout, stderr) => {
                if (!err) {
                    resolvePromise({ stdout, stderr, code: 0 })
                    return
                }
                const numericCode = typeof err.code === 'number' ? err.code : 1
                if (allow.has(numericCode)) {
                    resolvePromise({ stdout: stdout ?? '', stderr: stderr ?? '', code: numericCode })
                    return
                }
                const detail = (stderr || err.message || 'git command failed').trim()
                reject(new Error(`git ${args[0] ?? ''} failed: ${detail}`))
            }
        )
    })
}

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
    nodeEnv?: string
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
    const nodeEnv = config.nodeEnv ?? process.env.NODE_ENV
    const mirrorsDir = resolve(config.mirrorsDir ?? process.env.FACTS_REPOS_DIR ?? './.repos')
    const explicit = new Map<string, string>()

    for (const [slug, dir] of Object.entries(config.repos ?? {})) {
        explicit.set(assertSafeRepoSlug(slug), resolve(dir))
    }

    const posthogEnv = config.posthogRepoPath ?? process.env.POSTHOG_REPO_PATH
    if (posthogEnv && !explicit.has(DEFAULT_MAIN_REPO)) {
        explicit.set(DEFAULT_MAIN_REPO, resolve(posthogEnv))
    } else if (
        nodeEnv === 'development' &&
        !explicit.has(DEFAULT_MAIN_REPO) &&
        existsSync('/Users/vincent/work-code/workbench/posthog')
    ) {
        explicit.set(DEFAULT_MAIN_REPO, '/Users/vincent/work-code/workbench/posthog')
    }

    const docsEnv = config.posthogDocsRepoPath ?? process.env.POSTHOG_DOCS_REPO_PATH
    if (docsEnv && !explicit.has(DEFAULT_DOCS_REPO)) {
        explicit.set(DEFAULT_DOCS_REPO, resolve(docsEnv))
    } else if (
        nodeEnv === 'development' &&
        !explicit.has(DEFAULT_DOCS_REPO) &&
        existsSync('/Users/vincent/work-code/posthog.com')
    ) {
        explicit.set(DEFAULT_DOCS_REPO, '/Users/vincent/work-code/posthog.com')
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

    async function listFilesAtSha(sha: string, pathPrefix?: string, repo = DEFAULT_MAIN_REPO): Promise<string[]> {
        const validSha = assertValidSha(sha)
        const cwd = resolveRepoDir(repo)
        const args = ['ls-tree', '-r', '--name-only', validSha]
        if (pathPrefix && pathPrefix.trim().length > 0) {
            args.push('--', assertSafeRepoPath(pathPrefix))
        }
        const { stdout } = await runGit(cwd, args)
        return stdout
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
    }

    async function readLinesAtSha(
        sha: string,
        relPath: string,
        startLine: number,
        endLine: number,
        repo = DEFAULT_MAIN_REPO
    ): Promise<ReadLinesResult> {
        const validSha = assertValidSha(sha)
        const safePath = assertSafeRepoPath(relPath)
        const slug = assertSafeRepoSlug(repo)
        if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
            throw new GitValidationError(`Invalid line range ${startLine}-${endLine} for ${safePath}`)
        }
        if (endLine - startLine > 500) {
            throw new GitValidationError(`Line range ${startLine}-${endLine} exceeds 500-line slice cap`)
        }
        const cwd = resolveRepoDir(slug)
        const { stdout } = await runGit(cwd, ['show', `${validSha}:${safePath}`])
        const normalized = stdout.replace(/\r\n/g, '\n')
        const allLines = normalized.split('\n')
        if (allLines.length > 0 && allLines[allLines.length - 1] === '') {
            allLines.pop()
        }
        const totalLines = allLines.length
        if (startLine > totalLines) {
            throw new GitValidationError(
                `Start line ${startLine} out of range for ${safePath} (${totalLines} lines @ ${validSha.slice(0, 7)})`
            )
        }
        const clampedEnd = Math.min(endLine, totalLines)
        const slice: Array<{ line: number; text: string }> = []
        for (let ln = startLine; ln <= clampedEnd; ln += 1) {
            slice.push({ line: ln, text: allLines[ln - 1] ?? '' })
        }
        return {
            repo: slug,
            path: safePath,
            sha: validSha,
            startLine,
            endLine: clampedEnd,
            totalLines,
            text: slice.map((l) => l.text).join('\n'),
            lines: slice,
        }
    }

    async function searchAtSha(
        sha: string,
        pattern: string,
        paths?: string[],
        repo = DEFAULT_MAIN_REPO
    ): Promise<GitSearchMatch[]> {
        const validSha = assertValidSha(sha)
        const trimmed = pattern.trim()
        if (!trimmed || trimmed.length > 200) {
            throw new GitValidationError('Search pattern must be 1..200 characters')
        }
        const cwd = resolveRepoDir(repo)
        const args = ['grep', '-n', '-I', '-F', '-e', trimmed, validSha]
        if (paths && paths.length > 0) {
            const safePaths = paths.map(assertSafeRepoPath)
            args.push('--', ...safePaths)
        }
        const { stdout, code } = await runGit(cwd, args, { allowExitCodes: [1] })
        if (code === 1 || !stdout.trim()) return []
        const matches: GitSearchMatch[] = []
        for (const rawLine of stdout.split('\n')) {
            if (!rawLine) continue
            // Format: <sha>:<path>:<line>:<text>
            const firstColon = rawLine.indexOf(':')
            if (firstColon === -1) continue
            const afterSha = rawLine.slice(firstColon + 1)
            const secondColon = afterSha.indexOf(':')
            if (secondColon === -1) continue
            const filePath = afterSha.slice(0, secondColon)
            const rest = afterSha.slice(secondColon + 1)
            const thirdColon = rest.indexOf(':')
            if (thirdColon === -1) continue
            const lineNum = Number(rest.slice(0, thirdColon))
            const text = rest.slice(thirdColon + 1)
            if (!Number.isNaN(lineNum)) {
                matches.push({ path: filePath, line: lineNum, text })
                if (matches.length >= 100) break
            }
        }
        return matches
    }

    async function logRangeAtSha(
        fromSha: string,
        toSha: string,
        repo = DEFAULT_MAIN_REPO
    ): Promise<GitLogCommit[]> {
        const validFrom = assertValidSha(fromSha)
        const validTo = assertValidSha(toSha)
        const cwd = resolveRepoDir(repo)
        const { stdout } = await runGit(cwd, [
            'log',
            '--name-only',
            '--pretty=format:COMMIT\t%H\t%s',
            `${validFrom}..${validTo}`,
        ])
        const commits: GitLogCommit[] = []
        let current: GitLogCommit | null = null
        for (const rawLine of stdout.split('\n')) {
            const line = rawLine.trimEnd()
            if (!line) continue
            if (line.startsWith('COMMIT\t')) {
                const [, commitSha, ...subjectParts] = line.split('\t')
                if (commitSha && SHA_RE.test(commitSha)) {
                    current = { sha: commitSha, subject: subjectParts.join('\t'), files: [] }
                    commits.push(current)
                }
            } else if (current) {
                current.files.push(line)
            }
        }
        return commits
    }

    async function diffAtSha(
        fromSha: string,
        toSha: string,
        paths?: string[],
        repo = DEFAULT_MAIN_REPO
    ): Promise<string> {
        const validFrom = assertValidSha(fromSha)
        const validTo = assertValidSha(toSha)
        const cwd = resolveRepoDir(repo)
        const args = ['diff', '--unified=3', `${validFrom}..${validTo}`]
        if (paths && paths.length > 0) {
            args.push('--', ...paths.map(assertSafeRepoPath))
        }
        const { stdout } = await runGit(cwd, args)
        return stdout.slice(0, 64_000)
    }

    const remoteCache = new Map<
        string,
        { checkedAtMs: number; defaultBranch: string | null; remoteSha: string | null; error: string | null }
    >()
    const REMOTE_CACHE_TTL_MS = 5 * 60 * 1000

    async function readCommitInfo(cwd: string, ref: string): Promise<{ sha: string; date: string } | null> {
        const { stdout, code } = await runGit(cwd, ['log', '-1', '--format=%H%n%cI', ref], {
            allowExitCodes: [1, 128],
        })
        if (code !== 0) return null
        const [rawSha, rawDate] = stdout.trim().split('\n')
        if (!rawSha || !SHA_RE.test(rawSha.trim())) return null
        return { sha: rawSha.trim(), date: (rawDate ?? '').trim() }
    }

    async function detectDefaultBranch(cwd: string): Promise<string> {
        const sym = await runGit(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
            allowExitCodes: [1, 128],
        })
        if (sym.code === 0 && sym.stdout.trim()) {
            const stripped = sym.stdout.trim().replace(/^origin\//, '')
            if (stripped) return stripped
        }
        for (const candidate of ['main', 'master']) {
            const check = await runGit(cwd, ['rev-parse', '--verify', `refs/remotes/origin/${candidate}^{commit}`], {
                allowExitCodes: [1, 128],
            })
            if (check.code === 0) return candidate
        }
        const cur = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowExitCodes: [1, 128] })
        const branch = cur.stdout.trim()
        if (cur.code === 0 && branch && branch !== 'HEAD') return branch
        return 'main'
    }

    async function queryRemoteHead(
        cwd: string,
        slug: string,
        forceRemote: boolean
    ): Promise<{ defaultBranch: string | null; remoteSha: string | null; checkedAt: string; error: string | null }> {
        const now = Date.now()
        const cached = remoteCache.get(slug)
        if (!forceRemote && cached && now - cached.checkedAtMs < REMOTE_CACHE_TTL_MS) {
            return {
                defaultBranch: cached.defaultBranch,
                remoteSha: cached.remoteSha,
                checkedAt: new Date(cached.checkedAtMs).toISOString(),
                error: cached.error,
            }
        }

        const hasOrigin = await runGit(cwd, ['remote', 'get-url', 'origin'], { allowExitCodes: [1, 2, 128] })
        if (hasOrigin.code !== 0 || !hasOrigin.stdout.trim()) {
            const entry = { checkedAtMs: now, defaultBranch: null, remoteSha: null, error: null }
            remoteCache.set(slug, entry)
            return { defaultBranch: null, remoteSha: null, checkedAt: new Date(now).toISOString(), error: null }
        }

        try {
            const res = await runGit(cwd, ['ls-remote', '--symref', 'origin', 'HEAD'], {
                allowExitCodes: [1, 128],
                timeoutMs: 4_000,
            })
            if (res.code !== 0) {
                const errText = (res.stderr || 'ls-remote failed').trim().slice(0, 200)
                remoteCache.set(slug, { checkedAtMs: now, defaultBranch: null, remoteSha: null, error: errText })
                return { defaultBranch: null, remoteSha: null, checkedAt: new Date(now).toISOString(), error: errText }
            }
            let remoteSha: string | null = null
            let defaultBranch: string | null = null
            for (const line of res.stdout.split('\n')) {
                const trimmed = line.trim()
                if (!trimmed) continue
                const symMatch = trimmed.match(/^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/)
                if (symMatch?.[1]) {
                    defaultBranch = symMatch[1]
                    continue
                }
                const shaMatch = trimmed.match(/^([0-9a-f]{40})\s+HEAD$/)
                if (shaMatch?.[1]) {
                    remoteSha = shaMatch[1]
                }
            }
            remoteCache.set(slug, { checkedAtMs: now, defaultBranch, remoteSha, error: null })
            return { defaultBranch, remoteSha, checkedAt: new Date(now).toISOString(), error: null }
        } catch (err) {
            const msg = (err instanceof Error ? err.message : String(err)).slice(0, 200)
            remoteCache.set(slug, { checkedAtMs: now, defaultBranch: null, remoteSha: null, error: msg })
            return { defaultBranch: null, remoteSha: null, checkedAt: new Date(now).toISOString(), error: msg }
        }
    }

    async function inspectRepoBinding(
        repo = DEFAULT_MAIN_REPO,
        opts: { checkRemote?: boolean; forceRemote?: boolean } = {}
    ): Promise<RepoBindingInspection> {
        const slug = assertSafeRepoSlug(repo)
        let cwd: string
        try {
            cwd = resolveRepoDir(slug)
        } catch {
            return {
                slug,
                exists: false,
                path: null,
                isBare: false,
                defaultBranch: 'main',
                headSha: null,
                headDate: null,
                originRef: null,
                originSha: null,
                originDate: null,
                remoteSha: null,
                remoteCheckedAt: null,
                remoteError: null,
            }
        }

        const [bareOut, detectedBranch, headInfo] = await Promise.all([
            runGit(cwd, ['rev-parse', '--is-bare-repository'], { allowExitCodes: [1, 128] }),
            detectDefaultBranch(cwd),
            readCommitInfo(cwd, 'HEAD'),
        ])

        const remoteInfo =
            opts.checkRemote || opts.forceRemote
                ? await queryRemoteHead(cwd, slug, Boolean(opts.forceRemote))
                : null

        const defaultBranch = remoteInfo?.defaultBranch ?? detectedBranch
        const originRefCandidate = `refs/remotes/origin/${defaultBranch}`
        const originInfo = await readCommitInfo(cwd, originRefCandidate)

        return {
            slug,
            exists: true,
            path: cwd,
            isBare: bareOut.stdout.trim() === 'true',
            defaultBranch,
            headSha: headInfo?.sha ?? null,
            headDate: headInfo?.date ?? null,
            originRef: originInfo ? originRefCandidate : null,
            originSha: originInfo?.sha ?? null,
            originDate: originInfo?.date ?? null,
            remoteSha: remoteInfo?.remoteSha ?? null,
            remoteCheckedAt: remoteInfo?.checkedAt ?? null,
            remoteError: remoteInfo?.error ?? null,
        }
    }

    async function fetchRepoOrigin(repo = DEFAULT_MAIN_REPO): Promise<{
        slug: string
        ref: string
        sha: string
        date: string | null
        defaultBranch: string
        inspection: RepoBindingInspection
    }> {
        const slug = assertSafeRepoSlug(repo)
        const cwd = resolveRepoDir(slug)
        const hasOrigin = await runGit(cwd, ['remote', 'get-url', 'origin'], { allowExitCodes: [1, 2, 128] })
        if (hasOrigin.code === 0 && hasOrigin.stdout.trim()) {
            const pre = await inspectRepoBinding(slug, { forceRemote: true })
            const branch = assertSafeRef(pre.defaultBranch)
            // Fetch only the default branch via explicit refspec so stale single-branch
            // remote.origin.fetch entries (e.g. deleted PR branches) never break fetch.
            await runGit(
                cwd,
                ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
                { timeoutMs: 45_000 }
            )
        }
        remoteCache.delete(slug)
        const inspection = await inspectRepoBinding(slug, { forceRemote: true })
        const ref = inspection.originRef ?? 'HEAD'
        const sha = inspection.originSha ?? inspection.headSha
        if (!sha) {
            throw new GitValidationError(`Could not resolve commit SHA for ${slug} after fetch`)
        }
        const date = inspection.originSha ? inspection.originDate : inspection.headDate
        return {
            slug,
            ref,
            sha,
            date,
            defaultBranch: inspection.defaultBranch,
            inspection,
        }
    }

    const existsCache = new Map<string, boolean>()
    const changedPathsCache = new Map<string, string[]>()

    async function fileExistsAtSha(
        sha: string,
        relPath: string,
        repo = DEFAULT_MAIN_REPO
    ): Promise<boolean> {
        const validSha = assertValidSha(sha)
        const safePath = assertSafeRepoPath(relPath)
        const slug = assertSafeRepoSlug(repo)
        const key = `${slug}:${validSha}:${safePath}`
        const cached = existsCache.get(key)
        if (cached !== undefined) return cached
        const cwd = resolveRepoDir(slug)
        const { code } = await runGit(cwd, ['cat-file', '-e', `${validSha}:${safePath}`], {
            allowExitCodes: [1, 128],
        })
        const present = code === 0
        if (existsCache.size > 4000) existsCache.clear()
        existsCache.set(key, present)
        return present
    }

    async function listChangedPaths(
        fromSha: string,
        toSha: string,
        repo = DEFAULT_MAIN_REPO
    ): Promise<string[]> {
        const validFrom = assertValidSha(fromSha)
        const validTo = assertValidSha(toSha)
        if (validFrom === validTo) return []
        const slug = assertSafeRepoSlug(repo)
        const key = `${slug}:${validFrom}..${validTo}`
        const cached = changedPathsCache.get(key)
        if (cached) return cached
        const cwd = resolveRepoDir(slug)
        const { stdout, code } = await runGit(cwd, ['diff', '--name-only', `${validFrom}..${validTo}`], {
            allowExitCodes: [1, 128],
        })
        const paths =
            code === 0
                ? stdout
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean)
                : []
        if (changedPathsCache.size > 500) changedPathsCache.clear()
        changedPathsCache.set(key, paths)
        return paths
    }

    return {
        hasRepo,
        resolveRepoDir,
        ensureBareMirror,
        resolveHeadSha,
        inspectRepoBinding,
        fetchRepoOrigin,
        listFilesAtSha,
        readLinesAtSha,
        searchAtSha,
        fileExistsAtSha,
        listChangedPaths,
        logRangeAtSha,
        diffAtSha,
    }
}
