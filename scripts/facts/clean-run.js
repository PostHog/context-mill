import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import {
    DOCS_ACCURACY_TIP,
    OPEN_FINDINGS_TIP,
    PUBLIC_SURFACES_HELP,
    PUBLIC_SURFACES_TIP,
    SURFACE_CATEGORIES,
    UNIT_COVERAGE_TIP,
    buildLeaderboard,
    computeFactCoverage,
    computeSurfaceCoverage,
    enrichBySurfaceRows,
    formatSurfaceCategoryBreakdown,
} from './coverage-metrics.js';
import { renderMockHtml } from './render-mock-html.js';
import { writeStaticSite } from './static-site.js';

/**
 * Clean-run mode: every tool input comes from one docmap root (FACTS_DOCMAP_ROOT) and nothing else.
 * Supports one or multiple indexed tools discovered under `outline/<slug>/tool.yml` (defaulting to `surveys`).
 *
 * Inputs, all relative to the root (a missing one is reported, never replaced):
 *   public-tools.yml                  the tool rows of the leaderboard and the sidebar
 *   repos.yml                         repo pins for source links and the pin line
 *   outline/<slug>/tool.yml           tool name, code, lifecycle, use cases, chapter list
 *   outline/<slug>/ch-*.yml           chapters, sections, refs (claim, claim_type, symbol)
 *   data/<slug>.codes.yml             section codes (optional, the key stands in without it)
 *   data/<slug>.reach.json            coverage cards, by-surface table, per-fact docs coverage
 *   data/<slug>.docsmap.json          live pages, pieces, findings
 */

const DEFAULT_TOOL = 'surveys';
const NOT_MAPPED = 'docs not mapped yet';
const BOUND = new Set(['fresh', 'stale', 'contradicted']);
const PR_CODE_RE = /(?:^|-)PR-[A-Za-z0-9_-]+$/i;

/**
 * Deterministic completeness gates for an indexed tool outline.
 * Flags a problem whenever a mapped multi-section tool violates any of the 4 invariants:
 *   1. Tool has 0 PR-* procedures across all sections.
 *   2. Any PR-* procedure is missing code, surface/surface_code, goal, or has 0 ordered steps (or empty step text).
 *   3. Any procedure step (or top-level procedure facts list) cites a fact code absent from the tool's verified facts.
 *   4. Any Use Case (UC-*) has path.length === 0 or resolves to 0 PR-* procedures (or a tool has 0 use cases unless allowed).
 */
export function validateToolCompleteness({ slug, chapters = [], useCases = [], allowEmptyUseCases = false } = {}) {
    const problems = [];
    const sections = [];
    const sectionByKey = new Map();
    const sectionByCode = new Map();
    const validFactCodes = new Set();
    const allProcs = [];

    for (const ch of chapters || []) {
        for (const sec of ch.sections || []) {
            sections.push(sec);
            if (sec.key) sectionByKey.set(sec.key, sec);
            if (sec.code) sectionByCode.set(sec.code, sec);
            (sec.refs || []).forEach((ref, idx) => {
                if (typeof ref?.code === 'string' && ref.code.trim()) validFactCodes.add(ref.code.trim());
                if (typeof ref?.id === 'string' && ref.id.trim()) validFactCodes.add(ref.id.trim());
                else if (sec.key) validFactCodes.add(`${sec.key}#${idx + 1}`);
            });
            for (const [idx, pr] of (Array.isArray(sec.procedures) ? sec.procedures : []).entries()) {
                allProcs.push({ ch, sec, pr, idx });
            }
        }
    }

    if (!sections.length) return problems;

    // Gate 1: tool must have >= 1 PR-* procedure across its sections.
    if (allProcs.length === 0) {
        problems.push({
            file: `outline/${slug}/tool.yml`,
            kind: 'incomplete',
            gate: 'missing-procedures',
            why: `tool "${slug}" has 0 PR-* procedures across ${sections.length} sections`,
        });
    }

    // Gate 2 & Gate 3: validate every procedure's required fields, ordered steps, and cited fact codes.
    for (const { ch, sec, pr, idx } of allProcs) {
        const file = `outline/${slug}/${ch.key}.yml`;
        const code = typeof pr?.code === 'string' ? pr.code.trim() : '';
        const surface =
            (typeof pr?.surface_code === 'string' && pr.surface_code.trim()) ||
            (typeof pr?.surface === 'string' && pr.surface.trim()) ||
            '';
        const goal = typeof pr?.goal === 'string' ? pr.goal.trim() : '';
        const steps = Array.isArray(pr?.steps) ? pr.steps : [];
        const label = code || `${sec.key}.procedures[${idx}]`;

        const missing = [];
        if (!code) missing.push('code');
        else if (!PR_CODE_RE.test(code)) missing.push(`PR-* code format (got "${code}")`);
        if (!surface) missing.push('surface/surface_code');
        if (!goal) missing.push('goal');
        if (steps.length === 0) missing.push('steps (0 ordered steps)');
        else if (steps.some(st => !st || typeof st !== 'object' || typeof st.text !== 'string' || !st.text.trim())) {
            missing.push('step text');
        }

        if (missing.length > 0) {
            problems.push({
                file,
                kind: 'incomplete',
                gate: 'invalid-procedure',
                why: `procedure "${label}" in section "${sec.key}" is missing ${missing.join(', ')}`,
            });
        }

        const stepBadCodes = new Set();
        steps.forEach((st, stepIdx) => {
            const cited = Array.isArray(st?.facts) ? st.facts : [];
            const bad = cited
                .map(fc => (typeof fc === 'string' ? fc.trim() : String(fc ?? '')))
                .filter(fc => !fc || !validFactCodes.has(fc));
            if (bad.length > 0) {
                for (const fc of bad) stepBadCodes.add(fc);
                problems.push({
                    file,
                    kind: 'incomplete',
                    gate: 'unknown-fact-citation',
                    why: `procedure "${label}" step ${stepIdx + 1} cites unknown fact code(s): ${bad.join(', ')}`,
                });
            }
        });

        const topCited = Array.isArray(pr?.facts) ? pr.facts : [];
        const badTop = topCited
            .map(fc => (typeof fc === 'string' ? fc.trim() : String(fc ?? '')))
            .filter(fc => (!fc || !validFactCodes.has(fc)) && !stepBadCodes.has(fc));
        if (badTop.length > 0) {
            problems.push({
                file,
                kind: 'incomplete',
                gate: 'unknown-fact-citation',
                why: `procedure "${label}" cites unknown fact code(s): ${badTop.join(', ')}`,
            });
        }
    }

    // Gate 4: every Use Case must have a non-empty path resolving to >= 1 PR-* procedure.
    const ucs = Array.isArray(useCases) ? useCases : [];
    if (!allowEmptyUseCases && ucs.length === 0) {
        problems.push({
            file: `outline/${slug}/tool.yml`,
            kind: 'incomplete',
            gate: 'empty-use-case',
            why: `tool "${slug}" has 0 use cases across ${sections.length} sections`,
        });
    }
    for (const uc of ucs) {
        const ucLabel =
            (typeof uc?.code === 'string' && uc.code.trim()) ||
            (typeof uc?.key === 'string' && uc.key.trim()) ||
            '(unnamed use case)';
        const ucPath = Array.isArray(uc?.path)
            ? uc.path.map(k => (typeof k === 'string' ? k.trim() : '')).filter(Boolean)
            : [];
        if (ucPath.length === 0) {
            problems.push({
                file: `outline/${slug}/tool.yml`,
                kind: 'incomplete',
                gate: 'empty-use-case',
                why: `use case "${ucLabel}" has an empty path (0 sections)`,
            });
            continue;
        }
        let resolvedProcCount = 0;
        for (const pKey of ucPath) {
            const sec = sectionByKey.get(pKey) || sectionByCode.get(pKey);
            if (!sec) continue;
            const secProcs = Array.isArray(sec.procedures) ? sec.procedures : [];
            resolvedProcCount += secProcs.filter(pr => pr && typeof pr === 'object').length;
        }
        if (resolvedProcCount === 0) {
            problems.push({
                file: `outline/${slug}/tool.yml`,
                kind: 'incomplete',
                gate: 'empty-use-case',
                why: `use case "${ucLabel}" resolves to 0 PR-* procedures across path [${ucPath.join(', ')}]`,
            });
        }
    }

    return problems;
}

const DEFAULT_REPO_GH = {
    posthog: 'PostHog/posthog',
    'posthog-js': 'PostHog/posthog-js',
    'posthog-ios': 'PostHog/posthog-ios',
    'posthog-android': 'PostHog/posthog-android',
    'posthog-flutter': 'PostHog/posthog-flutter',
    'posthog-python': 'PostHog/posthog-python',
    'posthog-rs': 'PostHog/posthog-rs',
    'posthog-go': 'PostHog/posthog-go',
    'posthog-ruby': 'PostHog/posthog-ruby',
    'posthog-php': 'PostHog/posthog-php',
    'posthog-dotnet': 'PostHog/posthog-dotnet',
    'posthog-java': 'PostHog/posthog-java',
    'posthog-elixir': 'PostHog/posthog-elixir',
    'posthog-com': 'PostHog/posthog.com',
    'sdk-specs': 'PostHog/sdk-specs',
};

/** Reads files under one root and records every path it opens. A path outside the root throws. */
export function createRootReader(root, fsApi = fs) {
    const abs = path.resolve(root);
    const opened = [];
    const resolve = rel => {
        const full = path.resolve(abs, rel);
        if (full !== abs && !full.startsWith(abs + path.sep)) {
            throw new Error(`clean run refused to read ${full}: it is outside the docmap root ${abs}`);
        }
        return full;
    };
    return {
        root: abs,
        opened,
        exists(rel) {
            const full = resolve(rel);
            opened.push(full);
            return fsApi.existsSync(full);
        },
        readText(rel) {
            const full = resolve(rel);
            opened.push(full);
            return fsApi.readFileSync(full, 'utf8');
        },
        listSubdirs(rel) {
            const full = resolve(rel);
            opened.push(full);
            if (!fsApi.existsSync(full)) return [];
            return fsApi
                .readdirSync(full, { withFileTypes: true })
                .filter(d => d.isDirectory())
                .map(d => d.name)
                .sort();
        },
    };
}

function readYaml(reader, rel, problems, why) {
    if (!reader.exists(rel)) {
        problems.push({ file: rel, kind: 'missing', why });
        return null;
    }
    try {
        return yaml.load(reader.readText(rel));
    } catch (err) {
        problems.push({ file: rel, kind: 'unreadable', why: `${why} (not valid YAML yet: ${String(err.message).split('\n')[0]})` });
        return null;
    }
}

function readJson(reader, rel, problems, why) {
    if (!reader.exists(rel)) {
        problems.push({ file: rel, kind: 'missing', why });
        return null;
    }
    try {
        return JSON.parse(reader.readText(rel));
    } catch (err) {
        problems.push({ file: rel, kind: 'unreadable', why: `${why} (not valid JSON yet: ${err.message})` });
        return null;
    }
}

/**
 * Docs accuracy over checkable in-scope pieces (`fresh + stale + contradicted + unbound`).
 * Structural pieces and `unverified` pieces (third-party vendor snippets, external links,
 * screenshots/media not verifiable from PostHog source) are excluded from the denominator
 * and reported separately.
 */
export function docsAccuracy(docs) {
    const n = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const fresh = n(docs?.fresh), stale = n(docs?.stale), contradicted = n(docs?.contradicted);
    const unbound = n(docs?.unbound), unverified = n(docs?.unverified);
    const notChecked = unbound;
    const checkable = fresh + stale + contradicted + unbound;
    return { fresh, stale, contradicted, unbound, unverified, notChecked, checkable, pct: checkable ? Math.round((fresh / checkable) * 100) : null };
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The outline of one tool: tool.yml plus the chapter files it lists. */
function loadOutline(reader, toolSlug, problems) {
    const base = `outline/${toolSlug}`;
    const toolYml = readYaml(reader, `${base}/tool.yml`, problems, 'the outline of the tool; the Fact graph and Use cases tabs need it');
    if (!toolYml) return null;
    const chapters = [];
    for (const key of toolYml.chapters || []) {
        const ch = readYaml(reader, `${base}/${key}.yml`, problems, `chapter ${key} listed in tool.yml`);
        if (ch) chapters.push(ch);
    }
    return {
        tool: toolYml.tool || {},
        docs_path: toolYml.docs_path || null,
        lifecycle: toolYml.lifecycle || [],
        decisions: Array.isArray(toolYml.decisions) ? toolYml.decisions : [],
        useCases: toolYml.use_cases || [],
        chapters,
    };
}

function loadCodesDoc(reader, toolSlug) {
    const rel = `data/${toolSlug}.codes.yml`;
    if (!reader.exists(rel)) return { doc: null, byKey: new Map() };
    try {
        const doc = yaml.load(reader.readText(rel));
        return {
            doc: doc && typeof doc === 'object' ? doc : null,
            byKey: new Map(Object.entries(doc?.live || {}).map(([code, key]) => [key, code])),
        };
    } catch {
        return { doc: null, byKey: new Map() };
    }
}

/** Keep the parts of a reach report the page uses. Anything missing stays null and is named in the problems. */
function normalizeReach(raw, toolSlug, problems) {
    if (!raw) return null;
    if (typeof raw !== 'object' || !Array.isArray(raw.units)) {
        problems.push({ file: `data/${toolSlug}.reach.json`, kind: 'unreadable', why: 'the reach report has no units list yet' });
        return null;
    }
    const reach = {
        basis: typeof raw.basis === 'string' ? raw.basis : null,
        pins: raw.pins || {},
        totals: raw.totals || {},
        units: raw.units,
        facts: Array.isArray(raw.facts) ? raw.facts : [],
        files: Array.isArray(raw.files) ? raw.files : [],
        surfaces: Array.isArray(raw.surfaces) ? raw.surfaces : [],
        reachedFromNoSurface: raw.reachedFromNoSurface || { lines: 0, topFiles: [] },
        coverage: raw.coverage || null,
        docs: raw.docs || null,
        freshness: raw.freshness && typeof raw.freshness === 'object' ? raw.freshness : null,
    };
    if (!reach.basis) problems.push({ file: `data/${toolSlug}.reach.json`, kind: 'incomplete', why: 'the reach report has no "basis" field' });
    return reach;
}

/**
 * Groups of one page as a tree: use-case groups first, procedures inside (by parent), the bound pieces under their group.
 * Returns [] when the page has no groups (older files). A procedure whose parent is missing is shown at the top level.
 */
function buildGroups(rawGroups, pieces, clip) {
    if (!Array.isArray(rawGroups) || !rawGroups.length) return [];
    const bound = pieces.filter(x => BOUND.has(x.state));
    const node = g => ({
        id: g.id,
        level: g.level === 'procedure' ? 'procedure' : 'use-case',
        target: g.target ?? '',
        pieces: bound.filter(x => x.group === g.id).map(x => ({ id: x.id, state: x.state, text: clip(x.text) })),
        children: [],
    });
    const nodes = new Map(rawGroups.map(g => [g.id, node(g)]));
    const top = [];
    for (const g of rawGroups) {
        const n = nodes.get(g.id);
        const parent = g.parent ? nodes.get(g.parent) : null;
        (parent ? parent.children : top).push(n);
    }
    top.sort((a, b) => (a.level === b.level ? 0 : a.level === 'use-case' ? -1 : 1));
    return top;
}

/** Pages, pieces and findings of the docs map, with the counts the Live docs tab shows. */
function normalizeDocsmap(raw) {
    if (!raw || !Array.isArray(raw.pages)) return null;
    const pieceById = new Map();
    const clip = t => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > 220 ? `${x.slice(0, 219)}…` : x; };
    const pages = raw.pages
        .filter(p => p.live !== false)
        .map(p => {
            const pieces = p.pieces || [];
            const count = state => pieces.filter(x => x.state === state).length;
            for (const piece of pieces) pieceById.set(piece.id, piece);
            const groups = buildGroups(p.groups, pieces, clip);
            return {
                page: p.page,
                source: p.source,
                pieces: pieces.length,
                bound: pieces.filter(x => BOUND.has(x.state)).length,
                fresh: count('fresh'),
                stale: count('stale'),
                contradicted: count('contradicted'),
                unbound: count('unbound'),
                structural: count('structural'),
                groups,
                docPieces: pieces
                    .filter(x => x.kind !== 'import')
                    .map(x => {
                        const raw = String(x.text ?? '');
                        const isBind = !['frontmatter', 'import', 'heading'].includes(x.kind);
                        const clipped = clip(x.text);
                        const item = { id: x.id, kind: x.kind || 'paragraph', state: x.state || 'structural' };
                        if (!isBind || raw !== clipped) item.raw = raw;
                        return item;
                    }),
                bindings: pieces
                    .filter(x => !['frontmatter', 'import', 'heading'].includes(x.kind))
                    .map(x => ({
                        id: x.id,
                        kind: x.kind || 'paragraph',
                        claimCodes: Array.isArray(x.claimCodes) ? x.claimCodes : [],
                        sections: Array.isArray(x.sections) ? x.sections : [],
                        state: x.state,
                        text: clip(x.text),
                        why: x.why || '',
                        quote: x.quote || '',
                        facts: Array.isArray(x.facts) ? x.facts : [],
                    })),
                findings: [],
            };
        });
    const byPage = new Map(pages.map(p => [p.page, p]));
    const order = { contradiction: 0, 'ia-gap': 1, 'needs-review': 2, 'other-tool': 3 };
    const findings = (raw.findings || []).map(f => ({
        page: f.page,
        piece: f.piece,
        kind: f.kind,
        why: f.why || '',
        facts: f.facts || [],
        searched: Array.isArray(f.searched) ? f.searched : [],
        candidates: Array.isArray(f.candidates) ? f.candidates : [],
        tool: typeof f.tool === 'string' && f.tool ? f.tool : null,
        text: pieceById.get(f.piece)?.text ?? f.quote ?? '',
    }));
    for (const f of findings) byPage.get(f.page)?.findings.push(f);
    for (const p of pages) p.findings.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || String(a.piece).localeCompare(String(b.piece), undefined, { numeric: true }));
    pages.sort((a, b) => b.contradicted - a.contradicted || b.findings.length - a.findings.length || a.page.localeCompare(b.page));
    const factPieces = new Map();
    for (const piece of pieceById.values()) {
        if (!BOUND.has(piece.state)) continue;
        for (const id of new Set(piece.facts || [])) factPieces.set(id, (factPieces.get(id) ?? 0) + 1);
    }
    const tot = raw.totals || {};
    const forcedRaw = [tot.structuralForced, tot.structural_forced, tot.forcedStructural, tot.byOutcome?.structuralForced].find(v => num(v) !== null);
    const forcedStructural = forcedRaw ?? (pieceById.size && [...pieceById.values()].some(x => x.forced === true) ? [...pieceById.values()].filter(x => x.forced === true).length : null);
    return {
        pages,
        rawPages: raw.pages,
        decisions: Array.isArray(raw.decisions) ? raw.decisions : [],
        findings,
        forcedStructural,
        groupCount: pages.reduce((n, p) => n + p.groups.length, 0),
        factPieces,
        pin: raw.pins?.['posthog-com'] ?? null,
        contradictions: findings.filter(f => f.kind === 'contradiction').length,
    };
}

function loadPublicTools(reader, problems) {
    const doc = readYaml(reader, 'public-tools.yml', problems, 'the list of public tools for the leaderboard rows');
    return (doc?.tools || []).map(t => ({ slug: t.slug, name: t.name, docs_path: t.docs_path ?? null, status: t.status ?? null }));
}

function sectionSurfaceMap(reach) {
    const map = new Map();
    const add = (key, s) => {
        if (!key || !s) return;
        if (!map.has(key)) map.set(key, new Set());
        map.get(key).add(s);
    };
    for (const u of reach?.units || []) if (u.section) add(u.section, u.surface);
    for (const f of reach?.facts || []) for (const s of f.surfaces || []) add(f.section, s);
    return map;
}

function buildCards({ reach, docsMapped, docsmap, surfaceCoverage, unitCoverage }) {
    const outcome = o => (reach ? reach.units.filter(u => u.outcome === o).length : 0);
    const unmapped = reach ? reach.units.filter(u => !['mapped', 'excluded', 'unconnected'].includes(u.outcome)).length : 0;
    const unconnected = outcome('unconnected');
    const mapped = outcome('mapped');
    const notYet = (id, label, note) => ({ id, label, val: NOT_MAPPED, small: true, notes: note ? [note] : [] });
    const cards = [];

    const docs = reach?.docs;
    if (!docsMapped) cards.push(notYet('accuracy', 'Docs accuracy'));
    else if (!docs || num(docs.bound) === null) cards.push({ id: 'accuracy', label: 'Docs accuracy', val: 'Not computed yet', small: true, notes: ['The reach report has no docs summary'] });
    else {
        const acc = docsAccuracy(docs);
        cards.push({
            id: 'accuracy',
            label: 'Docs accuracy',
            val: acc.pct === null ? 'n/a' : `${acc.pct}%`,
            pct: acc.pct,
            contra: acc.contradicted,
            byState: { fresh: acc.fresh, stale: acc.stale, contradicted: acc.contradicted, unbound: acc.unbound },
            checkable: acc.checkable,
            compact: `(${acc.fresh.toLocaleString()} / ${acc.checkable.toLocaleString()}) fresh${acc.unverified ? ` · ${acc.unverified} unverified` : ''}`,
            notes: [DOCS_ACCURACY_TIP],
        });
    }

    if (!reach && !surfaceCoverage) cards.push({ id: 'surface', label: 'Public surfaces', val: 'Not computed yet', small: true, notes: ['The reach report has not been written yet'] });
    else if (!docsMapped) cards.push(notYet('surface', 'Public surfaces', `${reach?.surfaces?.length ?? 0} surface groups · ${(mapped + unmapped + unconnected).toLocaleString()} indexed defs`));
    else if (!surfaceCoverage || num(surfaceCoverage.total) === null) cards.push({ id: 'surface', label: 'Public surfaces', val: 'Not computed yet', small: true, notes: ['Public surface coverage has not been computed yet'] });
    else {
        const breakdown = formatSurfaceCategoryBreakdown(surfaceCoverage.byCategory);
        const flagNote = surfaceCoverage.flagGated?.total ? ` · +${surfaceCoverage.flagGated.total} flag-gated` : '';
        cards.push({
            id: 'surface',
            label: 'Public surfaces',
            val: surfaceCoverage.pct === null ? 'n/a' : `${surfaceCoverage.pct}%`,
            pct: surfaceCoverage.pct,
            covered: surfaceCoverage.covered,
            total: surfaceCoverage.total,
            byCategory: surfaceCoverage.byCategory,
            breakdown,
            compact: `(${surfaceCoverage.covered.toLocaleString()} / ${surfaceCoverage.total.toLocaleString()})${flagNote}`,
            notes: [PUBLIC_SURFACES_TIP],
        });
    }

    if (!reach && !unitCoverage) cards.push({ id: 'unit', label: 'Unit coverage', val: 'Not computed yet', small: true, notes: ['The reach report has not been written yet'] });
    else if (!docsMapped) cards.push(notYet('unit', 'Unit coverage', `${(mapped + unmapped + unconnected).toLocaleString()} in-scope code units indexed`));
    else if (!unitCoverage || num(unitCoverage.total) === null) cards.push({ id: 'unit', label: 'Unit coverage', val: 'Not computed yet', small: true, notes: ['Unit coverage has not been computed yet'] });
    else {
        cards.push({
            id: 'unit',
            label: 'Unit coverage',
            val: unitCoverage.pct === null ? 'n/a' : `${unitCoverage.pct}%`,
            pct: unitCoverage.pct,
            covered: unitCoverage.covered,
            total: unitCoverage.total,
            compact: `(${unitCoverage.covered.toLocaleString()} / ${unitCoverage.total.toLocaleString()})`,
            notes: [UNIT_COVERAGE_TIP],
        });
    }

    if (!docsmap) cards.push(notYet('findings', 'Open findings'));
    else {
        const total = docsmap.findings.length;
        cards.push({
            id: 'findings',
            label: 'Open findings',
            val: String(total),
            compact: `${docsmap.contradictions} contra · ${docsmap.pages.length} live pages`,
            notes: [OPEN_FINDINGS_TIP],
        });
    }
    return cards;
}

function buildAggregateLeaderboardCards(bundles) {
    const mapped = bundles.filter(b => b.metrics && !b.metrics.docsNotMapped);
    if (!mapped.length) return bundles[0]?.clean?.cards || [];

    const surfCov = mapped.reduce((s, b) => s + (b.metrics.surfaceCoverage?.covered || 0), 0);
    const surfTot = mapped.reduce((s, b) => s + (b.metrics.surfaceCoverage?.total || 0), 0);
    const aggByCat = {};
    for (const cat of SURFACE_CATEGORIES) {
        aggByCat[cat] = {
            covered: mapped.reduce((s, b) => s + (b.metrics.surfaceCoverage?.byCategory?.[cat]?.covered || 0), 0),
            total: mapped.reduce((s, b) => s + (b.metrics.surfaceCoverage?.byCategory?.[cat]?.total || 0), 0),
        };
    }
    const aggBreakdown = formatSurfaceCategoryBreakdown(aggByCat);
    const unitCov = mapped.reduce((s, b) => s + (b.metrics.docsCoverageByUnit?.covered || 0), 0);
    const unitTot = mapped.reduce((s, b) => s + (b.metrics.docsCoverageByUnit?.total || 0), 0);
    const fresh = mapped.reduce((s, b) => s + (b.metrics.accuracy?.fresh || 0), 0);
    const stale = mapped.reduce((s, b) => s + (b.metrics.accuracy?.byState?.stale || 0), 0);
    const unbound = mapped.reduce((s, b) => s + (b.metrics.accuracy?.byState?.unbound || 0), 0);
    const checkable = mapped.reduce((s, b) => s + (b.metrics.accuracy?.checkable || 0), 0);
    const contra = mapped.reduce((s, b) => s + (b.metrics.accuracy?.byState?.contradicted || 0), 0);
    const unverified = mapped.reduce((s, b) => s + (b.metrics.accuracy?.byState?.unverified || 0), 0);
    const findingsTot = mapped.reduce((s, b) => s + (b.metrics.findings?.total || 0), 0);
    const findingsContra = mapped.reduce((s, b) => s + (b.metrics.findings?.contradictions || 0), 0);
    const livePages = mapped.reduce((s, b) => s + (b.metrics.livePages || 0), 0);

    const pctNum = (n, d) => (d ? Math.round((n / d) * 100) : null);
    const pctVal = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : 'n/a');
    return [
        {
            id: 'accuracy',
            label: 'Docs accuracy',
            val: pctVal(fresh, checkable),
            pct: pctNum(fresh, checkable),
            contra,
            byState: { fresh, stale, contradicted: contra, unbound },
            checkable,
            compact: `(${fresh.toLocaleString()} / ${checkable.toLocaleString()}) fresh${unverified ? ` · ${unverified} unverified` : ''}`,
            notes: [DOCS_ACCURACY_TIP],
        },
        {
            id: 'surface',
            label: 'Public surfaces',
            val: pctVal(surfCov, surfTot),
            pct: pctNum(surfCov, surfTot),
            covered: surfCov,
            total: surfTot,
            byCategory: aggByCat,
            breakdown: aggBreakdown,
            compact: `(${surfCov.toLocaleString()} / ${surfTot.toLocaleString()})`,
            notes: [PUBLIC_SURFACES_TIP],
        },
        {
            id: 'unit',
            label: 'Unit coverage',
            val: pctVal(unitCov, unitTot),
            pct: pctNum(unitCov, unitTot),
            covered: unitCov,
            total: unitTot,
            compact: `(${unitCov.toLocaleString()} / ${unitTot.toLocaleString()})`,
            notes: [UNIT_COVERAGE_TIP],
        },
        {
            id: 'findings',
            label: 'Open findings',
            val: findingsTot.toLocaleString(),
            compact: `${findingsContra.toLocaleString()} contra · ${livePages} live pages`,
            notes: [OPEN_FINDINGS_TIP],
        },
    ];
}

function buildToolCleanBundle({ slug, reader, publicTools, reposDoc, allowIncompleteOutline = false, allowEmptyUseCases = false }) {
    const problems = [];
    const outline = loadOutline(reader, slug, problems);
    const { doc: codesDoc, byKey: codes } = loadCodesDoc(reader, slug);
    const reach = normalizeReach(
        readJson(reader, `data/${slug}.reach.json`, problems, 'the reach report: coverage cards, the By surface table and which facts the docs cover'),
        slug,
        problems
    );
    const docsmap = normalizeDocsmap(readJson(reader, `data/${slug}.docsmap.json`, problems, 'tool 2 output: live pages, pieces and findings'));
    if (!docsmap && !problems.some(p => p.file === `data/${slug}.docsmap.json`)) {
        problems.push({ file: `data/${slug}.docsmap.json`, kind: 'incomplete', why: 'the docs map has no pages list yet' });
    }

    const basis = reach?.basis ?? null;
    const docsMapped = basis === 'docsmap';
    if (reach && !docsMapped) {
        problems.push({ file: `data/${slug}.reach.json`, kind: 'basis', why: `basis is "${basis}", so the coverage cards say "${NOT_MAPPED}" (reach was written without a docs map)` });
    }

    const regEntry = publicTools.find(t => t.slug === slug);
    const toolName = outline?.tool?.name || regEntry?.name || slug;
    const toolCode = outline?.tool?.code || null;
    const surfaceSets = sectionSurfaceMap(reach);
    const surfaceOrder = reach ? reach.surfaces.map(s => s.surface) : [];
    const sortSurfaces = list => [...list].sort((x, y) => surfaceOrder.indexOf(x) - surfaceOrder.indexOf(y));

    const factsById = new Map((reach?.facts || []).filter(f => f.id).map(f => [f.id, f]));
    const docsKnown = Boolean(reach && docsMapped) || Boolean(docsmap);
    const docsCoverOf = id => {
        const f = factsById.get(id);
        if (f && typeof f.docsCovered === 'boolean') return { covered: f.docsCovered, pieces: num(f.pieces) };
        if (docsmap) return factsById.size && !f ? null : { covered: (docsmap.factPieces.get(id) ?? 0) > 0, pieces: docsmap.factPieces.get(id) ?? 0 };
        return null;
    };

    const chapters = (outline?.chapters || []).map(ch => ({
        code: codes.get(ch.key) || ch.key,
        key: ch.key,
        title: ch.title || ch.key,
        status: ch.status,
        intro: ch.intro || '',
        sections: (ch.sections || []).map(sec => ({
            code: codes.get(sec.key) || sec.key,
            key: sec.key,
            title: sec.title || sec.key,
            kind: sec.kind || 'behavior',
            status: sec.status,
            prereqs: (sec.prereqs || []).filter(p => typeof p === 'string' && !p.startsWith('pending:')),
            ...(Array.isArray(sec.prereq_codes) && sec.prereq_codes.length ? { prereqCodes: sec.prereq_codes } : {}),
            tags: [],
            surfaces: sortSurfaces([...(surfaceSets.get(sec.key) || [])]),
            summary: sec.summary || '',
            ...(Array.isArray(sec.procedures) && sec.procedures.length ? { procedures: sec.procedures } : {}),
            ...(Array.isArray(sec.unsupported_surfaces) && sec.unsupported_surfaces.length ? { unsupportedSurfaces: sec.unsupported_surfaces } : {}),
            refs: (sec.refs || []).map((ref, index) => {
                const out = { repo: ref.repo, path: ref.path };
                for (const k of ['symbol', 'lines', 'claim', 'claim_type', 'code', 'surface', 'quote', 'pin', 'internal_execution', 'feature_flag']) if (ref[k] !== undefined) out[k] = ref[k];
                const id = `${sec.key}#${index + 1}`;
                out.id = id;
                if (ref.claim) {
                    const cover = docsCoverOf(id);
                    out.docs = cover === null ? 'unknown' : cover.covered ? 'covered' : factsById.has(id) || docsmap ? 'none' : 'unknown';
                    if (cover?.pieces !== null && cover?.pieces !== undefined) out.docsPieces = cover.pieces;
                    if (reach && !factsById.has(id)) out.docs = out.docs === 'covered' ? 'covered' : 'not-counted';
                }
                return out;
            }),
        })),
    }));

    const useCases = (outline?.useCases || []).map(uc => ({
        code: uc.code || uc.key,
        key: uc.key,
        goal: uc.goal || uc.key,
        home: uc.home,
        path: uc.path || [],
        ...(uc.source ? { source: uc.source } : {}),
        ...(Array.isArray(uc.live_doc_pages) && uc.live_doc_pages.length ? { liveDocPages: uc.live_doc_pages } : {}),
    }));

    const sectionCount = chapters.reduce((n, c) => n + c.sections.length, 0);
    if (docsMapped && chapters.length > 0 && sectionCount > 0 && !allowIncompleteOutline) {
        problems.push(
            ...validateToolCompleteness({
                slug,
                chapters,
                useCases,
                allowEmptyUseCases,
            })
        );
    }
    const unitRows = (reach?.units || []).map(u => ({
        id: u.id,
        surface: u.surface,
        ...(num(u.reachedLines) !== null ? { reachedLines: u.reachedLines } : {}),
        ...(u.outcome === 'mapped' && u.section ? { section: u.section } : u.outcome === 'excluded' ? { excluded: true } : { uncovered: true, docsState: 'not mapped to a section' }),
        ...(u.outcome === 'mapped' && u.section && reach?.basis === 'docsmap' && u.coverage !== 'covered'
            ? { uncovered: true, docsState: u.coverage === 'nearby' ? 'next to a documented fact' : 'no documented fact' }
            : {}),
    }));
    const uncovered = unitRows.filter(r => r.uncovered).length;

    const rawBySurface = (reach?.surfaces || []).map(s => ({
        surface: s.surface,
        units: { nearby: 0, excluded: 0, excludedByReason: {}, ...s.units },
        lines: s.lines || { reached: 0, covered: 0 },
        sections: chapters.reduce((n, c) => n + c.sections.filter(x => x.surfaces.includes(s.surface)).length, 0),
    }));
    const bySurface = enrichBySurfaceRows(rawBySurface, {
        reach,
        chapters,
        codesDoc,
        docsmapPages: docsmap?.rawPages || null,
        docsMapped: Boolean(reach && docsMapped),
    });

    const surfaceCoverage = computeSurfaceCoverage({
        reach,
        chapters,
        codesDoc,
        docsmapPages: docsmap?.rawPages || null,
        docsMapped: Boolean(reach && docsMapped),
    });
    const factCoverage = computeFactCoverage({
        reach,
        chapters,
        codesDoc,
        docsmapPages: docsmap?.rawPages || null,
        decisions: [...(outline?.decisions || []), ...(docsmap?.decisions || [])],
        docsMapped: Boolean(reach && docsMapped),
    });

    const byUnit = reach?.coverage?.byUnit;
    const pick = m => (m && num(m.total) !== null ? { covered: Math.round(m.covered), total: m.total, pct: m.pct ?? (m.total ? Math.round((Math.round(m.covered) / m.total) * 100) : null) } : null);
    const unitCoverage = docsMapped ? pick(byUnit) : null;
    const cards = buildCards({ reach, docsMapped, docsmap, surfaceCoverage, unitCoverage });
    const rawDocs = reach?.docs;

    const hasOutline = chapters.length > 0;
    const accuracyMetric = docsMapped && rawDocs && num(rawDocs.bound) !== null
        ? (() => {
              const acc = docsAccuracy(rawDocs);
              return {
                  fresh: acc.fresh,
                  checkable: acc.checkable,
                  pct: acc.pct,
                  byState: {
                      fresh: acc.fresh,
                      stale: acc.stale,
                      contradicted: acc.contradicted,
                      unbound: rawDocs.unbound || 0,
                      unverified: rawDocs.unverified || 0,
                  },
                  statements: rawDocs.pieces,
              };
          })()
        : null;

    const metrics = hasOutline || reach || docsmap
        ? {
              docsNotMapped: Boolean(reach) && !docsMapped,
              units: { sections: sectionCount, useCases: useCases.length },
              surfaceCoverage,
              factCoverage,
              docsCoverageByUnit: unitCoverage,
              codeWorthIndexing: reach && num(reach.totals.worthIndexingLines) !== null
                  ? { lines: reach.totals.worthIndexingLines, inScopeLines: reach.totals.inScopeLines ?? 0, underTheHoodLines: reach.totals.underTheHoodLines ?? 0, unreachedSinkLines: reach.totals.unreachedSinkLines ?? 0, basis }
                  : null,
              unitOutcomes: reach
                  ? {
                        mapped: reach.units.filter(u => u.outcome === 'mapped').length,
                        excluded: reach.units.filter(u => u.outcome === 'excluded').length,
                        unconnected: reach.units.filter(u => u.outcome === 'unconnected').length,
                        unmapped: reach.units.filter(u => !['mapped', 'excluded', 'unconnected'].includes(u.outcome)).length,
                    }
                  : null,
              accuracy: accuracyMetric,
              findings: docsmap ? { total: docsmap.findings.length, contradictions: docsmap.contradictions, gaps: docsmap.findings.length - docsmap.contradictions } : null,
              livePages: docsmap ? docsmap.pages.length : null,
              freshness: reach?.freshness || null,
          }
        : null;

    const tabs = [
        { id: 'surfaces', label: 'By surface', built: Boolean(reach), why: reach ? null : `needs data/${slug}.reach.json` },
        { id: 'docs', label: 'Live docs', built: Boolean(docsmap), why: docsmap ? null : `needs data/${slug}.docsmap.json` },
        { id: 'graph', label: 'Fact graph', built: hasOutline, why: hasOutline ? null : `needs outline/${slug}/tool.yml and its chapter files` },
        { id: 'use-cases', label: 'Use cases', built: useCases.length > 0, why: useCases.length ? null : 'the outline has no use cases yet' },
    ];

    // Per-tool repo pins: start from shared repos.yml, then override with this tool's reach.pins so each tool
    // links to its own pinned GitHub commit SHAs without colliding with other tools.
    const repos = {};
    for (const [k, v] of Object.entries(reposDoc)) if (v && v.repo && v.commit) repos[k] = { repo: v.repo, commit: v.commit };
    for (const [k, commit] of Object.entries(reach?.pins || {})) {
        if (typeof commit === 'string' && commit) {
            repos[k] = { repo: repos[k]?.repo || DEFAULT_REPO_GH[k] || `PostHog/${k}`, commit };
        }
    }
    const pin = docsmap?.pin || repos['posthog-com']?.commit || null;
    const pinMeta = [repos.posthog ? `posthog@${repos.posthog.commit.slice(0, 8)}` : null, pin ? `docs@${String(pin).slice(0, 8)}` : null].filter(Boolean).join(' | ') || 'no pins read';

    const toolFacts = {
        tool: { code: toolCode, slug, name: toolName, docs_path: outline?.docs_path ?? regEntry?.docs_path ?? null },
        repos,
        lifecycle: outline?.lifecycle || [],
        chapters,
        use_cases: useCases,
        coverage: unitRows,
    };

    const stats = {
        chapters: chapters.length,
        sections: sectionCount,
        useCases: useCases.length,
        coverageUncovered: uncovered,
        coveragePct: accuracyMetric ? accuracyMetric.pct : (unitCoverage ? unitCoverage.pct : null),
        surfaceCoverage,
        factCoverage,
    };

    const coverage = {
        pin,
        bySurface,
        reachedFromNoSurface: reach?.reachedFromNoSurface || { lines: 0, topFiles: [] },
        files: (reach?.files || [])
            .filter(f => f.worthIndexingLines > f.coveredLines)
            .map(f => ({ repo: f.repo, path: f.path, surfaces: f.surfaces || [], worthIndexingLines: f.worthIndexingLines, coveredLines: f.coveredLines })),
    };

    const clean = {
        toolSlug: slug,
        toolName,
        toolCode,
        freshness: reach?.freshness || null,
        basis,
        docsMapped,
        hasReach: Boolean(reach),
        cards,
        problems,
        tabs,
        pinMeta,
        docsPages: docsmap?.pages || [],
        docsFindingsTotal: docsmap?.findings.length ?? null,
        forcedStructural: docsmap?.forcedStructural ?? null,
        docsKnown,
        surfaces: surfaceOrder,
    };

    return { slug, toolName, toolCode, surfaceOrder, toolFacts, stats, coverage, clean, metrics, tabs, problems };
}

/**
 * Build the whole payload and page from one docmap root. Pure apart from the reader and the final write.
 * Discovers every tool under `outline/<slug>/tool.yml` (falling back to `surveys` when none exist yet).
 * Returns { payload, html, problems, tabs, opened }.
 *
 * `allowEmptyUseCases` / `allowIncompleteOutline` are strictly for minimal unit-test fixtures that omit
 * use cases or procedures on purpose; real runs leave both false so all 4 completeness gates are enforced.
 */
export function buildCleanRun({
    docmapRoot,
    outDir = null,
    reader = createRootReader(docmapRoot),
    allowIncompleteOutline = false,
    allowEmptyUseCases = false,
    sharded = false,
} = {}) {
    const sharedProblems = [];
    const publicTools = loadPublicTools(reader, sharedProblems);
    const reposDoc = readYaml(reader, 'repos.yml', sharedProblems, 'repo pins for source links and the pin line') || {};

    const discoveredSlugs = reader
        .listSubdirs('outline')
        .filter(slug => reader.exists(`outline/${slug}/tool.yml`));

    // Preserve deterministic order: surveys first if present, then remaining slugs in public-tools.yml order.
    const publicOrder = new Map(publicTools.map((t, i) => [t.slug, i]));
    const toolSlugs = discoveredSlugs.length
        ? [...discoveredSlugs].sort((a, b) => {
              if (a === DEFAULT_TOOL) return -1;
              if (b === DEFAULT_TOOL) return 1;
              return (publicOrder.get(a) ?? 999) - (publicOrder.get(b) ?? 999) || a.localeCompare(b);
          })
        : [DEFAULT_TOOL];

    const bundles = toolSlugs.map(slug =>
        buildToolCleanBundle({ slug, reader, publicTools, reposDoc, allowIncompleteOutline, allowEmptyUseCases })
    );
    const primary = bundles.find(b => b.slug === DEFAULT_TOOL) || bundles[0];

    const problems = [...sharedProblems, ...bundles.flatMap(b => b.problems)];
    const metricsBySlug = {};
    const codeBySlug = {};
    const toolsBySlug = {};
    const allSurfaces = [];
    const seenSurfaces = new Set();

    for (const b of bundles) {
        if (b.metrics) metricsBySlug[b.slug] = b.metrics;
        if (b.toolCode) codeBySlug[b.slug] = b.toolCode;
        toolsBySlug[b.slug] = {
            toolFacts: b.toolFacts,
            stats: b.stats,
            coverage: b.coverage,
            clean: b.clean,
        };
        for (const s of b.surfaceOrder) {
            if (!seenSurfaces.has(s)) {
                seenSurfaces.add(s);
                allSurfaces.push(s);
            }
        }
    }

    const registryTools = publicTools.length
        ? publicTools
        : bundles.map(b => ({ slug: b.slug, name: b.toolName, docs_path: b.toolFacts.tool.docs_path ?? null, status: null }));

    // Ensure every indexed tool appears in the registry even if absent from public-tools.yml
    const regSlugs = new Set(registryTools.map(t => t.slug));
    for (const b of bundles) {
        if (!regSlugs.has(b.slug)) {
            registryTools.push({ slug: b.slug, name: b.toolName, docs_path: b.toolFacts.tool.docs_path ?? null, status: null });
        }
    }

    const catalogTools = registryTools.map(t => ({ ...t, code: codeBySlug[t.slug] || null }));
    const toolCatalog = catalogTools.map(t => ({
        ...t,
        active: Boolean(metricsBySlug[t.slug]),
        coveragePct: toolsBySlug[t.slug]?.stats?.coveragePct ?? null,
    }));
    const leaderboard = buildLeaderboard(catalogTools, metricsBySlug);
    const leaderboardCards = bundles.length > 1 ? buildAggregateLeaderboardCards(bundles) : primary.clean.cards;

    const payload = {
        mode: 'clean',
        defaultToolSlug: primary.slug,
        registries: { tools: registryTools, surfaces: allSurfaces, tags: [] },
        toolCatalog,
        leaderboard,
        leaderboardCards,
        toolsBySlug,
        // Keep primary tool top-level aliases for backwards compatibility with existing tests & consumers
        toolFacts: primary.toolFacts,
        surveysStats: primary.stats,
        coverage: primary.coverage,
        skillsCatalog: null,
        clean: {
            ...primary.clean,
            problems,
        },
    };

    if (sharded) {
        // Sharded static site: small shell + lazy JSON shards, no monolithic index.html.
        if (!outDir) throw new Error('buildCleanRun: sharded output needs an outDir');
        const site = writeStaticSite(payload, outDir);
        return { payload, html: null, site, problems, tabs: primary.tabs, opened: reader.opened };
    }
    const html = renderMockHtml(payload);
    if (outDir) {
        fs.mkdirSync(outDir, { recursive: true });
        fs.rmSync(path.join(outDir, 'skills'), { recursive: true, force: true });
        fs.writeFileSync(path.join(outDir, 'index.html'), html);
    }
    return { payload, html, problems, tabs: primary.tabs, opened: reader.opened };
}

/** Plain-language lines for the console, one per thing that is missing or odd. */
export function describeRun(result, root) {
    const lines = [`[clean run] root ${root}`];
    const tools = Object.keys(result.payload.toolsBySlug || {});
    lines.push(`[clean run] indexed tools (${tools.length}): ${tools.join(', ')}`);
    for (const slug of tools) {
        const b = result.payload.toolsBySlug[slug];
        lines.push(`[clean run] [${slug}] reach basis: ${b.clean.basis ?? 'no reach report'} | cards: ${b.clean.cards.map(c => `${c.label} = ${c.val}`).join(' | ')}`);
    }
    for (const p of result.problems) lines.push(`[clean run] ${p.kind}: ${p.file}: ${p.why}`);
    return lines;
}
