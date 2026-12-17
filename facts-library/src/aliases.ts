import type { Candidate } from './inventory.js'

// Namespaces sometimes expose the very same declaration a second time. A shorter
// spelling alone is not evidence. Require identical source and access conditions.
function origin(c: Candidate, name = c.name) {
    return JSON.stringify([c.kind, c.path, c.start_line, c.end_line, c.quote, c.input, c.hints, name])
}

export function possibleAliases(items: Candidate[]) {
    const names = new Map<string, Candidate | null>()
    for (const c of items) {
        const id = origin(c)
        names.set(id, names.has(id) ? null : c)
    }
    const aliases = new Map<string, string>()
    for (const c of items) {
        const dot = c.name.indexOf('.')
        if (dot <= 0) continue
        const short = names.get(origin(c, c.name.slice(dot + 1)))
        if (short) aliases.set(c.key, short.name)
    }
    return aliases
}
