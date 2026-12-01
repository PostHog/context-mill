import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import vm from 'node:vm';
import { describe, it, expect } from 'vitest';
import { validateRegistries, validateToolFacts } from '../validate.js';
import { renderMockHtml } from '../render-mock-html.js';
import { buildLeaderboard } from '../coverage-metrics.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
// A clean-run build (FACTS_DOCMAP_ROOT) writes the page without the hand-keyed skills, so the skill-file tests do not apply to it.
const MOCK_INDEX = path.join(REPO_ROOT, 'facts/out/mock/index.html');
const HAS_MOCK_OUT = fs.existsSync(MOCK_INDEX);
const CLEAN_BUILD = HAS_MOCK_OUT && fs.readFileSync(MOCK_INDEX, 'utf8').includes('"clean":{');

function loadOrRenderMockHtml() {
    if (HAS_MOCK_OUT) return fs.readFileSync(MOCK_INDEX, 'utf8');
    const registries = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'facts/registries.yml'), 'utf8'));
    const surveys = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'facts/tools/surveys.yml'), 'utf8'));
    const coverage = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'facts/docs-coverage/surveys.json'), 'utf8'));
    const sections = surveys.chapters.flatMap(c => c.sections);
    const totalUnits = surveys.coverage.length;
    const accounted = surveys.coverage.filter(r => r.status !== 'uncovered').length;
    const surveysStats = {
        chapters: surveys.chapters.length,
        sections: sections.length,
        useCases: surveys.use_cases.length,
        coverageTotal: totalUnits,
        coverageAccounted: accounted,
        coverageUncovered: totalUnits - accounted,
        coveragePct: totalUnits ? Math.round((accounted / totalUnits) * 1000) / 10 : 0,
    };
    const checkable = coverage.totals.statements - (coverage.totals.byState.excluded || 0);
    const leaderboard = buildLeaderboard(registries.tools, {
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
                checkable,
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
    const toolCatalog = registries.tools.map(t => ({ ...t, active: t.slug === 'surveys' }));
    return renderMockHtml({
        registries,
        toolCatalog,
        leaderboard,
        toolFacts: surveys,
        surveysStats,
        coverage,
        skillsCatalog: { byTag: [], byUseCase: [], byProcedure: [], byTool: [] },
    });
}

describe('built Surveys mock outputs', () => {
    it('validates facts/registries.yml and facts/tools/surveys.yml across monorepo surfaces', () => {
        const registries = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'facts/registries.yml'), 'utf8'));
        const surveys = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'facts/tools/surveys.yml'), 'utf8'));
        expect(() => validateRegistries(registries)).not.toThrow();
        expect(validateToolFacts(surveys, registries)).toEqual({ ok: true, errors: [] });
        expect(surveys.chapters.length).toBe(17);
        const sections = surveys.chapters.flatMap(c => c.sections);
        expect(sections.length).toBe(167);
        expect(sections.every(s => typeof s.body === 'string' && s.body.trim().length > 0)).toBe(true);
        expect(surveys.coverage.length).toBeGreaterThan(500);
        expect(surveys.coverage.some(r => r.surface === 'ui')).toBe(true);
        const allowed = new Set(registries.surfaces);
        expect(surveys.coverage.every(r => allowed.has(r.surface))).toBe(true);
        expect(surveys.coverage.some(r => /^(service|worker|spec):/.test(r.id))).toBe(false);
        expect(sections.every(s => s.surfaces.every(x => allowed.has(x)))).toBe(true);
    });

    it('scores 34 live pages and carries the report surface rows', () => {
        const cov = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'facts/docs-coverage/surveys.json'), 'utf8'));
        expect(cov.totals.livePageCount).toBe(34);
        expect(cov.totals.findingsTotal).toBe(107);
        expect(cov.totals.matchedSymbolMentions).toBeGreaterThan(0);
        expect(cov.pages.some(p => Array.isArray(p.linkedSectionCodes) && p.linkedSectionCodes.length > 0)).toBe(true);
        expect(cov.pages.find(p => p.page === '/docs/surveys/changelog')?.accuracyPct).toBeNull();
        expect(cov).not.toHaveProperty('lineCoverage');
        expect(cov.bySurface.length).toBeGreaterThan(0);
        expect(cov.bySurface.every(s => !['service', 'worker', 'spec'].includes(s.surface))).toBe(true);
        expect(cov.reachedFromNoSurface.lines).toBeGreaterThanOrEqual(0);
    });

    it.skipIf(!HAS_MOCK_OUT || CLEAN_BUILD)('leaves no root-relative site link outside code fences in any generated skill file', () => {
        const files = [];
        const walk = dir => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) walk(p);
                else if (e.name.endsWith('.md')) files.push(p);
            }
        };
        walk(path.join(REPO_ROOT, 'facts/out/skills'));
        walk(path.join(REPO_ROOT, 'facts/out/mock/skills'));
        expect(files.length).toBeGreaterThan(100);
        const bad = [];
        for (const f of files) {
            let fence = null;
            for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
                const m = /^\s*(`{3,}|~{3,})/.exec(line);
                if (m) {
                    if (!fence) fence = m[1][0];
                    else if (fence === m[1][0]) fence = null;
                    continue;
                }
                if (!fence && (/\]\(\/(?!\/)/.test(line) || /(?:href|src)=["']\/(?!\/)/.test(line))) bad.push(`${path.basename(f)}: ${line.slice(0, 80)}`);
            }
        }
        expect(bad).toEqual([]);
    });

    it('keeps marketing evidence on use cases without counting it toward code coverage', () => {
        const surveys = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'facts/tools/surveys.yml'), 'utf8'));
        const evidence = surveys.use_cases.flatMap(uc => uc.evidence);
        const marketing = evidence.filter(ev => ev.repo === 'posthog-com');
        expect(marketing.length).toBeGreaterThan(0);
        for (const ev of marketing) {
            expect(ev.claim_type).toBe('marketing');
            expect(ev.quote).toBeTruthy();
            expect(ev.path.startsWith('contents/docs/') || ev.path.startsWith('contents/tutorials/')).toBe(false);
        }
        expect(evidence.some(ev => ev.repo !== 'posthog-com' && ev.claim_type === 'marketing')).toBe(false);
        expect(surveys.repos['posthog-com'].commit).toBeTruthy();
        expect(surveys.tool.slug).toBe('surveys');
        expect(surveys.product).toBeUndefined();
    });

    it.skipIf(!HAS_MOCK_OUT || CLEAN_BUILD)('emits 131 Kestra-shaped plain raw .md skills and PostHog-styled mock HTML', () => {
        const mockSkillsDir = path.join(REPO_ROOT, 'facts/out/mock/skills');
        const byTool = fs.readdirSync(path.join(mockSkillsDir, 'by-tool'));
        const byUseCase = fs.readdirSync(path.join(mockSkillsDir, 'by-use-case'));
        const byProcedure = fs.readdirSync(path.join(mockSkillsDir, 'by-procedure'));
        const byTag = fs.readdirSync(path.join(mockSkillsDir, 'by-tag'));
        expect(byTool.length).toBe(1);
        expect(byUseCase.length).toBe(72);
        expect(byProcedure.length).toBe(48);
        expect(byTag.length).toBe(10);

        for (const rel of [
            'by-tool/surveys.md',
            'by-use-case/uc-get-a-first-survey-live.md',
            'by-procedure/sdk-display.md',
            'by-tag/identity.md',
        ]) {
            const md = fs.readFileSync(path.join(mockSkillsDir, rel), 'utf8');
            expect(md.startsWith('---\nname:')).toBe(true);
            expect(md).toContain('## When to use');
            expect(md).not.toMatch(/https:\/\/github\.com\/PostHog\/[^)\s]+\/blob\//);
            expect(md).not.toContain('[SV-');
            expect(md).not.toMatch(/graphify/i);
        }

        const displaySkill = fs.readFileSync(path.join(mockSkillsDir, 'by-procedure/sdk-display.md'), 'utf8');
        expect(displaySkill).toContain('displaySurvey(');
        expect(displaySkill).toContain('DEFAULT_DISPLAY_SURVEY_OPTIONS');

        for (const id of ['surveys-web', 'surveys-flutter', 'tag-identity']) {
            const md = fs.readFileSync(path.join(REPO_ROOT, `facts/out/skills/${id}/SKILL.md`), 'utf8');
            expect(md).toContain(`name: ${id}`);
            expect(md).not.toMatch(/https:\/\/github\.com\/PostHog\/[^)\s]+\/blob\//);
            expect(md).not.toMatch(/graphify/i);
        }

        const html = fs.readFileSync(path.join(REPO_ROOT, 'facts/out/mock/index.html'), 'utf8');
        expect(html).toContain('Docs leaderboard');
        expect(html).toContain('Docs accuracy');
        expect(html).toContain('Public surfaces');
        expect(html).toContain('Unit coverage');
        expect(html).not.toContain('Facts documented');
        expect(html).toContain('Skills');
        expect(html).toContain('By tag');
        expect(html).toContain('By use case');
        expect(html).toContain('By procedure');
        expect(html).toContain('By tool');
        expect(html).toContain('Product Analytics');
        expect(html).toContain('Session Replay');
        expect(html).toContain('Feature Flags');
        expect(html).not.toContain('1-pager');
        expect(html).not.toContain('1 pager');
        expect(html).not.toContain('Coverage by orthogonal tag');
        expect(html).not.toContain('Coverage by surface');
        expect(html).not.toContain('Compiled Skills');
        expect(html).not.toMatch(/graphify/i);

        const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
        expect(scriptMatch).toBeTruthy();
        expect(() => new Function(scriptMatch[1])).not.toThrow();
    });
    it('keeps facts/registries.yml as the single source: 23 public tools, codes only where assigned', () => {
        const registries = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'facts/registries.yml'), 'utf8'));
        expect(registries.tools).toHaveLength(23);
        expect(registries.tools_source.site_commit).toMatch(/^[0-9a-f]{40}$/);
        for (const t of registries.tools) {
            expect(t.name).toBeTruthy();
            expect('docs_path' in t && 'status' in t).toBe(true);
        }
        const coded = registries.tools.filter(t => t.code).map(t => `${t.slug}:${t.code}`);
        expect(coded.sort()).toEqual(['ai-observability:AIO', 'surveys:SV']);
        const publicPath = process.env.FACTS_PUBLIC_TOOLS_PATH || '';
        if (publicPath && fs.existsSync(publicPath)) {
            const pub = yaml.load(fs.readFileSync(publicPath, 'utf8'));
            expect(registries.tools.map(t => t.slug)).toEqual(pub.tools.map(t => t.slug));
        }
        const build = fs.readFileSync(path.join(REPO_ROOT, 'scripts/facts/build-surveys-mock.js'), 'utf8');
        expect(build).not.toMatch(/\{\s*slug:\s*'[a-z-]+',\s*code:/);
        expect(build).not.toContain("'product-analytics'");
        expect(build).toContain('loadRegistries(REPO_ROOT)');
    });

    describe('rendered leaderboard', () => {
        const html = loadOrRenderMockHtml();
        const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
        const stub = () =>
            new Proxy(function () {}, {
                get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'classList' ? { toggle() {}, add() {}, remove() {} } : k === 'style' ? {} : stub()),
                set: () => true,
                apply: () => stub(),
            });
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
        const board = vm.runInContext('renderLeaderboardView()', ctx);
        const rowFor = slug => {
            const m = new RegExp('<tr[^>]*data-tool-row="' + slug + '"[\\s\\S]*?</tr>').exec(board);
            return m ? m[0] : null;
        };

        it('renders one row per registered tool, Surveys enabled, no "product" label', () => {
            expect((board.match(/data-tool-row="/g) || []).length).toBe(23);
            expect(rowFor('surveys')).not.toContain('row-disabled');
            expect((board.match(/row-disabled/g) || []).length).toBe(22);
            expect(board).not.toMatch(/<th>Product/i);
            expect(board).not.toMatch(/by product|>Products?</i);
            expect(script).toContain('Show unindexed tools');
        });

        it('shows a tool with no data as disabled with no percentage', () => {
            const row = rowFor('session-replay');
            expect(row).toContain('row-disabled');
            expect(row).toContain('Not indexed yet');
            expect(row).not.toMatch(/\d\s*%/);
            expect(row).not.toContain('metric-pct');
        });

        it('shows Docs accuracy, Public surfaces, and Unit coverage cards and columns with Facts documented, Code symbols, and line coverage removed', () => {
            const cov = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'facts/docs-coverage/surveys.json'), 'utf8'));
            for (const k of ['surfaceCoverage', 'factCoverage', 'docsCoverageByUnit', 'codeWorthIndexing', 'unitOutcomes']) expect(cov).toHaveProperty(k);
            expect(cov.surfaceCoverage.byCategory).toBeTruthy();
            expect(cov.surfaceCoverage.uncoveredSample.length).toBeGreaterThan(0);
            expect(cov).not.toHaveProperty('docsCoverFacts');
            expect(cov).not.toHaveProperty('factsCoverCode');
            for (const label of ['Docs accuracy', 'Public surfaces', 'Unit coverage', 'Open findings', 'Tools indexed']) {
                expect(board).toContain(label);
            }
            for (const gone of ['Facts documented', 'Code symbols', 'Docs coverage by lines', 'Docs cover facts', 'Facts cover code', 'Docs coverage (units)', 'Code lines indexed', 'Code lines']) {
                expect(board).not.toContain(gone);
            }
            expect([...board.matchAll(/data-card="(\w+)"/g)].map(m => m[1])).toEqual(['tools', 'accuracy', 'surface', 'unit', 'findings']);
            const head = /<thead>[\s\S]*?<\/thead>/.exec(board)[0];
            const cols = [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(m =>
                m[1].replace(/<span class="tip-wrap[\s\S]*$/, '').replace(/<[^>]+>/g, '').trim()
            );
            expect(cols).toEqual(['#', 'Tool', 'Docs accuracy', 'Public surfaces', 'Unit coverage', 'Findings', 'Status']);
            expect(head).toContain('Logs retain data for 30 days');
            expect(head).toContain('logs-query MCP tool');
            expect(head).toContain('SurveyViewSet.create()');
            expect(head).toContain('solo_pct');
            expect(head).not.toMatch(/[\u2013\u2014]/);
            if (cov.surfaceCoverage === null) expect(rowFor('surveys')).toContain('Not computed yet');
        });
    });
});
