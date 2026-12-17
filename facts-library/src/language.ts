import type { Collector, Root } from './inventory.js'

interface Rule {
    line: number
    end: number
    body: string
    refs: string[]
}

// Mask comments and quoted terminals before interpreting delimiters. A rule can
// span several lines, and a literal semicolon is not the end of a rule.
function mask(text: string) {
    const blank = (s: string) => s.replace(/[^\n]/g, ' ')
    return text
        .replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'/g, blank)
        .replace(/^\s*options\s*\{[^{}]*\}/gm, blank)
}

function rules(text: string) {
    const result = new Map<string, Rule>()
    const source = mask(text)
    const start = /\s*parser\s+grammar\s+\w+\s*;/y
    if (!start.test(source)) throw new Error('Expected an ANTLR parser grammar')
    let offset = start.lastIndex
    let line = source.slice(0, offset).split('\n').length
    const rule = /\s*([a-z]\w*)\s*:\s*[^;]*;/y
    while (offset < source.length) {
        rule.lastIndex = offset
        const hit = rule.exec(source)
        if (!hit) {
            if (source.slice(offset).trim()) throw new Error('Unsupported grammar near line ' + line)
            break
        }
        const name = hit[1]!,
            body = hit[0].trimStart()
        if (result.has(name) || /[{}@]/.test(body)) throw new Error('Unsupported or duplicate rule ' + name)
        const end = line + hit[0].split('\n').length - 1
        const rhs = body.slice(body.indexOf(':') + 1).replace(/<assoc\s*=\s*(?:left|right)>|#\s*\w+|\b\w+\s*\+?=/g, ' ')
        const refs = Array.from(rhs.matchAll(/\b[a-z]\w*/g), (m) => m[0])
        result.set(name, { line: end - body.split('\n').length + 1, end, body, refs })
        offset = rule.lastIndex
        line = end
    }
    return result
}

export async function languageRules(path: string, root: Root, out: Collector) {
    const declarations = rules(await out.read(path))
    const pending = new Set(root.symbols ?? declarations.keys())
    for (const name of pending) {
        const rule = declarations.get(name)
        if (!rule) {
            out.issue(path, 1, 'Missing parser rule ' + name)
            continue
        }
        for (const key of rule.refs) pending.add(key)
        const hint = ['Parser syntax only. Check the public entry point and target compiler.']
        out.found(path, rule.line, rule.end, name, hint)
        let line = rule.line
        for (const row of rule.body.split('\n')) {
            for (const label of row.matchAll(/#\s*(\w+)/g)) {
                out.found(path, line, line, name + '.' + label[1], hint)
            }
            line++
        }
    }
}
