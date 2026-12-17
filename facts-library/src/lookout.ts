import { createHash } from 'node:crypto'
import { z } from 'zod'
import { runGit } from './git-command.js'
import type { GitReader } from './git.js'
import type { FactsTool } from './tools.js'

const inputSchema = z.strictObject({
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    terms: z
        .array(
            z
                .string()
                .trim()
                .min(2)
                .max(80)
                .regex(/^[a-zA-Z0-9][a-zA-Z0-9 ._/-]*$/)
        )
        .min(1)
        .max(8),
    after: z.string().max(100).optional(),
    limit: z.number().int().min(1).max(100).optional(),
})
type SourceQuery = z.infer<typeof inputSchema>
interface SourceHit {
    path: string
    reason: 'path' | 'reference' | 'path and reference'
    line?: number
    area: 'mcp' | 'api' | 'schema' | 'configuration' | 'ui' | 'source'
    generated: boolean
}

const extensions =
    'py pyi tsx ts jsx js mjs cjs mts cts json yaml yml sql go rs toml graphql gql proto hcl html hog xml kt swift g4'.split(
        ' '
    )
const excluded =
    /(?:^|\/)(?:__tests__|tests?|e2e|__fixtures__|fixtures|__snapshots__|snapshots|migrations|node_modules|stories|vendor|testdata)(?:\/|$)|(?:^|\/)(?:test_|spec_)|(?:[._](?:test|spec|stories|snap))\.[^/]+$/i
const scope =
    'Case-insensitive filename or text matches, one row per source path, first matching line only. ' +
    'Includes generated files. Skips tests, snapshots, stories, fixtures, migrations and vendored code. ' +
    'Search includes ' +
    extensions.join(', ') +
    '. Check the actual registrations and access conditions.'

function spellings(terms: string[]): string[] {
    const patterns = new Set<string>()
    for (const term of terms) {
        const words = term
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
            .toLowerCase()
            .split(/[\s._/-]+/)
            .filter(Boolean)
        if (words.join('').length < 2) throw new Error('A source term needs two letters or digits.')
        for (const separator of ['', '_', '-', ' ', '.', '/']) patterns.add(words.join(separator))
    }
    return [...patterns].sort()
}

function describe(path: string): Pick<SourceHit, 'area' | 'generated'> {
    const generated = /(?:^|[/.])(generated|gen|autogen)(?:[/.~-]|$)|\.d\.ts$/i.test(path)
    if (path.endsWith('.g4')) return { area: 'schema', generated }
    if (/(^|\/)mcp\//i.test(path)) return { area: 'mcp', generated }
    if (/(?:^|\/)(?:routes?|rest_router|api|routing|routers?|urls)(?:[./]|$)/i.test(path))
        return { area: 'api', generated }
    if (/(?:^|\/)(?:schema|schemas|definitions|registry|manifest)(?:[./]|$)|\.(graphql|proto|gql)$/i.test(path)) {
        return { area: 'schema', generated }
    }
    if (/\.(json|yaml|yml|toml|hcl)$/i.test(path)) return { area: 'configuration', generated }
    if (/(\.[tj]sx$|(?:^|\/)frontend\/)/i.test(path)) return { area: 'ui', generated }
    return { area: 'source', generated }
}

// Only print the matched term, never the source line. No-match is the sole valid nonzero grep result.
async function gitOutput(cwd: string, args: string[]): Promise<string> {
    try {
        const { stdout, stderr, code } = await runGit(cwd, args, {
            allowExitCodes: args[0] === 'grep' ? [1] : [],
            timeoutMs: 120_000,
            maxBuffer: 32 * 1024 * 1024,
            locale: 'C',
        })
        if (stderr || (code !== 0 && stdout)) throw new Error('Incomplete results')
        return stdout
    } catch {
        throw new Error('Source search failed. Check the pinned commit and local repository, or narrow the terms.')
    }
}

function priority(hit: SourceHit): number {
    const key = { mcp: 0, api: 1, schema: 2, configuration: 3, ui: 4, source: 5 }[hit.area]
    return key + (hit.reason === 'reference' ? 3 : 0) + (hit.generated ? 2 : 0)
}

async function collect(git: GitReader, sha: string, terms: string[]) {
    const cwd = git.resolveRepoDir()
    const [tree, references] = await Promise.all([
        gitOutput(cwd, ['ls-tree', '-rz', '--name-only', sha]),
        gitOutput(cwd, [
            'grep',
            '-inI',
            '-F',
            '-z',
            '-m',
            '1',
            '-o',
            '--threads=2',
            '--no-color',
            ...terms.flatMap((t) => ['-e', t]),
            sha,
            '--',
            ...extensions.map((ext) => '*.' + ext),
        ]),
    ])
    const lines = new Map<string, number>()
    for (const row of references.split('\n')) {
        if (!row) continue
        const [file, line] = row.split('\0')
        if (!file?.startsWith(sha + ':') || !line || !/^[1-9]\d*$/.test(line)) {
            throw new Error('Unexpected source match format. No partial results were used.')
        }
        lines.set(file.slice(sha.length + 1), Number(line))
    }
    const hits: SourceHit[] = []
    let scanned = 0
    for (const path of tree.split('\0')) {
        if (!path.includes('.') || excluded.test(path) || !extensions.includes(path.slice(path.lastIndexOf('.') + 1)))
            continue
        scanned++
        const lower = path.toLowerCase()
        const match = terms.some((t) => lower.includes(t))
        const line = lines.get(path)
        if (!match && !line) continue
        hits.push({
            path,
            reason: match ? (line ? 'path and reference' : 'path') : 'reference',
            ...(line ? { line } : {}),
            ...describe(path),
        })
    }
    hits.sort((a, b) => priority(a) - priority(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return { hits, scanned }
}

// Keep only the last immutable result per reader so subsequent pages need no repository scan.
const last = new WeakMap<GitReader, { id: string; result: ReturnType<typeof collect> }>()

export async function findSources(git: GitReader, query: SourceQuery) {
    const { sha, terms, after, limit = 25 } = inputSchema.parse(query)
    const variants = spellings(terms)
    const id = createHash('sha256')
        .update(JSON.stringify([sha, variants]))
        .digest('hex')
        .slice(0, 24)
    const cursor = after?.match(/^([0-9a-f]{24})\.([1-9]\d{0,7})$/)
    if (after && cursor?.[1] !== id) throw new Error('Use the next_after cursor for these terms and commit.')
    const start = Number(cursor?.[2] ?? 0)
    let entry = last.get(git)
    if (entry?.id !== id) {
        entry = { id, result: collect(git, sha, variants) }
        last.set(git, entry)
    }
    const { hits, scanned } = await entry.result.catch((error) => {
        if (last.get(git) === entry) last.delete(git)
        throw error
    })
    if (start && start >= hits.length) throw new Error('Cursor is outside the source result set.')
    const end = start + limit
    return {
        sha,
        scope,
        scanned_paths: scanned,
        total: hits.length,
        items: hits.slice(start, end).map((row) => ({ ...row })),
        next_after: end < hits.length ? id + '.' + end : null,
    }
}

export function rootTools(git: GitReader): FactsTool<any, any>[] {
    return [
        {
            name: 'find_sources',
            title: 'Find candidate source files',
            description:
                'Find code, UI, APIs, schema and MCP definitions by subject at a pinned source SHA. Use 1 to 8 domain names, folder names or identifiers. Checks case, camel, snake, slash, dot and hyphen variants. Follow next_after until null. Inspect the evidence before configuring scan_scope.',
            inputSchema,
            execute: (input) => findSources(git, input),
        },
    ]
}
