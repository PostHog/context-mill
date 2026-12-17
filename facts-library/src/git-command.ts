import { execFile } from 'node:child_process'

export const SHA_RE = /^[0-9a-f]{40}$/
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

export function assertOnline(): void {
    if (process.env.FACTS_OFFLINE === '1') {
        throw new GitValidationError('Pinned offline. Repository refresh is disabled for this snapshot.')
    }
}

export function runGit(
    cwd: string,
    args: string[],
    options: { allowExitCodes?: number[]; maxBuffer?: number; timeoutMs?: number; locale?: string } = {}
): Promise<{ stdout: string; stderr: string; code: number }> {
    const env = options.locale ? { ...process.env, LC_ALL: options.locale } : process.env
    const allow = new Set([0, ...(options.allowExitCodes ?? [])])
    return new Promise((resolvePromise, reject) => {
        execFile(
            'git',
            args,
            {
                cwd,
                encoding: 'utf8',
                env:
                    process.env.FACTS_OFFLINE === '1'
                        ? { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file' }
                        : env,
                maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
                timeout: options.timeoutMs ?? 30_000,
            },
            (err, stdout, stderr) => {
                if (!err) {
                    resolvePromise({ stdout, stderr, code: 0 })
                    return
                }
                const numericCode = typeof err.code === 'number' ? err.code : -1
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
