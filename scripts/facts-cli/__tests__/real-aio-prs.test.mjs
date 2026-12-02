import { afterEach, describe, expect, it } from 'vitest';
import { createFactsTestWorkspace, makeSeededFact } from './helpers/fixture.mjs';

const activeWorkspaces = [];
afterEach(() => {
  while (activeWorkspaces.length) activeWorkspaces.pop().cleanup();
});

describe('7 real PostHog/posthog AI Observability PR replay cases', () => {
  it('1. #145197 (84ccc52d): same-MD5 import-only refactor -> tip_bump_only with 0 stale claims', async () => {
    const v1 = [
      'from posthog.models import Team',
      '',
      'def list_today_highlights(team: Team) -> list[dict]:',
      '    return [{"kind": "ai_trace_spike"}]',
    ].join('\n');
    const fnSlice = 'def list_today_highlights(team: Team) -> list[dict]:\n    return [{"kind": "ai_trace_spike"}]';

    const ws = createFactsTestWorkspace({
      baseCommit: 'd52a6ee9',
      sourceFiles: {
        'posthog:products/ai_observability/backend/facade/today_highlights.py': v1,
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-002072',
          path: 'products/ai_observability/backend/facade/today_highlights.py',
          symbol: 'list_today_highlights',
          summary: 'Returns AI trace spike items for Today highlights.',
          quote: 'def list_today_highlights(team: Team) -> list[dict]:',
          sliceText: fnSlice,
          commit: 'd52a6ee9',
        }),
      ],
      pages: [
        {
          page: '/docs/ai-observability/overview',
          source: 'contents/docs/ai-observability/overview.mdx',
          live: true,
          pieces: [{
            id: 'overview#p1',
            claimId: 'AIO-ALL-C-000100',
            lines: [5, 5],
            line: 5,
            kind: 'paragraph',
            text: 'Overview highlights recent AI trace spikes.',
            state: 'fresh',
            facts: ['AIO-API-F-002072'],
          }],
        },
      ],
    });
    activeWorkspaces.push(ws);

    // #145197 changes only import lines + an excluded test file; function slice MD5 is identical
    ws.writeSourceFile(
      'posthog',
      'products/ai_observability/backend/facade/today_highlights.py',
      `from products.foundations.highlights import TodaySource\n${v1}`
    );
    const patch = ws.writePatch(
      'pr-145197.patch',
      [
        'diff --git a/products/ai_observability/backend/facade/today_highlights.py b/products/ai_observability/backend/facade/today_highlights.py',
        '--- a/products/ai_observability/backend/facade/today_highlights.py',
        '+++ b/products/ai_observability/backend/facade/today_highlights.py',
        '@@ -1 +1,2 @@',
        '+from products.foundations.highlights import TodaySource',
        ' from posthog.models import Team',
        'diff --git a/products/ai_observability/backend/tests/test_today_highlights.py b/products/ai_observability/backend/tests/test_today_highlights.py',
        '--- a/products/ai_observability/backend/tests/test_today_highlights.py',
        '+++ b/products/ai_observability/backend/tests/test_today_highlights.py',
        '@@ -1 +1 @@',
        '-assert 1 == 1',
        '+assert True',
      ].join('\n')
    );

    const res = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '84ccc52d', '--diff', patch,
    ]);
    expect(res.code).toBe(0);
    expect(res.json.action).toBe('tip_bump_only');
    expect(res.json.tipBumped).toBe(1);
    expect(res.json.claims.stale).toEqual([]);
    expect(ws.readSurfaceFacts('api')[0].pin.commit).toBe('84ccc52d');
  });

  it('2. #140429 (8b810fe8): home page behind unreleased feature flag -> noop', async () => {
    const ws = createFactsTestWorkspace({ baseCommit: 'd52a6ee9' });
    activeWorkspaces.push(ws);

    ws.writeSourceFile(
      'posthog',
      'products/ai_observability/frontend/AiObservabilityHome.tsx',
      'export function AiObservabilityHome() {\n  if (!useFeatureFlag("FEATURE_FLAGS.AI_OBSERVABILITY_HOME")) return null;\n  return <div />;\n}\n'
    );
    const patch = ws.writePatch(
      'pr-140429.patch',
      [
        'diff --git a/products/ai_observability/frontend/AiObservabilityHome.tsx b/products/ai_observability/frontend/AiObservabilityHome.tsx',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/products/ai_observability/frontend/AiObservabilityHome.tsx',
        '@@ -0,0 +1,4 @@',
        '+export function AiObservabilityHome() {',
        '+  if (!useFeatureFlag(FEATURE_FLAGS.AI_OBSERVABILITY_HOME)) return null;',
        '+  return <div />;',
        '+}',
      ].join('\n')
    );

    const res = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '8b810fe8', '--diff', patch,
    ]);
    expect(res.code).toBe(0);
    expect(res.json.action).toBe('noop');
    expect(res.json.tipBumped).toBe(0);
    expect(res.json.claims.stale).toEqual([]);
  });

  it('3. #145657 (4317d9ad): normalizer body changed, quote still present -> recheck -> judge --clear -> fresh with no docs PR', async () => {
    const v1 = [
      'def normalize_anthropic_tool_calls(wrapper: list) -> list:',
      '    tool_calls = [item for item in wrapper if item is not None]',
      '    return tool_calls',
    ].join('\n');
    const ws = createFactsTestWorkspace({
      baseCommit: 'd52a6ee9',
      sourceFiles: {
        'posthog:products/ai_observability/backend/logic/message_normalizer/anthropic.py': v1,
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-002353',
          path: 'products/ai_observability/backend/logic/message_normalizer/anthropic.py',
          symbol: 'normalize_anthropic_tool_calls',
          summary: 'Normalizes Anthropic tool_use blocks into $ai_tools.',
          quote: 'tool_calls = [item for item in wrapper if item is not None]',
          sliceText: v1,
          commit: 'd52a6ee9',
        }),
      ],
      pages: [
        {
          page: '/docs/ai-observability/generations',
          source: 'contents/docs/ai-observability/generations.mdx',
          live: true,
          pieces: [{
            id: 'generations#p4',
            claimId: 'AIO-ALL-C-000210',
            lines: [18, 18],
            line: 18,
            kind: 'paragraph',
            text: 'Anthropic tool calls are normalized into `$ai_tools` on generation events.',
            state: 'fresh',
            facts: ['AIO-API-F-002353'],
          }],
        },
      ],
    });
    activeWorkspaces.push(ws);

    const v2 = [
      'def normalize_anthropic_tool_calls(wrapper: list) -> list:',
      '    if len(wrapper) == 0:',
      '        return []',
      '    tool_calls = [item for item in wrapper if item is not None]',
      '    return tool_calls',
    ].join('\n');
    ws.writeSourceFile('posthog', 'products/ai_observability/backend/logic/message_normalizer/anthropic.py', v2);
    const patch = ws.writePatch(
      'pr-145657.patch',
      [
        'diff --git a/products/ai_observability/backend/logic/message_normalizer/anthropic.py b/products/ai_observability/backend/logic/message_normalizer/anthropic.py',
        '--- a/products/ai_observability/backend/logic/message_normalizer/anthropic.py',
        '+++ b/products/ai_observability/backend/logic/message_normalizer/anthropic.py',
        '@@ -1,3 +1,5 @@',
        ' def normalize_anthropic_tool_calls(wrapper: list) -> list:',
        '+    if len(wrapper) == 0:',
        '+        return []',
        '     tool_calls = [item for item in wrapper if item is not None]',
      ].join('\n')
    );

    const checkRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '4317d9ad', '--diff', patch,
    ]);
    expect(checkRes.json.facts.recheck.map(f => f.code)).toEqual(['AIO-API-F-002353']);
    expect(checkRes.json.claims.stale).toEqual(['AIO-ALL-C-000210']);

    const judgeRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'judge', 'AIO-ALL-C-000210',
      '--clear',
      '--reason', 'Preserves empty wrapper list without changing $ai_tools schema.',
    ]);
    expect(judgeRes.code).toBe(0);
    expect(judgeRes.json.state).toBe('fresh');
    expect(judgeRes.json.refreshedFacts).toEqual(['AIO-API-F-002353']);
    expect(ws.readSurfaceFacts('api')[0].state).toBe('fresh');
    expect(ws.readSurfaceFacts('api')[0].pin.commit).toBe('4317d9ad');
  });

  it('4. #144820 (332cb4ac): Rust AI_MAX_EVENT_BYTES_DEFAULT 8 MB -> 12 MB + untouched Python AIEventLimits caller -> stale -> impact -> judge --contradicted -> edit -> settle --merged', async () => {
    const rustV1 = 'pub const AI_MAX_EVENT_BYTES_DEFAULT: usize = 8_388_608;\n';
    const pyCaller = 'class AIEventLimits:\n    default_max_bytes = load_crosslang_limit("AI_MAX_EVENT_BYTES_DEFAULT")\n';
    const ws = createFactsTestWorkspace({
      baseCommit: 'd52a6ee9',
      sourceFiles: {
        'posthog:rust/capture/src/ai_event_limits.rs': rustV1,
        'posthog:products/ai_observability/backend/ai_event_limits.py': pyCaller,
      },
      docFiles: {
        'contents/docs/ai-observability/large-events.mdx': 'Events up to **8MB** are accepted by default.\n',
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-000649',
          path: 'products/ai_observability/backend/ai_event_limits.py',
          symbol: 'AIEventLimits',
          summary: 'Loads shared AI event byte limits from crosslang config.',
          quote: 'default_max_bytes = load_crosslang_limit("AI_MAX_EVENT_BYTES_DEFAULT")',
          sliceText: pyCaller.trim(),
          commit: 'd52a6ee9',
        }),
        makeSeededFact({
          code: 'AIO-API-F-004283',
          path: 'rust/capture/src/ai_event_limits.rs',
          symbol: 'AI_MAX_EVENT_BYTES_DEFAULT',
          summary: 'Sets default maximum AI event size to 8_388_608 bytes (8 MB).',
          quote: 'pub const AI_MAX_EVENT_BYTES_DEFAULT: usize = 8_388_608;',
          sliceText: rustV1.trim(),
          commit: 'd52a6ee9',
        }),
      ],
      pages: [
        {
          page: '/docs/ai-observability/large-events',
          source: 'contents/docs/ai-observability/large-events.mdx',
          live: true,
          pieces: [{
            id: 'large-events#p38',
            claimId: 'AIO-ALL-C-001507',
            lines: [13, 13],
            line: 13,
            kind: 'paragraph',
            text: 'Events up to **8MB** are accepted by default.',
            state: 'fresh',
            facts: ['AIO-API-F-004283', 'AIO-API-F-000649'],
          }],
        },
      ],
    });
    activeWorkspaces.push(ws);

    ws.writeSourceFile(
      'posthog',
      'rust/capture/src/ai_event_limits.rs',
      'pub const AI_MAX_EVENT_BYTES_DEFAULT: usize = 12_000_000;\n'
    );
    const patch = ws.writePatch(
      'pr-144820.patch',
      [
        'diff --git a/rust/capture/src/ai_event_limits.rs b/rust/capture/src/ai_event_limits.rs',
        '--- a/rust/capture/src/ai_event_limits.rs',
        '+++ b/rust/capture/src/ai_event_limits.rs',
        '@@ -1 +1 @@',
        '-pub const AI_MAX_EVENT_BYTES_DEFAULT: usize = 8_388_608;',
        '+pub const AI_MAX_EVENT_BYTES_DEFAULT: usize = 12_000_000;',
      ].join('\n')
    );

    const checkRes = await ws.runCli(['--product', 'ai-observability', '--json', 'check', '--repo', 'posthog', '--commit', '332cb4ac', '--diff', patch]);
    expect(checkRes.json.facts.stale.map(f => f.code)).toEqual(['AIO-API-F-004283']);
    expect(checkRes.json.claims.stale).toEqual(['AIO-ALL-C-001507']);

    const impactRes = await ws.runCli(['--product', 'ai-observability', '--json', 'impact', 'AIO-API-F-004283']);
    expect(impactRes.json.pages[0].page).toBe('contents/docs/ai-observability/large-events.mdx');

    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'judge', 'AIO-ALL-C-001507', '--contradicted', '--reason', 'Default AI event cap raised from 8 MB to 12 MB.',
    ]);
    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'edit', 'AIO-API-F-004283', '--run', 'run-144820',
      '--summary', 'Sets default maximum AI event size to 12_000_000 bytes (12 MB).',
      '--pin', 'posthog:rust/capture/src/ai_event_limits.rs#AI_MAX_EVENT_BYTES_DEFAULT',
      '--quote', 'pub const AI_MAX_EVENT_BYTES_DEFAULT: usize = 12_000_000;',
    ]);
    await ws.runCli(['--product', 'ai-observability', '--json', 'export', '--run', 'run-144820', '--out', '.git/facts-change.json']);

    const settleRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'settle', 'run-144820', '--pr', '23110', '--merged', '--staged', '.git/facts-change.json',
    ]);
    expect(settleRes.code).toBe(0);
    expect(settleRes.json.codeReferencedHash).toBe('332cb4ac');
    expect(settleRes.json.claims).toEqual([{ claimId: 'AIO-ALL-C-001507', from: 'contradicted', to: 'fresh' }]);
  });

  it('5. #145673 (b13f7852): deleted large-ai-properties.ts superseded by AIEventLimits -> propose + retire --replaced-by', async () => {
    const oldTs = 'export const LARGE_AI_EVENT_PROPERTIES = ["$ai_input", "$ai_output"];\n';
    const newPy = 'class AIEventLimits:\n    heavy_properties = ("$ai_input", "$ai_output")\n';
    const ws = createFactsTestWorkspace({
      baseCommit: 'd52a6ee9',
      sourceFiles: {
        'posthog:nodejs/src/ingestion/pipelines/ai/large-ai-properties.ts': oldTs,
        'posthog:products/ai_observability/backend/ai_event_limits.py': newPy,
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-000193',
          path: 'nodejs/src/ingestion/pipelines/ai/large-ai-properties.ts',
          symbol: 'LARGE_AI_EVENT_PROPERTIES',
          summary: 'Defines heavy AI event properties eligible for S3 offload.',
          quote: 'export const LARGE_AI_EVENT_PROPERTIES = ["$ai_input", "$ai_output"];',
          sliceText: oldTs.trim(),
          commit: 'd52a6ee9',
        }),
        makeSeededFact({
          code: 'AIO-API-F-004289',
          path: 'products/ai_observability/backend/ai_event_limits.py',
          symbol: 'AIEventLimits',
          summary: 'High-water mark before minting AIO-API-F-004290.',
          quote: 'class AIEventLimits:',
          sliceText: newPy.trim(),
          commit: 'd52a6ee9',
        }),
      ],
    });
    activeWorkspaces.push(ws);

    ws.deleteSourceFile('posthog', 'nodejs/src/ingestion/pipelines/ai/large-ai-properties.ts');
    const patch = ws.writePatch(
      'pr-145673.patch',
      [
        'diff --git a/nodejs/src/ingestion/pipelines/ai/large-ai-properties.ts b/nodejs/src/ingestion/pipelines/ai/large-ai-properties.ts',
        'deleted file mode 100644',
        '--- a/nodejs/src/ingestion/pipelines/ai/large-ai-properties.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-export const LARGE_AI_EVENT_PROPERTIES = ["$ai_input", "$ai_output"];',
      ].join('\n')
    );

    const checkRes = await ws.runCli(['--product', 'ai-observability', '--json', 'check', '--repo', 'posthog', '--commit', 'b13f7852', '--diff', patch]);
    expect(checkRes.json.facts.gone.map(f => f.code)).toEqual(['AIO-API-F-000193']);

    const propRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'propose', '--run', 'run-145673', '--surface', 'api',
      '--summary', 'Shares heavy AI event property list across languages via AIEventLimits.heavy_properties.',
      '--pin', 'posthog:products/ai_observability/backend/ai_event_limits.py#AIEventLimits',
      '--quote', 'heavy_properties = ("$ai_input", "$ai_output")',
    ]);
    expect(propRes.code).toBe(0);
    expect(propRes.json.code).toBe('AIO-API-F-004290');

    const retRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'retire', 'AIO-API-F-000193',
      '--replaced-by', 'AIO-API-F-004290',
      '--run', 'run-145673',
      '--reason', 'Superseded by shared AIEventLimits.heavy_properties.',
    ]);
    expect(retRes.code).toBe(0);
    expect(retRes.json.replacedBy).toBe('AIO-API-F-004290');
  });

  it('6. #140435 (1dcbf7a5): deleted tagger API/UI/MCP surface -> gone -> retire resets bound stale claims to unbound', async () => {
    const taggerPy = 'class TaggerViewSet:\n    scope_object = "llm_analytics"\n';
    const ws = createFactsTestWorkspace({
      baseCommit: 'd52a6ee9',
      sourceFiles: {
        'posthog:products/ai_observability/backend/api/taggers.py': taggerPy,
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-001100',
          path: 'products/ai_observability/backend/api/taggers.py',
          symbol: 'TaggerViewSet',
          summary: 'Exposes /api/projects/:id/llm_analytics/taggers CRUD endpoints.',
          quote: 'class TaggerViewSet:',
          sliceText: taggerPy.trim(),
          commit: 'd52a6ee9',
        }),
      ],
      pages: [
        {
          page: '/docs/ai-evals/taggers',
          source: 'contents/docs/ai-evals/taggers.mdx',
          live: true,
          pieces: [{
            id: 'taggers#p1',
            claimId: 'AIO-ALL-C-000901',
            lines: [6, 6],
            line: 6,
            kind: 'paragraph',
            text: 'Create taggers via the taggers REST API endpoint.',
            state: 'fresh',
            facts: ['AIO-API-F-001100'],
          }],
        },
      ],
    });
    activeWorkspaces.push(ws);

    ws.deleteSourceFile('posthog', 'products/ai_observability/backend/api/taggers.py');
    const patch = ws.writePatch(
      'pr-140435.patch',
      [
        'diff --git a/products/ai_observability/backend/api/taggers.py b/products/ai_observability/backend/api/taggers.py',
        'deleted file mode 100644',
        '--- a/products/ai_observability/backend/api/taggers.py',
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        '-class TaggerViewSet:',
        '-    scope_object = "llm_analytics"',
      ].join('\n')
    );

    const checkRes = await ws.runCli(['--product', 'ai-observability', '--json', 'check', '--repo', 'posthog', '--commit', '1dcbf7a5', '--diff', patch]);
    expect(checkRes.json.facts.gone.map(f => f.code)).toEqual(['AIO-API-F-001100']);
    expect(checkRes.json.claims.stale).toEqual(['AIO-ALL-C-000901']);

    const retRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'retire', 'AIO-API-F-001100',
      '--reason', 'Taggers API, UI, and MCP tool removed in #140435.',
    ]);
    expect(retRes.code).toBe(0);
    expect(retRes.json.unboundClaims).toEqual(['AIO-ALL-C-000901']);
    expect(ws.readDocsmap().pages[0].pieces[0].state).toBe('unbound');
    expect(ws.readDocsmap().pages[0].pieces[0].facts).toEqual([]);
  });

  it('7. #144276 (49df2b61): net-new distributed_trace.py -> unmappedFiles -> propose + bind + export -> both --merged and --closed paths', async () => {
    const newPy = [
      'def resolve_distributed_trace_link(span_id: str) -> str | None:',
      '    return f"/traces/distributed/{span_id}"',
    ].join('\n');

    const runScenario = async outcome => {
      const ws = createFactsTestWorkspace({
        baseCommit: 'd52a6ee9',
        sourceFiles: {
          'posthog:products/ai_observability/backend/logic/traces/distributed_trace.py': newPy,
        },
        docFiles: {
          'contents/docs/ai-observability/traces.mdx': 'Jump from an AI trace step directly to its distributed trace.\n',
        },
        facts: [
          makeSeededFact({
            code: 'AIO-API-F-004500',
            path: 'products/ai_observability/backend/logic/existing.py',
            symbol: 'existing_fn',
            summary: 'Existing baseline API fact.',
            quote: 'def existing_fn():',
            sliceText: 'def existing_fn():\n    pass',
            commit: 'd52a6ee9',
          }),
        ],
      });
      activeWorkspaces.push(ws);

      const patch = ws.writePatch(
        'pr-144276.patch',
        [
          'diff --git a/products/ai_observability/backend/logic/traces/distributed_trace.py b/products/ai_observability/backend/logic/traces/distributed_trace.py',
          'new file mode 100644',
          '--- /dev/null',
          '+++ b/products/ai_observability/backend/logic/traces/distributed_trace.py',
          '@@ -0,0 +1,2 @@',
          '+def resolve_distributed_trace_link(span_id: str) -> str | None:',
          '+    return f"/traces/distributed/{span_id}"',
        ].join('\n')
      );

      const checkRes = await ws.runCli(['--product', 'ai-observability', '--json', 'check', '--repo', 'posthog', '--commit', '49df2b61', '--diff', patch]);
      expect(checkRes.json.unmappedFiles).toEqual(['products/ai_observability/backend/logic/traces/distributed_trace.py']);

      const propRes = await ws.runCli([
        '--product', 'ai-observability', '--json',
        'propose', '--run', 'run-144276', '--surface', 'api',
        '--summary', 'Resolves an AI trace step span ID to its distributed trace view.',
        '--pin', 'posthog:products/ai_observability/backend/logic/traces/distributed_trace.py#resolve_distributed_trace_link',
        '--quote', 'def resolve_distributed_trace_link(span_id: str) -> str | None:',
      ]);
      expect(propRes.json.code).toBe('AIO-API-F-004501');

      const bindRes = await ws.runCli([
        '--product', 'ai-observability', '--json',
        'bind', 'contents/docs/ai-observability/traces.mdx',
        '--line', '1', '--codes', 'AIO-API-F-004501', '--run', 'run-144276',
      ]);
      expect(bindRes.json.pendingRunId).toBe('run-144276');

      await ws.runCli(['--product', 'ai-observability', '--json', 'export', '--run', 'run-144276', '--out', '.git/facts-change.json']);

      const settleRes = await ws.runCli([
        '--product', 'ai-observability', '--json',
        'settle', 'run-144276', '--pr', '23999',
        outcome === 'merged' ? '--merged' : '--closed',
        '--staged', '.git/facts-change.json',
      ]);
      expect(settleRes.code).toBe(0);
      return { ws, settle: settleRes.json };
    };

    const merged = await runScenario('merged');
    expect(merged.settle.facts).toEqual([{ code: 'AIO-API-F-004501', from: 'proposed', to: 'fresh' }]);
    expect(merged.settle.codeReferencedHash).toBe('49df2b61');

    const closed = await runScenario('closed');
    expect(closed.settle.facts).toEqual([{ code: 'AIO-API-F-004501', from: 'proposed', to: 'retired' }]);
    expect(closed.settle.codeReferencedHash).toBeNull();
    expect(closed.ws.readCodesYml().retiredLeaves.some(r => r.code === 'AIO-API-F-004501')).toBe(true);
  });
});
