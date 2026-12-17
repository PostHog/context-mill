import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { type GitReader, assertSafeRepoPath, assertValidSha } from './git.js'

const runGit = promisify(execFile)

export type Pin = {
    repo: string
    path: string
    quote: string
    start_line: number
    end_line: number
    commit_sha: string
}

export function gitLookups(git: GitReader) {
    const changes = new Map<string, Set<string>>()
    const files = new Map<string, string[]>()
    async function changed(repo: string, from: string, to: string, path: string) {
        if (from === to) return false
        const key = [repo, from, to].join(':')
        if (!changes.has(key)) changes.set(key, new Set(await git.listChangedPaths(from, to, repo)))
        return changes.get(key)!.has(path)
    }
    async function file(repo: string, sha: string, path: string) {
        const key = [repo, sha, path].join(':')
        if (!files.has(key)) {
            // A changed file is needed in full, including the possibility it is now empty.
            let lines: string[] = []
            if (await git.fileExistsAtSha(sha, path, repo)) {
                const { stdout } = await runGit('git', ['show', assertValidSha(sha) + ':' + assertSafeRepoPath(path)], {
                    cwd: git.resolveRepoDir(repo),
                    maxBuffer: 16 * 1024 * 1024,
                    timeout: 30_000,
                })
                lines = stdout.replace(/\r\n/g, '\n').split('\n')
                if (lines.at(-1) === '') lines.pop()
            }
            files.set(key, lines)
        }
        return files.get(key)!
    }
    return { changed, file }
}

// Compare the whole original span. A short quote can still occur inside a
// materially different line. A repeated moved span needs a human decision.
export async function reanchor(pin: Pin, target: string, lookup: ReturnType<typeof gitLookups>) {
    if (!(await lookup.changed(pin.repo, pin.commit_sha, target, pin.path))) return pin.start_line
    const before = await lookup.file(pin.repo, pin.commit_sha, pin.path)
    const after = await lookup.file(pin.repo, target, pin.path)
    const span = before.slice(pin.start_line - 1, pin.end_line)
    if (pin.end_line > before.length || !span.join('\n').includes(pin.quote)) return null
    const sameAt = (i: number) => span.every((line, offset) => after[i + offset] === line)
    if (sameAt(pin.start_line - 1)) return pin.start_line
    let found: number | null = null
    for (let i = 0; i < after.length; i++) {
        if (after[i] !== span[0] || !sameAt(i)) continue
        if (found !== null) return null
        found = i + 1
    }
    return found
}
