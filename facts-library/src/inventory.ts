import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { FACT_KINDS } from './decisions.js'
import { assertSafeRepoPath, assertValidSha, type GitReader } from './git.js'
import { collectScript } from './inventory-script.js'

// Select structural anchors. Human or agent review still decides whether each is reachable.
const selector = z.array(z.string().trim().min(1).max(200)).min(1).max(200).optional()
// Factories are never executed. Where their outputs follow a finite naming rule, a
// reviewer can describe that rule and bind it to the exact implementation they read.
const DerivedKeys = z.strictObject({
    path: z.string().max(400),
    symbol: z.string().min(1).max(200),
    input: z.string().min(1).max(200),
    from: z.string().max(400).optional(),
    prefix: z.string().max(120).optional(),
    replace: z.tuple([z.string().min(1).max(80), z.string().max(80)]).optional(),
    suffixGraph: z.strictObject({ symbol: z.string().min(1), next: z.string().min(1) }).optional(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

const RootSchema = z.strictObject({
    path: z.string().trim().min(1).max(400),
    kind: z.enum(FACT_KINDS).optional(),
    namespace: z.string().trim().min(1).max(120).optional(),
    symbols: selector,
    factoryArgs: z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/), z.boolean()).optional(),
    calls: selector,
    events: selector,
    fields: selector,
    include: selector,
    prefixes: selector,
    derived: z.array(DerivedKeys).min(1).max(20).optional(),
})
const ContextSpan = z
    .strictObject({
        path: z.string().trim().min(1).max(400),
        start_line: z.number().int().min(1),
        end_line: z.number().int().min(1),
    })
    .refine((span) => span.end_line >= span.start_line, { message: 'Context ends before it starts' })

export const ScopeSchema = z.strictObject({
    roots: z.array(RootSchema).min(1).max(100),
    context: z.array(ContextSpan).optional(),
})
export type Root = z.infer<typeof RootSchema>
export type Scope = z.infer<typeof ScopeSchema>
export type FactKind = (typeof FACT_KINDS)[number]
type InputLocation = { path: string; line: number; end: number }
export interface Candidate {
    key: string
    input?: { path: string; start_line: number; end_line: number; quote: string }
    kind: FactKind
    name: string
    path: string
    start_line: number
    end_line: number
    quote: string
    hints: string[]
}

export interface Inventory {
    contextHash?: string
    candidates: Candidate[]
    files: string[]
    issues: string[]
}

export interface Collector {
    read(path: string): Promise<string>
    issue(path: string, line: number, reason: string): void
    found(path: string, line: number, end: number, name: string, hints?: string[], input?: InputLocation): void
}

interface PythonResult {
    rows: Array<{ path: string; line: number; end: number; name: string; hints: string[]; input?: InputLocation }>
    files: Record<string, string>
    issues: string[]
}

// Python's parser understands Python syntax without importing or executing any repository code.
function pythonRegistry(cwd: string, sha: string, root: Root, paths: string[]): Promise<PythonResult> {
    const script = fileURLToPath(new URL('./registry.py', import.meta.url))
    return new Promise((resolve, reject) => {
        const child = execFile(
            'python3',
            ['-I', '-B', script],
            {
                cwd,
                maxBuffer: 32 * 1024 * 1024,
                timeout: 45_000,
                encoding: 'utf8',
            },
            (error, stdout, stderr) => {
                if (error) return reject(new Error(stderr.trim() || error.message))
                try {
                    resolve(JSON.parse(stdout) as PythonResult)
                } catch (e) {
                    reject(e)
                }
            }
        )
        child.stdin?.on('error', reject)
        child.stdin?.end(JSON.stringify({ sha, root, paths }))
    })
}

const supportedFile = /\.(?:py|tsx?|jsx?|json)$/i
const nonProduction =
    /(^|\/)(?:__tests__|tests?|fixtures|__fixtures__|migrations|node_modules|stories)\/|(?:^|\/)test_[^/]*\.py$|(?:\.test|\.spec|\.stories|\.d)\.[jt]sx?$/

export async function inventory(git: GitReader, sha: string, scope: Scope): Promise<Inventory> {
    const { roots, context } = ScopeSchema.parse(scope)
    assertValidSha(sha)
    const source = new Map<string, string[]>()
    const issues = new Set<string>()
    const candidates = new Map<string, Candidate>()
    const read = async (path: string): Promise<string> => {
        if (!source.has(path)) {
            const lines: string[] = []
            let total: number
            do {
                const page = await git.readLinesAtSha(sha, path, lines.length + 1, lines.length + 500)
                if (!page.lines.length) throw new Error('Empty source page')
                total = page.totalLines
                lines.push(...page.lines.map((line) => line.text))
            } while (lines.length < total)
            source.set(path, lines)
        }
        return source.get(path)!.join('\n')
    }
    const issue = (path: string, line: number, reason: string) => {
        issues.add(path + ':' + line + ': ' + reason.split('\n')[0]!.slice(0, 240))
    }

    for (const root of roots) {
        const { path } = root
        let foundCount = 0
        const names = new Set<string>()
        const found: Collector['found'] = (file, start, end, name, hints = [], input) => {
            // Exact names and open families are additive. Never freeze a growing family at yesterday's membership.
            if (
                (root.include || root.prefixes) &&
                !root.include?.includes(name) &&
                !root.prefixes?.some((prefix) => name.startsWith(prefix))
            )
                return
            if (!name.trim() || name.length > 240 || /[\r\n\0]/.test(name))
                return issue(file, start, 'Invalid registry name')
            names.add(name)
            foundCount++
            const kind = root.kind ?? (file.endsWith('.py') ? 'api' : file.endsWith('.json') ? 'mcp' : 'ui')
            const base = [kind, root.namespace ?? file, name].join(':')
            const key = base.length > 240 ? kind + ':sha256:' + createHash('sha256').update(base).digest('hex') : base
            const lines = source.get(file)!
            if (start < 1 || end < start || end > lines.length) return issue(file, start, 'Invalid source span')
            // Shorten oversized anchors to the declaration line, never clip a line or silently drop a row.
            let quote = lines
                .slice(start - 1, end)
                .join('\n')
                .trim()
            if (quote.length > 4000 || end - start > 500) {
                if (input) return issue(file, start, 'Generated declaration too large to verify: ' + name)
                hints = [...hints, 'Declaration only. Inspect through line ' + end + ' for full behavior.']
                end = start
                quote = lines[start - 1]!.trim()
            }
            if (!quote || quote.length > 4000) return issue(file, start, 'Declaration cannot be pinned: ' + name)
            const prior = candidates.get(key)
            if (prior) {
                if (prior.path !== file || prior.start_line !== start || prior.quote !== quote) {
                    issue(file, start, 'Duplicate ' + name + ' also at ' + prior.path + ':' + prior.start_line)
                }
                return
            }
            const entry: Candidate = { key, kind, name, path: file, start_line: start, end_line: end, quote, hints }
            if (input && (input.path !== file || input.line < start || input.end > end)) {
                const literal = source
                    .get(input.path)
                    ?.slice(input.line - 1, input.end)
                    .join('\n')
                    .trim()
                if (!literal || literal.length > 4000) return issue(file, start, 'Invalid input for ' + name)
                entry.input = { path: input.path, start_line: input.line, end_line: input.end, quote: literal }
            }
            candidates.set(key, entry)
        }

        try {
            assertSafeRepoPath(path)
            for (const rule of root.derived ?? []) {
                assertSafeRepoPath(rule.path)
                if (rule.from) assertSafeRepoPath(rule.from)
            }
            const paths = (await git.listFilesAtSha(sha, path)).filter(
                (f) => (f === path || f.startsWith(path + '/')) && supportedFile.test(f) && !nonProduction.test(f)
            )
            if (!paths.length) {
                issue(path, 1, 'No supported production source found at this commit')
                continue
            }
            const py = paths.filter((p) => p.endsWith('.py'))
            if (py.length) {
                const result = await pythonRegistry(git.resolveRepoDir(), sha, root, py)
                for (const [file, content] of Object.entries(result.files)) source.set(file, content.split('\n'))
                for (const reason of result.issues) issues.add(reason)
                for (const row of result.rows) found(row.path, row.line, row.end, row.name, row.hints, row.input)
            }
            const scripts = paths.filter((p) => !p.endsWith('.py'))
            if (scripts.length) await collectScript(scripts, root, { read, issue, found })
            if (!foundCount) issue(path, 1, 'No recognizable registrations. Check the scope and selectors.')
            for (const name of root.include ?? [])
                if (!names.has(name)) issue(path, 1, 'Missing selected name: ' + name)
            for (const prefix of root.prefixes ?? [])
                if (![...names].some((name) => name.startsWith(prefix)))
                    issue(path, 1, 'Missing selected prefix: ' + prefix)
        } catch (e) {
            issue(path, 1, e instanceof Error ? e.message : String(e))
        }
    }
    const guards = createHash('sha256')
    for (const { path, start_line, end_line } of context ?? []) {
        try {
            const lines = (await read(path)).split('\n')
            if (end_line > lines.length || end_line - start_line > 500) throw new Error('Invalid context range')
            guards.update(JSON.stringify([path, lines.slice(start_line - 1, end_line)]))
        } catch (error) {
            issue(path, start_line, error instanceof Error ? error.message : String(error))
        }
    }
    return {
        contextHash: context?.length ? guards.digest('hex') : undefined,
        candidates: [...candidates.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
        files: [...source.keys()].sort(),
        issues: [...issues].sort(),
    }
}
