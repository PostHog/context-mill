import { afterEach, describe, expect, it } from 'vitest';
import { detectCodeCommentConflict, validateFact } from '../../docs-ia/models/fact.mjs';
import { createFactsTestWorkspace, makeSeededFact } from './helpers/fixture.mjs';

const activeWorkspaces = [];
afterEach(() => {
  while (activeWorkspaces.length) activeWorkspaces.pop().cleanup();
});

describe('PoC v1-v3 & PR #23040 regressions', () => {
  it('re-anchors <Steps> fenced code blocks and marks only edited paragraph B unverified_human', async () => {
    const pagePath = 'contents/docs/ai-observability/setup.mdx';
    const mdxBefore = [
      '---',
      'title: Setup',
      '---',
      '',
      '<Steps>',
      '<Step title="Install">',
      '',
      'Paragraph A: Install `@posthog/ai` in your Node service before initializing OpenAI.',
      '',
      '```bash',
      'pnpm add @posthog/ai posthog-node',
      '```',
      '',
      '</Step>',
      '<Step title="Configure">',
      '',
      'Paragraph B: Default AI event payloads support up to 5 MB per request.',
      '',
      '```ts',
      'const client = new PostHog(process.env.POSTHOG_PROJECT_TOKEN);',
      '```',
      '',
      'Paragraph C: Traces group generations under `$ai_trace_id` automatically.',
      '',
      '</Step>',
      '</Steps>',
    ].join('\n');

    const ws = createFactsTestWorkspace({
      sourceFiles: {
        'posthog:rust/capture/src/ai_limits.rs': 'pub const AI_MAX_BYTES: usize = 5_000_000;\n',
      },
      docFiles: { [pagePath]: mdxBefore },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-000001',
          path: 'rust/capture/src/ai_limits.rs',
          symbol: 'AI_MAX_BYTES',
          summary: 'Caps AI event payloads at 5 MB.',
          quote: 'pub const AI_MAX_BYTES: usize = 5_000_000;',
          sliceText: 'pub const AI_MAX_BYTES: usize = 5_000_000;',
        }),
      ],
      pages: [
        {
          page: '/docs/ai-observability/setup',
          source: pagePath,
          live: true,
          pieces: [
            {
              id: 'setup#pA',
              claimId: 'CLM-setup-A',
              lines: [8, 8],
              line: 8,
              kind: 'paragraph',
              text: 'Paragraph A: Install `@posthog/ai` in your Node service before initializing OpenAI.',
              plainText: 'Paragraph A: Install @posthog/ai in your Node service before initializing OpenAI.',
              state: 'fresh',
              facts: ['AIO-API-F-000001'],
              crossFacts: [],
            },
            {
              id: 'setup#pB',
              claimId: 'CLM-setup-B',
              lines: [17, 17],
              line: 17,
              kind: 'paragraph',
              text: 'Paragraph B: Default AI event payloads support up to 5 MB per request.',
              plainText: 'Paragraph B: Default AI event payloads support up to 5 MB per request.',
              state: 'fresh',
              facts: ['AIO-API-F-000001'],
              crossFacts: [],
            },
            {
              id: 'setup#pC',
              claimId: 'CLM-setup-C',
              lines: [23, 23],
              line: 23,
              kind: 'paragraph',
              text: 'Paragraph C: Traces group generations under `$ai_trace_id` automatically.',
              plainText: 'Paragraph C: Traces group generations under $ai_trace_id automatically.',
              state: 'fresh',
              facts: ['AIO-API-F-000001'],
              crossFacts: [],
            },
          ],
        },
      ],
    });
    activeWorkspaces.push(ws);

    // Human edits ONLY Paragraph B and adds lines above it; code fences inside <Steps> stay intact
    const mdxAfter = mdxBefore.replace(
      'Paragraph B: Default AI event payloads support up to 5 MB per request.',
      '## Limits note\n\nParagraph B: Default AI event payloads support up to 12 MB per request on Cloud.'
    );
    ws.writeDocFile(pagePath, mdxAfter);

    const res = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog.com', '--commit', '8888cccc',
    ]);
    expect(res.code).toBe(0);
    expect(res.json.claims.unverifiedHuman).toEqual(['CLM-setup-B']);

    const dm = ws.readDocsmap();
    const pieces = dm.pages[0].pieces;
    expect(pieces.find(p => p.claimId === 'CLM-setup-A').state).toBe('fresh');
    expect(pieces.find(p => p.claimId === 'CLM-setup-B').state).toBe('unverified_human');
    expect(pieces.find(p => p.claimId === 'CLM-setup-C').state).toBe('fresh');
    expect(pieces.find(p => p.claimId === 'CLM-setup-C').lines[0]).toBe(25);
  });

  it('preserves crossFacts seam bindings and surfaces surveys + tracing seams in facts impact', async () => {
    const ws = createFactsTestWorkspace({
      sourceFiles: {
        'posthog:products/ai_observability/backend/api/traces.py': 'def get_trace_feedback(trace_id: str):\n    return trace_id\n',
      },
      docFiles: {
        'contents/docs/ai-observability/traces.mdx': 'Link AI traces to user feedback surveys and distributed spans.\n',
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-000001',
          path: 'products/ai_observability/backend/api/traces.py',
          symbol: 'get_trace_feedback',
          summary: 'Fetches linked feedback items for an AI trace.',
          quote: 'def get_trace_feedback(trace_id: str):',
          sliceText: 'def get_trace_feedback(trace_id: str):\n    return trace_id',
        }),
      ],
      seams: {
        surveys: [{ code: 'SV-API-F-0691', surface: 'API', summary: 'Captures survey response linked to $ai_trace_id.' }],
        tracing: [{ code: 'TRACING-API-F-01786', surface: 'API', summary: 'Ingests OpenTelemetry spans at /i/v0/ai/otel.' }],
      },
      pages: [
        {
          page: '/docs/ai-observability/traces',
          source: 'contents/docs/ai-observability/traces.mdx',
          live: true,
          pieces: [
            {
              id: 'traces#p1',
              claimId: 'AIO-ALL-C-000001',
              lines: [1, 1],
              line: 1,
              kind: 'paragraph',
              text: 'Link AI traces to user feedback surveys and distributed spans.',
              plainText: 'Link AI traces to user feedback surveys and distributed spans.',
              state: 'fresh',
              facts: ['AIO-API-F-000001'],
              crossFacts: ['SV-API-F-0691', 'TRACING-API-F-01786'],
            },
          ],
        },
      ],
    });
    activeWorkspaces.push(ws);

    const impact = await ws.runCli(['--product', 'ai-observability', '--json', 'impact', 'AIO-API-F-000001']);
    expect(impact.code).toBe(0);
    expect(impact.json.seams).toEqual([
      { product: 'surveys', code: 'SV-API-F-0691', summary: 'Captures survey response linked to $ai_trace_id.' },
      { product: 'tracing', code: 'TRACING-API-F-01786', summary: 'Ingests OpenTelemetry spans at /i/v0/ai/otel.' },
    ]);
  });

  it('returns noop on unreleased feature flags and excluded test/migration/plumbing paths, while checking backend services/temporal/facade', async () => {
    const svcSrcV1 = 'def normalize_messages(raw: list) -> list:\n    return raw[:100]\n';
    const ws = createFactsTestWorkspace({
      sourceFiles: {
        'posthog:products/ai_observability/backend/services/normalizer.py': svcSrcV1,
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-000001',
          path: 'products/ai_observability/backend/services/normalizer.py',
          symbol: 'normalize_messages',
          summary: 'Normalizes up to 100 messages per event.',
          quote: 'return raw[:100]',
          sliceText: svcSrcV1.trim(),
        }),
      ],
    });
    activeWorkspaces.push(ws);

    // 1. Excluded test + migration + metrics.py diff -> noop
    const exclPatch = ws.writePatch(
      'excl.patch',
      [
        'diff --git a/products/ai_observability/backend/tests/test_normalizer.py b/products/ai_observability/backend/tests/test_normalizer.py',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/products/ai_observability/backend/tests/test_normalizer.py',
        '@@ -0,0 +1,2 @@',
        '+def test_norm():',
        '+    assert True',
        'diff --git a/products/ai_observability/backend/migrations/0009_idx.py b/products/ai_observability/backend/migrations/0009_idx.py',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/products/ai_observability/backend/migrations/0009_idx.py',
        '@@ -0,0 +1 @@',
        '+operations = []',
      ].join('\n')
    );
    const exclRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '2222aaaa', '--diff', exclPatch,
    ]);
    expect(exclRes.code).toBe(0);
    expect(exclRes.json.action).toBe('noop');

    // 2. Unreleased feature flag diff -> noop
    const flagPatch = ws.writePatch(
      'flag.patch',
      [
        'diff --git a/products/ai_observability/frontend/AiHome.tsx b/products/ai_observability/frontend/AiHome.tsx',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/products/ai_observability/frontend/AiHome.tsx',
        '@@ -0,0 +1,4 @@',
        '+export function AiHome() {',
        '+  const enabled = useFeatureFlag("AI_OBSERVABILITY_HOME_V2");',
        '+  if (!enabled) return null;',
        '+}',
      ].join('\n')
    );
    ws.writeSourceFile(
      'posthog',
      'products/ai_observability/frontend/AiHome.tsx',
      'export function AiHome() {\n  const enabled = useFeatureFlag("AI_OBSERVABILITY_HOME_V2");\n  if (!enabled) return null;\n}\n'
    );
    const flagRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '3333aaaa', '--diff', flagPatch,
    ]);
    expect(flagRes.code).toBe(0);
    expect(flagRes.json.action).toBe('noop');
    expect(flagRes.json.unmappedFiles).toEqual([]);

    // 3. Backend services/ module change IS checked and flags stale fact
    ws.writeSourceFile(
      'posthog',
      'products/ai_observability/backend/services/normalizer.py',
      'def normalize_messages(raw: list) -> list:\n    return raw[:500]\n'
    );
    const svcPatch = ws.writePatch(
      'svc.patch',
      [
        'diff --git a/products/ai_observability/backend/services/normalizer.py b/products/ai_observability/backend/services/normalizer.py',
        '--- a/products/ai_observability/backend/services/normalizer.py',
        '+++ b/products/ai_observability/backend/services/normalizer.py',
        '@@ -1,2 +1,2 @@',
        ' def normalize_messages(raw: list) -> list:',
        '-    return raw[:100]',
        '+    return raw[:500]',
      ].join('\n')
    );
    const svcRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '4444aaaa', '--diff', svcPatch,
    ]);
    expect(svcRes.code).toBe(0);
    expect(svcRes.json.action).toBe('triage');
    expect(svcRes.json.facts.stale.map(f => f.code)).toEqual(['AIO-API-F-000001']);
  });

  it('rejects stale comment quotes contradicted by executable control flow and emits zero ExperimentalWarning on subprocess stderr', async () => {
    const defSrc = [
      'export async function dispatchWebhookStep(response: { status: number }) {',
      '  // 409 turns into a graceful skip so new runs are skipped',
      '  if (response.status >= 400) {',
      '    throw new Error(`HTTP ${response.status} failed`);',
      '  }',
      '}',
    ].join('\n');

    expect(
      detectCodeCommentConflict(
        {
          path: 'nodejs/src/cdp/step.ts',
          claim: 'On HTTP 409, new runs are skipped via a graceful skip.',
          quote: '// 409 turns into a graceful skip so new runs are skipped',
        },
        defSrc
      )?.conflict
    ).toBe(true);

    const ws = createFactsTestWorkspace({
      sourceFiles: {
        'posthog:nodejs/src/ingestion/pipelines/ai/step.ts': defSrc,
      },
      facts: [
        makeSeededFact({
          code: 'AIO-API-F-000001',
          path: 'nodejs/src/ingestion/pipelines/ai/step.ts',
          symbol: 'dispatchWebhookStep',
          summary: 'Throws an Error whenever response.status >= 400.',
          quote: 'if (response.status >= 400) {',
          sliceText: defSrc,
        }),
      ],
    });
    activeWorkspaces.push(ws);

    // Proposing a fact quoting the stale comment against executable throw fails validation (exit 1)
    const conflictPropose = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'propose', '--run', 'r-comment', '--surface', 'api',
      '--summary', 'On HTTP 409, new runs are skipped via a graceful skip.',
      '--pin', 'posthog:nodejs/src/ingestion/pipelines/ai/step.ts#dispatchWebhookStep',
      '--quote', '// 409 turns into a graceful skip so new runs are skipped',
    ]);
    expect(conflictPropose.code).toBe(1);

    // Subprocess query under Node 22+ node:sqlite emits zero ExperimentalWarning on stderr
    const sub = ws.spawnCli(['--product', 'ai-observability', '--json', 'query', 'dispatchWebhookStep']);
    expect(sub.code).toBe(0);
    expect(sub.stderr).toBe('');
    expect(sub.json.matches[0].code).toBe('AIO-API-F-000001');
    expect(
      validateFact(
        {
          type: 'error',
          path: 'nodejs/src/ingestion/pipelines/ai/step.ts',
          claim: 'Throws an Error whenever response.status >= 400.',
          quote: 'if (response.status >= 400) {',
        },
        defSrc
      )
    ).toBeNull();
  });
});
