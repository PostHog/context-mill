import type { GitLogCommit, GitReader, GitSearchMatch, ReadLinesResult } from './git.js'
import {
    DEFAULT_MAIN_REPO,
    GitValidationError,
    SHA_RE,
    assertSafeRepoPath,
    assertSafeRepoSlug,
    assertValidSha,
    runGit,
} from './git-command.js'

// Only read immutable objects at supplied commits. No checkout or remote operations.
export function contentReader(resolveRepoDir: GitReader['resolveRepoDir']) {
    async function listFilesAtSha(sha: string, pathPrefix?: string, repo = DEFAULT_MAIN_REPO): Promise<string[]> {
        const validSha = assertValidSha(sha)
        const cwd = resolveRepoDir(repo)
        const args = ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', validSha]
        if (pathPrefix && pathPrefix.trim().length > 0) {
            args.push('--', assertSafeRepoPath(pathPrefix))
        }
        const { stdout } = await runGit(cwd, args)
        return stdout
            .split('\0')
            .map((l) => l.trim())
            .filter(Boolean)
    }

    const byteLimit = 8 * 1024 * 1024
    const blobs = new Map<string, { bytes: number; lines: string[] }>()
    const loading = new Map<string, Promise<string[]>>()
    let usedBytes = 0

    async function fetchLines(cwd: string, object: string, key: string) {
        const result = await runGit(cwd, ['show', object], { maxBuffer: byteLimit }).catch((error) => {
            if (error instanceof Error && /maxBuffer/.test(error.message))
                throw new GitValidationError('Source blob exceeds the 8 MiB limit. Cannot verify a partial file.')
            throw error
        })
        const bytes = Buffer.byteLength(result.stdout)
        if (bytes > byteLimit) throw new GitValidationError('Decoded source blob exceeds the 8 MiB limit.')
        const lines = result.stdout.replace(/\r\n/g, '\n').split('\n')
        if (lines.at(-1) === '') lines.pop()
        while (blobs.size >= 32 || usedBytes + bytes > byteLimit) {
            const oldest = blobs.keys().next().value!
            usedBytes -= blobs.get(oldest)!.bytes
            blobs.delete(oldest)
        }
        blobs.set(key, { bytes, lines })
        usedBytes += bytes
        return lines
    }

    // Pages and concurrent pin checks share one immutable read. Failed reads are never cached.
    async function blobLines(cwd: string, object: string) {
        const key = cwd + '\0' + object
        const cached = blobs.get(key)
        if (cached) return cached.lines
        const request = loading.get(key)
        if (request) return request
        const started = fetchLines(cwd, object, key).finally(() => loading.delete(key))
        loading.set(key, started)
        return started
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
        const allLines = await blobLines(cwd, `${validSha}:${safePath}`)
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
            }
        }
        return matches
    }

    async function logRangeAtSha(fromSha: string, toSha: string, repo = DEFAULT_MAIN_REPO): Promise<GitLogCommit[]> {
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

    const existsCache = new Map<string, boolean>()
    const changedPathsCache = new Map<string, string[]>()

    async function fileExistsAtSha(sha: string, relPath: string, repo = DEFAULT_MAIN_REPO): Promise<boolean> {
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

    async function listChangedPaths(fromSha: string, toSha: string, repo = DEFAULT_MAIN_REPO): Promise<string[]> {
        const validFrom = assertValidSha(fromSha)
        const validTo = assertValidSha(toSha)
        if (validFrom === validTo) return []
        const slug = assertSafeRepoSlug(repo)
        const key = `${slug}:${validFrom}..${validTo}`
        const cached = changedPathsCache.get(key)
        if (cached) return cached
        const cwd = resolveRepoDir(slug)
        const { stdout } = await runGit(cwd, ['diff', '--no-renames', '--name-only', '-z', validFrom, validTo, '--'])
        const paths = stdout.split('\0').filter(Boolean)
        if (changedPathsCache.size > 500) changedPathsCache.clear()
        changedPathsCache.set(key, paths)
        return paths
    }

    return { listFilesAtSha, readLinesAtSha, searchAtSha, fileExistsAtSha, listChangedPaths, logRangeAtSha, diffAtSha }
}
