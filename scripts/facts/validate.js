const KEBAB_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SURFACE_RE = /^[a-z][a-z0-9]*(?:[-:][a-z0-9]+)*$/;

// Keys renamed in facts schema v5 (product -> tool). Rejected anywhere in a facts document.
export const RENAMED_KEYS = {
    product: 'tool',
    products: 'tools',
};

export const CUT_LEGACY_FIELDS = [
    'surface_kind',
    'surface_kinds',
    'client',
    'clients',
    'applies',
    'cross_product',
    'cross_tool',
    'names',
    'friction',
];

const EXCLUDED_REASONS = new Set(['internal', 'read-only', 'unused', 'other-tool']);

export const FACTS_SCHEMA_VERSION = 5;

// Pins into docs are circular (docs pinned against docs), so they are refused in any repo.
const REFUSED_PIN_PREFIXES = ['contents/docs/', 'contents/tutorials/', 'docs/onboarding/'];

/**
 * A marketing pin is a wording pin on a non-docs part of posthog.com.
 * It carries claim_type "marketing" and an exact quote, and has no AST symbol.
 */
export function isMarketingPin(ref) {
    return ref?.repo === 'posthog-com' && ref?.claim_type === 'marketing';
}

/**
 * Return why a pin is refused, or null when it is allowed.
 * posthog-com pins are allowed except under contents/docs/ and contents/tutorials/.
 * The posthog repo's docs/onboarding/ stays refused.
 */
export function refusedPinReason(ref) {
    const p = String(ref?.path || '');
    const prefix = REFUSED_PIN_PREFIXES.find(x => p.startsWith(x));
    return prefix ? `pin under ${prefix} is circular (docs against docs)` : null;
}

/**
 * SDK flavor of a code location, from the repo and, for posthog-js, the package folder.
 * Returns null for any repo that is not an SDK repo. Nothing else is read from a path.
 */
export function deriveSdkFlavor({ repo = '', path = '' } = {}) {
    if (repo === 'posthog-ios') return 'sdk:ios';
    if (repo === 'posthog-android') return 'sdk:android';
    if (repo === 'posthog-flutter') return 'sdk:flutter';
    if (repo === 'posthog-python') return 'sdk:python';
    if (repo === 'posthog-go') return 'sdk:go';
    if (repo === 'posthog-rs') return 'sdk:rust';
    if (repo === 'posthog-kmp') return 'sdk:kmp';
    if (repo === 'posthog-js') {
        if (/^packages\/react-native(-plugin)?\//.test(path)) return 'sdk:react-native';
        if (/^packages\/node\//.test(path)) return 'sdk:node';
        return 'sdk:web';
    }
    return null;
}

/**
 * The surface of a unit, from its kind (the rule in docmap/tools/surfaces.mjs).
 * Surfaces are sdk flavors, api, mcp and ui only. A surface is never derived from where a file lives.
 * The build reads each unit's surface from the reach report; this mirrors the rule for callers that have a kind.
 */
export function deriveSurface({ repo = '', path = '', kind = '' } = {}) {
    if (kind === 'ui') return 'ui';
    if (kind === 'api' || kind === 'field') return 'api';
    if (kind === 'mcp') return 'mcp';
    if (kind === 'sdk' || kind === 'event' || kind === '') {
        const flavor = deriveSdkFlavor({ repo, path });
        if (flavor) return flavor;
    }
    throw new Error(`Cannot derive surface for repo="${repo}" path="${path}" kind="${kind}"`);
}

/**
 * Validate disjoint closed registries for tools, surfaces, and orthogonal tags.
 */
export function validateRegistries(registries) {
    if (!registries || typeof registries !== 'object') {
        throw new Error('Registries must be an object');
    }

    if ('products' in registries) {
        throw new Error('Registries key "products" was renamed to "tools"');
    }
    const { tools = [], surfaces = [], tags = [] } = registries;
    if (!Array.isArray(tools) || !tools.length) {
        throw new Error('Registries must declare at least one tool');
    }
    if (!Array.isArray(surfaces) || !surfaces.length) {
        throw new Error('Registries must declare at least one surface');
    }
    if (!Array.isArray(tags) || !tags.length) {
        throw new Error('Registries must declare at least one orthogonal tag');
    }

    const forbidden = new Set();
    const seenSlugs = new Set();
    const seenCodes = new Set();
    for (const p of tools) {
        if (!KEBAB_RE.test(p.slug || '')) {
            throw new Error(`Tool slug "${p.slug}" must be kebab-case`);
        }
        if (seenSlugs.has(p.slug)) throw new Error(`Duplicate tool slug "${p.slug}" in registries`);
        seenSlugs.add(p.slug);
        if (typeof p.name !== 'string' || !p.name.trim()) {
            throw new Error(`Tool "${p.slug}" needs a name`);
        }
        if ('docs_path' in p && p.docs_path !== null && !(typeof p.docs_path === 'string' && p.docs_path.startsWith('/'))) {
            throw new Error(`Tool "${p.slug}" docs_path must be null or a path starting with "/"`);
        }
        if ('status' in p && (typeof p.status !== 'string' || !p.status.trim())) {
            throw new Error(`Tool "${p.slug}" status must be a non-empty string`);
        }
        if (p.code !== undefined) {
            if (!/^[A-Z]{2,5}$/.test(p.code)) throw new Error(`Tool "${p.slug}" code "${p.code}" must be 2-5 capital letters`);
            if (seenCodes.has(p.code)) throw new Error(`Duplicate tool code "${p.code}" in registries`);
            seenCodes.add(p.code);
            // Only tools with an assigned code claim identifiers. A tag may name another public tool
            // (for example the feature-flags tag in Surveys) without being an identifier clash.
            forbidden.add(p.slug);
            forbidden.add(String(p.code).toLowerCase());
        }
    }
    if ('tools_source' in registries) {
        const src = registries.tools_source;
        if (!src || typeof src.file !== 'string' || typeof src.site_commit !== 'string' || !src.site_commit) {
            throw new Error('tools_source must record the list file and the site commit it came from');
        }
    }

    for (const s of surfaces) {
        if (['service', 'worker', 'spec'].includes(s)) {
            throw new Error(`"${s}" is not a surface. Surfaces are sdk flavors, api, mcp and ui only`);
        }
        if (!SURFACE_RE.test(s)) {
            throw new Error(`Surface "${s}" must be lowercase kebab/colon format`);
        }
        forbidden.add(s);
        const [, suffix] = s.split(':');
        if (suffix) forbidden.add(suffix);
    }

    const seenTags = new Set();
    for (const tag of tags) {
        if (!KEBAB_RE.test(tag)) {
            throw new Error(`Tag "${tag}" must be kebab-case`);
        }
        if (seenTags.has(tag)) {
            throw new Error(`Duplicate tag "${tag}" in registries`);
        }
        if (forbidden.has(tag)) {
            throw new Error(`Tag "${tag}" overlaps with a tool or surface identifier`);
        }
        seenTags.add(tag);
    }
}

function scanCutFields(value, trail, errors) {
    if (Array.isArray(value)) {
        value.forEach((item, idx) => scanCutFields(item, `${trail}[${idx}]`, errors));
        return;
    }
    if (!value || typeof value !== 'object') return;
    for (const key of Object.keys(value)) {
        if (Object.hasOwn(RENAMED_KEYS, key)) {
            errors.push(`Renamed key "${key}" at ${trail}.${key}: use "${RENAMED_KEYS[key]}"`);
        }
        if (CUT_LEGACY_FIELDS.includes(key)) {
            errors.push(`Forbidden legacy field "${key}" at ${trail}.${key}`);
        }
        scanCutFields(value[key], `${trail}.${key}`, errors);
    }
}

function checkPin(ref, label, errors) {
    const refused = refusedPinReason(ref);
    if (refused) errors.push(`Refused pin on ${label}: ${ref.repo}:${ref.path} (${refused})`);
    if (ref.claim_type === 'marketing' && ref.repo !== 'posthog-com') {
        errors.push(`claim_type "marketing" is valid only on a posthog-com pin, got ${ref.repo}:${ref.path} on ${label}`);
    }
    if (ref.repo === 'posthog-com') {
        if (ref.claim_type !== 'marketing') {
            errors.push(`posthog-com pin on ${label} must carry claim_type "marketing": ${ref.path}`);
        }
        if (typeof ref.quote !== 'string' || !ref.quote.trim()) {
            errors.push(`Marketing pin on ${label} needs a quote: ${ref.path}`);
        }
        if (ref.symbol !== undefined) {
            errors.push(`Marketing pin on ${label} is a wording pin and has no symbol: ${ref.path}`);
        }
    }
}

function detectPrereqCycles(sectionByKey, errors) {
    const state = new Map();
    const visit = (key, chain) => {
        const cur = state.get(key);
        if (cur === 'done') return;
        if (cur === 'visiting') {
            errors.push(`Prerequisite cycle detected: ${[...chain, key].join(' -> ')}`);
            return;
        }
        state.set(key, 'visiting');
        const sec = sectionByKey.get(key);
        if (sec) {
            for (const dep of sec.prereqs || []) {
                if (sectionByKey.has(dep)) visit(dep, [...chain, key]);
            }
        }
        state.set(key, 'done');
    };
    for (const key of sectionByKey.keys()) visit(key, []);
}

/**
 * Validate a converted Phase 1 tool facts document against registries and schema rules.
 */
export function validateToolFacts(doc, registries) {
    const errors = [];
    if (!doc || typeof doc !== 'object') {
        return { ok: false, errors: ['Tool facts document must be an object'] };
    }

    try {
        validateRegistries(registries);
    } catch (err) {
        errors.push(err.message);
    }

    scanCutFields(doc, 'root', errors);

    if (doc.version !== FACTS_SCHEMA_VERSION) {
        errors.push(`Expected version ${FACTS_SCHEMA_VERSION}, got ${JSON.stringify(doc.version)}`);
    }
    if (!doc.tool?.code || !doc.tool?.slug || !doc.tool?.docs_path) {
        errors.push('Tool metadata requires code, slug, and docs_path');
    }

    const allowedSurfaces = new Set(registries?.surfaces || []);
    const allowedTags = new Set(registries?.tags || []);
    const knownRepos = new Set(Object.keys(doc.repos || {}));

    const codes = new Set();
    const recordCode = (code, label) => {
        if (!code || typeof code !== 'string') {
            errors.push(`Missing code on ${label}`);
            return;
        }
        if (codes.has(code)) errors.push(`Duplicate code "${code}" on ${label}`);
        codes.add(code);
    };

    const sectionByKey = new Map();
    for (const ch of doc.chapters || []) {
        recordCode(ch.code, `chapter ${ch.key}`);
        for (const sec of ch.sections || []) {
            recordCode(sec.code, `section ${sec.key}`);
            if (sectionByKey.has(sec.key)) {
                errors.push(`Duplicate section key "${sec.key}"`);
            }
            sectionByKey.set(sec.key, sec);

            for (const tag of sec.tags || []) {
                if (!allowedTags.has(tag)) {
                    errors.push(`Unknown tag "${tag}" on section "${sec.key}"`);
                }
            }
            for (const surface of sec.surfaces || []) {
                if (!allowedSurfaces.has(surface)) {
                    errors.push(`Unknown surface "${surface}" on section "${sec.key}"`);
                }
            }
            if (!Array.isArray(sec.refs) || !sec.refs.length) {
                errors.push(`Section "${sec.key}" needs at least one code ref`);
            }
            for (const ref of sec.refs || []) {
                checkPin(ref, `section "${sec.key}"`, errors);
                if (knownRepos.size && !knownRepos.has(ref.repo)) {
                    errors.push(`Unknown repo "${ref.repo}" on section "${sec.key}"`);
                }
            }
        }
    }

    for (const ch of doc.chapters || []) {
        for (const p of ch.prereqs || []) {
            if (!sectionByKey.has(p)) {
                errors.push(`Unknown chapter prereq "${p}" on "${ch.key}"`);
            }
        }
        for (const sec of ch.sections || []) {
            for (const p of sec.prereqs || []) {
                if (!sectionByKey.has(p)) {
                    errors.push(`Unknown section prereq "${p}" on "${sec.key}"`);
                }
            }
        }
    }
    detectPrereqCycles(sectionByKey, errors);

    for (const dec of doc.decisions || []) {
        recordCode(dec.code, `decision ${dec.code}`);
    }

    for (const uc of doc.use_cases || []) {
        recordCode(uc.code, `use_case ${uc.key}`);
        if (!sectionByKey.has(uc.home)) {
            errors.push(`Use case "${uc.key}" home "${uc.home}" is not a valid section`);
        }
        for (const step of uc.path || []) {
            if (!sectionByKey.has(step)) {
                errors.push(`Use case "${uc.key}" path step "${step}" is not a valid section`);
            }
        }
        for (const ev of uc.evidence || []) {
            checkPin(ev, `use_case "${uc.key}" evidence`, errors);
        }
    }

    const unitIds = new Set();
    for (const row of doc.coverage || []) {
        if (!row.id) {
            errors.push('Coverage row missing id');
            continue;
        }
        if (unitIds.has(row.id)) errors.push(`Duplicate coverage unit "${row.id}"`);
        unitIds.add(row.id);

        if (!allowedSurfaces.has(row.surface)) {
            errors.push(`Unknown coverage surface "${row.surface}" on "${row.id}"`);
        }
        if (row.section) {
            if (!sectionByKey.has(row.section)) {
                errors.push(`Coverage unit "${row.id}" points to unknown section "${row.section}"`);
            }
        } else if (row.excluded) {
            if (!EXCLUDED_REASONS.has(row.excluded)) {
                errors.push(`Invalid exclusion reason "${row.excluded}" on "${row.id}"`);
            }
            if (typeof row.note !== 'string' || row.note.trim().length < 15) {
                errors.push(`Excluded unit "${row.id}" requires a note of at least 15 chars`);
            }
        } else if (row.uncovered === true) {
            // Valid open coverage gap tracked on the /coverage leaderboard.
        } else {
            errors.push(`Coverage unit "${row.id}" is neither mapped, excluded, nor uncovered`);
        }
    }

    return { ok: errors.length === 0, errors };
}
