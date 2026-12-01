import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';
import { buildCleanRun } from '../clean-run.js';
import { buildShards, decodeGraph, pageShardIds, useCasePreview, writeStaticSite } from '../static-site.js';
import { makeDocmapRoot } from './fixtures/make-docmap-root.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'static-site-test-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

const stub = () =>
    new Proxy(function () {}, {
        get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'classList' ? { toggle() {}, add() {}, remove() {} } : k === 'style' ? {} : stub()),
        set: () => true,
        apply: () => stub(),
    });

function fixturePayload(name) {
    const root = makeDocmapRoot(path.join(TMP, name), 'c');
    const result = buildCleanRun({ docmapRoot: root });
    expect(result.problems).toEqual([]);
    return result.payload;
}

// Adds a second indexed tool (Tracing, code TR) cloned from Surveys, with one page bound to a Surveys-only fact.
function withSecondTool(payload) {
    const sv = payload.toolsBySlug.surveys;
    const tr = JSON.parse(JSON.stringify(sv).replace(/"SV-/g, '"TR-'));
    tr.toolFacts.tool = { ...tr.toolFacts.tool, code: 'TR', slug: 'tracing', name: 'Tracing' };
    tr.clean.toolCode = 'TR';
    tr.clean.toolSlug = 'tracing';
    // Section ref ids stay shared with Surveys, so give Tracing its own ids and codes, then bind a page to a Surveys-only id.
    let n = 0;
    for (const ch of tr.toolFacts.chapters) {
        for (const sec of ch.sections) {
            for (const r of sec.refs) {
                r.id = `tr-${r.id}`;
                r.code = `TR-API-F-${String(++n).padStart(4, '0')}`;
            }
        }
    }
    const svOnlyId = sv.toolFacts.chapters.flatMap(ch => ch.sections).flatMap(s => s.refs).find(r => r.id).id;
    const page = tr.clean.docsPages[0];
    page.page = '/docs/distributed-tracing/installation';
    page.bindings = [{ id: 'trace#p1', kind: 'paragraph', claimCodes: [], sections: [], state: 'fresh', text: 'Seam claim.', why: '', quote: '', facts: [svOnlyId] }, ...page.bindings];
    payload.toolsBySlug = { surveys: sv, tracing: tr };
    return { payload, svOnlyId };
}

function readJson(dir, rel) {
    return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
}

async function bootApp(outDir, hash) {
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    const jsName = /<script defer src="(app\.[0-9a-f]+\.js)"><\/script>/.exec(html)[1];
    const fetched = [];
    const win = { location: { hash }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
    const ctx = vm.createContext({
        document: stub(),
        window: win,
        localStorage: { getItem: () => null, setItem() {} },
        URLSearchParams,
        console,
        history: {},
        navigator: {},
        setTimeout,
        fetch: url => {
            fetched.push(url);
            const file = path.join(outDir, url);
            if (!fs.existsSync(file)) return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(fs.readFileSync(file, 'utf8'))) });
        },
    });
    vm.runInContext(fs.readFileSync(path.join(outDir, jsName), 'utf8'), ctx);
    for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 5));
    return { fetched, debug: win.__docsCoverageDebug };
}

describe('sharded static site', () => {
    it('writes a small shell, content-hashed assets, and a manifest without per-tool payloads', () => {
        const outDir = path.join(TMP, 'site-shell');
        const site = writeStaticSite(fixturePayload('shell'), outDir);
        const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
        expect(Buffer.byteLength(html)).toBeLessThan(15 * 1024);
        expect(html).toContain(`<link rel="stylesheet" href="${site.cssName}">`);
        expect(html).toContain(`<script defer src="${site.jsName}"></script>`);
        expect(html).toContain('<link rel="preload" href="data/manifest.json" as="fetch" crossorigin="anonymous">');
        expect(html).not.toContain('const DATA');
        expect(site.cssName).toMatch(/^app\.[0-9a-f]{10}\.css$/);
        expect(site.jsName).toMatch(/^app\.[0-9a-f]{10}\.js$/);
        expect(fs.existsSync(path.join(outDir, site.cssName))).toBe(true);
        expect(fs.readFileSync(path.join(outDir, site.jsName), 'utf8')).toContain("fetch('data/manifest.json'");

        const manifest = readJson(outDir, 'data/manifest.json');
        for (const k of ['toolsBySlug', 'toolFacts', 'surveysStats', 'coverage', 'clean']) expect(manifest).not.toHaveProperty(k);
        expect(manifest.shards).toEqual({ version: 1 });
        expect(manifest.codePrefixToSlug).toEqual({ SV: 'surveys' });
        expect(manifest.problems).toEqual([]);
        expect(manifest.tools.surveys).toMatchObject({
            summary: 'data/tools/surveys/summary.json',
            graph: 'data/tools/surveys/graph.json',
            pagesBase: 'data/tools/surveys/pages/',
        });
        expect(manifest.leaderboard.length).toBeGreaterThan(0);
        // Every listed file exists on disk with the size reported.
        for (const f of site.files) expect(fs.statSync(path.join(outDir, f.path)).size).toBe(f.bytes);
    });

    it('keeps each tier deduplicated and round-trips the fact graph exactly', () => {
        const payload = fixturePayload('dedup');
        const outDir = path.join(TMP, 'site-dedup');
        writeStaticSite(payload, outDir);
        const original = payload.toolsBySlug.surveys;
        const summary = readJson(outDir, 'data/tools/surveys/summary.json');
        const graph = readJson(outDir, 'data/tools/surveys/graph.json');

        expect(summary.toolFacts).not.toHaveProperty('chapters');
        expect(summary.toolFacts).not.toHaveProperty('coverage');
        expect(summary.coverage).not.toHaveProperty('files');
        expect(summary.clean.docsPages).toHaveLength(original.clean.docsPages.length);
        for (const p of summary.clean.docsPages) {
            for (const k of ['docPieces', 'bindings', 'findings', 'groups']) expect(p).not.toHaveProperty(k);
            expect(fs.existsSync(path.join(outDir, `data/tools/surveys/pages/${p.id}.json`))).toBe(true);
        }
        expect(Object.keys(graph).sort()).toEqual(['chapters', 'facts', 'slug', 'use_cases']);
        expect(new Set(graph.facts.map(f => JSON.stringify(f))).size).toBe(graph.facts.length);
        expect(decodeGraph(graph)).toEqual(original.toolFacts.chapters);
        expect(graph.use_cases).toEqual(original.toolFacts.use_cases);

        const firstPage = original.clean.docsPages[0];
        const shard = readJson(outDir, `data/tools/surveys/pages/${summary.clean.docsPages[0].id}.json`);
        expect(shard.docPieces).toEqual(firstPage.docPieces);
        expect(shard.bindings).toEqual(firstPage.bindings);
        expect(shard.findings).toEqual(firstPage.findings);
    });

    it('bundles cross-tool seam facts into the page shard that binds them', () => {
        const { payload, svOnlyId } = withSecondTool(fixturePayload('seam'));
        const { manifest, tools } = buildShards(payload);
        expect(manifest.codePrefixToSlug).toEqual({ SV: 'surveys', TR: 'tracing' });
        const ids = pageShardIds(payload.toolsBySlug.tracing.clean.docsPages.map(p => p.page));
        const shard = tools.tracing.pages[ids.get('/docs/distributed-tracing/installation')];
        expect(shard.facts[svOnlyId]).toMatchObject({ id: svOnlyId, toolSlug: 'surveys' });
        // Every fact any binding on that page cites resolves inside the shard.
        const cited = shard.bindings.flatMap(b => b.facts || []);
        expect(cited.every(fid => shard.facts[fid])).toBe(true);
    });

    it('gives readable, unique page shard ids', () => {
        const ids = pageShardIds(['/docs/a/b', '/docs/a-b', '/docs/A/B/']);
        expect([...ids.values()]).toEqual(['docs-a-b', 'docs-a-b-2', 'docs-a-b-3']);
    });

    it('builds use-case previews that match the browser details for the first facts and default surface', () => {
        const payload = fixturePayload('preview');
        const html = buildCleanRun({ docmapRoot: path.join(TMP, 'preview') }).html;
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
        const { tools } = buildShards(payload);
        const ucs = tools.surveys.summary.useCases;
        expect(ucs.length).toBeGreaterThan(0);
        for (const uc of ucs) {
            const full = vm.runInContext(`(function(){ const d = getUseCaseDetails(curIndex().useCases.find(u => u.key === ${JSON.stringify(uc.key)})); return JSON.stringify({ facts: d.facts.slice(0, 6).map(f => f.factKey), factCount: d.facts.length, procSurfaces: d.procSurfaces, surfaces: d.surfaces, procs: d.procedures.map(p => p.code), sections: d.sections.map(s => s.key) }); })()`, ctx);
            expect({
                facts: uc.preview.facts.map(f => f.factKey),
                factCount: uc.preview.factCount,
                procSurfaces: uc.preview.procSurfaces,
                surfaces: uc.preview.surfaces,
                procs: uc.preview.procedures.map(p => p.code),
                sections: uc.preview.sections.map(s => s.key),
            }).toEqual(JSON.parse(full));
        }
        expect(useCasePreview({ key: 'none', path: [] }, { sectionByKey: {}, sectionByCode: {}, factByCode: {}, factById: {} }).factCount).toBe(0);
    });

    it('routes #fact/<CODE> by code prefix and fetches only that tool\'s manifest, summary, and graph', async () => {
        const { payload } = withSecondTool(fixturePayload('routing'));
        const outDir = path.join(TMP, 'site-routing');
        writeStaticSite(payload, outDir);
        const trCode = payload.toolsBySlug.tracing.toolFacts.chapters.flatMap(ch => ch.sections).flatMap(s => s.refs).find(r => r.code).code;
        expect(trCode.startsWith('TR-')).toBe(true);

        const deep = await bootApp(outDir, `#fact/${trCode}`);
        expect(deep.fetched).toEqual(['data/manifest.json', 'data/tools/tracing/summary.json', 'data/tools/tracing/graph.json']);
        expect(deep.debug.drawer()).toMatchObject({ kind: 'fact', key: trCode });
        expect(deep.debug.state()).toMatchObject({ view: 'tool', activeTool: 'tracing', toolTab: 'graph' });

        const board = await bootApp(outDir, '#leaderboard');
        expect(board.fetched).toEqual(['data/manifest.json']);

        const ucTab = await bootApp(outDir, '#tool/surveys?tab=use-cases');
        expect(ucTab.fetched).toEqual(['data/manifest.json', 'data/tools/surveys/summary.json']);

        const graphTab = await bootApp(outDir, '#tool/surveys?tab=graph&q=SV-0');
        expect(graphTab.fetched).toEqual(['data/manifest.json', 'data/tools/surveys/summary.json', 'data/tools/surveys/graph.json']);

        const unknown = await bootApp(outDir, '#fact/ZZ-API-F-0001');
        expect(unknown.fetched).toEqual(['data/manifest.json']);
        expect(unknown.debug.state().view).toBe('leaderboard');
    });

    it('resolves #proc/<CODE>, #fact/<PROC_CODE>, tab=graph&q=<PROC_CODE>, and unknown ?tab=gaps cleanly', async () => {
        const { payload } = withSecondTool(fixturePayload('proc-routing'));
        const trSec = payload.toolsBySlug.tracing.toolFacts.chapters[0].sections[0];
        const procCode = 'TR-API-PR-99';
        trSec.procedures = [
            ...(trSec.procedures || []),
            {
                id: 'api-configure-otlp',
                code: procCode,
                surface_code: 'API',
                goal: 'Send OTLP trace spans to PostHog',
                entry: 'POST /i/v1/traces',
                steps: [{ text: 'Send protobuf spans with Authorization header.', facts: [trSec.refs[0].code] }],
            },
        ];

        const outDir = path.join(TMP, 'site-proc-routing');
        writeStaticSite(payload, outDir);

        // 1. `#proc/<CODE>` deep-links to tool, filters graph to section, and opens the procedure drawer
        const viaProcHash = await bootApp(outDir, `#proc/${procCode}`);
        expect(viaProcHash.fetched).toEqual([
            'data/manifest.json',
            'data/tools/tracing/summary.json',
            'data/tools/tracing/graph.json',
        ]);
        expect(viaProcHash.debug.drawer()).toMatchObject({ kind: 'proc', code: procCode });
        expect(viaProcHash.debug.state()).toMatchObject({
            view: 'tool',
            activeTool: 'tracing',
            toolTab: 'graph',
            graphQuery: trSec.code,
        });

        // 2. `#fact/<PROC_CODE>` also resolves `PR-*` procedure codes cleanly instead of leaving an empty drawer
        const viaFactHash = await bootApp(outDir, `#fact/${procCode}`);
        expect(viaFactHash.debug.drawer()).toMatchObject({ kind: 'proc', code: procCode });

        // 3. `#tool/tracing?tab=graph&q=<procCode>` matches `sec.procedures` in `renderToolGraphTab`
        let appHtml = '';
        const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
        const jsName = /<script defer src="(app\.[0-9a-f]+\.js)"><\/script>/.exec(html)[1];
        const appEl = {
            get innerHTML() {
                return appHtml;
            },
            set innerHTML(v) {
                appHtml = String(v);
            },
            querySelectorAll: () => [],
        };
        const docStub = new Proxy(
            {},
            {
                get: (_t, k) => {
                    if (k === 'getElementById') return id => (id === 'app' ? appEl : stub());
                    if (k === 'querySelectorAll') return () => [];
                    return stub();
                },
            }
        );
        const win = {
            location: { hash: `#tool/tracing?tab=graph&q=${procCode}` },
            addEventListener() {},
            matchMedia: () => ({ matches: false, addEventListener() {} }),
        };
        const ctx = vm.createContext({
            document: docStub,
            window: win,
            localStorage: { getItem: () => null, setItem() {} },
            URLSearchParams,
            console,
            history: {},
            navigator: {},
            setTimeout,
            fetch: url => {
                const file = path.join(outDir, url);
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: () => Promise.resolve(JSON.parse(fs.readFileSync(file, 'utf8'))),
                });
            },
        });
        vm.runInContext(fs.readFileSync(path.join(outDir, jsName), 'utf8'), ctx);
        for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 5));
        expect(appHtml).toContain(procCode);
        expect(appHtml).toContain('Send OTLP trace spans to PostHog');

        // 4. Unknown `?tab=gaps` normalizes cleanly to `'surfaces'`
        const gapsFallback = await bootApp(outDir, '#tool/tracing?tab=gaps');
        expect(gapsFallback.debug.state().toolTab).toBe('surfaces');
    });

    it('clean-run writes the sharded site instead of a monolithic index.html when asked', () => {
        const root = makeDocmapRoot(path.join(TMP, 'clean-sharded'), 'c');
        const outDir = path.join(TMP, 'clean-sharded-out');
        const result = buildCleanRun({ docmapRoot: root, outDir, sharded: true });
        expect(result.html).toBeNull();
        expect(result.site.files.map(f => f.path)).toContain('data/manifest.json');
        expect(fs.readFileSync(path.join(outDir, 'index.html'), 'utf8')).not.toContain('"toolsBySlug"');
    });
});
