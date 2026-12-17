import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { assertSafeRepoPath, DEFAULT_DOCS_REPO, type GitReader, type GitSearchMatch } from './git.js'

export const sha = z.string().regex(/^[0-9a-f]{40}$/)
const term = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n\0]+$/)
export const searchFields = { docs_sha: sha, query: term, aliases: z.array(term).max(16).default([]) }
export const searchInput = z.strictObject({
    ...searchFields,
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(100).default(20),
})

type Scope = z.output<z.ZodObject<typeof searchFields>>

function searchRow(row: string, hash: string): GitSearchMatch {
    const [location, number, text] = row.split('\0')
    const line = Number(number)
    if (!location?.startsWith(hash + ':contents/docs/') || !Number.isSafeInteger(line) || line < 1 || text == null) {
        throw new Error('Malformed docs search result')
    }
    const path = location.slice(hash.length + 1)
    return { path, line, text }
}

function startSearch(git: GitReader, docsSha: string, terms: string[]) {
    const options = ['grep', '--no-color', '--no-column', '-n', '-I', '-i', '-F', '-z']
    const patterns = terms.length ? terms.flatMap((word) => ['-e', word]) : ['-e', '']
    return spawn('git', [...options, ...patterns, docsSha, '--', 'contents/docs/'], {
        cwd: git.resolveRepoDir(DEFAULT_DOCS_REPO),
        timeout: 60_000,
        env:
            process.env.FACTS_OFFLINE === '1'
                ? { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file' }
                : process.env,
    })
}

// No terms streams every line for replay. -z disambiguates paths containing
// colons. Any malformed row or Git failure invalidates the entire search.
export async function streamDocs(
    git: GitReader,
    docsSha: string,
    terms: string[],
    visit: (hit: GitSearchMatch) => void
) {
    const child = startSearch(git, docsSha, terms)
    let total = 0
    let error = ''
    child.stderr.setEncoding('utf8').on('data', (s) => {
        error = (error + s).slice(0, 500)
    })
    const closed = new Promise<number | null>((resolve) => {
        child.once('error', (err) => {
            error = err.message
        })
        child.once('close', resolve)
    })
    try {
        for await (const row of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
            visit(searchRow(row, docsSha))
            total++
        }
    } finally {
        if (child.exitCode == null && !child.stdout.readableEnded) child.kill()
    }
    const exit = await closed
    if (error || exit !== (total ? 0 : 1)) throw new Error('Docs search failed: ' + (error || 'incomplete git output'))
    if (!total && !(await git.listFilesAtSha(docsSha, 'contents/docs', DEFAULT_DOCS_REPO)).length) {
        throw new Error('No contents/docs directory at this commit')
    }
}

export async function scanDocs(git: GitReader, scope: Scope, visit?: (hit: GitSearchMatch, index: number) => void) {
    const terms = [...new Set([scope.query, ...scope.aliases].map((word) => word.toLowerCase()))]
    // A short name such as e() combined with aliases can stall git grep.
    const filter = terms.length > 1 && terms.some((word) => word.length <= 2)
    const digest = createHash('sha256')
    let total = 0
    await streamDocs(git, scope.docs_sha, filter ? [] : terms, (hit) => {
        if (filter) {
            const lower = hit.text.toLowerCase()
            if (!terms.some((word) => lower.includes(word))) return
        }
        digest.update(JSON.stringify([hit.path, hit.text]))
        visit?.(hit, total)
        total++
    })
    return { total, digest: digest.digest('hex') }
}

export async function searchDocs(git: GitReader, raw: z.input<typeof searchInput>) {
    const scope = searchInput.parse(raw)
    const hits: GitSearchMatch[] = []
    const { total, digest } = await scanDocs(git, scope, (hit, index) => {
        if (index >= scope.offset && hits.length < scope.limit) hits.push(hit)
    })
    const next = scope.offset + hits.length
    return { hits, total, digest, next_offset: next < total ? next : null }
}

// Keep positions, not the whole grep output. A sorted pass over the positions
// then reads each 500-line window once, even across model pages.
export async function indexDocs(git: GitReader, scope: Scope) {
    const hits = new Map<string, Set<number>>()
    const result = await scanDocs(git, scope, ({ path, line }) => {
        if (!hits.has(path)) hits.set(path, new Set())
        hits.get(path)!.add(line)
    })
    return { ...result, hits }
}
export type DocsIndex = Awaited<ReturnType<typeof indexDocs>>

export function docReader(git: GitReader, docsSha: string) {
    let page: Awaited<ReturnType<GitReader['readLinesAtSha']>> | undefined
    return async (raw: string, start: number, end: number, clamp = false) => {
        const path = assertSafeRepoPath(raw)
        if (!path.startsWith('contents/docs/') || path !== raw) throw new Error('Expected a path under contents/docs/')
        if (end < start || end - start > 500) throw new Error('Invalid docs line range')
        if (
            !page ||
            page.path !== path ||
            page.startLine > start ||
            page.endLine < (clamp ? Math.min(page.totalLines, end) : end)
        ) {
            page = await git.readLinesAtSha(docsSha, path, start, Math.max(end, start + 499), DEFAULT_DOCS_REPO)
        }
        if (clamp) end = Math.min(end, page.totalLines)
        if (
            end < start ||
            page.sha !== docsSha ||
            page.repo !== DEFAULT_DOCS_REPO ||
            page.path !== path ||
            page.startLine > start ||
            page.endLine < end
        ) {
            throw new Error('Docs line range does not match the pinned snapshot')
        }
        return page.lines
            .slice(start - page.startLine, end - page.startLine + 1)
            .map((line) => line.text)
            .join('\n')
    }
}

export async function verifyDocExcerpt(
    git: GitReader,
    docsSha: string,
    input: { path: string; line: number; excerpt: string; end_line?: number },
    read = docReader(git, docsSha)
) {
    const excerpt = input.excerpt.replace(/\r\n/g, '\n').trim()
    const end = input.line + excerpt.split('\n').length - 1
    if (!excerpt || (input.end_line != null && end !== input.end_line))
        throw new Error('Docs excerpt must span the exact line range')
    const text = await read(input.path, input.line, end)
    if (!text.includes(excerpt)) throw new Error(`Docs excerpt mismatch at ${input.path}:${input.line}-${end}`)
    return { excerpt, end_line: end }
}

export type HitWindow = GitSearchMatch & { first: number; lines: string[] }

export async function* hitPages(git: GitReader, docsSha: string, index: DocsIndex, signal: AbortSignal) {
    const read = docReader(git, docsSha)
    const digest = createHash('sha256')
    let page: HitWindow[] = []
    for (const [path, lines] of index.hits) {
        for (const line of lines) {
            signal.throwIfAborted()
            let first = Math.max(1, line - 4)
            const context = await read(path, first, line + 4, true)
            let lines = context.split('\n')
            const text = lines[line - first]
            if (!text || text.length > 2000) throw new Error('A docs hit exceeds a verifiable passage')
            while (lines.join('\n').length > 2000) {
                if (line - first > lines.length - 1 - (line - first)) {
                    lines = lines.slice(1)
                    first++
                } else lines = lines.slice(0, -1)
            }
            digest.update(JSON.stringify([path, text]))
            page.push({ path, line, text, first, lines })
            if (page.length === 15) {
                yield page
                page = []
            }
        }
    }
    if (index.digest !== digest.digest('hex')) throw new Error('Pinned docs do not match the search results')
    if (page.length) yield page
}
