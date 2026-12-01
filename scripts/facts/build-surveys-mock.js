import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import {
    validateRegistries,
    validateToolFacts,
    FACTS_SCHEMA_VERSION,
    isMarketingPin,
    refusedPinReason,
} from './validate.js';
import { sliceMdxSections } from './mdx-sections.js';
import { resolveSectionMentions } from './mdx-mentions.js';
import { compileSkill } from './compile-skill.js';
import { loadSurveysManualSectionBodies } from './manual-bodies.js';
import { requireSurfaces, coverageRowsFromReach, sectionSurfaces } from './surfaces.js';
import { renderMockHtml } from './render-mock-html.js';
import { buildCleanRun, describeRun } from './clean-run.js';
import { loadRegistries, refreshRegistryFromPublicList } from './registry.js';
import {
    readReachReport,
    reachMetrics,
    computeSurfaceCoverage,
    computeFactCoverage,
    enrichBySurfaceRows,
    buildLeaderboard,
} from './coverage-metrics.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
// FACTS_DOCMAP_ROOT points the build at another docmap folder, for example a temporary one without the reach file.
// When it is set the build runs in clean-run mode (see clean-run.js): every input comes from that folder.
const CLEAN_ROOT = process.env.FACTS_DOCMAP_ROOT || null;
const DOCMAP_ROOT = process.env.FACTS_DOCMAP_ROOT || path.join(REPO_ROOT, 'facts');
const ANNOTATE_ROOT = process.env.FACTS_ANNOTATE_ROOT || '';
const TRIAL_ROOT = process.env.FACTS_TRIAL_ROOT || '';

// Loaded in main() from facts/registries.yml, the single source for tools, surfaces and tags.
let REGISTRIES = null;

const TAG_RULES = [
    {
        tag: 'identity',
        keys: [
            'people-targeting',
            'hosted-query',
            'sdk-reset',
            'person-response-markers',
            'person-last-seen-date',
            'workflow-trigger-marker',
        ],
    },
    {
        tag: 'person-profiles',
        keys: ['people-targeting', 'person-response-markers', 'person-last-seen-date'],
    },
    {
        tag: 'cohorts',
        keys: ['people-targeting', 'response-filters'],
    },
    {
        tag: 'feature-flags',
        keys: ['people-targeting', 'flag-targeting', 'variant-targeting', 'sdk-match'],
    },
    {
        tag: 'events',
        keys: [
            'event-trigger',
            'event-filters',
            'action-trigger',
            'event-shown',
            'event-sent',
            'event-dismissed',
            'event-abandoned',
            'event-metadata',
            'response-keys',
            'partial-response-metadata',
            'event-context',
            'custom-event-properties',
        ],
    },
    {
        tag: 'webhooks',
        keys: ['notifications', 'follow-up'],
    },
    {
        tag: 'localization',
        keys: [
            'base-language',
            'translations',
            'generate-translations',
            'display-language',
            'sdk-live-language',
        ],
    },
    {
        tag: 'ai',
        keys: ['draft-review', 'generate-translations', 'ai-summary', 'ai-headline', 'analyze-ai'],
    },
    {
        tag: 'privacy',
        keys: ['sdk-consent', 'hosted-security', 'sdk-html'],
    },
    {
        tag: 'access-control',
        keys: ['project-access', 'hosted-security'],
    },
];

const DECISIONS = [
    {
        code: 'SV-D-01',
        title: 'Keep cross-SDK condition rules in one section',
        reason: 'Targeting rules and mobile exclusions share one backend contract, while surface tags slice them per SDK skill.',
    },
    {
        code: 'SV-D-02',
        title: 'Allow posthog.com marketing pins, refuse docs pins',
        reason: 'Use case evidence keeps posthog-com marketing wording as claim_type marketing pins with a quote. Pins under contents/docs/ and contents/tutorials/ (posthog-com) and docs/onboarding/ (posthog) stay refused because they are circular. Marketing pins never count toward code coverage.',
    },
    {
        code: 'SV-D-03',
        title: 'Derive surfaces from source paths',
        reason: 'One deterministic surface rule replaces hand-maintained client, applies, and surface_kind lists.',
    },
    {
        code: 'SV-D-04',
        title: 'Model cross-tool hooks as orthogonal tags',
        reason: 'Identity, feature flags, and events slice across Surveys without creating duplicate cross_tool tables.',
    },
];

// Built in main() from REGISTRIES.tools; a tool is active only when it has a facts file and metrics.
let TOOL_CATALOG = [];

function sanitizeRuleText(rule) {
    const raw =
        typeof rule === 'string'
            ? rule
            : rule && typeof rule === 'object'
              ? Object.entries(rule)
                    .map(([k, v]) => `${k}, ${v}`)
                    .join('. ')
              : String(rule ?? '');
    return raw
        .replace(/\u2014|\u2013/g, ', ')
        .replace(/;\s*/g, '. ')
        .replace(/\s+,/g, ',')
        .replace(/\s+/g, ' ')
        .trim();
}

function sanitizeCommandments(commandmentsDoc) {
    const map = commandmentsDoc?.commandments || {};
    const out = {};
    for (const [key, rules] of Object.entries(map)) {
        out[key] = (Array.isArray(rules) ? rules : []).map(sanitizeRuleText).filter(Boolean);
    }
    return out;
}

function tagsForSection(sectionKey) {
    return TAG_RULES.filter(r => r.keys.includes(sectionKey)).map(r => r.tag);
}

function cleanRef(ref) {
    const out = {
        repo: ref.repo,
        path: ref.path,
    };
    if (ref.symbol !== undefined) out.symbol = ref.symbol;
    if (ref.lines) out.lines = ref.lines;
    if (ref.near) out.near = ref.near;
    if (ref.anchor) out.anchor = ref.anchor;
    if (ref.at) out.at = ref.at;
    if (ref.unconverted) out.unconverted = ref.unconverted;
    if (ref.claim_type) out.claim_type = ref.claim_type;
    if (ref.claim) out.claim = ref.claim;
    return out;
}

function splitPrereqs(rawPrereqs = [], codeToKey = new Map()) {
    const prereqs = [];
    const externalPrereqs = [];
    for (const p of rawPrereqs) {
        if (typeof p === 'string' && p.startsWith('pending:')) {
            const [, tool, need] = p.split(':');
            externalPrereqs.push({ tool, need: need?.trim() || p });
        } else {
            prereqs.push(codeToKey.get(p) || p);
        }
    }
    return { prereqs, externalPrereqs };
}

// Read the top-level tool block of a docmap data file. Docmap renamed `product:` to `tool:`.
// The frozen annotate and trial folders are read only for keys that were not renamed
// (page, chapters, sections, coverage rows), so they need no old-name handling here.
function readDocmapTool(raw, label) {
    if (raw?.tool) return raw.tool;
    const hint = raw?.product ? ' (found the old key "product:", regenerate the docmap data)' : '';
    throw new Error(`${label} has no top-level "tool:" block${hint}`);
}

// Use case evidence: keep marketing pins (posthog-com, outside docs and tutorials), label them
// claim_type marketing with a quote, and drop refused docs pins.
function toEvidence(ev) {
    if (refusedPinReason(ev)) return null;
    if (ev?.repo !== 'posthog-com') return ev;
    const out = { ...ev, claim_type: 'marketing' };
    const quote = ev.quote ?? ev.string;
    if (quote !== undefined) out.quote = quote;
    return out;
}

function convertSurveysToFacts(rawSurveys, rawCoverage, reach, sectionBodies = new Map()) {
    const codeToKey = new Map();
    for (const ch of rawSurveys.chapters || []) {
        for (const sec of ch.sections || []) {
            if (sec.code && sec.key) codeToKey.set(sec.code, sec.key);
        }
    }

    // Unit rows and surfaces both come from the reach report.
    const coverage = coverageRowsFromReach(reach, rawCoverage?.rows || rawSurveys.coverage || []);

    // posthog-com stays: marketing pins store the site commit.
    const repos = { ...(rawSurveys.repos || {}) };

    const sectionSurfaceSets = sectionSurfaces(
        (rawSurveys.chapters || []).map(ch => ({ ...ch, sections: (ch.sections || []).map(sec => ({ ...sec, refs: (sec.refs || []).map(cleanRef) })) })),
        reach,
    );
    // Surfaces in the fixed order the report uses: sdk flavors, api, mcp, ui.
    const surfaceOrder = reach.surfaces.map(x => x.surface);
    const sortSurfaces = list => [...list].sort((x, y) => surfaceOrder.indexOf(x) - surfaceOrder.indexOf(y));

    const chapters = (rawSurveys.chapters || []).map(ch => {
        const { prereqs: chPrereqs } = splitPrereqs(ch.prereqs, codeToKey);
        return {
            code: ch.code,
            key: ch.key,
            title: ch.title,
            status: ch.status,
            prereqs: chPrereqs,
            intro: ch.intro,
            sections: (ch.sections || []).map(sec => {
                const { prereqs, externalPrereqs } = splitPrereqs(sec.prereqs, codeToKey);
                const refs = (sec.refs || []).map(cleanRef);
                const boundEntry = sectionBodies.get(sec.code);
                const section = {
                    code: sec.code,
                    key: sec.key,
                    title: sec.title,
                    kind: sec.kind,
                    status: sec.status,
                    prereqs,
                    tags: tagsForSection(sec.key),
                    surfaces: sortSurfaces([...(sectionSurfaceSets.bySection.get(sec.key) || [])]),
                    summary: sec.summary,
                    body: boundEntry?.body || sec.summary,
                    refs,
                };
                if (externalPrereqs.length) section.external_prereqs = externalPrereqs;
                return section;
            }),
        };
    });

    const useCases = (rawSurveys.use_cases || []).map(uc => ({
        code: uc.code,
        key: uc.key,
        goal: uc.goal,
        home: codeToKey.get(uc.home) || uc.home,
        path: (uc.path || []).map(step => codeToKey.get(step) || step),
        evidence: (uc.evidence || []).map(toEvidence).filter(Boolean),
    }));

    const rawTool = readDocmapTool(rawSurveys, 'data/surveys.yml');
    const toolFacts = {
        version: FACTS_SCHEMA_VERSION,
        tool: {
            code: rawTool.code,
            slug: 'surveys',
            name: rawTool.name,
            docs_path: rawTool.docs_path || '/docs/surveys',
        },
        repos,
        lifecycle: rawSurveys.lifecycle,
        decisions: DECISIONS,
        chapters,
        use_cases: useCases,
        coverage,
    };
    const { refs, withoutFact, withoutFactMarketing } = sectionSurfaceSets;
    return { toolFacts, refStats: { refs, withoutFact, withoutFactMarketing } };
}

function buildSymbolIndex(toolFacts, rawUnits) {
    const entries = [];
    const seen = new Set();

    for (const ch of toolFacts.chapters) {
        for (const sec of ch.sections) {
            for (const ref of sec.refs) {
                if (!ref.symbol || isMarketingPin(ref)) continue;
                const key = `${ref.repo}|${ref.path}|${ref.symbol}|${sec.code}`;
                if (seen.has(key)) continue;
                seen.add(key);
                entries.push({
                    repo: ref.repo,
                    path: ref.path,
                    symbol: ref.symbol,
                    sectionCode: sec.code,
                    sectionKey: sec.key,
                });
            }
        }
    }

    const sectionCodeByKey = new Map(
        toolFacts.chapters.flatMap(c => c.sections.map(s => [s.key, s.code])),
    );
    const covSectionByUnit = new Map(
        toolFacts.coverage.filter(r => r.section).map(r => [r.id, r.section]),
    );

    for (const unit of rawUnits || []) {
        const secKey = covSectionByUnit.get(unit.id);
        if (!secKey) continue;
        const secCode = sectionCodeByKey.get(secKey);
        for (const src of unit.sources || [unit]) {
            if (!src.symbol) continue;
            const key = `${src.repo}|${src.path}|${src.symbol}|${secCode}`;
            if (seen.has(key)) continue;
            seen.add(key);
            entries.push({
                repo: src.repo,
                path: src.path,
                symbol: src.symbol,
                sectionCode: secCode,
                sectionKey: secKey,
            });
        }
    }

    return entries;
}

function expandMdxImports(filePath, visited = new Set()) {
    if (!fs.existsSync(filePath) || visited.has(filePath)) return '';
    visited.add(filePath);
    let text = fs.readFileSync(filePath, 'utf8');
    const dir = path.dirname(filePath);
    const importMap = new Map();

    for (const line of text.split('\n')) {
        const m = /^import\s+([A-Z][A-Za-z0-9_]*)\s+from\s+['"]([^'"]+\.(?:md|mdx))['"]/.exec(line.trim());
        if (!m) continue;
        const resolved = path.resolve(dir, m[2]);
        if (fs.existsSync(resolved)) {
            const snippetBody = expandMdxImports(resolved, visited).replace(/^---[\s\S]*?---\s*\n/, '');
            importMap.set(m[1], snippetBody);
        }
    }

    for (const [compName, body] of importMap) {
        text = text.replace(new RegExp(`<${compName}\\s*\\/>`, 'g'), body);
    }
    return text;
}

function loadAllAudits() {
    const dataDir = path.join(ANNOTATE_ROOT, 'docmap/annotate/data');
    const audits = new Map();

    const readAudit = filePath => {
        const parsed = yaml.load(fs.readFileSync(filePath, 'utf8'));
        if (parsed?.page) audits.set(parsed.page, parsed);
    };

    for (const name of ['conditional-questions.yml', 'creating-surveys.yml', 'implementing-custom-surveys.yml']) {
        const p = path.join(dataDir, name);
        if (fs.existsSync(p)) readAudit(p);
    }

    const auditDir = path.join(dataDir, 'audit');
    for (const entry of fs.readdirSync(auditDir)) {
        if (entry.endsWith('.yml')) readAudit(path.join(auditDir, entry));
    }
    return audits;
}

function loadAioTrialSummary() {
    const aioPath = path.join(TRIAL_ROOT, 'data/ai-observability.yml');
    const covPath = path.join(TRIAL_ROOT, 'data/ai-observability.coverage.yml');
    if (!fs.existsSync(aioPath) || !fs.existsSync(covPath)) return null;
    const aio = yaml.load(fs.readFileSync(aioPath, 'utf8'));
    const cov = yaml.load(fs.readFileSync(covPath, 'utf8'));
    const rows = cov?.rows || [];
    const sections = (aio.chapters || []).flatMap(c => c.sections || []);
    return {
        tool: 'AI observability',
        code: 'AIO',
        chapters: (aio.chapters || []).length,
        sections: sections.length,
        claims: sections.reduce((sum, s) => sum + (s.refs || []).length, 0),
        coverageTotal: rows.length,
        coverageMapped: rows.filter(r => r.section).length,
        coverageExcluded: rows.filter(r => r.excluded).length,
    };
}

function extractLinkedSectionCodes(entry) {
    const mapDir = path.join(ANNOTATE_ROOT, 'docmap/annotate/data/map');
    const cands = [
        String(entry.file || '').replace(/\.mdx?$/, '.json').replace(/\//g, '--'),
        `${String(entry.slug || '').replace(/\//g, '--')}.json`,
    ];
    const codes = new Set();
    for (const name of cands) {
        if (!name || name === '.json') continue;
        const p = path.join(mapDir, name);
        if (!fs.existsSync(p)) continue;
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        for (const row of parsed.entries || []) {
            for (const c of row.codes || []) {
                if (/^SV-\d+\.\d+$/.test(c?.code || '')) codes.add(c.code);
            }
            for (const st of row.statements || []) {
                if (/^SV-\d+\.\d+$/.test(st?.code || '')) codes.add(st.code);
            }
        }
        break;
    }
    return [...codes].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function scoreLiveDocs(toolFacts, symbolIndex, reach) {
    const pagesJson = JSON.parse(
        fs.readFileSync(path.join(ANNOTATE_ROOT, 'docmap/annotate/data/map/pages.json'), 'utf8'),
    );
    const audits = loadAllAudits();
    const mdxRoot = path.join(ANNOTATE_ROOT, 'contents/docs/surveys');

    const sectionMetaByCode = new Map(
        toolFacts.chapters.flatMap(c =>
            c.sections.map(s => [s.code, { tags: s.tags, surfaces: s.surfaces, key: s.key }]),
        ),
    );

    const livePages = [];
    const nonPageSummary = { redirects: [], orphanSnippets: [] };

    for (const entry of pagesJson.pages || []) {
        if (entry.kind === 'redirect') {
            nonPageSummary.redirects.push({ page: entry.page, status: entry.live?.status || 301 });
            continue;
        }
        if (entry.kind === 'orphan-snippet') {
            nonPageSummary.orphanSnippets.push({ file: entry.file });
            continue;
        }

        const mdxFile = path.join(mdxRoot, entry.file);
        const expanded = expandMdxImports(mdxFile);
        const rawSections = sliceMdxSections(expanded);
        const mentionRes = resolveSectionMentions(rawSections, symbolIndex);

        const matchedMentions = mentionRes.flatMap(sec =>
            sec.matched.map(m => ({ ...m, heading: sec.title })),
        );
        const unboundMentions = [...new Set(mentionRes.flatMap(sec => sec.unbound))];
        const linkedSectionCodes = extractLinkedSectionCodes(entry);

        const audit = audits.get(entry.page);
        const findings = (audit?.findings || []).map(f => ({
            id: f.id,
            kind: f.kind,
            heading: f.heading,
            quote: f.quote,
            claim: f.claim,
            evidence: (f.evidence || []).map(e => `${e.repo}:${e.file}${e.symbol ? ` (${e.symbol})` : ''}`),
            repair: f.repair?.text || null,
        }));

        const countsByKind = { contradiction: 0, gap: 0, 'needs-review': 0 };
        for (const f of findings) {
            if (countsByKind[f.kind] !== undefined) countsByKind[f.kind] += 1;
        }

        const byState = entry.totals?.byState || {};
        const totalStatements = entry.totals?.statements || 0;
        const fresh = byState.fresh || 0;
        const excluded = byState.excluded || 0;
        const verifiable = Math.max(0, totalStatements - excluded);
        const accuracyPct = verifiable ? Math.round((fresh / verifiable) * 100) : null;

        livePages.push({
            page: entry.page,
            slug: entry.slug,
            file: entry.file,
            title: entry.title,
            totalStatements,
            byState,
            accuracyPct,
            headingSlices: rawSections.map(s => ({
                level: s.level,
                title: s.title,
                startLine: s.startLine,
                endLine: s.endLine,
            })),
            linkedSectionCodes,
            matchedMentions,
            unboundMentions,
            findings,
            countsByKind,
        });
    }

    const totals = {
        livePageCount: livePages.length,
        redirectsCount: nonPageSummary.redirects.length,
        orphanSnippetsCount: nonPageSummary.orphanSnippets.length,
        statements: livePages.reduce((s, p) => s + p.totalStatements, 0),
        byState: ['fresh', 'stale', 'contradicted', 'unbound', 'excluded'].reduce((acc, k) => {
            acc[k] = livePages.reduce((s, p) => s + (p.byState[k] || 0), 0);
            return acc;
        }, {}),
        findingsTotal: livePages.reduce((s, p) => s + p.findings.length, 0),
        findingsByKind: ['contradiction', 'gap', 'needs-review'].reduce((acc, k) => {
            acc[k] = livePages.reduce((s, p) => s + (p.countsByKind[k] || 0), 0);
            return acc;
        }, {}),
        matchedSymbolMentions: livePages.reduce((s, p) => s + p.matchedMentions.length, 0),
        unboundMentions: livePages.reduce((s, p) => s + p.unboundMentions.length, 0),
    };

    const verifiableAll = Math.max(0, totals.statements - totals.byState.excluded);
    totals.accuracyPct = verifiableAll ? Math.round((totals.byState.fresh / verifiableAll) * 100) : null;

    // Rollup by surface: one row per entry of the reach report's surfaces[]. Rows overlap, because a line
    // reached from two surfaces counts in both. Section counts come from the sections' own surfaces.
    const surfaceStats = reach.surfaces.map(r => ({
        surface: r.surface,
        units: r.units,
        lines: r.lines,
        sections: toolFacts.chapters.reduce((n, ch) => n + ch.sections.filter(sec => sec.surfaces.includes(r.surface)).length, 0),
    }));

    // Rollup by orthogonal tag
    const tagStats = {};
    for (const t of REGISTRIES.tags) {
        tagStats[t] = { tag: t, sections: 0, surfaces: new Set(), mdxMatches: 0 };
    }
    for (const ch of toolFacts.chapters) {
        for (const sec of ch.sections) {
            for (const t of sec.tags) {
                if (!tagStats[t]) continue;
                tagStats[t].sections += 1;
                sec.surfaces.forEach(s => tagStats[t].surfaces.add(s));
            }
        }
    }
    for (const page of livePages) {
        for (const m of page.matchedMentions) {
            const meta = sectionMetaByCode.get(m.sectionCode);
            for (const t of meta?.tags || []) {
                if (tagStats[t]) tagStats[t].mdxMatches += 1;
            }
        }
    }

    return {
        pin: pagesJson.pin,
        totals,
        nonPageSummary,
        bySurface: surfaceStats,
        reachedFromNoSurface: reach.reachedFromNoSurface,
        files: reach.files
            .filter(f => f.worthIndexingLines > f.coveredLines)
            .map(f => ({ repo: f.repo, path: f.path, surfaces: f.surfaces, worthIndexingLines: f.worthIndexingLines, coveredLines: f.coveredLines })),
        byTag: Object.values(tagStats).map(t => ({ ...t, surfaces: [...t.surfaces].sort() })),
        pages: livePages.sort((a, b) => b.findings.length - a.findings.length || a.page.localeCompare(b.page)),
        aioSummary: loadAioTrialSummary(),
    };
}

const TAG_DESCRIPTIONS = {
    identity: 'Distinct ID identification, anonymous-to-identified merging, person markers, reset, and hosted prefill.',
    'person-profiles': 'Person properties written on survey events, person-property targeting, and profile persistence.',
    cohorts: 'Cohort membership evaluation in targeting and cohort sync bounds.',
    'feature-flags': 'Linked feature flags, server-side evaluation limits, flag overrides, and SDK flag dependencies.',
    events: 'Survey shown, sent, and dismissed event names, response keys, billing, and partial response metadata.',
    webhooks: 'Survey response webhook triggers, payload fields, and delivery behavior.',
    localization: 'Multi-language survey text, locale matching rules, and translation bounds.',
    ai: 'AI-assisted survey analysis, summarization, and response themes.',
    privacy: 'Masking, opt-out handling, internal IP filtering, anonymous responses, and state clearing.',
    'access-control': 'Project permissions, Survey resource access roles, and survey-linked flag permissions.',
};

const SURVEYS_SPINE_KEYS = [
    'project-access',
    'install-sdk',
    'enable-surveys',
    'create',
    'question-type',
    'question-validation',
    'branching',
    'url-targeting',
    'people-targeting',
    'flag-targeting',
    'event-trigger',
    'wait-period',
    'repeat',
    'response-limit',
    'partial-responses',
    'api-mode',
    'sdk-matching-api',
    'sdk-display',
    'launch',
    'sdk-platforms',
    'event-shown',
    'event-sent',
    'event-dismissed',
    'response-keys',
    'partial-response-metadata',
    'person-response-markers',
    'person-last-seen-date',
    'responses',
    'stats',
];

function countLinesWords(text) {
    const clean = String(text || '');
    return {
        lines: clean ? clean.split('\n').length : 0,
        words: clean.trim() ? clean.trim().split(/\s+/).length : 0,
    };
}

async function main() {
    // Refresh the tool registry from the public list when that file is present; otherwise use the registry as is.
    refreshRegistryFromPublicList(REPO_ROOT, path.join(DOCMAP_ROOT, 'public-tools.yml'));
    REGISTRIES = loadRegistries(REPO_ROOT);
    validateRegistries(REGISTRIES);

    const rawSurveys = yaml.load(fs.readFileSync(path.join(DOCMAP_ROOT, 'data/surveys.yml'), 'utf8'));
    const rawCoverage = yaml.load(fs.readFileSync(path.join(DOCMAP_ROOT, 'data/surveys.coverage.yml'), 'utf8'));
    const rawUnits = yaml.load(fs.readFileSync(path.join(DOCMAP_ROOT, 'data/surveys.units.yml'), 'utf8'));
    const commandments = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'context/commandments.yaml'), 'utf8'));

    // Surfaces come only from the reach report. Without its surface fields the build stops here.
    const reach = readReachReport('surveys', DOCMAP_ROOT);
    requireSurfaces(reach, 'surveys.reach.json');

    const sectionBodies = loadSurveysManualSectionBodies();
    const { toolFacts, refStats } = convertSurveysToFacts(rawSurveys, rawCoverage, reach, sectionBodies);

    const check = validateToolFacts(toolFacts, REGISTRIES);
    if (!check.ok) {
        throw new Error(`Surveys facts validation failed:\n${check.errors.join('\n')}`);
    }

    const factsDir = path.join(REPO_ROOT, 'facts');
    const mockDir = path.join(factsDir, 'out/mock');
    const mockSkillsDir = path.join(mockDir, 'skills');
    fs.rmSync(mockSkillsDir, { recursive: true, force: true });

    fs.mkdirSync(path.join(factsDir, 'tools'), { recursive: true });
    fs.mkdirSync(path.join(factsDir, 'docs-coverage'), { recursive: true });
    fs.mkdirSync(path.join(factsDir, 'out/skills'), { recursive: true });
    fs.mkdirSync(path.join(mockSkillsDir, 'by-tag'), { recursive: true });
    fs.mkdirSync(path.join(mockSkillsDir, 'by-use-case'), { recursive: true });
    fs.mkdirSync(path.join(mockSkillsDir, 'by-procedure'), { recursive: true });
    fs.mkdirSync(path.join(mockSkillsDir, 'by-tool'), { recursive: true });

    fs.writeFileSync(path.join(factsDir, 'repos.yml'), yaml.dump(toolFacts.repos, { lineWidth: 100 }));
    fs.writeFileSync(path.join(factsDir, 'tools/surveys.yml'), yaml.dump(toolFacts, { lineWidth: 120, noRefs: true }));

    const symbolIndex = buildSymbolIndex(toolFacts, rawUnits);
    const coverage = scoreLiveDocs(toolFacts, symbolIndex, reach);

    // Docs coverage metrics come from the docmap reach report + extracted tool facts.
    Object.assign(coverage, reachMetrics(reach));
    const docsMappedMock = Boolean(reach && reach.basis && reach.basis !== 'none' && reach.coverage);
    coverage.surfaceCoverage = computeSurfaceCoverage({
        reach,
        chapters: toolFacts.chapters,
        docsMapped: docsMappedMock,
    });
    coverage.bySurface = enrichBySurfaceRows(coverage.bySurface, {
        reach,
        chapters: toolFacts.chapters,
        docsMapped: docsMappedMock,
    });
    coverage.factCoverage = computeFactCoverage({
        reach,
        chapters: toolFacts.chapters,
        decisions: toolFacts.decisions,
        docsMapped: docsMappedMock,
    });
    coverage.accuracy = {
        fresh: coverage.totals.byState.fresh || 0,
        checkable: coverage.totals.statements - (coverage.totals.byState.excluded || 0),
        pct: coverage.totals.accuracyPct,
    };
    fs.writeFileSync(path.join(factsDir, 'docs-coverage/surveys.json'), JSON.stringify(coverage, null, 2));

    const coverageTagMap = new Map((coverage.byTag || []).map(t => [t.tag, t]));

    const byTag = REGISTRIES.tags.map(tag => {
        const description = TAG_DESCRIPTIONS[tag] || `Rules and bounds for tag ${tag}.`;
        const res = compileSkill({
            toolFacts,
            commandments,
            id: `tag-${tag}`,
            title: `Surveys: tag ${tag}`,
            description,
            selector: { tags: [tag] },
        });
        const href = `skills/by-tag/${tag}.md`;
        fs.writeFileSync(path.join(mockDir, href), res.markdown);
        const covTag = coverageTagMap.get(tag);
        return {
            id: tag,
            title: `Surveys: tag ${tag}`,
            description,
            href,
            sectionCount: res.sectionCodes.length,
            surfaces: covTag?.surfaces || [],
            mdxMatches: covTag?.mdxMatches || 0,
            ...countLinesWords(res.markdown),
        };
    });

    const byUseCase = toolFacts.use_cases.map(uc => {
        const res = compileSkill({
            toolFacts,
            commandments,
            id: uc.key,
            title: uc.goal,
            description: `Use case guide for PostHog Surveys: ${uc.goal}.`,
            selector: { useCases: [uc.key] },
        });
        const href = `skills/by-use-case/${uc.key}.md`;
        fs.writeFileSync(path.join(mockDir, href), res.markdown);
        return {
            id: uc.key,
            code: uc.code,
            title: uc.goal,
            href,
            sectionCount: res.sectionCodes.length,
            ...countLinesWords(res.markdown),
        };
    });

    const byProcedure = [];
    for (const ch of toolFacts.chapters) {
        for (const sec of ch.sections) {
            if (sec.kind !== 'action') continue;
            const res = compileSkill({
                toolFacts,
                commandments,
                id: sec.key,
                title: sec.title,
                description: `${ch.title}: ${sec.title}.`,
                selector: { sections: [sec.key] },
            });
            const href = `skills/by-procedure/${sec.key}.md`;
            fs.writeFileSync(path.join(mockDir, href), res.markdown);
            byProcedure.push({
                id: sec.key,
                code: sec.code,
                title: sec.title,
                chapter: ch.title,
                surfaces: sec.surfaces || [],
                href,
                sectionCount: res.sectionCodes.length,
                ...countLinesWords(res.markdown),
            });
        }
    }

    const surveysToolRes = compileSkill({
        toolFacts,
        commandments,
        id: 'surveys',
        title: 'PostHog Surveys',
        description: 'End-to-end PostHog Surveys lifecycle: installation, creation, targeting, SDK display and API mode, events, response keys, and guardrails.',
        selector: {
            sections: SURVEYS_SPINE_KEYS,
            includeLifecycle: true,
            mainHeading: 'Rules and bounds',
        },
    });
    fs.writeFileSync(path.join(mockSkillsDir, 'by-tool/surveys.md'), surveysToolRes.markdown);
    const surveysToolCounts = countLinesWords(surveysToolRes.markdown);

    const activeSlugs = new Set(['surveys'].filter(slug => fs.existsSync(path.join(factsDir, 'tools', `${slug}.yml`))));
    TOOL_CATALOG = REGISTRIES.tools.map(t => ({
        slug: t.slug,
        name: t.name,
        code: t.code || null,
        docs_path: t.docs_path ?? null,
        status: t.status ?? null,
        active: activeSlugs.has(t.slug),
    }));

    const byTool = TOOL_CATALOG.map(p => (
        p.active
            ? {
                ...p,
                href: 'skills/by-tool/surveys.md',
                sectionCount: surveysToolRes.sectionCodes.length,
                ...surveysToolCounts,
            }
            : {
                ...p,
                href: null,
                sectionCount: 0,
                lines: 0,
                words: 0,
            }
    ));

    const skillsCatalog = { byTag, byUseCase, byProcedure, byTool };

    const skillSpecs = [
        {
            id: 'surveys-web',
            title: 'Surveys for Web (JS SDK)',
            description: 'Add and configure PostHog Surveys in web apps from pinned SDK and API facts.',
            selector: {
                useCases: ['uc-get-a-first-survey-live', 'uc-collect-open-feedback'],
                sections: ['sdk-on-loaded', 'sdk-display', 'event-shown', 'event-sent'],
                surface: 'sdk:web',
            },
        },
        {
            id: 'surveys-flutter',
            title: 'Surveys for Flutter',
            description: 'Install and display PostHog Surveys in Flutter apps from pinned Dart and Android/iOS facts.',
            selector: {
                useCases: ['uc-get-a-first-survey-live'],
                sections: ['sdk-switch', 'sdk-native-ui', 'sdk-flutter-context', 'sdk-flutter-close'],
                surface: 'sdk:flutter',
            },
        },
        {
            id: 'tag-identity',
            title: 'Surveys identity slice (tag: identity)',
            description: 'Everything in Surveys touching user identification, person markers, reset, and hosted prefill.',
            selector: { tags: ['identity'] },
        },
    ];

    const compiledSkills = skillSpecs.map(spec => {
        const res = compileSkill({
            toolFacts,
            commandments,
            id: spec.id,
            title: spec.title,
            description: spec.description,
            selector: spec.selector,
        });
        const outDir = path.join(factsDir, 'out/skills', spec.id);
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'SKILL.md'), res.markdown);
        return { ...res, useCases: spec.selector.useCases || [] };
    });

    fs.writeFileSync(
        path.join(factsDir, 'out/skills/index.json'),
        JSON.stringify(compiledSkills.map(({ markdown, ...rest }) => rest), null, 2),
    );

    const sections = toolFacts.chapters.flatMap(c => c.sections);
    const coverageMapped = toolFacts.coverage.filter(r => r.section).length;
    const coverageExcluded = toolFacts.coverage.filter(r => r.excluded).length;
    const coverageUncovered = toolFacts.coverage.filter(r => r.uncovered).length;
    const coverageAccounted = coverageMapped + coverageExcluded;
    const surveysStats = {
        chapters: toolFacts.chapters.length,
        sections: sections.length,
        useCases: toolFacts.use_cases.length,
        coverageTotal: toolFacts.coverage.length,
        coverageMapped,
        coverageExcluded,
        coverageUncovered,
        coverageAccounted,
        coveragePct: toolFacts.coverage.length ? Math.round((coverageAccounted / toolFacts.coverage.length) * 100) : null,
        tagsUsed: new Set(sections.flatMap(s => s.tags)).size,
    };

    const uiToolFacts = {
        ...toolFacts,
        chapters: toolFacts.chapters.map(ch => ({
            ...ch,
            sections: ch.sections.map(({ body, ...rest }) => rest),
        })),
    };

    const checkableStatements = coverage.totals.statements - (coverage.totals.byState.excluded || 0);
    const leaderboard = buildLeaderboard(REGISTRIES.tools, {
        surveys: {
            units: {
                covered: surveysStats.coverageAccounted,
                total: surveysStats.coverageTotal,
                pct: surveysStats.coveragePct,
                uncovered: surveysStats.coverageUncovered,
                sections: surveysStats.sections,
                useCases: surveysStats.useCases,
            },
            accuracy: {
                fresh: coverage.totals.byState.fresh || 0,
                checkable: checkableStatements,
                pct: coverage.totals.accuracyPct,
                byState: coverage.totals.byState,
                statements: coverage.totals.statements,
            },
            findings: {
                total: coverage.totals.findingsTotal,
                contradictions: coverage.totals.findingsByKind.contradiction || 0,
                gaps: coverage.totals.findingsByKind.gap || 0,
            },
            livePages: coverage.totals.livePageCount,
            surfaceCoverage: coverage.surfaceCoverage,
            factCoverage: coverage.factCoverage,
            docsCoverageByUnit: coverage.docsCoverageByUnit,
            docsCoverageByLines: coverage.docsCoverageByLines,
            codeWorthIndexing: coverage.codeWorthIndexing,
            unitOutcomes: coverage.unitOutcomes,
        },
    });

    const html = renderMockHtml({
        registries: REGISTRIES,
        toolCatalog: TOOL_CATALOG,
        leaderboard,
        toolFacts: uiToolFacts,
        surveysStats,
        coverage,
        skillsCatalog,
    });
    fs.writeFileSync(path.join(mockDir, 'index.html'), html);

    console.log(
        JSON.stringify(
            {
                ok: true,
                surveysStats,
                sectionRefs: refStats,
                surfaces: coverage.bySurface.map(x => ({ surface: x.surface, units: x.units.total, sections: x.sections })),
                liveDocs: coverage.totals,
                catalogTools: TOOL_CATALOG.length,
                docsCoverageByUnit: coverage.docsCoverageByUnit,
                docsCoverageByLines: coverage.docsCoverageByLines,
                codeWorthIndexing: coverage.codeWorthIndexing,
                unitOutcomes: coverage.unitOutcomes,
                activeTools: TOOL_CATALOG.filter(p => p.active).length,
                rawSkills: {
                    byTag: byTag.length,
                    byUseCase: byUseCase.length,
                    byProcedure: byProcedure.length,
                    byTool: byTool.filter(p => p.active).length,
                    totalWritten: byTag.length + byUseCase.length + byProcedure.length + byTool.filter(p => p.active).length,
                },
            },
            null,
            2,
        ),
    );
}

function runClean() {
    if (!fs.existsSync(CLEAN_ROOT) || !fs.statSync(CLEAN_ROOT).isDirectory()) {
        console.error(`[clean run] FACTS_DOCMAP_ROOT ${CLEAN_ROOT} does not exist or is not a folder`);
        process.exit(1);
    }
    const outDir = process.env.FACTS_CLEAN_OUT_DIR || path.join(REPO_ROOT, 'facts/out/mock');
    const result = buildCleanRun({ docmapRoot: CLEAN_ROOT, outDir });
    for (const line of describeRun(result, CLEAN_ROOT)) console.log(line);
    console.log(`[clean run] wrote ${path.join(outDir, 'index.html')}`);
}

if (CLEAN_ROOT) {
    try {
        runClean();
    } catch (err) {
        console.error(err);
        process.exit(1);
    }
} else main().catch(err => {
    console.error(err);
    process.exit(1);
});
