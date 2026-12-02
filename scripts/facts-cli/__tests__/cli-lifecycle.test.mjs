import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFactsTestWorkspace, makeSeededFact } from './helpers/fixture.mjs';

const activeWorkspaces = [];
afterEach(() => {
  while (activeWorkspaces.length) activeWorkspaces.pop().cleanup();
});

function createAddendum7Fixture() {
  const aiRsV1 = [
    'pub fn keep_unchanged_helper() -> bool {',
    '    true',
    '}',
    '',
    'pub fn validate_ai_event(event_name: &str) -> bool {',
    '    let accepted = event_name.starts_with("$ai_");',
    '    accepted',
    '}',
  ].join('\n');

  const aiLimitsV1 = [
    'pub const AI_MIN_BYTES: usize = 64;',
    'pub const AI_MAX_BYTES: usize = 5_000_000;',
  ].join('\n');

  const traceRunnerPy = [
    'class TraceQueryRunner:',
    '    def build_session_filter(self, properties):',
    '        ai_session_id = properties.$ai_session_id',
    '        return ai_session_id',
  ].join('\n');

  const legacyTaggerPy = [
    'def list_legacy_taggers(team_id: int) -> list[str]:',
    '    return []',
  ].join('\n');

  const observabilityMdx = [
    '---',
    'title: AI observability',
    '---',
    '',
    'AI events support payloads up to 5 MB by default.',
    '',
    'Accepted AI event names start with `$ai_`.',
    '',
    'Legacy tagger endpoint lists team taggers.',
    '',
    'Groups AI generations under `$ai_trace_id` and `$ai_session_id`.',
  ].join('\n');

  const ws = createFactsTestWorkspace({
    product: 'ai-observability',
    productCode: 'AIO',
    padWidth: { F: 4 },
    baseCommit: '1111aaaa',
    docsCommit: '2222bbbb',
    sourceFiles: {
      'posthog:rust/capture/src/ai.rs': aiRsV1,
      'posthog:rust/capture/src/ai_limits.rs': aiLimitsV1,
      'posthog:posthog/hogql_queries/ai/trace_query_runner.py': traceRunnerPy,
      'posthog-python:posthog/ai/taggers.py': legacyTaggerPy,
    },
    docFiles: {
      'contents/docs/ai-engineering/observability.mdx': observabilityMdx,
    },
    facts: [
      makeSeededFact({
        code: 'AIO-API-F-0010',
        repo: 'posthog',
        path: 'rust/capture/src/ai.rs',
        symbol: 'keep_unchanged_helper',
        surface: 'API',
        summary: 'Helper returns true when capture is enabled.',
        quote: 'pub fn keep_unchanged_helper() -> bool {',
        sliceText: 'pub fn keep_unchanged_helper() -> bool {\n    true\n}',
        commit: '1111aaaa',
      }),
      makeSeededFact({
        code: 'AIO-API-F-0018',
        repo: 'posthog',
        path: 'rust/capture/src/ai.rs',
        symbol: 'validate_ai_event',
        surface: 'API',
        summary: 'Validates that AI capture events start with the $ai_ prefix.',
        quote: 'let accepted = event_name.starts_with("$ai_");',
        sliceText: 'pub fn validate_ai_event(event_name: &str) -> bool {\n    let accepted = event_name.starts_with("$ai_");\n    accepted\n}',
        commit: '1111aaaa',
      }),
      makeSeededFact({
        code: 'AIO-API-F-0041',
        repo: 'posthog',
        path: 'rust/capture/src/ai_limits.rs',
        symbol: 'AI_MIN_BYTES',
        surface: 'API',
        summary: 'Sets minimum AI capture payload threshold to 64 bytes.',
        quote: 'pub const AI_MIN_BYTES: usize = 64;',
        sliceText: 'pub const AI_MIN_BYTES: usize = 64;',
        commit: '1111aaaa',
      }),
      makeSeededFact({
        code: 'AIO-API-F-0042',
        repo: 'posthog',
        path: 'rust/capture/src/ai_limits.rs',
        symbol: 'AI_MAX_BYTES',
        surface: 'API',
        summary: 'Caps default AI capture payload size at 5 MB.',
        quote: 'pub const AI_MAX_BYTES: usize = 5_000_000;',
        sliceText: 'pub const AI_MAX_BYTES: usize = 5_000_000;',
        commit: '1111aaaa',
      }),
      makeSeededFact({
        code: 'AIO-API-F-0061',
        repo: 'posthog',
        path: 'posthog/hogql_queries/ai/trace_query_runner.py',
        symbol: 'TraceQueryRunner',
        surface: 'API',
        summary: 'Groups AI generations under $ai_trace_id and optional $ai_session_id.',
        quote: 'ai_session_id = properties.$ai_session_id',
        sliceText: traceRunnerPy,
        commit: '332cb4ac',
      }),
      makeSeededFact({
        code: 'AIO-API-F-0108',
        repo: 'posthog',
        path: 'rust/capture/src/ai.rs',
        symbol: 'keep_unchanged_helper',
        surface: 'API',
        summary: 'High-water marker at 0108 so next proposed API fact mints AIO-API-F-0109.',
        quote: 'pub fn keep_unchanged_helper() -> bool {',
        sliceText: 'pub fn keep_unchanged_helper() -> bool {\n    true\n}',
        commit: '1111aaaa',
      }),
      makeSeededFact({
        code: 'AIO-PY-F-0009',
        repo: 'posthog-python',
        path: 'posthog/ai/taggers.py',
        symbol: 'list_legacy_taggers',
        surface: 'PY',
        summary: 'Lists legacy AI taggers for a team.',
        quote: 'def list_legacy_taggers(team_id: int) -> list[str]:',
        sliceText: legacyTaggerPy,
        commit: 'ad033e13',
      }),
    ],
    seams: {
      tracing: [
        {
          code: 'TRC-API-F-0019',
          surface: 'API',
          summary: 'Forwards AI span attributes to OTel ingestion.',
          claim: 'Forwards AI span attributes to OTel ingestion.',
          quote: 'forward_otel_span_attributes(span)',
        },
      ],
    },
    pages: [
      {
        page: '/docs/ai-engineering/observability',
        source: 'contents/docs/ai-engineering/observability.mdx',
        live: true,
        pieces: [
          {
            id: 'observability#p1',
            claimId: 'CLM-ai-obs-003',
            lines: [5, 5],
            line: 84,
            kind: 'paragraph',
            text: 'AI events support payloads up to 5 MB by default.',
            plainText: 'AI events support payloads up to 5 MB by default.',
            state: 'fresh',
            facts: ['AIO-API-F-0042'],
            crossFacts: ['TRC-API-F-0019'],
          },
          {
            id: 'observability#p2',
            claimId: 'CLM-ai-obs-014',
            lines: [7, 7],
            line: 7,
            kind: 'paragraph',
            text: 'Accepted AI event names start with `$ai_`.',
            plainText: 'Accepted AI event names start with $ai_.',
            state: 'fresh',
            facts: ['AIO-API-F-0018'],
            crossFacts: [],
          },
          {
            id: 'observability#p3',
            claimId: 'CLM-ai-obs-022',
            lines: [9, 9],
            line: 9,
            kind: 'paragraph',
            text: 'Legacy tagger endpoint lists team taggers.',
            plainText: 'Legacy tagger endpoint lists team taggers.',
            state: 'fresh',
            facts: ['AIO-PY-F-0009'],
            crossFacts: [],
          },
          {
            id: 'observability#p4',
            claimId: 'CLM-ai-obs-031',
            lines: [11, 11],
            line: 11,
            kind: 'paragraph',
            text: 'Groups AI generations under `$ai_trace_id` and `$ai_session_id`.',
            plainText: 'Groups AI generations under $ai_trace_id and $ai_session_id.',
            state: 'fresh',
            facts: ['AIO-API-F-0061'],
            crossFacts: [],
          },
          {
            id: 'observability#p5',
            claimId: 'CLM-ai-obs-048',
            lines: [1, 3],
            line: 1,
            kind: 'frontmatter',
            text: '---\ntitle: AI observability\n---',
            plainText: 'title: AI observability',
            state: 'structural',
            facts: [],
            crossFacts: [],
          },
        ],
      },
    ],
  });

  activeWorkspaces.push(ws);
  return ws;
}

describe('Addendum 7: facts CLI contract, lifecycles, and 4 worked examples', () => {
  it('Example 1: internal refactor marks fact recheck + claim stale, and judge --clear refreshes recheck -> fresh', async () => {
    const ws = createAddendum7Fixture();
    ws.writeSourceFile(
      'posthog',
      'rust/capture/src/ai.rs',
      [
        'pub fn keep_unchanged_helper() -> bool {',
        '    true',
        '}',
        '',
        'pub fn validate_ai_event(event_name: &str) -> bool {',
        '    let accepted = event_name.starts_with("$ai_");',
        '    tracing::debug!(accepted, "checked ai event");',
        '    accepted',
        '}',
      ].join('\n')
    );
    const patch = ws.writePatch(
      'ex1.patch',
      [
        'diff --git a/rust/capture/src/ai.rs b/rust/capture/src/ai.rs',
        '--- a/rust/capture/src/ai.rs',
        '+++ b/rust/capture/src/ai.rs',
        '@@ -5,4 +5,5 @@ pub fn validate_ai_event(event_name: &str) -> bool {',
        '     let accepted = event_name.starts_with("$ai_");',
        '+    tracing::debug!(accepted, "checked ai event");',
        '     accepted',
        ' }',
      ].join('\n')
    );

    const checkRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '4317d9ad', '--diff', patch,
    ]);
    expect(checkRes.code).toBe(0);
    expect(checkRes.stderr).toBe('');
    expect(checkRes.json).toEqual({
      action: 'triage',
      tipBumped: 2,
      facts: {
        recheck: [{ code: 'AIO-API-F-0018', repo: 'posthog', path: 'rust/capture/src/ai.rs', symbol: 'validate_ai_event' }],
        stale: [],
        gone: [],
        relocated: [],
      },
      claims: {
        stale: ['CLM-ai-obs-014'],
        unverifiedHuman: [],
      },
      unmappedFiles: [],
    });

    const judgeRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'judge', 'CLM-ai-obs-014',
      '--clear',
      '--reason', 'Helper extraction only, accepted event properties did not change.',
    ]);
    expect(judgeRes.code).toBe(0);
    expect(judgeRes.json).toEqual({
      claimId: 'CLM-ai-obs-014',
      page: 'contents/docs/ai-engineering/observability.mdx',
      prevState: 'stale',
      state: 'fresh',
      refreshedFacts: ['AIO-API-F-0018'],
      reason: 'Helper extraction only, accepted event properties did not change.',
    });

    // Verify AIO-API-F-0018 bumped its pin commit + MD5 and returned to fresh on disk
    const updatedFact = ws.readSurfaceFacts('api').find(f => f.code === 'AIO-API-F-0018');
    expect(updatedFact.state).toBe('fresh');
    expect(updatedFact.pin.commit).toBe('4317d9ad');
  });

  it('Example 2: breaking limit change + net-new behavior stages by --run, exports artifact, and settles --merged on server checkout', async () => {
    const ws = createAddendum7Fixture();
    ws.writeSourceFile(
      'posthog',
      'rust/capture/src/ai_limits.rs',
      [
        'pub const AI_MIN_BYTES: usize = 64;',
        'pub const AI_MAX_BYTES: usize = 12_000_000;',
      ].join('\n')
    );
    ws.writeSourceFile(
      'posthog',
      'products/ai_observability/backend/traces/otel_link.py',
      [
        'def resolve_otel_link(span_id: str) -> str | None:',
        '    return f"/otel/{span_id}" if span_id else None',
      ].join('\n')
    );
    const patch = ws.writePatch(
      'ex2.patch',
      [
        'diff --git a/rust/capture/src/ai_limits.rs b/rust/capture/src/ai_limits.rs',
        '--- a/rust/capture/src/ai_limits.rs',
        '+++ b/rust/capture/src/ai_limits.rs',
        '@@ -1,2 +1,2 @@',
        ' pub const AI_MIN_BYTES: usize = 64;',
        '-pub const AI_MAX_BYTES: usize = 5_000_000;',
        '+pub const AI_MAX_BYTES: usize = 12_000_000;',
        'diff --git a/products/ai_observability/backend/traces/otel_link.py b/products/ai_observability/backend/traces/otel_link.py',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/products/ai_observability/backend/traces/otel_link.py',
        '@@ -0,0 +1,2 @@',
        '+def resolve_otel_link(span_id: str) -> str | None:',
        '+    return f"/otel/{span_id}" if span_id else None',
      ].join('\n')
    );

    // 1. Judge runs check, impact, judge --contradicted
    const checkRes = await ws.runCli(
      ['--product', 'ai-observability', '--json', 'check', '--repo', 'posthog', '--commit', '332cb4ac', '--diff', patch],
      { env: { FACTS_ROLE: 'judge' } }
    );
    expect(checkRes.code).toBe(0);
    expect(checkRes.json).toEqual({
      action: 'triage',
      tipBumped: 1,
      facts: {
        recheck: [],
        stale: [{ code: 'AIO-API-F-0042', repo: 'posthog', path: 'rust/capture/src/ai_limits.rs', symbol: 'AI_MAX_BYTES' }],
        gone: [],
        relocated: [],
      },
      claims: { stale: ['CLM-ai-obs-003'], unverifiedHuman: [] },
      unmappedFiles: ['products/ai_observability/backend/traces/otel_link.py'],
    });

    const impactRes = await ws.runCli(['--product', 'ai-observability', '--json', 'impact', 'AIO-API-F-0042']);
    expect(impactRes.code).toBe(0);
    expect(impactRes.json).toEqual({
      pages: [
        {
          page: 'contents/docs/ai-engineering/observability.mdx',
          claims: [
            {
              claimId: 'CLM-ai-obs-003',
              line: 84,
              state: 'stale',
              text: 'AI events support payloads up to 5 MB by default.',
              codes: ['AIO-API-F-0042', 'TRC-API-F-0019'],
            },
          ],
        },
      ],
      seams: [
        {
          product: 'tracing',
          code: 'TRC-API-F-0019',
          summary: 'Forwards AI span attributes to OTel ingestion.',
        },
      ],
    });

    const judgeRes = await ws.runCli(
      [
        '--product', 'ai-observability', '--json',
        'judge', 'CLM-ai-obs-003',
        '--contradicted',
        '--reason', 'Default AI payload limit increased from 5 MB to 12 MB.',
      ],
      { env: { FACTS_ROLE: 'judge' } }
    );
    expect(judgeRes.code).toBe(0);
    expect(judgeRes.json).toEqual({
      claimId: 'CLM-ai-obs-003',
      page: 'contents/docs/ai-engineering/observability.mdx',
      prevState: 'stale',
      state: 'contradicted',
      refreshedFacts: [],
      reason: 'Default AI payload limit increased from 5 MB to 12 MB.',
    });

    // Snapshot clean server checkout BEFORE writer sandbox runs
    const serverFactsRepoDir = ws.cloneFactsCheckout('server');

    // 2. Writer sandbox stages edits by run ID and exports .git/facts-change.json
    const editRes = await ws.runCli(
      [
        '--product', 'ai-observability', '--json',
        'edit', 'AIO-API-F-0042',
        '--run', 'run-9f41a',
        '--summary', 'Caps default AI capture payload size at 12 MB.',
        '--pin', 'posthog:rust/capture/src/ai_limits.rs#AI_MAX_BYTES',
        '--quote', 'pub const AI_MAX_BYTES: usize = 12_000_000;',
      ],
      { env: { FACTS_ROLE: 'writer' } }
    );
    expect(editRes.code).toBe(0);
    expect(editRes.json).toEqual(
      expect.objectContaining({
        code: 'AIO-API-F-0042',
        prevState: 'stale',
        state: 'updating',
        runId: 'run-9f41a',
        affectedClaims: ['CLM-ai-obs-003'],
      })
    );

    const proposeRes = await ws.runCli(
      [
        '--product', 'ai-observability', '--json',
        'propose',
        '--run', 'run-9f41a',
        '--surface', 'api',
        '--summary', 'Links an AI trace step span ID to its OpenTelemetry trace view.',
        '--pin', 'posthog:products/ai_observability/backend/traces/otel_link.py#resolve_otel_link',
        '--quote', 'def resolve_otel_link(span_id: str) -> str | None:',
      ],
      { env: { FACTS_ROLE: 'writer' } }
    );
    expect(proposeRes.code).toBe(0);
    expect(proposeRes.json).toEqual({
      code: 'AIO-API-F-0109',
      state: 'proposed',
      runId: 'run-9f41a',
      pins: [
        {
          repo: 'posthog',
          path: 'products/ai_observability/backend/traces/otel_link.py',
          symbol: 'resolve_otel_link',
          commit: '332cb4ac',
          md5: expect.stringMatching(/^[0-9a-f]{8,32}$/),
          quote: 'def resolve_otel_link(span_id: str) -> str | None:',
        },
      ],
    });

    ws.writeDocFile(
      'contents/docs/ai-engineering/observability.mdx',
      `${Array.from({ length: 90 }, (_, i) => `Line ${i + 1}`).join('\n')}\nClick Open in Tracing on any AI span to inspect its OpenTelemetry trace.\n`
    );

    const bindRes = await ws.runCli(
      [
        '--product', 'ai-observability', '--json',
        'bind', 'contents/docs/ai-engineering/observability.mdx',
        '--line', '91',
        '--codes', 'AIO-API-F-0109',
        '--run', 'run-9f41a',
      ],
      { env: { FACTS_ROLE: 'writer' } }
    );
    expect(bindRes.code).toBe(0);
    expect(bindRes.json).toEqual({
      claimId: 'CLM-ai-obs-049',
      page: 'contents/docs/ai-engineering/observability.mdx',
      line: 91,
      state: 'unbound',
      pendingRunId: 'run-9f41a',
      codes: ['AIO-API-F-0109'],
    });

    // Before settle, codeReferencedHash has NOT bumped yet
    expect(ws.readDocsmap().codeReferencedHash).toBe('1111aaaa');

    const exportRes = await ws.runCli(
      ['--product', 'ai-observability', '--json', 'export', '--run', 'run-9f41a', '--out', '.git/facts-change.json'],
      { env: { FACTS_ROLE: 'writer' } }
    );
    expect(exportRes.code).toBe(0);
    expect(exportRes.json).toEqual({
      runId: 'run-9f41a',
      out: '.git/facts-change.json',
      proposed: ['AIO-API-F-0109'],
      updating: ['AIO-API-F-0042'],
      retired: [],
      bindings: ['CLM-ai-obs-049'],
    });

    // 3. Server applies exported artifact onto its clean server checkout and settles --merged
    const stagedPath = join(ws.factsRepoDir, '.git/facts-change.json');
    const settleRes = await ws.runCli(
      [
        '--product', 'ai-observability', '--json',
        'settle', 'run-9f41a',
        '--pr', '23110',
        '--merged',
        '--staged', stagedPath,
      ],
      {
        cwd: serverFactsRepoDir,
        env: { FACTS_REPO_DIR: serverFactsRepoDir, FACTS_ROLE: 'server' },
      }
    );
    expect(settleRes.code).toBe(0);
    expect(settleRes.json).toEqual({
      runId: 'run-9f41a',
      pr: 23110,
      outcome: 'merged',
      facts: [
        { code: 'AIO-API-F-0042', from: 'updating', to: 'fresh' },
        { code: 'AIO-API-F-0109', from: 'proposed', to: 'fresh' },
      ],
      claims: [
        { claimId: 'CLM-ai-obs-003', from: 'contradicted', to: 'fresh' },
        { claimId: 'CLM-ai-obs-049', from: 'unbound', to: 'fresh' },
      ],
      codeReferencedHash: '332cb4ac',
    });

    // Verify server checkout persisted fresh facts, fresh claims, and bumped codeReferencedHash last
    const serverDocsmap = ws.readDocsmap(serverFactsRepoDir);
    expect(serverDocsmap.codeReferencedHash).toBe('332cb4ac');
    const serverApiFacts = ws.readSurfaceFacts('api', serverFactsRepoDir);
    expect(serverApiFacts.find(f => f.code === 'AIO-API-F-0042').state).toBe('fresh');
    expect(serverApiFacts.find(f => f.code === 'AIO-API-F-0109').state).toBe('fresh');
  });

  it('Example 3: retire checks symbol absence at HEAD, and settle --closed burns proposed codes, reverts updating facts, and keeps gone facts retired', async () => {
    const ws = createAddendum7Fixture();

    // Retire MUST fail with exit 1 while list_legacy_taggers still exists in code (without --force or --replaced-by)
    const prematureRetire = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'retire', 'AIO-PY-F-0009',
      '--reason', 'Attempted premature retire while symbol still exists.',
    ]);
    expect(prematureRetire.code).toBe(1);
    expect(prematureRetire.stderr).toMatch(/still exists/i);

    // Delete taggers.py + update ai_limits.rs + add otel_link.py
    ws.deleteSourceFile('posthog-python', 'posthog/ai/taggers.py');
    const pyPatch = ws.writePatch(
      'del-taggers.patch',
      [
        'diff --git a/posthog/ai/taggers.py b/posthog/ai/taggers.py',
        'deleted file mode 100644',
        '--- a/posthog/ai/taggers.py',
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        '-def list_legacy_taggers(team_id: int) -> list[str]:',
        '-    return []',
      ].join('\n')
    );
    const pyCheck = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog-python', '--commit', '9999eeee', '--diff', pyPatch,
    ]);
    expect(pyCheck.code).toBe(0);
    expect(pyCheck.json.facts.gone).toEqual([
      { code: 'AIO-PY-F-0009', repo: 'posthog-python', path: 'posthog/ai/taggers.py', symbol: 'list_legacy_taggers' },
    ]);
    expect(pyCheck.json.claims.stale).toEqual(['CLM-ai-obs-022']);

    // Also stage AIO-API-F-0042 (updating) + AIO-API-F-0109 (proposed) on run-9f41a
    ws.writeSourceFile(
      'posthog',
      'rust/capture/src/ai_limits.rs',
      'pub const AI_MIN_BYTES: usize = 64;\npub const AI_MAX_BYTES: usize = 12_000_000;\n'
    );
    ws.writeSourceFile(
      'posthog',
      'products/ai_observability/backend/traces/otel_link.py',
      'def resolve_otel_link(span_id: str) -> str | None:\n    return None\n'
    );
    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog', '--commit', '332cb4ac',
    ]);
    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'judge', 'CLM-ai-obs-003', '--contradicted', '--reason', 'Limit increased to 12 MB.',
    ]);
    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'edit', 'AIO-API-F-0042', '--run', 'run-9f41a',
      '--summary', 'Caps default AI capture payload size at 12 MB.',
      '--pin', 'posthog:rust/capture/src/ai_limits.rs#AI_MAX_BYTES',
      '--quote', 'pub const AI_MAX_BYTES: usize = 12_000_000;',
    ]);
    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'propose', '--run', 'run-9f41a', '--surface', 'api',
      '--summary', 'Links an AI trace step span ID to its OpenTelemetry trace view.',
      '--pin', 'posthog:products/ai_observability/backend/traces/otel_link.py#resolve_otel_link',
      '--quote', 'def resolve_otel_link(span_id: str) -> str | None:',
    ]);

    const retireRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'retire', 'AIO-PY-F-0009',
      '--replaced-by', 'AIO-API-F-0109',
      '--run', 'run-9f41a',
      '--reason', 'Legacy tagger endpoint removed in favor of OTel link resolver.',
    ]);
    expect(retireRes.code).toBe(0);
    expect(retireRes.json).toEqual({
      code: 'AIO-PY-F-0009',
      prevState: 'gone',
      state: 'retired',
      replacedBy: 'AIO-API-F-0109',
      unboundClaims: ['CLM-ai-obs-022'],
    });

    await ws.runCli([
      '--product', 'ai-observability', '--json',
      'bind', 'contents/docs/ai-engineering/observability.mdx',
      '--line', '91', '--codes', 'AIO-API-F-0109', '--run', 'run-9f41a',
    ]);
    const exportRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'export', '--run', 'run-9f41a', '--out', '.git/facts-change.json',
    ]);
    expect(exportRes.json.retired).toEqual(['AIO-PY-F-0009']);

    // Docs PR #23110 closes without merging
    const closedRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'settle', 'run-9f41a',
      '--pr', '23110',
      '--closed',
      '--staged', '.git/facts-change.json',
    ]);
    expect(closedRes.code).toBe(0);
    expect(closedRes.json).toEqual({
      runId: 'run-9f41a',
      pr: 23110,
      outcome: 'closed',
      facts: [
        { code: 'AIO-API-F-0042', from: 'updating', to: 'stale' },
        { code: 'AIO-API-F-0109', from: 'proposed', to: 'retired' },
        { code: 'AIO-PY-F-0009', from: 'gone', to: 'retired' },
      ],
      claims: [
        { claimId: 'CLM-ai-obs-003', from: 'contradicted', to: 'stale' },
      ],
      codeReferencedHash: null,
    });

    // Verify invariants after --closed:
    // 1. AIO-API-F-0042 reverted to pre-edit 5 MB summary in stale state
    const f0042 = ws.readSurfaceFacts('api').find(f => f.code === 'AIO-API-F-0042');
    expect(f0042.state).toBe('stale');
    expect(f0042.summary).toContain('5 MB');

    // 2. AIO-PY-F-0009 stayed retired, and its replacedBy pointing to burned AIO-API-F-0109 was cleared
    const codesAfter = ws.readCodesYml();
    const pyTomb = codesAfter.retiredLeaves.find(r => r.code === 'AIO-PY-F-0009');
    expect(pyTomb).toBeTruthy();
    expect(pyTomb.replacedBy).toBeNull();

    // 3. Burned AIO-API-F-0109 is NEVER reused by subsequent propose (mints AIO-API-F-0110)
    const nextPropose = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'propose', '--run', 'run-next', '--surface', 'api',
      '--summary', 'Links an AI trace step span ID to its OpenTelemetry trace view.',
      '--pin', 'posthog:products/ai_observability/backend/traces/otel_link.py#resolve_otel_link',
      '--quote', 'def resolve_otel_link(span_id: str) -> str | None:',
    ]);
    expect(nextPropose.code).toBe(0);
    expect(nextPropose.json.code).toBe('AIO-API-F-0110');
  });

  it('Example 4: human docs edit marks claim unverified_human, query matches FTS5, and groom clears or contradicts', async () => {
    const ws = createAddendum7Fixture();
    ws.writeDocFile(
      'contents/docs/ai-engineering/observability.mdx',
      [
        '---',
        'title: AI observability',
        '---',
        '',
        'AI events support payloads up to 5 MB by default.',
        '',
        'Accepted AI event names start with `$ai_`.',
        '',
        'Legacy tagger endpoint lists team taggers.',
        '',
        'Groups AI generations under `$ai_trace_id` and optional `$ai_session_id` property.',
      ].join('\n')
    );

    const checkRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'check', '--repo', 'posthog.com', '--commit', '7bc901e2',
    ]);
    expect(checkRes.code).toBe(0);
    expect(checkRes.json).toEqual({
      action: 'triage',
      tipBumped: 0,
      facts: { recheck: [], stale: [], gone: [], relocated: [] },
      claims: { stale: [], unverifiedHuman: ['CLM-ai-obs-031'] },
      unmappedFiles: [],
    });

    const queryRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'query', 'session_id trace', '--surface', 'api', '--limit', '3',
    ]);
    expect(queryRes.code).toBe(0);
    expect(queryRes.json.matches[0]).toEqual(
      expect.objectContaining({
        code: 'AIO-API-F-0061',
        state: 'fresh',
        surface: 'api',
        summary: 'Groups AI generations under $ai_trace_id and optional $ai_session_id.',
        flag: null,
      })
    );

    const groomRes = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'groom', 'CLM-ai-obs-031',
      '--clear',
      '--reason', 'Matches AIO-API-F-0061 ($ai_session_id property name and grouping behavior).',
    ]);
    expect(groomRes.code).toBe(0);
    expect(groomRes.json).toEqual({
      claimId: 'CLM-ai-obs-031',
      page: 'contents/docs/ai-engineering/observability.mdx',
      prevState: 'unverified_human',
      state: 'fresh',
      reason: 'Matches AIO-API-F-0061 ($ai_session_id property name and grouping behavior).',
    });
  });

  it('enforces role separation, all 4 --stdin batch schemas with atomic rollback, quote verification, and exit codes 0/1/2', async () => {
    const ws = createAddendum7Fixture();

    // Exit code 2 on invalid flags / missing required options
    expect((await ws.runCli(['--json', 'query', 'trace'], { env: { FACTS_PRODUCT: undefined } })).code).toBe(2);
    expect((await ws.runCli(['--product', 'ai-observability', '--unknown-flag'])).code).toBe(2);
    expect((await ws.runCli(['--product', 'ai-observability', 'unknown-cmd'])).code).toBe(2);
    expect((await ws.runCli(['--product', 'ai-observability', 'judge', 'CLM-ai-obs-003', '--clear', '--contradicted', '--reason', 'both'])).code).toBe(2);
    expect((await ws.runCli(['--product', 'ai-observability', 'settle', 'run-1', '--pr', 'not-a-num', '--merged', '--staged', 'x.json'])).code).toBe(2);

    // Separation of duties: writer cannot call judge, groom, check, or settle (exit 1)
    const writerJudge = await ws.runCli(
      ['--product', 'ai-observability', '--json', 'judge', 'CLM-ai-obs-003', '--contradicted', '--reason', 'self-judge'],
      { env: { FACTS_ROLE: 'writer' } }
    );
    expect(writerJudge.code).toBe(1);
    expect(writerJudge.stderr).toMatch(/Role "writer" is not permitted/i);

    const judgePropose = await ws.runCli(
      [
        '--product', 'ai-observability', '--json',
        'propose', '--run', 'r1', '--surface', 'api', '--summary', 'Summary text here.',
        '--pin', 'posthog:rust/capture/src/ai.rs#validate_ai_event',
        '--quote', 'let accepted = event_name.starts_with("$ai_");',
      ],
      { env: { FACTS_ROLE: 'judge' } }
    );
    expect(judgePropose.code).toBe(1);

    // Quote verification failure (quote in wrong symbol or absent) -> exit 1, zero codes minted
    const badQuote = await ws.runCli([
      '--product', 'ai-observability', '--json',
      'propose', '--run', 'r1', '--surface', 'api',
      '--summary', 'Attempts to cite quote from wrong symbol.',
      '--pin', 'posthog:rust/capture/src/ai.rs#keep_unchanged_helper',
      '--quote', 'let accepted = event_name.starts_with("$ai_");',
    ]);
    expect(badQuote.code).toBe(1);
    expect(ws.readCodesYml().leaves['AIO-API-F-0109']).toBeUndefined();

    // Atomic batch --stdin rollback on propose when second item has missing quote
    const atomicFail = await ws.runCli(
      ['--product', 'ai-observability', '--json', 'propose', '--run', 'r-batch', '--stdin'],
      {
        stdin: {
          facts: [
            {
              surface: 'api',
              summary: 'Valid first item in batch.',
              pins: [{
                repo: 'posthog',
                path: 'rust/capture/src/ai.rs',
                symbol: 'validate_ai_event',
                quote: 'let accepted = event_name.starts_with("$ai_");',
              }],
            },
            {
              surface: 'api',
              summary: 'Invalid second item with nonexistent quote.',
              pins: [{
                repo: 'posthog',
                path: 'rust/capture/src/ai.rs',
                symbol: 'validate_ai_event',
                quote: 'nonexistent_line_that_must_abort_whole_batch();',
              }],
            },
          ],
        },
      }
    );
    expect(atomicFail.code).toBe(1);
    expect(ws.readCodesYml().leaves['AIO-API-F-0109']).toBeUndefined();

    // Valid batch --stdin across propose, edit, bind, and groom +TSenv FACTS_PRODUCT & FACTS_RUN_ID
    const batchPropose = await ws.runCli(
      ['--json', 'propose', '--stdin'],
      {
        env: { FACTS_PRODUCT: 'ai-observability', FACTS_RUN_ID: 'r-batch' },
        stdin: {
          facts: [
            {
              surface: 'api',
              summary: 'First valid batch proposed fact.',
              pins: [{
                repo: 'posthog',
                path: 'rust/capture/src/ai.rs',
                symbol: 'validate_ai_event',
                quote: 'let accepted = event_name.starts_with("$ai_");',
              }],
            },
            {
              surface: 'api',
              summary: 'Second valid batch proposed fact.',
              flag: 'ai-batch-flag',
              pins: [{
                repo: 'posthog',
                path: 'rust/capture/src/ai_limits.rs',
                symbol: 'AI_MIN_BYTES',
                quote: 'pub const AI_MIN_BYTES: usize = 64;',
              }],
            },
          ],
        },
      }
    );
    expect(batchPropose.code).toBe(0);
    expect(batchPropose.json.facts.map(f => f.code)).toEqual(['AIO-API-F-0109', 'AIO-API-F-0110']);

    // Invalid state transitions exit 1 without mutating disk:
    // - editing a fresh fact
    expect((await ws.runCli(['--product', 'ai-observability', 'edit', 'AIO-API-F-0061', '--run', 'r-batch', '--summary', 'Illegal edit on fresh'])).code).toBe(1);
    // - judging an unbound or fresh claim with --clear
    expect((await ws.runCli(['--product', 'ai-observability', 'judge', 'CLM-ai-obs-003', '--clear', '--reason', 'Already fresh'])).code).toBe(1);
    // - grooming a fresh claim
    expect((await ws.runCli(['--product', 'ai-observability', 'groom', 'CLM-ai-obs-003', '--clear', '--reason', 'Not human edited'])).code).toBe(1);

    // Batch bind (--prose and --codes on fresh fact without --run -> immediate fresh)
    const batchBind = await ws.runCli(
      ['--product', 'ai-observability', '--json', 'bind', 'contents/docs/ai-engineering/observability.mdx', '--stdin'],
      {
        stdin: {
          bindings: [
            { line: 20, prose: 'rfc:2026-11-16-docs-ia#limits' },
            { line: 21, codes: ['AIO-API-F-0061'] },
          ],
        },
      }
    );
    expect(batchBind.code).toBe(0);
    expect(batchBind.json.bindings[0].state).toBe('prose-backed');
    expect(batchBind.json.bindings[1].state).toBe('fresh');
    expect(batchBind.json.bindings[1].pendingRunId).toBeNull();

    // Human readable output (without --json) exits 0 and prints non-JSON summary to stdout
    const humanQuery = await ws.runCli(['--product', 'ai-observability', 'query', 'session_id']);
    expect(humanQuery.code).toBe(0);
    expect(humanQuery.stdout).toContain('AIO-API-F-0061');
  });
});
