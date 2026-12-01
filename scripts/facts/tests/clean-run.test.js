import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildCleanRun, createRootReader, validateToolCompleteness } from '../clean-run.js';
import {
    DOCS_ACCURACY_TIP,
    OPEN_FINDINGS_TIP,
    PUBLIC_SURFACES_TIP,
    UNIT_COVERAGE_TIP,
} from '../coverage-metrics.js';
import { makeDocmapRoot } from './fixtures/make-docmap-root.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-run-test-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

const stub = () =>
    new Proxy(function () {}, {
        get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'classList' ? { toggle() {}, add() {}, remove() {} } : k === 'style' ? {} : stub()),
        set: () => true,
        apply: () => stub(),
    });

function headerLabels(theadHtml) {
    return [...theadHtml.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(m =>
        m[1].replace(/<span class="tip-wrap[\s\S]*$/, '').replace(/<[^>]+>/g, '').trim()
    );
}

function page(html) {
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    const ctx = vm.createContext({
        document: stub(),
        window: { location: { hash: '' }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
        localStorage: { getItem: () => null, setItem() {} },
        URLSearchParams,
        console,
        history: {},
        navigator: {},
    });
    vm.runInContext(script, ctx);
    return {
        board: vm.runInContext('renderLeaderboardView()', ctx),
        boardSorted(sort) {
            vm.runInContext(`state.leaderboardSort = ${JSON.stringify(sort)}; state.view = 'leaderboard'`, ctx);
            return vm.runInContext('renderLeaderboardView()', ctx);
        },
        tab(id) {
            vm.runInContext(`state.toolTab = ${JSON.stringify(id)}; state.view = 'tool'`, ctx);
            return vm.runInContext('renderToolView()', ctx);
        },
    };
}

// Records every path any fs read function is asked for while the build runs.
function buildRecorded(moment) {
    const root = makeDocmapRoot(path.join(TMP, `root-${moment}-${Math.random().toString(36).slice(2)}`), moment);
    const outDir = path.join(TMP, `out-${moment}-${Math.random().toString(36).slice(2)}`);
    const seen = [];
    const spies = ['readFileSync', 'readdirSync', 'existsSync', 'statSync'].map(fn => {
        const orig = fs[fn];
        return vi.spyOn(fs, fn).mockImplementation((p, ...rest) => {
            seen.push(String(p));
            return orig.call(fs, p, ...rest);
        });
    });
    let result;
    try {
        result = buildCleanRun({ docmapRoot: root, outDir });
    } finally {
        spies.forEach(s => s.mockRestore());
    }
    return { root, outDir, seen, result };
}

describe('clean-run build at the three moments', () => {
    it('(a) tool 1 unfinished: names the missing files, builds the tabs it can, exits clean', () => {
        const { result, outDir } = buildRecorded('a');
        const files = result.problems.map(p => p.file);
        expect(files).toContain('outline/surveys/ch-later.yml');
        expect(files).toContain('data/surveys.reach.json');
        expect(files).toContain('data/surveys.docsmap.json');
        expect(result.tabs.find(t => t.id === 'graph').built).toBe(true);
        expect(result.tabs.find(t => t.id === 'surfaces').built).toBe(false);
        expect(result.tabs.find(t => t.id === 'docs').built).toBe(false);
        expect(fs.existsSync(path.join(outDir, 'index.html'))).toBe(true);
        const p = page(result.html);
        expect(p.board).toContain('This run is not finished.');
        expect(p.board).toContain('data/surveys.reach.json');
        expect(p.tab('graph')).toContain('Creating a survey needs a name');
        expect(p.tab('graph')).toContain('docs coverage unknown');
        expect(p.tab('surfaces')).toContain('needs data/surveys.reach.json');
        expect(p.tab('docs')).toContain('needs data/surveys.docsmap.json');
    });

    it('(b) reach with basis none: coverage cards say docs not mapped yet, no percent', () => {
        const { result } = buildRecorded('b');
        expect(result.payload.clean.basis).toBe('none');
        const p = page(result.html);
        const cards = [...p.board.matchAll(/data-card="(\w+)"[\s\S]*?<\/div><\/div>|data-card="(\w+)"[\s\S]*?(?=<div class="kpi-card"|<\/div><div class="lemon-table-card)/g)].map(m => m[0]);
        const byId = id => result.payload.clean.cards.find(c => c.id === id);
        expect(byId('accuracy').val).toBe('docs not mapped yet');
        expect(byId('surface').val).toBe('docs not mapped yet');
        expect(byId('unit').val).toBe('docs not mapped yet');
        expect(byId('fact')).toBeUndefined();
        expect(byId('lines')).toBeUndefined();
        expect(p.board).toContain('docs not mapped yet');
        expect(p.board).not.toContain('Facts documented');
        expect(p.board).not.toContain('Docs coverage by lines');
        expect(p.board).not.toMatch(/kpi-val"[^>]*>\d+%/);
        expect(cards.length).toBeGreaterThan(0);
        const surf = p.tab('surfaces');
        expect(headerLabels(/<thead>[\s\S]*?<\/thead>/.exec(surf)[0])).toEqual([
            'Surface',
            'Public surfaces',
            'Unit coverage',
            'Uncovered examples',
        ]);
        expect(surf).toContain('docs not mapped yet');
        expect(result.problems.some(x => x.kind === 'basis')).toBe(true);
    });

    it('(c) everything present: cards, table columns, Live docs rows, fact graph', () => {
        const { result } = buildRecorded('c');
        expect(result.problems).toEqual([]);
        expect(result.payload.clean.cards.map(x => x.id)).toEqual(['accuracy', 'surface', 'unit', 'findings']);
        const c = id => result.payload.clean.cards.find(x => x.id === id);
        // Public surfaces: 1 of 3 (`surveysCreate` covered; `scene:Survey` and `PostHog.renderSurvey` uncovered; `panel:Targeting` & `field:Survey.name` excluded)
        expect(c('surface').val).toBe('33%');
        expect(c('surface').compact).toBe('(1 / 3)');
        expect(c('surface').breakdown).toBe('API 1/1 · UI 0/1 · SDK 0/1');
        expect(c('surface').notes).toEqual([PUBLIC_SURFACES_TIP]);
        expect(c('symbols')).toBeUndefined();
        // Unit coverage: 1 of 5 in-scope code units covered by live docs (`reach.coverage.byUnit`)
        expect(c('unit').val).toBe('20%');
        expect(c('unit').compact).toBe('(1 / 5)');
        expect(c('unit').notes).toEqual([UNIT_COVERAGE_TIP]);
        expect(c('fact')).toBeUndefined();
        expect(c('lines')).toBeUndefined();
        expect(JSON.stringify(result.payload)).not.toContain('byLinesOwned');
        // 3 fresh of 7 checkable (4 bound + 3 unbound): unbound pieces count against accuracy.
        expect(c('accuracy').val).toBe('43%');
        expect(c('accuracy').contra).toBe(1);
        expect(c('accuracy').notes).toEqual([DOCS_ACCURACY_TIP]);
        expect(c('findings').val).toBe('3');
        expect(c('findings').notes).toEqual([OPEN_FINDINGS_TIP]);

        const p = page(result.html);
        expect(p.board).not.toContain('Docs coverage by lines');
        expect(p.board).not.toContain('Facts documented');
        expect(p.board).not.toContain('Code symbols');
        expect(p.board).toContain('Docs accuracy');
        expect(p.board).toContain('Public surfaces');
        expect(p.board).toContain('Unit coverage');
        expect(p.board).toContain('Public surfaces = API endpoints, MCP tools, public SDK methods, and top-level UI scenes/settings');
        expect(p.board).toContain('Logs retain data for 30 days');
        expect(p.board).toContain('logs-query MCP tool');
        expect(p.board).toContain('SurveyViewSet.create()');
        expect(p.board).toContain('solo_pct');
        expect(p.board).toContain('(1 / 3)');
        expect(p.board).toContain('(1 / 5)');
        expect(p.board).toContain('API 1/1 · UI 0/1 · SDK 0/1');
        expect(p.board).not.toContain('MCP 0/0');
        expect(p.board).toContain('&middot; 1 contra');
        expect(p.board).toContain('(3 / 7)');
        expect([...p.board.matchAll(/data-card="(\w+)"/g)].map(m => m[1])).toEqual(['tools', 'accuracy', 'surface', 'unit', 'findings']);

        const lbHead = /<thead>[\s\S]*?<\/thead>/.exec(p.board)[0];
        const lbCols = headerLabels(lbHead);
        expect(lbCols).toEqual(['#', 'Tool', 'Docs accuracy', 'Public surfaces', 'Unit coverage', 'Findings', 'Status']);
        expect(lbHead).toContain('Logs retain data for 30 days');
        expect(lbHead).toContain('logs-query MCP tool');
        expect(lbHead).toContain('SurveyViewSet.create()');
        expect(lbHead).toContain('solo_pct');
        expect(lbHead).not.toMatch(/[\u2013\u2014]/);

        const surf = p.tab('surfaces');
        expect([...surf.matchAll(/data-card="(\w+)"/g)].map(m => m[1])).toEqual(['accuracy', 'surface', 'unit', 'findings']);
        expect(surf).not.toContain('Facts documented');
        expect(surf).not.toContain('Docs coverage by lines');
        expect(surf).toContain('Logs retain data for 30 days');
        expect(surf).toContain('logs-query MCP tool');
        expect(surf).toContain('SurveyViewSet.create()');
        expect(surf).toContain('solo_pct');
        const head = /<thead>[\s\S]*?<\/thead>/.exec(surf)[0];
        const cols = headerLabels(head);
        expect(cols).toEqual(['Surface', 'Public surfaces', 'Unit coverage', 'Uncovered examples']);
        expect(head).toContain('class="tip-btn"');
        expect(head).not.toMatch(/[\u2013\u2014]/);
        for (const noisy of [
            'Code symbols',
            'Mapped to a section',
            'Covered by docs',
            'Next to a documented fact',
            'Left out on purpose',
            'Symbols with a fact about them',
            'Lines reached from this surface',
            'Lines docs are tied to',
            'Lines facts point at',
            'Files with lines not covered by docs',
        ]) {
            expect(surf).not.toContain(noisy);
        }
        // api is 1/1 (100%) public surfaces -> All covered; sdk:web has PostHog.renderSurvey uncovered; ui has scene:Survey uncovered (panel:Targeting excluded).
        expect(surf).toContain('All covered');
        expect(surf).toContain('PostHog.renderSurvey');
        expect(surf).toContain('scene:Survey');
        expect(surf).not.toContain('panel:Targeting');
        expect(surf).toContain('2 / 2');

        const docs = p.tab('docs');
        const rows = [...docs.matchAll(/<tr data-page="([^"]+)">([\s\S]*?)<\/tr>/g)].map(m => [m[1], [...m[2].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(x => x[1])]);
        expect(rows).toEqual([
            ['/docs/surveys/creating-surveys', ['/docs/surveys/creating-surveys', '4', '2', '1', '1', '1', '2']],
            ['/docs/surveys/installation', ['/docs/surveys/installation', '2', '2', '2', '0', '0', '1']],
        ]);
        // Contradictions come first, each with its piece text and why.
        expect(docs.indexOf('A survey name can be any length.')).toBeLessThan(docs.indexOf('Surveys can be translated'));
        expect(docs).toContain('Why: The docs say any length');

        // Groups: use case, then the procedure inside it with its bound pieces.
        const g1 = docs.indexOf('data-group="g1"');
        const g2 = docs.indexOf('data-group="g2"');
        expect(g1).toBeGreaterThan(-1);
        expect(g2).toBeGreaterThan(g1);
        expect(docs).toContain('uc-first-survey');
        expect(docs.slice(g2)).toContain('Every survey needs a question.');
        expect(docs).toContain('Searched: <span class="mono">survey translation</span>, <span class="mono">languages</span>');
        expect(docs).toContain('Candidate facts: sv-show#1');
        expect(docs).toContain('<span class="tag mono">session-replay</span>');
        expect(docs).toContain('2 pieces were marked structural by force');

        const graph = p.tab('graph');
        expect(graph).toContain('data-docs="covered"');
        expect(graph).toContain('data-docs="none"');
        expect(graph).toContain('Survey.name');

        const uc = p.tab('use-cases');
        expect(uc).toContain('Get a first survey live');
        expect(uc).toContain('Give me this as a skill');
        expect(uc).toContain('data-inspect-fact=');
        expect(uc).not.toContain('.md');

        // Docs accuracy bar uses checkable pieces (7), not total statements (12), so 3/7 fills ~42.86% green.
        expect(p.board).toContain('class="b-fresh" style="width:42.86%"');
        // By surface renders progress bars for Public surfaces and Unit coverage.
        expect(surf).toContain('class="bar"');
        // Top copy lives inside compact ? tooltips instead of multi-paragraph scene-sub blocks.
        expect(p.board).toContain('class="tip-btn"');
        expect(p.board).not.toContain('class="scene-sub"');
    });

    it('(d) an older reach report and docs map still build and show no new-field text', () => {
        const { result } = buildRecorded('d');
        expect(result.problems).toEqual([]);
        const c = id => result.payload.clean.cards.find(x => x.id === id);
        expect(c('accuracy').val).toBe('43%');
        expect(c('surface').val).toBe('33%');
        expect(c('unit').val).toBe('20%');
        expect(c('fact')).toBeUndefined();
        expect(c('symbols')).toBeUndefined();
        expect(c('lines')).toBeUndefined();
        const p = page(result.html);
        const surf = p.tab('surfaces');
        expect(surf).not.toContain('data-card="symbols"');
        expect(surf).not.toContain('Facts documented');
        expect(surf).toContain('Docs accuracy');
        expect(surf).toContain('Public surfaces');
        expect(surf).toContain('Unit coverage');
        expect(surf).toContain('Uncovered examples');
        expect(surf).toContain('All covered');
        expect(surf).not.toContain('Code symbols');
        expect(surf).not.toContain('(reaches');
        const docs = p.tab('docs');
        expect(docs).not.toContain('data-group=');
        expect(docs).not.toContain('Searched:');
        expect(docs).not.toContain('Candidate facts:');
        expect(docs).not.toContain('marked structural by force');
        expect(docs).toContain('Why: The docs say any length');
    });

    it('a surface with no units shows no ceiling words and a reach report without byFactLines still computes surface & unit coverage', () => {
        const root = makeDocmapRoot(path.join(TMP, 'partial'), 'c');
        const file = path.join(root, 'data/surveys.reach.json');
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        delete r.coverage.byLines.ceilingPct;
        delete r.coverage.byUnit.withFactAbout;
        delete r.coverage.byFactLines;
        fs.writeFileSync(file, JSON.stringify(r));
        const result = buildCleanRun({ docmapRoot: root });
        const surfCard = result.payload.clean.cards.find(x => x.id === 'surface');
        const unitCard = result.payload.clean.cards.find(x => x.id === 'unit');
        expect(surfCard.val).toBe('33%');
        expect(unitCard.val).toBe('20%');
        expect(result.payload.clean.cards.find(x => x.id === 'fact')).toBeUndefined();
        expect(result.payload.clean.cards.find(x => x.id === 'lines')).toBeUndefined();
    });

    it.each(['a', 'b', 'c', 'd'])('moment %s reads nothing outside the docmap root and shows no skills or predecessor material', moment => {
        const { root, outDir, seen, result } = buildRecorded(moment);
        const allowed = [root, outDir];
        const outside = seen.filter(p => !allowed.some(a => p === a || p.startsWith(a + path.sep)) && !p.includes('node_modules') && !p.startsWith('node:'));
        const predecessors = seen.filter(p => /posthog\.com-docmap|docmap-annotate|docmap-trial|docs-manual|commandments|registries\.yml/.test(p));
        expect(predecessors).toEqual([]);
        expect(outside).toEqual([]);
        expect(result.opened.every(p => p.startsWith(root))).toBe(true);
        expect(result.opened.length).toBeGreaterThan(0);
        expect(seen.some(p => p.startsWith(root))).toBe(true);
        const p = page(result.html);
        expect(p.board).not.toContain('Browse skills');
        expect(p.tab('surfaces') + p.tab('graph')).not.toContain('Open raw skill');
        expect(fs.existsSync(path.join(outDir, 'skills'))).toBe(false);
        expect(result.html).not.toContain('How these numbers are built');
        expect(result.html).not.toContain('Phase 1');
        expect(result.html).not.toContain('context-mill / facts');
    });

    it('names the app Derived Knowledge and shows ia-gap findings as doc-gap without changing the data key', () => {
        const { result } = buildRecorded('c');
        expect(result.html).toContain('<title>PostHog Derived Knowledge: docs coverage and skills</title>');
        expect(result.html).toContain('<span>PostHog Derived Knowledge</span>');
        expect(result.html).toContain("['Derived Knowledge', '#leaderboard']");
        expect(result.html).not.toContain('Docs IA');
        const docs = page(result.html).tab('docs');
        expect(docs).toContain('<div class="finding ia-gap">');
        expect(docs).toContain('>doc-gap</span>');
        expect(docs).not.toContain('>ia-gap</span>');
    });

    it('excludes unverified pieces from the accuracy denominator while reporting them separately', () => {
        const root = makeDocmapRoot(path.join(TMP, 'unverified'), 'c');
        const file = path.join(root, 'data/surveys.reach.json');
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        r.docs.unverified = 5;
        r.docs.pieces += 5;
        fs.writeFileSync(file, JSON.stringify(r));
        const result = buildCleanRun({ docmapRoot: root });
        const accCard = result.payload.clean.cards.find(x => x.id === 'accuracy');
        // Still 3 / 7 = 43% (5 unverified pieces excluded from denominator, shown separately)
        expect(accCard.val).toBe('43%');
        expect(accCard.compact).toContain('5 unverified');
        expect(accCard.notes).toEqual([DOCS_ACCURACY_TIP]);
        const p = page(result.html);
        expect(p.board).toContain('(3 / 7) fresh · 5 unverified');
    });

    it('renders podium rank badges and commits-behind freshness in the leaderboard status cell', () => {
        const root = makeDocmapRoot(path.join(TMP, 'podium-freshness'), 'c');
        const file = path.join(root, 'data/surveys.reach.json');
        const r = JSON.parse(fs.readFileSync(file, 'utf8'));
        r.freshness = {
            commitsBehind: 7,
            byRepo: [{ repo: 'posthog', pinned: 'abc1234', behind: 5 }, { repo: 'posthog-com', pinned: 'def5678', behind: 2 }],
        };
        fs.writeFileSync(file, JSON.stringify(r));
        const result = buildCleanRun({ docmapRoot: root });
        const p = page(result.html);
        expect(p.board).toContain('class="row-clickable podium-1"');
        expect(p.board).toContain('class="rank-badge rank-1"');
        expect(p.board).toContain('#1');
        expect(p.board).toContain('7 commits behind');
        expect(p.board).toContain('posthog: 5 behind');
    });

    it('the reader refuses a path outside its root', () => {
        const root = makeDocmapRoot(path.join(TMP, 'guard'), 'a');
        const reader = createRootReader(root);
        expect(() => reader.readText('../elsewhere.yml')).toThrow(/outside the docmap root/);
    });

    it('aggregates Docs accuracy, Public surfaces, and Unit coverage across multiple tools and ranks by Docs accuracy', () => {
        const root = makeDocmapRoot(path.join(TMP, 'multi-tool'), 'c');
        // Add a second indexed tool (`session-replay`) with higher Docs accuracy (100% vs 43%)
        fs.mkdirSync(path.join(root, 'outline/session-replay'), { recursive: true });
        fs.writeFileSync(
            path.join(root, 'outline/session-replay/tool.yml'),
            'tool:\n  code: SR\n  name: Session Replay\ndocs_path: /docs/session-replay\nchapters:\n  - ch-sr\nuse_cases:\n  - code: UC-1\n    key: uc-start-replay\n    goal: Start session recording\n    home: sr-init\n    path:\n      - sr-init\n'
        );
        fs.writeFileSync(
            path.join(root, 'outline/session-replay/ch-sr.yml'),
            'key: ch-sr\ntitle: Replay\nsections:\n  - key: sr-init\n    title: Init\n    procedures:\n      - code: SR-WEB-PR-01\n        surface: sdk:web\n        surface_code: WEB\n        goal: Start session recording in the web SDK.\n        facts:\n          - SR-WEB-F-0001\n        steps:\n          - text: Call startRecording in posthog-js.\n            facts:\n              - SR-WEB-F-0001\n    refs:\n      - code: SR-WEB-F-0001\n        surface: WEB\n        repo: posthog-js\n        path: src/replay.ts\n        symbol: startRecording\n        claim: Starts session recording.\n      - code: SR-UI-F-0001\n        surface: UI\n        repo: posthog\n        path: frontend/replay.tsx\n        symbol: ReplayScene\n        claim: Opens replay player.\n'
        );
        fs.writeFileSync(
            path.join(root, 'data/session-replay.codes.yml'),
            'live:\n  SR-0: ch-sr\n  SR-0.1: sr-init\n  SR-WEB-F-0001: f:web:1\n  SR-UI-F-0001: f:ui:1\n  SR-API-F-0001: f:api:1\n'
        );
        fs.writeFileSync(
            path.join(root, 'data/session-replay.reach.json'),
            JSON.stringify({
                tool: 'session-replay',
                pins: {},
                basis: 'docsmap',
                factBasis: 'facts',
                totals: { inScopeLines: 200, worthIndexingLines: 150, underTheHoodLines: 50, unreachedSinkLines: 0 },
                units: [{ id: 'sdk:startRecording', kind: 'sdk', surface: 'sdk:web', outcome: 'mapped', section: 'sr-init', coverage: 'covered', covered: true }],
                facts: [
                    { id: 'sr-init#1', deweyCode: 'SR-WEB-F-0001', section: 'sr-init', surfaces: ['sdk:web'], docsCovered: true, pieces: 1 },
                    { id: 'sr-init#2', deweyCode: 'SR-UI-F-0001', section: 'sr-init', surfaces: ['ui'], docsCovered: true, pieces: 1 },
                ],
                files: [],
                surfaces: [
                    { surface: 'ui', units: { total: 1, mapped: 1, unmapped: 0, unconnected: 0, covered: 1, excluded: 0 }, lines: { reached: 50, covered: 50 } },
                    { surface: 'api', units: { total: 1, mapped: 1, unmapped: 0, unconnected: 0, covered: 0, excluded: 0 }, lines: { reached: 50, covered: 0 } },
                    { surface: 'sdk:web', units: { total: 1, mapped: 1, unmapped: 0, unconnected: 0, covered: 1, excluded: 0 }, lines: { reached: 50, covered: 50 } },
                ],
                reachedFromNoSurface: { lines: 0, topFiles: [] },
                coverage: { byUnit: { covered: 1, total: 1, pct: 100 }, byLines: { covered: 100, total: 150, pct: 67 } },
                docs: { pieces: 2, bound: 2, fresh: 2, stale: 0, contradicted: 0, unbound: 0, structural: 0, unverified: 0 },
            })
        );
        fs.writeFileSync(
            path.join(root, 'data/session-replay.docsmap.json'),
            JSON.stringify({
                tool: 'session-replay',
                pins: {},
                pages: [
                    {
                        page: '/docs/session-replay/installation',
                        source: 'contents/docs/session-replay/installation.mdx',
                        live: true,
                        pieces: [
                            { id: 'sr#p1', kind: 'paragraph', text: 'Call startRecording.', state: 'fresh', facts: ['sr-init#1'] },
                            { id: 'sr#p2', kind: 'paragraph', text: 'Open ReplayScene.', state: 'stale', facts: ['sr-init#2'] },
                        ],
                    },
                ],
                findings: [],
                totals: { pages: 1, pieces: 2 },
            })
        );

        const result = buildCleanRun({ docmapRoot: root });
        expect(result.problems).toEqual([]);
        // Session Replay (100% accuracy) ranks #1 ahead of Surveys (43% accuracy)
        expect(result.payload.leaderboard.map(r => r.slug)).toEqual(['session-replay', 'surveys']);
        expect(result.payload.leaderboardCards.map(c => c.id)).toEqual(['accuracy', 'surface', 'unit', 'findings']);
        const agg = id => result.payload.leaderboardCards.find(c => c.id === id);
        expect(agg('accuracy').val).toBe('56%');
        // Combined Public surfaces: Surveys 1/3 + Session Replay 2/2 (`startRecording`, `ReplayScene`) = 3/5 (60%)
        expect(agg('surface').val).toBe('60%');
        expect(agg('surface').compact).toBe('(3 / 5)');
        expect(agg('surface').breakdown).toBe('API 1/1 · UI 1/2 · SDK 1/2');
        expect(agg('symbols')).toBeUndefined();
        // Combined Unit coverage: Surveys 1/5 + Session Replay 1/1 = 2/6 (33%)
        expect(agg('unit').val).toBe('33%');
        expect(agg('unit').compact).toBe('(2 / 6)');
        expect(agg('fact')).toBeUndefined();
        expect(agg('lines')).toBeUndefined();
        const p = page(result.html);
        expect(p.board).not.toContain('Facts documented');
        expect(p.board).not.toContain('Docs coverage by lines');
        expect(p.board).toContain('contra-inline zero');
        expect(p.board).toContain('&middot; 0 contra');
        expect(p.board).toContain('contra-inline nonzero');
        expect(p.board).toContain('&middot; 1 contra');
        // #1 row (session-replay) shows Docs accuracy (100%) in the first metric cell before Public surfaces (100%) and Unit coverage (100%);
        // #2 row (surveys) shows Docs accuracy (43%) in the first metric cell before Public surfaces (33%) and Unit coverage (20%).
        const srRow = /<tr[^>]*data-tool-row="session-replay"[\s\S]*?<\/tr>/.exec(p.board)[0];
        const svRow = /<tr[^>]*data-tool-row="surveys"[\s\S]*?<\/tr>/.exec(p.board)[0];
        expect(srRow).toContain('data-rank="1"');
        expect(svRow).toContain('data-rank="2"');
        expect([...svRow.matchAll(/class="metric-pct">([^<]+)</g)].map(m => m[1])).toEqual(['43%', '33%', '20%']);
        const byFindings = p.boardSorted('findings');
        expect([...byFindings.matchAll(/data-tool-row="([^"]+)"/g)].map(m => m[1])).toEqual(['surveys', 'session-replay']);
        const byUnit = p.boardSorted('unit');
        expect([...byUnit.matchAll(/data-tool-row="([^"]+)"/g)].map(m => m[1])).toEqual(['session-replay', 'surveys']);
    });

    it('renders self-contained in-DOM Live Docs reader without /docs/* iframe, anchors 100% of pieces, and syncs bidirectionally', () => {
        const root = makeDocmapRoot(path.join(TMP, 'live-docs-reader'), 'c');
        fs.writeFileSync(
            path.join(root, 'data/surveys.docsmap.json'),
            JSON.stringify({
                tool: 'surveys',
                pins: { 'posthog-com': 'abc12345' },
                pages: [
                    {
                        page: '/docs/surveys/installation/python',
                        source: 'contents/docs/surveys/installation/python.mdx',
                        live: true,
                        pieces: [
                            { id: 'py#p0', kind: 'frontmatter', state: 'structural', text: '---\ntitle: Python surveys installation\n---' },
                            { id: 'py#p1', kind: 'import', state: 'structural', text: "import { Steps, Step } from 'components/Docs/Steps'" },
                            { id: 'py#p2', kind: 'heading', state: 'structural', text: '## Install SDK' },
                            { id: 'py#p3', kind: 'paragraph', state: 'fresh', text: 'Use **project token** `<ph_project_token>` with [Python SDK](/docs/libraries/python).', facts: ['sv-create#1'] },
                            { id: 'py#p4', kind: 'list_item', state: 'fresh', text: '- Enable surveys in config' },
                            { id: 'py#p5', kind: 'list_item', state: 'unbound', text: '- Configure polling interval' },
                            { id: 'py#p6', kind: 'heading', state: 'structural', text: '| Option | Default |\n| --- | --- |' },
                            { id: 'py#p7', kind: 'table_row', state: 'fresh', text: '| `surveys` | `true` |' },
                            { id: 'py#p8', kind: 'table_row', state: 'contradicted', text: '| `timeout` | `999s` |', why: 'Code default is 10s' },
                            { id: 'py#p9', kind: 'code', state: 'fresh', text: '```python\nfrom posthog import Posthog\nclient = Posthog("<ph_project_token>")\n```' },
                            { id: 'py#p10', kind: 'jsx', state: 'unverified', text: '<ProductScreenshot imageLight="https://example.com/shot.png" alt="Python setup screenshot" />' },
                            { id: 'py#p11', kind: 'jsx', state: 'structural', text: '<Step title="Verify setup" badge="required">' },
                            { id: 'py#p12', kind: 'jsx', state: 'structural', text: '</Step>' },
                        ],
                    },
                ],
                findings: [],
                totals: { pages: 1, pieces: 13 },
            })
        );

        const result = buildCleanRun({ docmapRoot: root });
        expect(result.problems).toEqual([]);
        expect(result.html).not.toContain('<iframe');
        expect(result.html).not.toContain('id="live-doc-frame"');

        // Minimal interactive DOM harness to verify full anchoring and two-way sync
        const makeEl = (tag, attrs = {}, text = '') => {
            const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
            const listeners = {};
            const children = [];
            let htmlVal = '';
            const el = {
                tagName: tag.toUpperCase(),
                textContent: text,
                scrollTop: 0,
                style: {},
                classList: {
                    add: (...cs) => cs.forEach(c => c && classes.add(c)),
                    remove: (...cs) => cs.forEach(c => classes.delete(c)),
                    toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
                    contains: c => classes.has(c),
                },
                getAttribute: k => (k === 'class' ? [...classes].join(' ') : (attrs[k] ?? null)),
                setAttribute: (k, v) => { attrs[k] = String(v); },
                hasAttribute: k => (k === 'class' ? classes.size > 0 : Object.prototype.hasOwnProperty.call(attrs, k)),
                addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
                dispatch: (ev, payload = {}) => (listeners[ev] || []).forEach(fn => fn({ target: el, stopPropagation() {}, preventDefault() {}, ...payload })),
                closest: sel => {
                    for (const part of sel.split(',').map(s => s.trim())) {
                        if (part === 'a' && el.tagName === 'A') return el;
                        const attrM = /^\[([a-z0-9-]+)\]$/i.exec(part);
                        if (attrM && el.hasAttribute(attrM[1])) return el;
                    }
                    return null;
                },
                contains: node => node === el || children.includes(node),
                getBoundingClientRect: () => ({ top: 100, bottom: 132, left: 24, right: 680, width: 656, height: 32 }),
                scrollTo: ({ top }) => { el.scrollTop = top; },
                get innerHTML() { return htmlVal; },
                set innerHTML(v) {
                    htmlVal = String(v);
                    children.length = 0;
                    const tagRe = /<(h[1-4]|p|li|tr|div|figure|blockquote)\b([^>]*)>/gi;
                    let m;
                    while ((m = tagRe.exec(htmlVal)) !== null) {
                        const a = {};
                        for (const am of m[2].matchAll(/([a-z0-9-]+)="([^"]*)"/gi)) {
                            a[am[1]] = am[2].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
                        }
                        if (a['data-bind-id'] || a['data-cm-sec-head'] || (a.class && a.class.includes('live-bind-card')) || a['data-live-filter']) {
                            children.push(makeEl(m[1], a));
                        }
                    }
                },
                querySelectorAll: sel => {
                    if (sel === '[data-cm-sec-head], [data-bind-id]') return children.filter(c => c.hasAttribute('data-cm-sec-head') || c.hasAttribute('data-bind-id'));
                    if (sel === '.live-bind-card') return children.filter(c => c.classList.contains('live-bind-card'));
                    if (sel === '[data-live-filter]') return children.filter(c => c.hasAttribute('data-live-filter'));
                    if (sel === '[data-select-fact]' || sel === '[data-select-sec]') return [];
                    if (sel.startsWith('.cm-')) {
                        const want = sel.split(',').map(s => s.trim().slice(1));
                        return children.filter(c => want.some(w => c.classList.contains(w)));
                    }
                    return [];
                },
                querySelector: sel => {
                    if (sel.startsWith('.live-bind-card.')) {
                        const cls = sel.slice('.live-bind-card.'.length);
                        return children.find(c => c.classList.contains('live-bind-card') && c.classList.contains(cls)) || null;
                    }
                    return null;
                },
                _children: children,
            };
            return el;
        };

        const elsById = {
            'nav-leaderboard': makeEl('button'),
            'nav-skills': makeEl('button'),
            'sidebar-indexed-count': makeEl('span'),
            'sidebar-tools': makeEl('div'),
            'pin-meta': makeEl('div'),
            breadcrumbs: makeEl('div'),
            app: makeEl('main'),
            'drawer-root': makeEl('div'),
            'live-doc-root': makeEl('div'),
            'theme-toggle': makeEl('button'),
            'theme-label': makeEl('span'),
        };

        const syncSubIds = htmlStr => {
            for (const id of ['live-doc-reader', 'live-hover-pill', 'live-panel-head', 'live-panel-list', 'live-anchor-stat', 'live-doc-close', 'live-doc-select']) {
                const m = new RegExp(`<([a-z0-9]+)[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)(?=<aside|<div class="live-hover-pill"|$)`, 'i').exec(htmlStr);
                if (m && !elsById[id]) {
                    const sub = makeEl(m[1], { id });
                    if (id === 'live-doc-reader') sub.innerHTML = htmlStr;
                    elsById[id] = sub;
                }
            }
        };

        const origRootSet = Object.getOwnPropertyDescriptor(elsById['live-doc-root'], 'innerHTML');
        Object.defineProperty(elsById['live-doc-root'], 'innerHTML', {
            get: () => origRootSet.get(),
            set: v => {
                origRootSet.set(v);
                if (!v) {
                    for (const id of ['live-doc-reader', 'live-hover-pill', 'live-panel-head', 'live-panel-list', 'live-anchor-stat', 'live-doc-close', 'live-doc-select']) {
                        delete elsById[id];
                    }
                } else {
                    syncSubIds(v);
                }
            },
        });

        const script = /<script>([\s\S]*?)<\/script>/.exec(result.html)[1];
        const ctx = vm.createContext({
            document: {
                body: makeEl('body'),
                documentElement: makeEl('html'),
                getElementById: id => elsById[id] || null,
                querySelectorAll: () => [],
                addEventListener() {},
            },
            window: { location: { hash: '#tool/surveys?tab=docs&live=/docs/surveys/installation/python' }, innerWidth: 1440, innerHeight: 900, addEventListener() {}, matchMedia: () => ({ matches: false }) },
            localStorage: { getItem: () => null, setItem() {} },
            URLSearchParams,
            console,
            history: {},
            navigator: {},
            setTimeout: fn => { fn(); return 1; },
            clearTimeout() {},
        });
        vm.runInContext(script, ctx);

        const overlayHtml = elsById['live-doc-root'].innerHTML;
        expect(overlayHtml).not.toContain('<iframe');
        expect(overlayHtml).toContain('class="live-frame-wrap"');
        expect(overlayHtml).toContain('id="live-doc-reader"');
        expect(overlayHtml).toContain('href="https://posthog.com/docs/surveys/installation/python"');
        expect(overlayHtml).toContain('<h1 class="ld-h1" data-cm-sec-head="Python surveys installation">Python surveys installation</h1>');
        expect(overlayHtml).toContain('<h2 class="ld-h2" data-cm-sec-head="Install SDK">Install SDK</h2>');
        expect(overlayHtml).toContain('&lt;ph_project_token&gt;');
        expect(overlayHtml).toContain('href="https://posthog.com/docs/libraries/python"');
        expect(overlayHtml).toContain('<ul class="ld-list">');
        expect(overlayHtml).toContain('<table class="ld-table"><thead><tr><th>Option</th><th>Default</th></tr></thead><tbody>');
        expect(overlayHtml).toContain('<pre class="ld-pre"><code>from posthog import Posthog\nclient = Posthog(&quot;&lt;ph_project_token&gt;&quot;)</code></pre>');
        expect(overlayHtml).toContain('Python setup screenshot');
        expect(overlayHtml).toContain('Verify setup');

        // All 9 non-import/frontmatter/heading bindings are anchored with zero off-page tags
        expect(elsById['live-anchor-stat'].textContent).toBe('9/9 anchored');
        expect(elsById['live-panel-list'].innerHTML).not.toContain('off-page');

        // Left -> Right click sync: clicking py#p8 in the reader focuses its card in the right panel
        const leftPiece = elsById['live-doc-reader']._children.find(c => c.getAttribute('data-bind-id') === 'py#p8');
        expect(leftPiece).toBeTruthy();
        expect(leftPiece.getAttribute('data-cm-bind-state')).toBe('contradicted');
        elsById['live-doc-reader'].dispatch('click', { target: leftPiece });
        expect(leftPiece.classList.contains('cm-sel-active')).toBe(true);
        const focusedRightCard = elsById['live-panel-list']._children.find(c => c.getAttribute('data-bind-id') === 'py#p8');
        expect(focusedRightCard.classList.contains('active-view')).toBe(true);

        // Right -> Left click + hover sync: clicking py#p3 card in the right panel highlights py#p3 in the left reader
        const cardP3 = elsById['live-panel-list']._children.find(c => c.getAttribute('data-bind-id') === 'py#p3');
        cardP3.dispatch('mouseenter');
        const leftP3 = elsById['live-doc-reader']._children.find(c => c.getAttribute('data-bind-id') === 'py#p3');
        expect(leftP3.classList.contains('cm-hover-target')).toBe(true);
        cardP3.dispatch('mouseleave');
        expect(leftP3.classList.contains('cm-hover-target')).toBe(false);
        cardP3.dispatch('click');
        expect(leftP3.classList.contains('cm-sel-active')).toBe(true);
        expect(leftPiece.classList.contains('cm-sel-active')).toBe(false);
    });

    it('keeps multi-item ordered lists in one <ol> and renders cited facts inline in parentheses', () => {
        const root = makeDocmapRoot(path.join(TMP, 'skill-ol-inline-facts'), 'c');
        const result = buildCleanRun({ docmapRoot: root });
        expect(result.problems).toEqual([]);

        const script = /<script>([\s\S]*?)<\/script>/.exec(result.html)[1];
        const ctx = vm.createContext({
            document: stub(),
            window: { location: { hash: '' }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
            localStorage: { getItem: () => null, setItem() {} },
            URLSearchParams,
            console,
            history: {},
            navigator: {},
        });
        vm.runInContext(script, ctx);

        // 1. renderSkillMarkdownHtml keeps blank-line-separated and multi-subline ordered lists in a single <ol>
        const looseOlHtml = vm.runInContext(
            `renderSkillMarkdownHtml(${JSON.stringify([
                '## Procedures',
                '',
                '1. First step (`SV-1`, `SV-2`)',
                '',
                '2. Second step (`SV-3`)',
                '   - Sub detail one',
                '   - Sub detail two',
                '',
                '3. Third step',
                '',
                '---',
                '',
                '1. Next list item',
            ].join('\n'))})`,
            ctx
        );
        expect(looseOlHtml.match(/<ol>/g)).toHaveLength(2);
        const firstOl = /<ol>([\s\S]*?)<\/ol>/.exec(looseOlHtml)[1];
        expect(firstOl.match(/<li>/g)).toHaveLength(3);
        expect(firstOl).toContain('Sub detail one');
        expect(firstOl).toContain('Sub detail two');
        expect(firstOl).not.toContain('<p>');

        // 2. Concrete surface default & lean cited-only facts (no raw uncited fact dump)
        const defaultMd = vm.runInContext(`buildUseCaseSkillText(curIndex().useCases[0])`, ctx);
        expect(defaultMd).toContain('surfaces: [API]');
        expect(defaultMd).toContain('procedures: [SV-API-PR-01]');
        expect(defaultMd).toContain('facts_resolved: 2');
        expect(defaultMd).not.toContain('SV-WEB-PR-01');
        expect(defaultMd).not.toContain('sv-show#1');
        expect(defaultMd).not.toContain('- **Facts:**');
        expect(defaultMd).not.toMatch(/[\u2013\u2014]/);
        expect(defaultMd).toContain('1. **[`SV-API-PR-01`](#sv-api-pr-01)** (`API`): Create a survey through the REST API.');
        expect(defaultMd).toContain('1. Send POST with a survey name and at least one question. ([`sv-create#1`](#sv-create-1))');
        expect(defaultMd).toContain('2. Keep the survey name at or under 400 characters. ([`sv-create#2`](#sv-create-2))');

        const defaultHtml = vm.runInContext(`renderSkillMarkdownHtml(buildUseCaseSkillText(curIndex().useCases[0]))`, ctx);
        const defaultOls = [...defaultHtml.matchAll(/<ol>([\s\S]*?)<\/ol>/g)].map(m => (m[1].match(/<li>/g) || []).length);
        expect(defaultOls).toEqual([1, 2]);
        expect(defaultHtml).not.toContain('- Facts:');
        expect(defaultHtml).toContain('(<a href="#sv-create-1"');
        expect(defaultHtml).toContain('(<a href="#sv-create-2"');

        // 3. Explicit warning callout (no silent raw-fact-soup fallback) when procs.length === 0
        const missingProcRes = vm.runInContext(`(() => {
            const uc = curIndex().useCases[0];
            const md = buildUseCaseSkillText(uc, 'PY');
            return { md, html: renderSkillMarkdownHtml(md) };
        })()`, ctx);
        expect(missingProcRes.md).toContain('Missing synthesized PR-* procedures for this surface/use case');
        expect(missingProcRes.md).toContain('facts_resolved: 0');
        expect(missingProcRes.md).not.toContain('### <a id="sv-create-1"></a>');
        expect(missingProcRes.md).not.toContain('### <a id="sv-show-1"></a>');
        expect(missingProcRes.html).toContain('<blockquote class="skill-warning">');
        expect(missingProcRes.html).toContain('Missing synthesized PR-* procedures for this surface/use case');

        // 4. Procedure step branch + prerequisite procedure step branch + uncited fact exclusion: single <ol>, inline (fact1, fact2)
        const procResult = vm.runInContext(`(() => {
            const idx = curIndex();
            const secShow = idx.sectionByKey['sv-show'];
            secShow.refs.push({
                id: 'sv-show#2',
                code: 'SV-WEB-F-UNCITED',
                surface: 'WEB',
                repo: 'posthog-js',
                path: 'packages/browser/src/extra.ts',
                symbol: 'unusedHelper',
                claim: 'An uncited fact that must never appear in Resolved facts.',
            });
            idx.factByCode['SV-WEB-F-UNCITED'] = secShow.refs[secShow.refs.length - 1];
            idx.factById['sv-show#2'] = secShow.refs[secShow.refs.length - 1];
            secShow.procedures = [{
                code: 'SV-WEB-PR-01',
                surface_code: 'WEB',
                goal: 'Render inline survey',
                facts: ['sv-show#1'],
                steps: [
                    { text: 'Call posthog.renderSurvey.', facts: ['sv-show#1'] },
                    { text: 'Verify container mounts.', facts: [] },
                ],
            }];
            const ucOnlyShow = { code: 'UC-2', key: 'uc-show-only', goal: 'Show survey only', home: 'sv-show', path: ['sv-show'] };
            const md = buildUseCaseSkillText(ucOnlyShow, 'WEB');
            return { md, html: renderSkillMarkdownHtml(md) };
        })()`, ctx);
        expect(procResult.md).not.toContain('- **Facts:**');
        expect(procResult.md).not.toContain('SV-WEB-F-UNCITED');
        expect(procResult.md).toContain('facts_resolved: 3');
        expect(procResult.md).toContain('1. Call posthog.renderSurvey. ([`sv-show#1`](#sv-show-1))');
        expect(procResult.md).toContain('2. Verify container mounts.');
        expect(procResult.md).toContain('1. Send POST with a survey name and at least one question. ([`sv-create#1`](#sv-create-1))');
        expect(procResult.md).toContain('2. Keep the survey name at or under 400 characters. ([`sv-create#2`](#sv-create-2))');
        expect(procResult.html).not.toContain('- Facts:');
        // 3 <ol> blocks: procedure summary list (1 item), main procedure steps (2 items), prereq procedure steps (2 items)
        const ols = [...procResult.html.matchAll(/<ol>([\s\S]*?)<\/ol>/g)].map(m => (m[1].match(/<li>/g) || []).length);
        expect(ols).toEqual([1, 2, 2]);
    });

    it('opens the Use Case skill drawer on the first concrete surface and places All at the end of the pill bar', () => {
        const root = makeDocmapRoot(path.join(TMP, 'skill-drawer-default-surface'), 'c');
        const result = buildCleanRun({ docmapRoot: root });
        expect(result.problems).toEqual([]);

        const drawerRoot = { innerHTML: '' };
        const script = /<script>([\s\S]*?)<\/script>/.exec(result.html)[1];
        const ctx = vm.createContext({
            document: {
                body: stub(),
                documentElement: stub(),
                getElementById: id => (id === 'drawer-root' ? drawerRoot : stub()),
                querySelectorAll: () => [],
                addEventListener() {},
            },
            window: { location: { hash: '' }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
            localStorage: { getItem: () => null, setItem() {} },
            URLSearchParams,
            console,
            history: {},
            navigator: {},
        });
        vm.runInContext(script, ctx);

        // Opening the skill drawer without an explicit surface defaults to the first concrete surface (API), never All.
        vm.runInContext(`drawerState = { kind: 'skill', ucKey: 'uc-first-survey' }; renderDrawer();`, ctx);
        expect(vm.runInContext(`drawerState.surface`, ctx)).toBe('API');
        const pillAttrs = [...drawerRoot.innerHTML.matchAll(/data-skill-surf="([^"]+)"/g)].map(m => m[1]);
        expect(pillAttrs).toEqual(['API', 'WEB', 'all']);
        expect(drawerRoot.innerHTML).toMatch(/class="pill-btn mono active" data-skill-surf="API"/);
        expect(drawerRoot.innerHTML).not.toMatch(/class="pill-btn active" data-skill-surf="all"/);
        expect(drawerRoot.innerHTML).toContain('SV-API-PR-01');
        expect(drawerRoot.innerHTML).not.toContain('SV-WEB-PR-01');

        // Clicking All explicitly opts into all surfaces.
        vm.runInContext(`drawerState.surface = 'all'; renderDrawer();`, ctx);
        expect(drawerRoot.innerHTML).toMatch(/class="pill-btn active" data-skill-surf="all"/);
        expect(drawerRoot.innerHTML).toContain('SV-API-PR-01');
        expect(drawerRoot.innerHTML).toContain('SV-WEB-PR-01');
    });
});

describe('deterministic completeness gates in clean-run', () => {
    it('passes with 0 problems when procedures, ordered steps, cited facts, and use-case paths are complete', () => {
        const root = makeDocmapRoot(path.join(TMP, 'gate-pass'), 'c');
        const result = buildCleanRun({ docmapRoot: root });
        expect(result.problems).toEqual([]);
    });

    it('Gate 1: flags a tool with 0 PR-* procedures across all sections', () => {
        const root = makeDocmapRoot(path.join(TMP, 'gate-1-zero-procs'), 'c');
        const chPath = path.join(root, 'outline/surveys/ch-main.yml');
        const stripped = fs
            .readFileSync(chPath, 'utf8')
            .replace(/    procedures:[\s\S]*?(?=    refs:)/g, '');
        fs.writeFileSync(chPath, stripped);

        const result = buildCleanRun({ docmapRoot: root });
        expect(result.problems.some(p => p.gate === 'missing-procedures' && p.why.includes('0 PR-* procedures'))).toBe(true);
        expect(result.problems.some(p => p.gate === 'empty-use-case' && p.why.includes('0 PR-* procedures'))).toBe(true);
    });

    it('Gate 2: flags any procedure missing code, surface/surface_code, goal, or ordered steps', () => {
        const root = makeDocmapRoot(path.join(TMP, 'gate-2-bad-proc'), 'c');
        const chPath = path.join(root, 'outline/surveys/ch-main.yml');
        fs.writeFileSync(
            chPath,
            [
                'key: ch-main',
                'title: Main',
                'status: stable',
                'sections:',
                '  - key: sv-create',
                '    title: Create a survey',
                '    procedures:',
                '      - goal: Missing code, surface, and steps',
                '        steps: []',
                '      - code: SV-API-PR-02',
                '        surface_code: API',
                '        steps:',
                '          - text: Has step but missing goal',
                '            facts: [sv-create#1]',
                '    refs:',
                '      - repo: posthog',
                '        path: products/surveys/backend/api.py',
                '        symbol: SurveyViewSet.create',
                '        claim: Creating a survey needs a name.',
                '  - key: sv-show',
                '    title: Show a survey',
                '    procedures:',
                '      - code: SV-WEB-PR-01',
                '        surface_code: WEB',
                '        goal: Render survey',
                '        steps:',
                '          - text: Call renderSurvey.',
                '            facts: [sv-show#1]',
                '    refs:',
                '      - repo: posthog-js',
                '        path: packages/browser/src/posthog-core.ts',
                '        symbol: PostHog.renderSurvey',
                '        claim: Renders survey inline.',
            ].join('\n')
        );

        const result = buildCleanRun({ docmapRoot: root });
        const badProcs = result.problems.filter(p => p.gate === 'invalid-procedure');
        expect(badProcs).toHaveLength(2);
        expect(badProcs[0].why).toContain('code');
        expect(badProcs[0].why).toContain('surface/surface_code');
        expect(badProcs[0].why).toContain('steps (0 ordered steps)');
        expect(badProcs[1].why).toContain('goal');
    });

    it('Gate 3: flags any procedure step citing a fact code that does not exist in the tool verified facts', () => {
        const root = makeDocmapRoot(path.join(TMP, 'gate-3-bad-fact'), 'c');
        const chPath = path.join(root, 'outline/surveys/ch-main.yml');
        const withGhostFact = fs
            .readFileSync(chPath, 'utf8')
            .replace('              - sv-create#2', '              - SV-API-F-999999');
        fs.writeFileSync(chPath, withGhostFact);

        const result = buildCleanRun({ docmapRoot: root });
        const badCites = result.problems.filter(p => p.gate === 'unknown-fact-citation');
        expect(badCites.length).toBeGreaterThanOrEqual(1);
        expect(badCites[0].why).toContain('SV-API-F-999999');
    });

    it('Gate 4: flags a use case with empty path or resolving to 0 PR-* procedures', () => {
        const root = makeDocmapRoot(path.join(TMP, 'gate-4-empty-uc'), 'c');
        // Remove procedures ONLY from sv-show while keeping sv-create valid, and add an empty-path UC plus a UC pointing only to sv-show
        const chPath = path.join(root, 'outline/surveys/ch-main.yml');
        const text = fs.readFileSync(chPath, 'utf8');
        const svShowIdx = text.indexOf('  - key: sv-show');
        const patchedCh =
            text.slice(0, svShowIdx) +
            text.slice(svShowIdx).replace(/    procedures:[\s\S]*?(?=    refs:)/, '');
        fs.writeFileSync(chPath, patchedCh);

        const toolPath = path.join(root, 'outline/surveys/tool.yml');
        fs.writeFileSync(
            toolPath,
            [
                'tool:',
                '  code: SV',
                '  name: Surveys',
                'docs_path: /docs/surveys',
                'chapters:',
                '  - ch-main',
                'use_cases:',
                '  - code: UC-1',
                '    key: uc-empty-path',
                '    goal: Empty path use case',
                '    home: sv-create',
                '    path: []',
                '  - code: UC-2',
                '    key: uc-zero-procs',
                '    goal: Path with zero procedures',
                '    home: sv-show',
                '    path:',
                '      - sv-show',
            ].join('\n')
        );

        const result = buildCleanRun({ docmapRoot: root });
        const ucProblems = result.problems.filter(p => p.gate === 'empty-use-case');
        expect(ucProblems).toHaveLength(2);
        expect(ucProblems[0].why).toContain('UC-1');
        expect(ucProblems[0].why).toContain('empty path');
        expect(ucProblems[1].why).toContain('UC-2');
        expect(ucProblems[1].why).toContain('0 PR-* procedures');
    });

    it('enforces use cases by default while allowing minimal unit-test fixtures via allowEmptyUseCases', () => {
        const minimalChapters = [
            {
                key: 'ch-one',
                sections: [
                    {
                        key: 'sec-one',
                        refs: [{ id: 'sec-one#1', code: 'MIN-API-F-0001' }],
                        procedures: [
                            {
                                code: 'MIN-API-PR-01',
                                surface_code: 'API',
                                goal: 'Run minimal action',
                                steps: [{ text: 'Call endpoint.', facts: ['MIN-API-F-0001'] }],
                            },
                        ],
                    },
                ],
            },
        ];
        expect(validateToolCompleteness({ slug: 'minimal', chapters: minimalChapters, useCases: [] })).toHaveLength(1);
        expect(
            validateToolCompleteness({ slug: 'minimal', chapters: minimalChapters, useCases: [], allowEmptyUseCases: true })
        ).toEqual([]);
    });
});
