import type { GitReader, RepoBindingInspection } from './git.js'
import {
    DEFAULT_MAIN_REPO,
    GitValidationError,
    SHA_RE,
    assertOnline,
    assertSafeRef,
    assertSafeRepoSlug,
    runGit,
} from './git-command.js'

// One cache per reader. Looking at a local binding never moves a branch.
export function bindingReader(resolveRepoDir: GitReader['resolveRepoDir']) {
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
            process.env.FACTS_OFFLINE !== '1' && (opts.checkRemote || opts.forceRemote)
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
        assertOnline()
        const slug = assertSafeRepoSlug(repo)
        const cwd = resolveRepoDir(slug)
        const hasOrigin = await runGit(cwd, ['remote', 'get-url', 'origin'], { allowExitCodes: [1, 2, 128] })
        if (hasOrigin.code === 0 && hasOrigin.stdout.trim()) {
            const pre = await inspectRepoBinding(slug, { forceRemote: true })
            const branch = assertSafeRef(pre.defaultBranch)
            // Fetch only the default branch via explicit refspec so stale single-branch
            // remote.origin.fetch entries (e.g. deleted PR branches) never break fetch.
            await runGit(cwd, ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], {
                timeoutMs: 45_000,
            })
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

    return { inspectRepoBinding, fetchRepoOrigin }
}
