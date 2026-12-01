import fs from 'node:fs';
import path from 'node:path';

/**
 * Builds a small docmap root for the clean-run tests, at one of three moments:
 *   'a'  tool 1 unfinished: a tool.yml that lists a chapter file which is not there yet, no data folder
 *   'b'  outline complete, reach report written with basis "none" and no docs map
 *   'c'  everything present: reach report with basis "docsmap" and the docs map, with the newer fields
 *   'd'  as 'c' but an older reach report and docs map: no ceilings, no byFactLines, no withFactAbout, no reachedLines,
 *        no groups, no searched/candidates/tool, no forced-structural count
 */
export const MOMENTS = ['a', 'b', 'c', 'd'];

const put = (root, rel, text) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
};

const REPOS = `posthog:
  repo: PostHog/posthog
  commit: 97bf79d0cc3bed5e7815b677d9ed5cdcd7cf075d
posthog-js:
  repo: PostHog/posthog-js
  commit: 6ef60e8d3caf5ac58d0e7d83cf1e394155b414fc
posthog-com:
  repo: PostHog/posthog.com
  commit: df6dfd15f13f31223ba3e00e1a267ffcf026d047
`;

const PUBLIC = `site:
  repo: PostHog/posthog.com
  commit: df6dfd15f13f31223ba3e00e1a267ffcf026d047
tools:
  - slug: surveys
    name: Surveys
    docs_path: /docs/surveys
    status: unknown
  - slug: session-replay
    name: Session Replay
    docs_path: /docs/session-replay
    status: unknown
`;

const TOOL = chapters => `tool:
  code: SV
  name: Surveys
docs_path: /docs/surveys
lifecycle:
  - Create a survey
chapters:
${chapters.map(c => `  - ${c}`).join('\n')}
use_cases:
  - key: uc-first-survey
    goal: Get a first survey live
    home: sv-create
    path:
      - sv-create
      - sv-show
`;

const CH_MAIN = `key: ch-main
title: Main
status: stable
prereqs: []
intro: Creating and showing surveys.
sections:
  - key: sv-create
    title: Create a survey
    kind: action
    status: stable
    prereqs: []
    summary: Make a survey in the app.
    procedures:
      - code: SV-API-PR-01
        surface: api
        surface_code: API
        goal: Create a survey through the REST API.
        entry: POST /api/projects/{project_id}/surveys/
        facts:
          - sv-create#1
          - sv-create#2
        steps:
          - text: Send POST with a survey name and at least one question.
            facts:
              - sv-create#1
          - text: Keep the survey name at or under 400 characters.
            facts:
              - sv-create#2
    refs:
      - repo: posthog
        path: products/surveys/backend/api.py
        symbol: SurveyViewSet.create
        claim_type: fact
        claim: Creating a survey needs a name and at least one question.
      - repo: posthog
        path: products/surveys/backend/models.py
        symbol: Survey.name
        claim_type: fact
        claim: A survey name is at most 400 characters.
  - key: sv-show
    title: Show a survey
    kind: action
    status: stable
    prereqs:
      - sv-create
    summary: Display a survey to people.
    procedures:
      - code: SV-WEB-PR-01
        surface: sdk:web
        surface_code: WEB
        goal: Render a survey inline with the JavaScript Web SDK.
        entry: posthog.renderSurvey(surveyId, selector)
        facts:
          - sv-show#1
        steps:
          - text: Call posthog.renderSurvey(surveyId, selector) to mount the survey inline.
            facts:
              - sv-show#1
    refs:
      - repo: posthog-js
        path: packages/browser/src/posthog-core.ts
        symbol: PostHog.renderSurvey
        claim_type: fact
        claim: posthog.renderSurvey(surveyId, selector) renders a survey inline.
`;

const UNITS = [
    { id: 'api:surveysCreate', kind: 'api', surface: 'api', outcome: 'mapped', section: 'sv-create', coverage: 'covered', covered: true },
    { id: 'field:Survey.name', kind: 'field', surface: 'api', outcome: 'mapped', section: 'sv-create', coverage: 'nearby', covered: false },
    { id: 'api:desktopFeedbackCreate', kind: 'api', surface: 'api', outcome: 'excluded', section: null, coverage: null, covered: null },
    { id: 'sdk:posthog-js:PostHog.renderSurvey', kind: 'sdk', surface: 'sdk:web', outcome: 'mapped', section: 'sv-show', coverage: 'none', covered: false },
    { id: 'sdk:posthog-js:PostHogSurveys.constructor', kind: 'sdk', surface: 'sdk:web', outcome: 'excluded', section: null, coverage: null, covered: null },
    { id: 'sdk:posthog-js:PostHogSurveys.dispose', kind: 'sdk', surface: 'sdk:web', outcome: 'excluded', section: null, coverage: null, covered: null },
    { id: 'ui:scene:Survey', kind: 'ui', surface: 'ui', outcome: 'unconnected', section: null, coverage: 'none', covered: false },
    { id: 'ui:panel:Targeting', kind: 'ui', surface: 'ui', outcome: 'unmapped', section: null, coverage: 'none', covered: false },
];

function reach(basis, legacy = false) {
    const mapped = basis === 'docsmap';
    return {
        tool: 'surveys',
        pins: {},
        basis,
        factBasis: 'facts',
        totals: { inScopeLines: 1000, worthIndexingLines: 600, underTheHoodLines: 400, unreachedSinkLines: 0 },
        units: UNITS.map((u, i) => {
            const v = mapped ? u : { ...u, coverage: null, covered: null };
            return legacy ? v : { ...v, reachedLines: 100 + i * 10 };
        }),
        facts: [
            { id: 'sv-create#1', section: 'sv-create', repo: 'posthog', path: 'products/surveys/backend/api.py', symbol: 'SurveyViewSet.create', surfaces: ['api'], docsCovered: mapped, pieces: mapped ? 2 : 0 },
            { id: 'sv-create#2', section: 'sv-create', repo: 'posthog', path: 'products/surveys/backend/models.py', symbol: 'Survey.name', surfaces: ['api'], docsCovered: false, pieces: 0 },
            { id: 'sv-show#1', section: 'sv-show', repo: 'posthog-js', path: 'packages/browser/src/posthog-core.ts', symbol: 'PostHog.renderSurvey', surfaces: ['sdk:web'], docsCovered: false, pieces: 0 },
        ],
        files: [],
        surfaces: [
            { surface: 'sdk:web', units: { total: 1, mapped: 1, unmapped: 0, unconnected: 0, covered: 0, nearby: 0, withFactAbout: 1, excluded: 2, excludedByReason: { internal: 2 } }, lines: { reached: 100, covered: 0, ceiling: 100, pinned: 40, documented: 0 } },
            { surface: 'api', units: { total: 2, mapped: 2, unmapped: 0, unconnected: 0, covered: 1, nearby: 1, withFactAbout: 2, excluded: 1, excludedByReason: { 'other-tool': 1 } }, lines: { reached: 300, covered: 79.6, ceiling: 250, pinned: 120, documented: 30 } },
            { surface: 'ui', units: { total: 2, mapped: 0, unmapped: 1, unconnected: 1, covered: 0, nearby: 0, withFactAbout: 0, excluded: 0, excludedByReason: {} }, lines: { reached: 200, covered: 0, ceiling: 0, pinned: 0, documented: 0 } },
        ].map(s => {
            if (!legacy) return s;
            const { withFactAbout, ...units } = s.units;
            const { ceiling, pinned, documented, ...lines } = s.lines;
            return { ...s, units, lines: { ...lines, covered: Math.round(lines.covered) } };
        }),
        reachedFromNoSurface: { lines: 0, topFiles: [] },
        coverage: mapped
            ? legacy
                ? { byUnit: { covered: 1, nearby: 1, total: 5, pct: 20 }, byLines: { covered: 80, total: 600, pct: 13 } }
                : { byUnit: { covered: 1, nearby: 1, total: 5, pct: 20, withFactAbout: 3 }, byLines: { covered: 79.6, total: 600, pct: 13, ceilingPct: 58 }, byLinesOwned: { covered: 10, total: 600, pct: 2 }, byFactLines: { documented: 30, pinned: 160, total: 600, pctOfCode: 5, pctOfPinned: 19 } }
            : null,
        docs: mapped ? { pieces: 12, bound: 4, fresh: 3, stale: 0, contradicted: 1, unbound: 3, structural: 5, unverified: 0, accuracyPct: 75 } : null,
    };
}

const DOCSMAP = makeDocsmap(false);
const DOCSMAP_LEGACY = makeDocsmap(true);

function makeDocsmap(legacy) {
  return {
    tool: 'surveys',
    pins: { 'posthog-com': 'df6dfd15f13f31223ba3e00e1a267ffcf026d047' },
    pages: [
        {
            page: '/docs/surveys/creating-surveys',
            source: 'contents/docs/surveys/creating-surveys.mdx',
            live: true,
            groups: legacy ? [] : [
                { id: 'g1', level: 'use-case', target: 'uc-first-survey', from: 'creating-surveys#p1', to: 'creating-surveys#p2', parent: null },
                { id: 'g2', level: 'procedure', target: 'sv-create', from: 'creating-surveys#p1', to: 'creating-surveys#p2', parent: 'g1' },
            ],
            pieces: [
                { id: 'creating-surveys#p1', kind: 'paragraph', text: 'A survey name can be any length.', state: 'contradicted', outcome: 'bound', facts: ['sv-create#2'], group: legacy ? undefined : 'g2' },
                { id: 'creating-surveys#p2', kind: 'paragraph', text: 'Every survey needs a question.', state: 'fresh', outcome: 'bound', facts: ['sv-create#1'], group: legacy ? undefined : 'g2' },
                { id: 'creating-surveys#p3', kind: 'paragraph', text: 'Surveys can be translated into many languages.', state: 'unbound', outcome: 'unbound', facts: [] },
                { id: 'creating-surveys#p4', kind: 'frontmatter', text: 'title: Creating surveys', state: 'structural', outcome: 'structural', facts: [] },
            ],
        },
        {
            page: '/docs/surveys/installation',
            source: 'contents/docs/surveys/installation.mdx',
            live: true,
            groups: [],
            pieces: [
                { id: 'installation#p1', kind: 'paragraph', text: 'Add the SDK first.', state: 'fresh', outcome: 'bound', facts: ['sv-create#1'] },
                { id: 'installation#p2', kind: 'paragraph', text: 'Then call renderSurvey.', state: 'fresh', outcome: 'bound', facts: ['sv-create#1'] },
            ],
        },
    ],
    findings: [
        { page: '/docs/surveys/creating-surveys', piece: 'creating-surveys#p3', kind: 'ia-gap', why: 'The IA has no fact about translations of survey text.', facts: [], ...(legacy ? {} : { searched: ['survey translation', 'languages'], candidates: ['sv-show#1'] }) },
        ...(legacy ? [] : [{ page: '/docs/surveys/installation', piece: 'installation#p1', kind: 'other-tool', why: 'This is about installing the SDK, which belongs to another tool.', facts: [], tool: 'session-replay' }]),
        { page: '/docs/surveys/creating-surveys', piece: 'creating-surveys#p1', kind: 'contradiction', why: 'The docs say any length but the model caps the name at 400 characters.', facts: ['sv-create#2'] },
    ],
    totals: legacy ? { pages: 2, pieces: 6 } : { pages: 2, pieces: 6, structuralForced: 2 },
  };
}

/** Writes the root for a moment into `dir` (created if needed) and returns `dir`. */
export function makeDocmapRoot(dir, moment) {
    if (!MOMENTS.includes(moment)) throw new Error(`unknown moment ${moment}`);
    fs.mkdirSync(dir, { recursive: true });
    put(dir, 'public-tools.yml', PUBLIC);
    put(dir, 'repos.yml', REPOS);
    if (moment === 'a') {
        put(dir, 'outline/surveys/tool.yml', TOOL(['ch-main', 'ch-later']));
        put(dir, 'outline/surveys/ch-main.yml', CH_MAIN);
        return dir;
    }
    put(dir, 'outline/surveys/tool.yml', TOOL(['ch-main']));
    put(dir, 'outline/surveys/ch-main.yml', CH_MAIN);
    put(dir, 'data/surveys.reach.json', reach(moment === 'c' || moment === 'd' ? 'docsmap' : 'none', moment === 'd'));
    if (moment === 'c') put(dir, 'data/surveys.docsmap.json', DOCSMAP);
    if (moment === 'd') put(dir, 'data/surveys.docsmap.json', DOCSMAP_LEGACY);
    return dir;
}
