import type { DecisionTarget, DecisionTriggers } from './decisions-schema.js'

function tokenizeGlob(pattern: string): string[] {
    const tokens: string[] = []
    for (let i = 0; i < pattern.length; i += 1) {
        if (pattern[i] === '*' && pattern[i + 1] === '*') {
            if (pattern[i + 2] === '/') {
                tokens.push('**/')
                i += 2
            } else {
                if (tokens[tokens.length - 1] !== '**') tokens.push('**')
                i += 1
            }
        } else if (pattern[i] === '*') {
            if (tokens[tokens.length - 1] !== '*' && tokens[tokens.length - 1] !== '**') tokens.push('*')
        } else {
            tokens.push(pattern[i]!)
        }
    }
    return tokens
}

export function matchGlob(pattern: string, value: string): boolean {
    const firstStar = pattern.indexOf('*')
    if (firstStar === -1) return pattern === value
    if (firstStar && !value.startsWith(pattern.slice(0, firstStar))) return false
    const tokens = tokenizeGlob(pattern)
    const n = value.length
    let dp = new Array<boolean>(n + 1).fill(false)
    dp[0] = true

    for (const tok of tokens) {
        const next = new Array<boolean>(n + 1).fill(false)
        if (tok === '**') {
            let seen = false
            for (let j = 0; j <= n; j += 1) {
                seen = seen || Boolean(dp[j])
                next[j] = seen
            }
        } else if (tok === '**/') {
            let seen = false
            for (let j = 0; j <= n; j += 1) {
                if (dp[j]) {
                    next[j] = true
                    seen = true
                }
                if (j > 0 && seen && value[j - 1] === '/') {
                    next[j] = true
                }
            }
        } else if (tok === '*') {
            let run = false
            for (let j = 0; j <= n; j += 1) {
                if (j > 0 && value[j - 1] === '/') run = false
                run = run || Boolean(dp[j])
                next[j] = run
            }
        } else {
            for (let j = 1; j <= n; j += 1) {
                next[j] = Boolean(dp[j - 1]) && value[j - 1] === tok
            }
        }
        dp = next
    }
    return Boolean(dp[n])
}

export function hasSelectiveTrigger(t: DecisionTriggers): boolean {
    return Boolean(
        t.always ||
        t.id_patterns?.length ||
        t.kinds?.length ||
        t.labels?.length ||
        t.paths?.length ||
        t.key_patterns?.length
    )
}

export function matchesTriggers(t: DecisionTriggers, target: DecisionTarget): boolean {
    if (t.always) return true
    const checks: boolean[] = []
    if (t.id_patterns?.length) {
        checks.push(Boolean(target.code && t.id_patterns.some((p) => matchGlob(p, target.code!))))
    }
    if (t.kinds?.length) {
        checks.push(Boolean(target.kind && t.kinds.includes(target.kind)))
    }
    if (t.labels?.length) {
        const set = new Set(target.labels)
        checks.push(t.labels.some((l) => set.has(l)))
    }
    if (t.paths?.length) {
        checks.push(target.paths.some((path) => t.paths!.some((p) => matchGlob(p, path))))
    }
    if (t.key_patterns?.length) {
        checks.push(Boolean(target.canonical_key && t.key_patterns.some((p) => matchGlob(p, target.canonical_key!))))
    }
    if (checks.length === 0) return false
    return t.match === 'all' ? checks.every(Boolean) : checks.some(Boolean)
}
