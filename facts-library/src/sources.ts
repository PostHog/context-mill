import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sensitive } from './source-privacy.js'

const exec = promisify(execFile)

async function tree(cwd: string, revision?: string) {
    async function git(...args: string[]) {
        const { stdout } = await exec('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
            cwd,
            timeout: 30000,
            maxBuffer: 32 * 1024 * 1024,
            env: {
                PATH: process.env.PATH,
                GIT_NO_LAZY_FETCH: '1',
                GIT_ALLOW_PROTOCOL: 'file',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_CONFIG_NOSYSTEM: '1',
            },
        })
        return stdout
    }
    // ls-tree can report relative paths, but cat-file always resolves from the root.
    if ((await git('rev-parse', '--show-prefix')).trim()) throw Error('Expected the repository root.')
    const sha = revision ?? (await git('rev-parse', 'HEAD^{commit}')).trim()
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Expected a pinned Git tree.')

    if (revision && (await git('cat-file', '-t', sha)).trim() !== 'commit') throw Error('Expected a commit.')
    const grep = (...args: string[]) =>
        git('grep', ...args).catch((e) => {
            if (e.code === 1) return ''
            throw e
        })
    // Git's path fields are NUL-delimited. A colon or a line break
    // inside a filename cannot turn its contents into a citation to another file.
    const [names, protectedFiles] = await Promise.all([
        git('ls-tree', '-rz', '--name-only', sha, '--', '.'),
        grep('-lizE', '-e', '(BEGIN|END)[[:space:]A-Za-z0-9_-]{0,64}PRIVATE KEY', sha, '--', '.'),
    ])

    const blocked = new Set(
        protectedFiles
            .split('\0')
            .filter(Boolean)
            .map((file) => file.slice(sha.length + 1))
    )
    const known = new Set(names.split('\0').filter(Boolean))
    async function read(path: string) {
        if (!known.has(path) || blocked.has(path) || sensitive.test(path) || /[\r\n]/.test(path))
            throw Error('Source unavailable.')
        return (await git('cat-file', 'blob', sha + ':' + path)).split('\n')
    }
    return { sha, read }
}

// Preserve token boundaries without interpreting a source literal as a regex.
function contains(quote: string, literal: string) {
    if (!literal.trim()) return false
    const word = (c: string | undefined) => !!c && /[\p{L}\p{M}\p{N}_$]/u.test(c)
    for (let i = quote.indexOf(literal); i !== -1; i = quote.indexOf(literal, i + 1)) {
        if (word(literal[0]) && word(quote[i - 1])) continue
        if (word(literal.at(-1)) && word(quote[i + literal.length])) continue
        return true
    }
    return false
}

type Pin = { path: string; line: number; quote: string }

// A handle only resolves inside the session that read its pinned lines.
export async function sources(cwd: string, revision?: string) {
    const product = await tree(cwd, revision)
    const reads: Pin[][] = []
    const fileIds = new Map<string, number>()
    function resolve(ref: string) {
        const r = /^R(0|[1-9]\d*):([1-9]\d*)$/.exec(ref)
        if (r) return reads[Number(r[1])]?.find((p) => p.line === Number(r[2]) && p.quote.trim())
    }
    function observe(path: string, lines: Pin[]) {
        const read = fileIds.get(path) ?? reads.length
        fileIds.set(path, read)
        const file = (reads[read] ??= [])
        const known = new Map(file.map((p) => [p.line, p.quote]))
        if (lines.some((p) => known.has(p.line) && known.get(p.line) !== p.quote))
            throw Error('Conflicting Git quotes.')
        file.push(...lines.filter((p) => !known.has(p.line)))
        return read
    }

    async function read(path: string, first: number, last: number) {
        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first)
            throw Error('Invalid source range.')
        const lines = await product.read(path)
        const range = lines
            .slice(first - 1, Math.min(last, first + 239))
            .map((quote, i) => ({ path, line: first + i, quote }))
        if (!range.length) throw Error('Invalid read window.')
        const visible = range.filter((p) => !sensitive.test(p.quote) && p.quote.length <= 4000)
        const read = observe(path, visible)
        const next = first + range.length
        const through = Math.min(last, lines.length)
        return {
            read,
            total: lines.length,
            ...(next <= through ? { next, through } : {}),
            withheld: range.length - visible.length,
            lines: visible.map((r) => 'R' + read + ':' + r.line + ' ' + r.quote),
        }
    }

    function citation(ref: string, literal: string) {
        const pin = resolve(ref)
        if (!pin || !contains(pin.quote, literal))
            throw Error('Read the exact source line and identifier before citing it.')
        return { ...pin, commit: product.sha }
    }
    return { sha: product.sha, read, citation }
}
