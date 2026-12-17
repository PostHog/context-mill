import type { CatalogFactItem as Fact, DomainCatalogData, SurfaceFactGroup as Group } from './catalog-types.js'

type Filter = DomainCatalogData['coverageFilter']

function outward(fact: Fact) {
    return fact.exposure === 'public' || fact.exposure === 'flag_gated'
}

function group(surface: Fact, children: Fact[], internal: boolean): Group {
    const items = internal && outward(surface) ? children : [surface, ...children]
    return {
        surface,
        items,
        missCount: items.filter((f) => f.docs_status === 'miss' || f.has_conflict).length,
        coveredCount: items.filter((f) => f.docs_status === 'covered').length,
        staleCount: items.filter((f) => f.is_stale).length,
        unchecked: items.every((f) => !f.docs_checked_sha && f.docs_status === 'unknown' && !f.has_conflict),
    }
}

function groupFacts(allFacts: Fact[], pool: Fact[], internal: boolean) {
    const all = new Map(allFacts.map((f) => [f.id, f]))
    const surfaces = new Map(pool.filter((f) => f.fact_type === 'surface').map((f) => [f.id, f]))
    const children = new Map<number, Fact[]>()
    for (const fact of pool) {
        const parent = fact.parent_surface_id
        if (parent === null || fact.fact_type === 'surface') continue
        const siblings = children.get(parent) ?? []
        siblings.push(fact)
        children.set(parent, siblings)
        // An internal behavior can belong to a public parent. Keep only its heading.
        if (internal && all.has(parent)) surfaces.set(parent, all.get(parent)!)
    }
    return Array.from(surfaces.values(), (s) => group(s, children.get(s.id) ?? [], internal))
}

function matching(groups: Group[], filter: Filter, search: string) {
    const query = search.trim().toLowerCase()
    const matches = (f: Fact) => [f.code, f.public_name, f.summary].some((s) => s.toLowerCase().includes(query))
    const visible: Group[] = []
    for (const g of groups) {
        if (filter === 'misses' && !g.missCount) continue
        if (filter === 'uncovered' && !g.unchecked) continue
        if (filter === 'stale' && !g.staleCount) continue
        const s = g.surface
        if (
            !query ||
            matches(s) ||
            s.internal_name.toLowerCase().includes(query) ||
            s.pin?.path.toLowerCase().includes(query)
        ) {
            visible.push(g)
        } else {
            const items = g.items.filter(matches)
            if (items.length) visible.push({ ...g, items })
        }
    }
    return visible.sort(
        (a, b) =>
            (filter === 'stale' ? b.staleCount - a.staleCount : 0) ||
            b.missCount - a.missCount ||
            Number(a.unchecked) - Number(b.unchecked) ||
            a.surface.code.localeCompare(b.surface.code)
    )
}

export function buildSurfaceGroups(allFacts: Fact[], filter: Filter, query: string) {
    const visible = allFacts.filter(outward)
    const groups = groupFacts(allFacts, visible, false)
    const internal = filter === 'internal'
    const facts = internal ? allFacts.filter((f) => !outward(f)) : visible
    return {
        facts,
        surfaceGroups: matching(internal ? groupFacts(allFacts, facts, true) : groups, filter, query),
        missCount: visible.filter((f) => f.docs_status === 'miss' || f.has_conflict).length,
        uncheckedSurfaceCount: groups.filter((g) => g.unchecked).length,
        staleCount: visible.filter((f) => f.is_stale).length,
        internalCount: allFacts.length - visible.length,
    }
}
