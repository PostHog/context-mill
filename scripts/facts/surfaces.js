import { isMarketingPin } from './validate.js';

/**
 * Surfaces come from the docmap reach report and nowhere else. Surfaces are the sdk flavors,
 * api, mcp and ui. This module reads the fields the report adds for them, checks they are there,
 * and turns them into the unit rows and section surfaces the leaderboard shows.
 */

function fail(label, field) {
    throw new Error(
        `${label} is missing required field "${field}". The reach report must carry surface attribution ` +
            `(units[].surface, facts[].surfaces, files[].surfaces, surfaces[], reachedFromNoSurface). Rerun the docmap reach step.`,
    );
}

/**
 * Throw one clear error naming the first missing surface field. No fallback: without these fields the page cannot be built.
 * Spec units are ignored here; a report must not count them, and the build drops them if an older report still lists them.
 */
export function requireSurfaces(reach, label = 'reach report') {
    if (!reach) throw new Error(`${label} was not found. The reach report is the only source of surfaces, so the page cannot be built without it`);
    if (!Array.isArray(reach.surfaces)) fail(label, 'surfaces');
    reach.surfaces.forEach((s, i) => {
        if (!s || typeof s.surface !== 'string') fail(label, `surfaces[${i}].surface`);
        for (const k of ['total', 'mapped', 'unmapped', 'unconnected', 'covered', 'excluded']) {
            if (typeof s.units?.[k] !== 'number') fail(label, `surfaces[${i}].units.${k}`);
        }
        for (const k of ['reached', 'covered']) {
            if (typeof s.lines?.[k] !== 'number') fail(label, `surfaces[${i}].lines.${k}`);
        }
    });
    const rn = reach.reachedFromNoSurface;
    if (!rn || typeof rn.lines !== 'number') fail(label, 'reachedFromNoSurface.lines');
    if (!Array.isArray(reach.facts)) fail(label, 'facts');
    reach.facts.forEach((f, i) => {
        if (!Array.isArray(f.surfaces)) fail(label, `facts[${i}].surfaces`);
    });
    if (!Array.isArray(reach.files)) fail(label, 'files');
    reach.files.forEach((f, i) => {
        if (!Array.isArray(f.surfaces)) fail(label, `files[${i}].surfaces`);
    });
    if (!Array.isArray(reach.units)) fail(label, 'units');
    reach.units.forEach((u, i) => {
        if (u.kind === 'spec') return;
        if (typeof u.surface !== 'string' || !u.surface) fail(label, `units[${i}].surface`);
    });
}

/** The report's units without any leftover spec unit. */
export function reachUnits(reach) {
    return reach.units.filter(u => u.kind !== 'spec');
}

/**
 * Unit rows for the page: the reach report's units, each with its surface.
 * Mapped units point at their section, excluded ones carry the reason and note from the docmap coverage file,
 * every other unit is an open gap.
 */
export function coverageRowsFromReach(reach, rawCoverageRows = []) {
    const raw = new Map(rawCoverageRows.map(r => [r.id, r]));
    return reachUnits(reach).map(u => {
        const row = { id: u.id, surface: u.surface };
        if (u.outcome === 'mapped' && u.section) {
            row.section = u.section;
        } else if (u.outcome === 'excluded') {
            const r = raw.get(u.id);
            row.excluded = r?.excluded || 'unspecified';
            row.note = r?.note || '';
        } else {
            row.uncovered = true;
        }
        return row;
    });
}

const refKey = (repo, p, symbol) => `${repo}|${p}|${symbol ?? ''}`;

/**
 * Surfaces per section: the union of the surfaces of units mapped to it and of the report facts its refs match
 * (matched by repo, path and symbol). Returns the sets and how many refs found no report fact.
 */
export function sectionSurfaces(chapters, reach) {
    const bySection = new Map();
    const add = (key, s) => {
        if (!bySection.has(key)) bySection.set(key, new Set());
        bySection.get(key).add(s);
    };
    for (const u of reachUnits(reach)) {
        if (u.section) add(u.section, u.surface);
    }
    const factSurfaces = new Map();
    for (const f of reach.facts) {
        const k = refKey(f.repo, f.path, f.symbol);
        if (!factSurfaces.has(k)) factSurfaces.set(k, new Set());
        for (const s of f.surfaces) factSurfaces.get(k).add(s);
    }
    let refs = 0;
    let withoutFact = 0;
    let withoutFactMarketing = 0;
    for (const ch of chapters || []) {
        for (const sec of ch.sections || []) {
            if (!bySection.has(sec.key)) bySection.set(sec.key, new Set());
            for (const ref of sec.refs || []) {
                refs += 1;
                const hit = factSurfaces.get(refKey(ref.repo, ref.path, ref.symbol));
                if (!hit) {
                    withoutFact += 1;
                    if (isMarketingPin(ref)) withoutFactMarketing += 1;
                    continue;
                }
                for (const s of hit) add(sec.key, s);
            }
        }
    }
    return { bySection, refs, withoutFact, withoutFactMarketing };
}
