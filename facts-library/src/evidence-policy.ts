import type { ResolvedFact } from './settlement-schema.js'

// Only closed, machine-checkable statements about declarations can rely on
// source alone. Free prose cannot certify itself by setting a boolean.
export function declaredName(quote: string): string | undefined {
    return /^\s*["']([A-Za-z_$][\w$.-]*)["']\s*:/.exec(quote)?.[1]
}

export function registeredNames(names: string[]) {
    if (!names.length || new Set(names).size !== names.length) return undefined
    return names.length === 1
        ? `The registry declares ${names[0]}.`
        : `The registry declares separate names for ${names.join(', ')}.`
}

export function signature(quote: string) {
    const match =
        /^(?:["'][\w$.-]+["']\s*:\s*)?HogQLFunctionMeta\(\s*["'](\w+)["']\s*,\s*(\d+)\s*,\s*(\d+)\s*\)\s*,?$/.exec(
            quote.trim()
        )
    if (!match) return
    const [, target, minimum, maximum] = match
    return `Accepts ${minimum} to ${maximum} arguments and lowers to ${target}.`
}

export function needsReproduction(fact: ResolvedFact) {
    if (
        fact.requires_reproduction !== false ||
        fact.exposure !== 'public' ||
        fact.is_cloud_only ||
        fact.is_plan_gated ||
        fact.feature_flags.length ||
        fact.release_stage !== 'ga'
    )
        return true
    const quotes = fact.pins.map((p) => p.quote)
    if (fact.fact_type === 'behavior' && quotes.length === 1 && signature(quotes[0]!) === fact.summary) return false
    if (fact.fact_type !== 'behavior' && fact.fact_type !== 'surface') return true
    const keys = quotes.map(declaredName)
    if (!keys.length || keys.some((k) => !k)) return true
    if (fact.fact_type === 'surface' && keys.length !== 1) return true
    if (fact.public_name !== keys[0] && !fact.public_name.startsWith(keys[0] + '(')) return true
    return registeredNames(keys as string[]) !== fact.summary
}
