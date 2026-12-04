import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

import {
  buildFactsDbFromFiles,
  closeAndCleanupFactsDb,
  exportFactsFromDb,
  exportFactsToFile,
  extractQueryTokens,
  insertFactsIntoDb,
  openFactsDb,
  queryFactsForPieces,
  searchFactsDb,
  withTempFactsDb,
} from '../tools/facts-sqlite.mjs';

function makeSampleFacts() {
  return [
    {
      factCode: 'TR-API-F-00001',
      leafKey: 'TR|API|posthog:rust/capture/src/otel/mod.rs#ingest_traces|route|a1',
      def: 'posthog:rust/capture/src/otel/mod.rs#ingest_traces',
      repo: 'posthog',
      path: 'rust/capture/src/otel/mod.rs',
      symbol: 'ingest_traces',
      surface: 'API',
      sectionKey: 'sec-otlp-ingestion',
      type: 'endpoint',
      claim: 'OTLP trace ingestion accepts protobuf or JSON payloads at `/i/v1/traces` with `$ai_trace_id` correlation.',
      quote: 'pub async fn ingest_traces() -> "/i/v1/traces" // $ai_trace_id',
      port: { kind: 'http', dir: 'in', key: '/i/v1/traces' },
      featureFlags: [
        { flag: 'TRACING_AI_EVENTS', scope: 'subfeature', via: 'caller', sourceFile: 'TraceAiEvents.tsx' },
      ],
      lines: '12-64',
      pin: { commit: 'deadbeef1234', code_hash: 'cafe0001', own_runs: [[12, 64]] },
    },
    {
      factCode: 'TR-TS-F-00002',
      leafKey: 'TR|TS|posthog-js:packages/browser/src/extensions/conversations/index.ts#isAvailable|method|b2',
      def: 'posthog-js:packages/browser/src/extensions/conversations/index.ts#isAvailable',
      repo: 'posthog-js',
      path: 'packages/browser/src/extensions/conversations/index.ts',
      symbol: 'isAvailable',
      surface: 'WEB',
      sectionKey: 'sec-widget-api',
      type: 'method',
      claim: 'Checks widget availability — handles unicode "café → 日本語" and single/double quotes `\'ok\'` cleanly.',
      quote: 'public isAvailable(): boolean { return Boolean(this._instance) && "café" !== \'no\'; }',
      port: null,
      featureFlags: [],
      lines: '88-96',
      pin: 'abcdef01-12345678',
    },
    {
      factCode: 'TR-MCP-F-00003',
      leafKey: 'TR|MCP|posthog:products/replay_vision/mcp/tools.yaml#vision-scanners-draft|tool|c3',
      def: 'posthog:products/replay_vision/mcp/tools.yaml#vision-scanners-draft',
      repo: 'posthog',
      path: 'products/replay_vision/mcp/tools.yaml',
      symbol: 'vision-scanners-draft',
      surface: 'MCP',
      sectionKey: 'sec-scanners',
      type: 'limit',
      claim: 'Video capture runs at 1200x480 resolution via MCP tool `vision-scanners-draft`.',
      quote: 'vision-scanners-draft: max_width=1200 max_height=480',
      port: { kind: 'mcp_tool', dir: 'in', key: 'vision-scanners-draft' },
      featureFlags: ['PRODUCT_REPLAY_VISION'],
      lines: '4-19',
      pin: { commit: '99887766', code_hash: '55443322' },
    },
  ];
}

describe('facts-sqlite roundtrip, lifecycle, and benchmark', () => {
  it('roundtrips JSON and YAML files losslessly (deep-equal + byte-identical re-export) with multi-product isolation', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'facts-rt-'));
    try {
      const sampleA = makeSampleFacts();
      const sampleB = [
        {
          factCode: 'SUP-WEB-F-00001',
          leafKey: 'SUP|WEB|posthog-js:packages/browser/src/conversations.ts#show|method|s1',
          def: 'posthog-js:packages/browser/src/conversations.ts#show',
          repo: 'posthog-js',
          path: 'packages/browser/src/conversations.ts',
          symbol: 'show',
          surface: 'WEB',
          sectionKey: 'sec-widget',
          type: 'method',
          claim: 'Opens the Support widget overlay programmatically via `posthog.conversations.show()`.',
          quote: 'show(): void { this._setOpen(true); }',
          port: null,
          featureFlags: [],
          lines: '101-108',
          pin: { commit: '1111aaaa', code_hash: '2222bbbb' },
        },
      ];

      // Intentionally shuffle input order to prove deterministic leafKey sorting on export
      const inJsonPath = join(tmpDir, 'tracing.in.json');
      const inYamlPath = join(tmpDir, 'support.in.yml');
      writeFileSync(inJsonPath, JSON.stringify([sampleA[2], sampleA[0], sampleA[1]], null, 2));
      writeFileSync(inYamlPath, yaml.dump(sampleB, { lineWidth: 120 }));

      const dbPath = join(tmpDir, 'roundtrip.sqlite');
      const built = buildFactsDbFromFiles({
        files: [
          { product: 'tracing', path: inJsonPath },
          { product: 'support', path: inYamlPath },
        ],
        dbPath,
        reset: true,
      });
      expect(built.counts).toEqual({ tracing: 3, support: 1 });
      expect(built.total).toBe(4);

      // Multi-product isolation + exact identifier FTS5 search
      const traceHits = searchFactsDb(built.db, '`/i/v1/traces` `$ai_trace_id`', { product: 'tracing' });
      expect(traceHits.length).toBe(1);
      expect(traceHits[0].symbol).toBe('ingest_traces');
      expect(searchFactsDb(built.db, '`/i/v1/traces`', { product: 'support' })).toEqual([]);
      expect(searchFactsDb(built.db, 'vision-scanners-draft 1200', { product: 'tracing' })[0].fact_code).toBe('TR-MCP-F-00003');
      expect(searchFactsDb(built.db, 'isAvailable', { product: 'tracing' })[0].fact_code).toBe('TR-TS-F-00002');

      // Export pass 1: DB -> JSON & YAML
      const outJson1 = join(tmpDir, 'tracing.out1.json');
      const outYaml1 = join(tmpDir, 'support.out1.yml');
      const expA1 = exportFactsToFile(built.db, 'tracing', outJson1);
      const expB1 = exportFactsToFile(built.db, 'support', outYaml1);
      closeAndCleanupFactsDb(built.db, dbPath);

      const expectedSortedA = [...sampleA].sort((a, b) => a.leafKey.localeCompare(b.leafKey));
      expect(expA1.facts).toEqual(expectedSortedA);
      expect(expB1.facts).toEqual(sampleB);

      // Roundtrip pass 2: exported files -> fresh DB -> re-export, verify byte-for-byte identical
      const dbPath2 = join(tmpDir, 'roundtrip2.sqlite');
      const built2 = buildFactsDbFromFiles({
        files: [
          { product: 'tracing', path: outJson1 },
          { product: 'support', path: outYaml1 },
        ],
        dbPath: dbPath2,
        reset: true,
      });
      const outJson2 = join(tmpDir, 'tracing.out2.json');
      const outYaml2 = join(tmpDir, 'support.out2.yml');
      exportFactsToFile(built2.db, 'tracing', outJson2);
      exportFactsToFile(built2.db, 'support', outYaml2);
      closeAndCleanupFactsDb(built2.db, dbPath2, { removeFiles: true });

      expect(readFileSync(outJson2, 'utf8')).toBe(readFileSync(outJson1, 'utf8'));
      expect(readFileSync(outYaml2, 'utf8')).toBe(readFileSync(outYaml1, 'utf8'));
      expect(existsSync(dbPath2)).toBe(false);
      expect(existsSync(`${dbPath2}-wal`)).toBe(false);
      expect(existsSync(`${dbPath2}-shm`)).toBe(false);

      // Verify YAML outline file ingestion (`sections[].refs[]`)
      const outlineYaml = join(tmpDir, 'ch-sample.yml');
      writeFileSync(outlineYaml, yaml.dump({
        key: 'ch-sample',
        title: 'Sample Chapter',
        sections: [{
          key: 'sec-sample',
          refs: [{
            code: 'SV-UI-F-00001',
            surface: 'UI',
            repo: 'posthog',
            path: 'products/surveys/frontend/App.tsx',
            symbol: 'SurveyForm',
            lines: '10-40',
            claim_type: 'behavior',
            claim: 'Renders the survey creation form.',
            quote: 'export function SurveyForm() {',
            pin: 'abc-def',
          }],
        }],
      }));
      const outlineDbPath = join(tmpDir, 'outline.sqlite');
      const builtOutline = buildFactsDbFromFiles({
        files: [{ product: 'surveys', path: outlineYaml }],
        dbPath: outlineDbPath,
        reset: true,
      });
      const exportedOutline = exportFactsFromDb(builtOutline.db, 'surveys');
      expect(exportedOutline).toHaveLength(1);
      expect(exportedOutline[0].factCode).toBe('SV-UI-F-00001');
      expect(exportedOutline[0].sectionKey).toBe('sec-sample');
      closeAndCleanupFactsDb(builtOutline.db, outlineDbPath, { removeFiles: true });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('guarantees setup/teardown hygiene on reset, persisted reopen integrity, and withTempFactsDb error paths', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'facts-hygiene-'));
    try {
      const dbPath = join(tmpDir, 'persisted.sqlite');

      // First build + persist + close (flushes WAL)
      const db1 = openFactsDb(dbPath, { reset: true });
      insertFactsIntoDb(db1, 'tracing', makeSampleFacts());
      closeAndCleanupFactsDb(db1, dbPath, { removeFiles: false });
      expect(existsSync(dbPath)).toBe(true);

      // Reopen persisted DB -> integrity check & FTS5 queries pass
      const dbReopen = openFactsDb(dbPath, { reset: false });
      const integrity = dbReopen.prepare('PRAGMA integrity_check;').get();
      expect(Object.values(integrity)[0]).toBe('ok');
      expect(searchFactsDb(dbReopen, '$ai_trace_id', { product: 'tracing' })).toHaveLength(1);
      closeAndCleanupFactsDb(dbReopen, dbPath, { removeFiles: false });

      // reset: true cleanly replaces prior DB + any sidecars
      const dbReset = openFactsDb(dbPath, { reset: true });
      expect(exportFactsFromDb(dbReset, 'tracing')).toEqual([]);
      closeAndCleanupFactsDb(dbReset, dbPath, { removeFiles: true });
      expect(existsSync(dbPath)).toBe(false);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);

      // withTempFactsDb: success path removes temp dir and DB files
      let capturedDir = '';
      let capturedDbPath = '';
      const okRes = await withTempFactsDb(({ db, dbPath: p, tmpDir: d }) => {
        capturedDir = d;
        capturedDbPath = p;
        insertFactsIntoDb(db, 'tracing', makeSampleFacts());
        return exportFactsFromDb(db, 'tracing').length;
      });
      expect(okRes).toBe(3);
      expect(existsSync(capturedDbPath)).toBe(false);
      expect(existsSync(capturedDir)).toBe(false);

      // withTempFactsDb: thrown error still cleans up 100% of files/dirs
      let errDir = '';
      let errDbPath = '';
      await expect(
        withTempFactsDb(({ db, dbPath: p, tmpDir: d }) => {
          errDir = d;
          errDbPath = p;
          insertFactsIntoDb(db, 'tracing', makeSampleFacts());
          throw new Error('intentional boom');
        })
      ).rejects.toThrow('intentional boom');
      expect(existsSync(errDbPath)).toBe(false);
      expect(existsSync(`${errDbPath}-wal`)).toBe(false);
      expect(existsSync(`${errDbPath}-shm`)).toBe(false);
      expect(existsSync(errDir)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('benchmarks 5,000 facts file -> sqlite -> 20 BM25/exact queries -> file -> teardown within budget', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'facts-bench-'));
    try {
      const N = 5000;
      const surfaces = ['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'RB'];
      const facts = [];
      for (let i = 0; i < N; i++) {
        const surf = surfaces[i % surfaces.length];
        const isNeedleA = i === 1234;
        const isNeedleB = i === 3456;
        facts.push({
          factCode: `BENCH-${surf}-F-${String(i + 1).padStart(5, '0')}`,
          leafKey: `BENCH|${surf}|posthog:products/bench/mod_${i % 50}.ts#sym_${i}|fact|${String(i).padStart(5, '0')}`,
          def: `posthog:products/bench/mod_${i % 50}.ts#sym_${i}`,
          repo: 'posthog',
          path: `products/bench/mod_${i % 50}.ts`,
          symbol: isNeedleA ? 'vision-scanners-draft' : isNeedleB ? 'isAvailable' : `handleOperation${i}`,
          surface: surf,
          sectionKey: `sec-group-${i % 20}`,
          type: i % 3 === 0 ? 'limit' : 'behavior',
          claim: isNeedleA
            ? 'MCP tool `vision-scanners-draft` captures video frames up to 1200x480 resolution.'
            : isNeedleB
              ? 'Client helper `isAvailable()` returns true when `$ai_trace_id` instrumentation is initialized.'
              : `Operation ${i} validates request quota=${(i % 90) + 10} on route /api/projects/bench/${i % 40}.`,
          quote: isNeedleA
            ? 'const MAX_WIDTH = 1200; // vision-scanners-draft'
            : isNeedleB
              ? 'export function isAvailable(): boolean { return Boolean(traceId); }'
              : `export function handleOperation${i}(limit = ${(i % 90) + 10}) { return limit; }`,
          port: i % 4 === 0 ? { kind: 'http', dir: 'in', key: `/api/projects/bench/${i % 40}` } : null,
          featureFlags: i % 10 === 0 ? [{ flag: `BENCH_FLAG_${i % 5}`, scope: 'subfeature', via: 'direct' }] : [],
          lines: `${(i % 200) + 1}-${(i % 200) + 25}`,
          pin: { commit: '0123456789ab', code_hash: `hash${String(i).padStart(5, '0')}` },
        });
      }

      const t0 = performance.now();
      const inPath = join(tmpDir, 'bench-5000.json');
      writeFileSync(inPath, JSON.stringify(facts));
      const tSetup = performance.now();

      const dbPath = join(tmpDir, 'bench-5000.sqlite');
      const { db, total } = buildFactsDbFromFiles({
        files: [{ product: 'bench', path: inPath }],
        dbPath,
        reset: true,
      });
      const tBuild = performance.now();
      expect(total).toBe(N);

      const queryTexts = [
        'Use `vision-scanners-draft` with 1200px width',
        'Call `isAvailable()` to inspect `$ai_trace_id` status',
        ...Array.from({ length: 18 }, (_, k) => `Route /api/projects/bench/${k} validates quota for handleOperation${k * 200}`),
      ];
      let totalHits = 0;
      for (let q = 0; q < queryTexts.length; q++) {
        const res = queryFactsForPieces(
          db,
          [{ headingPath: `Section ${q}`, text: queryTexts[q], surfaceHint: surfaces[q % surfaces.length] }],
          { product: 'bench', limit: 40 }
        );
        totalHits += res.inProductIndices.length;
        if (q === 0) expect(res.inProductIndices).toContain(1234);
        if (q === 1) expect(res.inProductIndices).toContain(3456);
      }
      const tQuery = performance.now();
      expect(totalHits).toBeGreaterThan(20);

      const outPath = join(tmpDir, 'bench-5000.out.json');
      const exp = exportFactsToFile(db, 'bench', outPath);
      const tExport = performance.now();
      expect(exp.count).toBe(N);

      closeAndCleanupFactsDb(db, dbPath, { removeFiles: true });
      const tTeardown = performance.now();

      const setupMs = +(tSetup - t0).toFixed(1);
      const buildMs = +(tBuild - tSetup).toFixed(1);
      const queryMs = +(tQuery - tBuild).toFixed(1);
      const exportMs = +(tExport - tQuery).toFixed(1);
      const teardownMs = +(tTeardown - tExport).toFixed(1);
      const totalPipelineMs = +(tTeardown - tSetup).toFixed(1);

      console.log(
        `[facts-sqlite benchmark 5,000 facts] writeInput=${setupMs}ms | buildDb+FTS5=${buildMs}ms | 20queries=${queryMs}ms (${(queryMs / 20).toFixed(2)}ms/q) | exportFile=${exportMs}ms | teardown=${teardownMs}ms | total(build->teardown)=${totalPipelineMs}ms`
      );
      expect(totalPipelineMs).toBeLessThan(2000);
      expect(existsSync(dbPath)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('matches dotted SDK calls, strips markdown link URLs before exact extraction, and quotes 2-5 word **Bold** UI labels', () => {
    const tokens = extractQueryTokens([
      'See the [evaluation reports guide](/docs/ai-evals/evaluation-reports) and <Link to="/docs/ai-evals/overview">overview</Link>.',
      '![Architecture](/docs/ai-observability/arch.png)',
      'Compute 2 ** 8, skip **x** and click **Load more** or open **AI engineering > Manage jobs** to inspect `/i/v1/traces`.',
      '**Note:** **This bold sentence has way more than five words** and **`$ai_trace_id` header** stays code-only.',
      'Invoke `callbacks[0](trace_id)` or `client.messages.create()` in Python.',
    ].join('\n'));

    // Markdown link target URLs must never leak into exactIdentifiers or generalTerms
    expect(tokens.exactIdentifiers.some(t => t.includes('/docs/'))).toBe(false);
    expect(tokens.exactIdentifiers).not.toContain('ai-evals');
    expect(tokens.exactIdentifiers).not.toContain('evaluation-reports');
    expect(tokens.generalTerms.some(t => t.includes('evaluation-reports'))).toBe(false);

    // Real standalone routes and code array calls stay intact
    expect(tokens.exactIdentifiers).toContain('/i/v1/traces');
    expect(tokens.exactIdentifiers).toContain('trace_id');

    // 2-5 word **Bold** UI labels become phrase terms; 1-word, >5-word, and backticked bold spans do not
    expect(tokens.exactIdentifiers).toContain('Load more');
    expect(tokens.exactIdentifiers).toContain('AI engineering');
    expect(tokens.exactIdentifiers).toContain('Manage jobs');
    expect(tokens.exactIdentifiers).not.toContain('Note');
    expect(tokens.exactIdentifiers.some(t => t.startsWith('This bold sentence'))).toBe(false);
    expect(tokens.exactIdentifiers.some(t => t.includes('header'))).toBe(false);

    const db = openFactsDb(':memory:');
    try {
      insertFactsIntoDb(db, 'ai-observability', [
        {
          _idx: 0,
          factCode: 'AIO-PY-F-00001',
          leafKey: 'k0',
          def: 'posthog-python:posthog/ai/anthropic/anthropic.py#WrappedMessages.create',
          repo: 'posthog-python',
          path: 'posthog/ai/anthropic/anthropic.py',
          symbol: 'WrappedMessages.create',
          surface: 'PY',
          claim: 'Sync wrapper capturing generation telemetry.',
          quote: 'def create(self, **kwargs):',
        },
        {
          _idx: 1,
          factCode: 'AIO-UI-F-00002',
          leafKey: 'k1',
          def: 'posthog:products/llm_analytics/frontend/constants.ts#EVAL_REPORTS_DOCS_URL',
          repo: 'posthog',
          path: 'products/llm_analytics/frontend/constants.ts',
          symbol: 'EVAL_REPORTS_DOCS_URL',
          surface: 'UI',
          claim: 'Documentation URL constant pointing to /docs/ai-evals/evaluation-reports.',
          quote: 'export const EVAL_REPORTS_DOCS_URL = "https://posthog.com/docs/ai-evals/evaluation-reports"',
        },
        {
          _idx: 2,
          factCode: 'AIO-API-F-00003',
          leafKey: 'k2',
          def: 'posthog:products/llm_analytics/backend/schedules.py#send_scheduled_summary',
          repo: 'posthog',
          path: 'products/llm_analytics/backend/schedules.py',
          symbol: 'send_scheduled_summary',
          surface: 'API',
          claim: 'Sends scheduled evaluation summary notifications to Slack or email.',
          quote: 'def send_scheduled_summary(report_id):',
        },
        {
          _idx: 3,
          factCode: 'AIO-UI-F-00004',
          leafKey: 'k3',
          def: 'posthog:products/llm_analytics/frontend/TraceList.tsx#TraceListPagination',
          repo: 'posthog',
          path: 'products/llm_analytics/frontend/TraceList.tsx',
          symbol: 'TraceListPagination',
          surface: 'UI',
          claim: 'Renders pagination button at bottom of trace table.',
          quote: '<LemonButton onClick={fetchNext}>Load more</LemonButton>',
        },
        {
          _idx: 4,
          factCode: 'AIO-UI-F-00005',
          leafKey: 'k4',
          def: 'posthog:products/llm_analytics/frontend/TraceView.tsx#TraceLoader',
          repo: 'posthog',
          path: 'products/llm_analytics/frontend/TraceView.tsx',
          symbol: 'TraceLoader',
          surface: 'UI',
          claim: 'Loads initial trace metadata on mount.',
          quote: 'async function loadTraceMetadata() {}',
        },
      ]);

      // 1. Dotted `messages.create` matches `WrappedMessages.create` (no longer glued by `.` in tokenchars)
      const dotted = queryFactsForPieces(
        db,
        [{ headingPath: 'Anthropic', text: 'Call `messages.create` with your prompt.', surfaceHint: 'PY' }],
        { product: 'ai-observability', limit: 5 }
      );
      expect(dotted.inProductIndices[0]).toBe(0);
      expect(searchFactsDb(db, '`messages.create`', { product: 'ai-observability' })[0].symbol).toBe('WrappedMessages.create');

      // 2. Markdown link URL (/docs/ai-evals/evaluation-reports) does not hijack top slot for EVAL_REPORTS_DOCS_URL
      const linked = queryFactsForPieces(
        db,
        [{
          headingPath: 'Notifications',
          text: 'Configure scheduled summary notifications in [evaluation reports](/docs/ai-evals/evaluation-reports) for Slack or email.',
          surfaceHint: 'API',
        }],
        { product: 'ai-observability', limit: 5 }
      );
      expect(linked.inProductIndices[0]).toBe(2);

      // 3. Multi-word **Load more** phrase ranks exact UI button fact #1 above generic `load` hits
      const boldUi = queryFactsForPieces(
        db,
        [{ headingPath: 'Pagination', text: 'Click **Load more** to fetch older rows.', surfaceHint: 'UI' }],
        { product: 'ai-observability', limit: 5 }
      );
      expect(boldUi.inProductIndices[0]).toBe(3);
    } finally {
      db.close();
    }
  });

  it('splits slash-separated words (logs/metrics, input/output) while preserving exact HTTP route and path boosts', () => {
    const tokens = extractQueryTokens(
      'Correlate logs/metrics and input/output token counts when posting spans to `/i/v1/traces`.'
    );
    expect(tokens.generalTerms).toContain('logs');
    expect(tokens.generalTerms).toContain('metrics');
    expect(tokens.generalTerms).toContain('input');
    expect(tokens.generalTerms).toContain('output');
    expect(tokens.exactIdentifiers).not.toContain('/metrics');
    expect(tokens.exactIdentifiers).not.toContain('/output');
    expect(tokens.exactIdentifiers).toContain('/i/v1/traces');

    const db = openFactsDb(':memory:');
    try {
      const ddl = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'facts_fts'")
        .get();
      expect(ddl.sql).toContain("tokenchars '_-$'");
      expect(ddl.sql).not.toContain("tokenchars '_-$/'");

      insertFactsIntoDb(db, 'logs', [
        {
          _idx: 0,
          factCode: 'LOG-UI-F-00001',
          leafKey: 'k0',
          def: 'posthog:products/logs/frontend/Overview.tsx#LogsMetricsToggle',
          repo: 'posthog',
          path: 'products/logs/frontend/Overview.tsx',
          symbol: 'LogsMetricsToggle',
          surface: 'UI',
          claim: 'Switches between logs/metrics panels and shows input/output summary.',
          quote: 'const label = "logs/metrics · input/output";',
        },
        {
          _idx: 1,
          factCode: 'LOG-PY-F-00002',
          leafKey: 'k1',
          def: 'posthog:products/logs/backend/usage.py#count_tokens',
          repo: 'posthog',
          path: 'products/logs/backend/usage.py',
          symbol: 'count_tokens',
          surface: 'API',
          claim: 'Aggregates input and output token counts across span attributes.',
          quote: 'def count_tokens(input_tokens, output_tokens):',
        },
        {
          _idx: 2,
          factCode: 'LOG-DEC-F-00003',
          leafKey: 'k2',
          def: 'posthog:products/logs/backend/schema.py#validate_trace_key',
          repo: 'posthog',
          path: 'products/logs/backend/schema.py',
          symbol: 'validate_trace_key',
          surface: 'API',
          claim: 'Validates dotted config key i.v1.traces for legacy trace forwarding.',
          quote: 'LEGACY_KEY = "i.v1.traces"',
        },
        {
          _idx: 3,
          factCode: 'LOG-API-F-00004',
          leafKey: 'k3',
          def: 'posthog:rust/capture/src/otel/ingest.rs#ingest_traces',
          repo: 'posthog',
          path: 'rust/capture/src/otel/ingest.rs',
          symbol: 'ingest_traces',
          surface: 'API',
          port: { kind: 'http', dir: 'in', key: 'POST /i/v1/traces' },
          claim: 'Accepts OTLP HTTP trace batches on /i/v1/traces.',
          quote: 'Router::new().route("/i/v1/traces", post(ingest_traces))',
        },
      ]);

      // Fact containing `logs/metrics` matches prose query with separate `logs` and `metrics`
      const fromFactSlash = queryFactsForPieces(
        db,
        [{ headingPath: 'Panels', text: 'Switch between logs and metrics panels.', surfaceHint: 'UI' }],
        { product: 'logs', limit: 5 }
      );
      expect(fromFactSlash.inProductIndices[0]).toBe(0);

      // Query containing `input/output` matches fact with separate `input` and `output` words
      const fromDocSlash = queryFactsForPieces(
        db,
        [{ headingPath: 'Token usage', text: 'Aggregates input/output token counts across span attributes.', surfaceHint: 'API' }],
        { product: 'logs', limit: 5 }
      );
      expect(fromDocSlash.inProductIndices[0]).toBe(1);

      // Exact HTTP route `/i/v1/traces` outranks non-slash `i.v1.traces` decoy that shares the same FTS5 sub-tokens
      const routeRes = queryFactsForPieces(
        db,
        [{ headingPath: 'Ingestion', text: 'Send OTLP payloads to `/i/v1/traces`.', surfaceHint: 'API' }],
        { product: 'logs', limit: 5 }
      );
      expect(routeRes.inProductIndices[0]).toBe(3);
      expect(searchFactsDb(db, '`/i/v1/traces`', { product: 'logs' })[0].fact_code).toBe('LOG-API-F-00004');

      // Exact multi-segment file path boost
      const pathRes = queryFactsForPieces(
        db,
        [{ headingPath: 'Source', text: 'Implemented in rust/capture/src/otel/ingest.rs handler.', surfaceHint: 'API' }],
        { product: 'logs', limit: 5 }
      );
      expect(pathRes.inProductIndices[0]).toBe(3);
    } finally {
      db.close();
    }
  });

  it('normalizes comma and underscore numbers (100,000 / 100_000 -> 100000) and keeps 1-digit numeric query terms', () => {
    const tokens = extractQueryTokens([
      '1. Batch up to 100,000 events or `100_000` rows per flush.',
      'Flushes every 5 minutes on tier 5 when hitting `/i/v1/traces`.',
    ].join('\n'));

    expect(tokens.exactIdentifiers).toContain('100000');
    expect(tokens.generalTerms).toContain('100000');
    expect(tokens.exactIdentifiers).not.toContain('100');
    expect(tokens.exactIdentifiers).not.toContain('000');
    expect(tokens.exactIdentifiers).not.toContain('100_000');
    expect(tokens.exactIdentifiers).toContain('5');
    expect(tokens.generalTerms).toContain('5');
    // Does not split `1` out of `/i/v1/traces` or markdown list marker `1.`
    expect(tokens.exactIdentifiers).not.toContain('1');

    const db = openFactsDb(':memory:');
    try {
      insertFactsIntoDb(db, 'workflows', [
        {
          _idx: 0,
          factCode: 'WF-API-F-00001',
          leafKey: 'k0',
          def: 'posthog:products/workflows/limits.ts#MAX_BATCH_EVENTS',
          repo: 'posthog',
          path: 'products/workflows/limits.ts',
          symbol: 'MAX_BATCH_EVENTS',
          surface: 'API',
          claim: 'Caps workflow batch size at 100000 events.',
          quote: 'export const MAX_BATCH_EVENTS = 100000;',
        },
        {
          _idx: 1,
          factCode: 'WF-PY-F-00002',
          leafKey: 'k1',
          def: 'posthog:products/workflows/quota.py#MAX_QUEUE_ROWS',
          repo: 'posthog',
          path: 'products/workflows/quota.py',
          symbol: 'MAX_QUEUE_ROWS',
          surface: 'API',
          claim: 'Caps queued rows at 50,000 per environment.',
          quote: 'MAX_QUEUE_ROWS = 50_000',
        },
        {
          _idx: 2,
          factCode: 'WF-API-F-00003',
          leafKey: 'k2',
          def: 'posthog:products/workflows/flush.ts#FLUSH_TIER_15',
          repo: 'posthog',
          path: 'products/workflows/flush.ts',
          symbol: 'FLUSH_TIER_15',
          surface: 'API',
          claim: 'Flushes queue every 15 minutes on tier 2.',
          quote: 'export const FLUSH_MINUTES = 15; // tier 2',
        },
        {
          _idx: 3,
          factCode: 'WF-API-F-00004',
          leafKey: 'k3',
          def: 'posthog:products/workflows/flush.ts#FLUSH_TIER_5',
          repo: 'posthog',
          path: 'products/workflows/flush.ts',
          symbol: 'FLUSH_TIER_5',
          surface: 'API',
          claim: 'Flushes queue every 5 minutes on tier 5.',
          quote: 'export const FLUSH_MINUTES = 5; // tier 5',
        },
      ]);

      const commaHit = queryFactsForPieces(
        db,
        [{ headingPath: 'Limits', text: 'Workflow batches support up to 100,000 events.', surfaceHint: 'API' }],
        { product: 'workflows', limit: 5 }
      );
      expect(commaHit.inProductIndices[0]).toBe(0);

      const underscoreHit = queryFactsForPieces(
        db,
        [{ headingPath: 'Limits', text: 'Set batch ceiling to `100_000` events.', surfaceHint: 'API' }],
        { product: 'workflows', limit: 5 }
      );
      expect(underscoreHit.inProductIndices[0]).toBe(0);

      // Plain `50000` query matches fact written with `50,000` in claim and `50_000` in quote
      expect(searchFactsDb(db, '50000 queued rows', { product: 'workflows' })[0].fact_code).toBe('WF-PY-F-00002');

      // 1-digit `5` distinguishes `5 minutes` / `tier 5` from `15 minutes` / `tier 2`
      const singleDigitHit = queryFactsForPieces(
        db,
        [{ headingPath: 'Flush', text: 'Flushes queue every 5 minutes on tier 5.', surfaceHint: 'API' }],
        { product: 'workflows', limit: 5 }
      );
      expect(singleDigitHit.inProductIndices[0]).toBe(3);
    } finally {
      db.close();
    }
  });

  it('extracts unbolded first-column Markdown table_row keys as phrase query terms', () => {
    const tableTokens = extractQueryTokens([
      '| Action | Description |',
      '| --- | --- |',
      '| Capture Event | Sends an analytics event to PostHog |',
      '| Get ticket (beta) | Retrieves a conversation ticket by ID |',
      '```rust',
      '|lhs, rhs| lhs + rhs',
      '```',
    ].join('\n'));

    expect(tableTokens.exactIdentifiers).toContain('Capture Event');
    expect(tableTokens.exactIdentifiers).toContain('Get ticket');
    expect(tableTokens.exactIdentifiers).not.toContain('Action');
    expect(tableTokens.exactIdentifiers).not.toContain('lhs, rhs');

    const db = openFactsDb(':memory:');
    try {
      insertFactsIntoDb(db, 'workflows', [
        {
          _idx: 0,
          factCode: 'WF-GEN-F-00001',
          leafKey: 'k0',
          def: 'posthog:products/workflows/router.ts#dispatchPipeline',
          repo: 'posthog',
          path: 'products/workflows/router.ts',
          symbol: 'dispatchPipeline',
          surface: 'API',
          claim: 'Dispatches event queues so workers get each ticket and capture status metrics.',
          quote: 'function dispatchPipeline(event, ticket) { return getStatus(capture); }',
        },
        {
          _idx: 1,
          factCode: 'WF-ACT-F-00002',
          leafKey: 'k1',
          def: 'posthog:products/workflows/templates/capture.py#template_capture_event',
          repo: 'posthog',
          path: 'products/workflows/templates/capture.py',
          symbol: 'template_capture_event',
          surface: 'API',
          claim: 'Built-in Capture Event workflow template sends custom PostHog events.',
          quote: 'name="Capture Event"',
        },
        {
          _idx: 2,
          factCode: 'WF-MCP-F-00003',
          leafKey: 'k2',
          def: 'posthog:products/conversations/mcp/tools.yaml#tickets-get',
          repo: 'posthog',
          path: 'products/conversations/mcp/tools.yaml',
          symbol: 'tickets-get',
          surface: 'MCP',
          claim: 'MCP tool Get ticket fetches a single support ticket record.',
          quote: 'title: Get ticket',
        },
      ]);

      const captureRow = queryFactsForPieces(
        db,
        [{ kind: 'table_row', headingPath: 'Templates', text: '| Capture Event | Sends a custom event |', surfaceHint: 'API' }],
        { product: 'workflows', limit: 5 }
      );
      expect(captureRow.inProductIndices[0]).toBe(1);

      const ticketRow = queryFactsForPieces(
        db,
        [{ kind: 'table_row', headingPath: 'Tools', text: '| Get ticket | Fetches a single ticket |', surfaceHint: 'MCP' }],
        { product: 'workflows', limit: 5 }
      );
      expect(ticketRow.inProductIndices[0]).toBe(2);
    } finally {
      db.close();
    }
  });

  it('reserves up to top-3 BM25 hits per piece before filling remaining chunk pool slots by global score', () => {
    const db = openFactsDb(':memory:');
    try {
      const facts = [];
      // 110 generic hub facts that match shared vocabulary across 21 of the 22 pieces in the chunk
      for (let i = 0; i < 110; i++) {
        const group = i % 5;
        facts.push({
          _idx: i,
          factCode: `WF-HUB-F-${String(i).padStart(5, '0')}`,
          leafKey: `hub-${String(i).padStart(5, '0')}`,
          def: `posthog:products/workflows/hub_${group}.ts#hubHandler${i}`,
          repo: 'posthog',
          path: `products/workflows/hub_${group}.ts`,
          symbol: `workflowTriggerHubGroup${group}`,
          surface: 'API',
          claim: `Workflow trigger execution pipeline channel group${group} batch processor variant ${i}.`,
          quote: `export const workflowTriggerChannel${group}_${i} = true;`,
        });
      }
      // 3 single-piece leaf facts matching ONLY piece #21 (`hmac_sha256_signature` webhook verification)
      for (let k = 0; k < 3; k++) {
        const idx = 110 + k;
        facts.push({
          _idx: idx,
          factCode: `WF-LEAF-F-0000${k + 1}`,
          leafKey: `leaf-${k}`,
          def: `posthog:products/workflows/webhook_hmac.ts#verifyHmac${k}`,
          repo: 'posthog',
          path: 'products/workflows/webhook_hmac.ts',
          symbol: `verifyWebhookHmac${k}`,
          surface: 'API',
          claim: `Verifies hmac_sha256_signature header digest step ${k} for incoming webhook requests.`,
          quote: `const sig = headers["hmac_sha256_signature"]; // step ${k}`,
        });
      }
      insertFactsIntoDb(db, 'workflows', facts);

      // 22-piece chunk: 21 pieces hit the 110 shared hub facts (giving all 110 hub facts huge multi-piece global scores),
      // while piece #21 uniquely needs leaf facts 110, 111, 112.
      const pieces = [
        ...Array.from({ length: 21 }, (_, pIdx) => ({
          headingPath: 'Workflow triggers',
          text: `Configure \`workflowTriggerHubGroup${pIdx % 5}\` workflow trigger execution pipeline channel group${pIdx % 5} batch processor.`,
          surfaceHint: 'API',
        })),
        {
          headingPath: 'Webhook security',
          text: 'Verify the `hmac_sha256_signature` header digest on incoming webhook requests.',
          surfaceHint: 'API',
        },
      ];

      const res = queryFactsForPieces(db, pieces, { product: 'workflows', limit: 95 });
      expect(res.inProductIndices).toHaveLength(95);
      expect(res.inProductIndices).toContain(110);
      expect(res.inProductIndices).toContain(111);
      expect(res.inProductIndices).toContain(112);
    } finally {
      db.close();
    }
  });
});
