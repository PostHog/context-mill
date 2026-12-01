import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPLETENESS_GATES, validateToolCompleteness } from '../models/completeness.mjs';
import {
  detectCodeCommentConflict,
  normalizeHogqlFactClaim,
  validateFact,
} from '../models/fact.mjs';
import { renderPrompt } from '../prompts/loader.mjs';
import { runWorkflow } from '../runtime/runner.mjs';
import {
  analyzeRubyVisibility,
  classifyExternalShapeFileExclusion,
  classifyFileExclusion,
  classifySymbolExternalExclusion,
  filterSharedConfigDefLines,
  indexSourceFile,
  inferSdkSymbolVisibility,
  isInternalExecutionDef,
  isInternalOnlyApiViewModule,
  parseHogqlDatabaseRegistrations,
  resolveHogqlTableForDef,
} from '../tools/ast-pins.mjs';
import {
  closeAndCleanupFactsDb,
  insertFactsIntoDb,
  openFactsDb,
  queryFactsForPieces,
} from '../tools/facts-sqlite.mjs';
import {
  createTreeSitterAstParser,
  foldMembers,
  foldRawDeclarationsToDefs,
} from '../tools/tree-sitter-parser.mjs';
import { buildIaWorkflow } from '../workflows/build-ia.workflow.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const POINTING_AND_CALLING_MD = readFileSync(
  join(HERE, '..', 'prompts', 'shared', 'pointing-and-calling.md'),
  'utf8'
);

const WF_PRODUCT_CONFIG = {
  slug: 'workflows',
  name: 'Workflows',
  code: 'WF',
  docs_prefix: 'contents/docs/workflows',
  surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'RB', 'GO', 'PHP', 'CS', 'RS', 'EX', 'RN', 'IOS', 'AND', 'FLT'],
  surface_rules: [
    { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
    { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
    { repo: 'posthog', surface: 'API' },
    { repo: 'posthog-js', pattern: 'packages/react-native', surface: 'RN' },
    { repo: 'posthog-js', surface: 'TS' },
    { repo: 'posthog-python', surface: 'PY' },
    { repo: 'posthog-ruby', surface: 'RB' },
    { repo: 'posthog-go', surface: 'GO' },
    { repo: 'posthog-php', surface: 'PHP' },
    { repo: 'posthog-dotnet', surface: 'CS' },
    { repo: 'posthog-rs', surface: 'RS' },
    { repo: 'posthog-elixir', surface: 'EX' },
    { repo: 'posthog-ios', surface: 'IOS' },
    { repo: 'posthog-android', surface: 'AND' },
    { repo: 'posthog-flutter', surface: 'FLT' },
  ],
  exclusions: [
    {
      code: 'WF-ALL-D-EXCL-001',
      pattern:
        '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|/_tests/|\\.test\\.|\\.spec\\.|_test\\.go$|_test\\.rs$|_tests\\.rs$|_test\\.dart$|Test\\.swift$|Tests\\.swift$|Test\\.kt$|Tests\\.kt$|/PostHogTests|/PostHogExample|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures|/AdventCalendar/|advent_calendar)',
      symbol_pattern: '(?:AdventCalendar|advent_calendar)',
      reason: 'Tests, mocks, stories, migrations, fixtures, internal skill scripts, and Advent Calendar promo symbols',
    },
    {
      code: 'WF-UI-D-EXCL-002',
      repo: 'posthog',
      category: 'type-only',
      pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)',
      reason: 'Type-only declarations and generated frontend types',
    },
    {
      code: 'WF-API-D-EXCL-003',
      repo: 'posthog',
      category: 'internal',
      pattern: 'backend/(admin|apps|management/commands)/',
      reason: 'Internal Django admin and management plumbing',
    },
    {
      code: 'WF-API-D-EXCL-004',
      repo: 'posthog',
      category: 'internal',
      pattern:
        'nodejs/src/cdp/(legacy-plugins/|hog-transformations/|templates/_transformations|templates/_sources/|segment/|dev/|services/cyclotron-v2/|services/job-queue/|services/poison-batch/|services/messaging/sandbox/)',
      reason: 'Legacy 1.0 plugins, event transformations, and internal Cyclotron/sandbox queue plumbing outside Workflows',
    },
    {
      code: 'WF-API-D-EXCL-005',
      repo: 'posthog',
      category: 'internal',
      pattern:
        '^nodejs/src/cdp/templates/_destinations/(?!(?:email|push|twilio|whatsapp|slack|webhook|native_webhook|posthog_[a-z0-9_]+)/)',
      reason: 'Data Pipelines third-party event destination templates outside Workflows',
    },
  ],
};

describe('outward-behavior & external-shape classification (#22945 v2)', () => {
  it('keeps behavior-affecting services, consumers, workers, facades, async-functions, models, and Android push runtime indexed', () => {
    for (const behaviorPath of [
      'nodejs/src/cdp/services/hogflows/hogflow-executor.service.ts',
      'nodejs/src/cdp/services/messaging/email-tracking.service.ts',
      'nodejs/src/cdp/services/messaging/email-priority.ts',
      'nodejs/src/cdp/services/conversion-watchers/conversion-watchers.service.ts',
      'nodejs/src/cdp/consumers/cdp-source-webhooks.consumer.ts',
      'nodejs/src/cdp/async-functions/add-to-static-cohort.ts',
      'nodejs/src/cdp/async-functions/replay-vision-scan.ts',
      'products/workflows/backend/services/email_sending_tier.py',
      'products/workflows/backend/services/hog_flow_writes.py',
      'products/workflows/backend/utils/email_sending_tiers.py',
      'products/workflows/backend/tasks/hog_flows.py',
      'products/messaging/backend/temporal/workflow.py',
      'products/workflows/backend/facade/api.py',
      'products/messaging/backend/facade/contracts.py',
      'products/workflows/backend/models/team_workflows_config.py',
      'products/workflows/backend/models/hog_flow/hog_flow.py',
    ]) {
      expect(classifyFileExclusion('posthog', behaviorPath, WF_PRODUCT_CONFIG).excluded, behaviorPath).toBe(false);
      expect(
        isInternalExecutionDef({ repo: 'posthog', path: behaviorPath, symbol: 'run' }),
        `expected internalExecution=true for ${behaviorPath}`
      ).toBe(true);
    }

    // Temporal worker symbols must NOT be excluded by classifySymbolExternalExclusion
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'products/messaging/backend/temporal/workflow.py',
          symbol: 'CustomerIOSyncWorkflow',
          kind: 'class',
          sliceText: 'class CustomerIOSyncWorkflow:\n    pass',
        },
        WF_PRODUCT_CONFIG
      )
    ).toBeNull();

    // Android SDK `/internal/` push runtime classes stay indexed as internalExecution=true
    const androidInternalPath = 'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionManager.kt';
    expect(classifyFileExclusion('posthog-android', androidInternalPath, WF_PRODUCT_CONFIG).excluded).toBe(false);
    expect(
      isInternalExecutionDef({
        repo: 'posthog-android',
        path: androidInternalPath,
        symbol: 'PostHogPushSubscriptionManager.onReset',
      })
    ).toBe(true);
  });

  it('excludes only strictly non-behavioral plumbing, raw ClickHouse DDL, Django admin/commands, worker-JWT views, and unrelated 3P ad templates', () => {
    expect(
      classifyFileExclusion('posthog', 'nodejs/src/cdp/async-function-registry.ts', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-PLUMBING',
    });

    expect(
      classifyFileExclusion('posthog', 'nodejs/src/cdp/services/cyclotron-v2/worker.ts', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-004',
    });

    expect(
      classifyFileExclusion('posthog', 'nodejs/src/cdp/services/poison-batch/crash-guard.ts', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-004',
    });

    expect(
      classifyFileExclusion(
        'posthog',
        'nodejs/src/cdp/services/messaging/sandbox/sandbox-email.service.ts',
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-004',
    });

    expect(
      classifyFileExclusion('posthog', 'nodejs/src/cdp/utils/scoped-service-jwt.ts', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-SERVICE-JWT',
    });

    expect(
      classifyFileExclusion('posthog', 'products/workflows/backend/facade/service_jwt.py', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-SERVICE-JWT',
    });

    expect(
      classifyFileExclusion('posthog', 'products/workflows/backend/models/message_assets_sql.py', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-RAW-DDL',
    });

    expect(
      classifyFileExclusion('posthog', 'products/workflows/backend/admin/hog_flow_admin.py', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-003',
    });

    expect(
      classifyFileExclusion(
        'posthog',
        'products/workflows/backend/management/commands/refresh_hog_flows.py',
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-003',
    });

    expect(
      classifyFileExclusion('posthog', 'products/messaging/backend/presentation/views/docs_order.py', WF_PRODUCT_CONFIG)
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-PLUMBING',
    });

    expect(
      classifyFileExclusion(
        'posthog',
        'nodejs/src/cdp/templates/_destinations/google_ads/google.template.ts',
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-005',
    });
  });

  it('keeps public entrypoints marked internalExecution=false across HTTP ViewSets, webhooks, HogQL schemas, templates, MCP, UI, and SDKs', () => {
    for (const [repo, publicPath, sym] of [
      ['posthog', 'products/workflows/backend/presentation/views/hog_flow.py', 'HogFlowViewSet.create'],
      ['posthog', 'products/messaging/backend/presentation/views/customerio_webhook.py', 'CustomerIOWebhookView.post'],
      ['posthog', 'posthog/hogql/database/schema/app_metrics2.py', 'AppMetrics2Table'],
      ['posthog', 'nodejs/src/cdp/cdp-api.ts', 'CdpApi.handleWebhook'],
      ['posthog', 'nodejs/src/cdp/templates/_destinations/push/push.template.ts', 'template'],
      ['posthog', 'services/mcp/src/tools/generated/workflows.ts', 'workflowsList'],
      ['posthog', 'products/workflows/mcp/tools.yaml', 'workflows-list'],
      ['posthog', 'products/workflows/frontend/Workflows/WorkflowScene.tsx', 'WorkflowScene'],
      ['posthog-android', 'posthog-android/src/main/java/com/posthog/android/PostHogAndroid.kt', 'PostHogAndroid'],
    ]) {
      expect(classifyFileExclusion(repo, publicPath, WF_PRODUCT_CONFIG).excluded, publicPath).toBe(false);
      expect(isInternalExecutionDef({ repo, path: publicPath, symbol: sym }), publicPath).toBe(false);
    }
  });

  it('detects internal worker-JWT callback ViewSet modules while preserving public/secret-key/webhook ViewSet modules', () => {
    const internalJwtViewPy = [
      'class WorkflowStaticCohortMemberJWTAuthentication(WorkflowStepJWTAuthentication):',
      '    purpose = STATIC_COHORT_PURPOSE',
      '',
      'class WorkflowStaticCohortMemberViewSet(TeamAndOrgViewSetMixin, viewsets.ViewSet):',
      '    authentication_classes = [WorkflowStaticCohortMemberJWTAuthentication]',
      '    def create(self, request):',
      '        pass',
    ].join('\n');
    expect(isInternalOnlyApiViewModule(internalJwtViewPy)).toBe(true);
    expect(
      classifyExternalShapeFileExclusion(
        'posthog',
        'products/workflows/backend/presentation/views/workflow_static_cohort_members.py',
        WF_PRODUCT_CONFIG,
        internalJwtViewPy
      )
    ).toMatchObject({
      excluded: true,
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-INTERNAL-AUTH',
    });

    const publicKeyScopedPy = [
      'class KeyScopedMessagingSendViewSet(viewsets.ViewSet):',
      '    authentication_classes = [ProjectSecretAPIKeyAuthentication]',
      '    def create(self, request):',
      '        pass',
    ].join('\n');
    expect(isInternalOnlyApiViewModule(publicKeyScopedPy)).toBe(false);
  });

  it('filters mixed modules at symbol granularity and keeps class arrow-function handlers as standalone callables', async () => {
    // Public webhook handler on CdpApi: kept & public entrypoint
    const publicWebhookDef = {
      repo: 'posthog',
      path: 'nodejs/src/cdp/cdp-api.ts',
      symbol: 'CdpApi.handleWebhook',
      sliceText: "return res.status(201).json({ status: 'queued' })",
    };
    expect(classifySymbolExternalExclusion(publicWebhookDef, WF_PRODUCT_CONFIG)).toBeNull();
    expect(isInternalExecutionDef(publicWebhookDef)).toBe(false);

    // Webhook response helper on CdpApi: kept for outward behavior, but marked internalExecution=true
    const webhookHelperDef = {
      repo: 'posthog',
      path: 'nodejs/src/cdp/cdp-api.ts',
      symbol: 'CdpApi.processAndRespondToWebhook',
      sliceText: "res.set('X-Content-Type-Options', 'nosniff')",
    };
    expect(classifySymbolExternalExclusion(webhookHelperDef, WF_PRODUCT_CONFIG)).toBeNull();
    expect(isInternalExecutionDef(webhookHelperDef)).toBe(true);

    // Pure cluster/JWT verification method on CdpApi: excluded
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'nodejs/src/cdp/cdp-api.ts',
          symbol: 'CdpApi.verifyScopedWorkflowJwt',
          sliceText: 'private verifyScopedWorkflowJwt() {}',
        },
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-CDP-PLUMBING',
    });

    // ScopedServiceJwt factory inside async-functions: excluded while step validation stays indexed
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'nodejs/src/cdp/async-functions/add-to-static-cohort.ts',
          symbol: 'getAddToStaticCohortJwt',
          sliceText: 'const getAddToStaticCohortJwt = (): ScopedServiceJwt => new ScopedServiceJwt(aud, secret)',
        },
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-SERVICE-JWT',
    });
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'nodejs/src/cdp/async-functions/add-to-static-cohort.ts',
          symbol: 'parsePayload',
          sliceText: "throw new Error('Choose a static cohort')",
        },
        WF_PRODUCT_CONFIG
      )
    ).toBeNull();

    // InternalHogFlowViewSet stays excluded while facade DTOs stay indexed
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'products/workflows/backend/presentation/views/hog_flow.py',
          symbol: 'InternalHogFlowViewSet',
          kind: 'class',
          sliceText:
            'class InternalHogFlowViewSet(viewsets.ModelViewSet):\n    scope_object = "INTERNAL"\n    authentication_classes = [InternalAPIAuthentication]',
        },
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-INTERNAL-AUTH',
    });
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'products/messaging/backend/facade/contracts.py',
          symbol: 'SupabaseHookResult',
          sliceText: '@dataclass(frozen=True)\nclass SupabaseHookResult:\n    status: int',
        },
        WF_PRODUCT_CONFIG
      )
    ).toBeNull();

    // Standalone callable folding preserves short SDK methods with visibility and >=6-line handlers
    const sampleCdpTs = [
      'export class CdpApi {',
      '    private handleWebhook =',
      '        () =>',
      '        async (req: any, res: any) => {',
      '            if (!req.finished) {',
      "                return res.status(201).json({ status: 'queued' })",
      '            }',
      "            return res.status(200).json({ status: 'ok' })",
      '        }',
      '}',
    ].join('\n');
    const rawLines = sampleCdpTs.split('\n');
    const folded = foldRawDeclarationsToDefs({
      repo: 'posthog',
      path: 'nodejs/src/cdp/cdp-api.ts',
      lines: rawLines,
      declarations: [
        {
          symbol: 'CdpApi',
          kind: 'class',
          first: { startIndex: 0, startPosition: { row: 0, column: 0 } },
          last: { endIndex: sampleCdpTs.length, endPosition: { row: 9, column: 1 } },
        },
        {
          symbol: 'CdpApi.handleWebhook',
          kind: 'function',
          first: { startIndex: 22, startPosition: { row: 1, column: 4 } },
          last: { endIndex: sampleCdpTs.length - 2, endPosition: { row: 8, column: 9 } },
        },
      ],
    });
    expect(folded.find(d => d.symbol === 'CdpApi.handleWebhook')?.kind).toBe('function');

    // When web-tree-sitter is available via default resolution or env, verify real AST parsing too
    const tsRes = await createTreeSitterAstParser();
    if (tsRes.available) {
      const defs = await indexSourceFile({
        repo: 'posthog',
        commit: 'c1',
        path: 'nodejs/src/cdp/cdp-api.ts',
        text: sampleCdpTs,
        productConfig: WF_PRODUCT_CONFIG,
        parseAst: tsRes.parseAst,
      });
      const whDef = defs.find(d => d.symbol === 'CdpApi.handleWebhook');
      expect(whDef).toBeDefined();
      expect(whDef.kind).toBe('function');
      expect(whDef.internalExecution).toBe(false);
    }
  });

  it('slices posthog/taxonomy/taxonomy.py into individual $event schema symbols and records excludedSymbols in build-ia', async () => {
    const taxPy = [
      'CORE_FILTER_DEFINITIONS_BY_GROUP = {',
      '    "events": {',
      '        "$pageview": {',
      '            "label": "Pageview",',
      '        },',
      '        "$workflows_email_sent": {',
      '            "label": "Workflow email sent",',
      '            "description": "Fires when a workflow sends an email.",',
      '        },',
      '    },',
      '}',
    ].join('\n');
    const defs = await indexSourceFile({
      repo: 'posthog',
      commit: 'abc123',
      path: 'posthog/taxonomy/taxonomy.py',
      text: taxPy,
      productConfig: WF_PRODUCT_CONFIG,
    });
    expect(defs.map(d => d.symbol)).toEqual(['$pageview', '$workflows_email_sent']);

    const res = await runWorkflow(buildIaWorkflow, {
      product: WF_PRODUCT_CONFIG,
      initialState: {
        sourceFiles: [
          {
            repo: 'posthog',
            commit: 'c1',
            path: 'nodejs/src/cdp/async-function-registry.ts',
            text: 'export function registerAsyncFunction() {}\n',
          },
          {
            repo: 'posthog',
            commit: 'c1',
            path: 'nodejs/src/cdp/async-functions/add-to-static-cohort.ts',
            text: [
              'export function getAddToStaticCohortJwt() { return new ScopedServiceJwt("a", "b"); }',
              'export function parsePayload(x: any) { if (!x) throw new Error("Choose a static cohort"); }',
            ].join('\n'),
          },
        ],
      },
      dryRun: true,
    });
    expect(res.state.excludedFiles).toHaveLength(1);
    expect(res.state.excludedFiles[0].decisionCode).toBe('WF-API-D-EXCL-PLUMBING');
    expect(res.state.excludedSymbols).toHaveLength(1);
    expect(res.state.excludedSymbols[0].decisionCode).toBe('WF-API-D-EXCL-SERVICE-JWT');
    expect(res.state.defs.map(d => ({ sym: d.symbol, internalExecution: d.internalExecution }))).toEqual([
      { sym: 'parsePayload', internalExecution: true },
    ]);
  });
});

describe('outward-behavior prompt wiring & completeness model', () => {
  it('wires #22945 + #23040 executable-control-flow and surface-layer grounding rules into prompts', () => {
    expect(POINTING_AND_CALLING_MD).toContain(
      'Frame every fact and binding around outward, user-observable behavior and external shapes, never internal plumbing.'
    );
    expect(POINTING_AND_CALLING_MD).toContain('outward, user-observable runtime behavior');
    expect(POINTING_AND_CALLING_MD).toContain(
      'Executable control flow always overrides stale code comments, schema `description` fields, and error copy.'
    );
    expect(POINTING_AND_CALLING_MD).toContain('code-comment-conflict');
    expect(POINTING_AND_CALLING_MD).toContain('posthog/hogql/database/database.py');
    expect(POINTING_AND_CALLING_MD).toContain('Trace UI claims to frontend component branches, never backend API models.');
    expect(POINTING_AND_CALLING_MD).toContain('Read conditional and edge-case branches that small datasets hide.');
    expect(POINTING_AND_CALLING_MD).toContain('Never invent rationales for observed behavior.');

    const extractRendered = renderPrompt('extract-facts.md', {
      product: 'workflows',
      boundToolsList: '- `verify_verbatim_quote`',
      definitionsBlock:
        '### DEF: posthog:hogflow-executor.service.ts#HogFlowExecutorService (surface=API, role=internal-execution-outward-behavior-only)',
    });
    expect(extractRendered).toContain('Outward-behavior & external-shape rules');
    expect(extractRendered).toContain('role=internal-execution-outward-behavior-only');
    expect(extractRendered).toContain('Executable control flow (');
    expect(extractRendered).toContain('hogql_table=<name>');

    const bindRendered = renderPrompt('bind-claims.md', {
      product: 'workflows',
      productCode: 'WF',
      boundToolsList: '- `query_fact`',
      piecesBlock: '[piece 1]',
    });
    expect(bindRendered).toContain('outward-behavior facts');
    expect(bindRendered).toContain('posthog/hogql/database/schema/');
    expect(bindRendered).toContain('blocksTransactional');

    const judgeRendered = renderPrompt('judge-contradictions.md', {
      product: 'workflows',
      boundToolsList: '- `read_pinned_slice`',
      escalatedClaimsBlock: '### PIECE 1',
    });
    expect(judgeRendered).toContain('outward runtime-behavior slice');
    expect(judgeRendered).toContain('Executable control flow (');
    expect(judgeRendered).toContain('blocksTransactional');
  });

  it('flags dropped procedure fact refs in validateToolCompleteness', () => {
    const report = validateToolCompleteness({
      slug: 'workflows',
      facts: [{ code: 'WF-API-F-000001' }],
      procedures: [
        {
          code: 'WF-API-PR-001',
          surface: 'API',
          goal: 'Send a transactional email',
          steps: [{ text: 'Call POST /messaging/send.', facts: ['WF-API-F-000001'] }],
        },
      ],
      useCases: [{ code: 'UC-1', procedures: ['WF-API-PR-001'] }],
      droppedProcedureFactRefs: [{ procedure: 'WF-API-PR-001', fact: 'F-999' }],
    });
    expect(report.ok).toBe(false);
    expect(report.violations[0].gate).toBe(COMPLETENESS_GATES.UNKNOWN_FACT_CITATION);
    expect(report.violations[0].factCodes).toEqual(['F-999']);
  });
});

describe('PR #23040 pure context-mill fixes (code-comment conflict, HogQL tables, SDK visibility, MCP YAML, AdventCalendar)', () => {
  it('Fix #1: rejects stale comment/description facts contradicted by executable control flow and retrieves runtime facts via SQLite FTS5', () => {
    const createTaskTemplateSlice = [
      'export const template = {',
      "  id: 'template-posthog-create-task',",
      '  code: `',
      '    let response := fetch(url, options)',
      '    if (response.status >= 400) {',
      "      throw Error(f'Failed to create task ({response.status}): {response.body}')",
      '    }',
      '  `,',
      '  inputs_schema: [',
      '    {',
      "      key: 'max_concurrent_tasks',",
      "      description: 'New runs are skipped while this many tasks from the workflow are still running.',",
      '    },',
      '    {',
      "      key: 'non_failure_status_codes',",
      '      default: [409],',
      '    },',
      '  ],',
      '}',
    ].join('\n');

    const badSkipFact = {
      type: 'limit',
      claim: 'When max_concurrent_tasks is reached (HTTP 409), new runs are skipped gracefully instead of failing.',
      quote: "      description: 'New runs are skipped while this many tasks from the workflow are still running.',",
      surface: 'API',
      repo: 'posthog',
      path: 'nodejs/src/cdp/templates/_destinations/posthog_tasks/posthog-create-task.template.ts',
    };
    const conflict = detectCodeCommentConflict(badSkipFact, createTaskTemplateSlice);
    expect(conflict.conflict).toBe(true);
    expect(conflict.reason).toContain('code-comment-conflict');
    expect(validateFact(badSkipFact, createTaskTemplateSlice)).toContain('code-comment-conflict');

    const goodThrowFact = {
      type: 'error',
      claim: 'The Create AI task step throws an Error with the response status and body whenever response.status >= 400 (including HTTP 409).',
      quote: '    if (response.status >= 400) {',
      surface: 'API',
      repo: 'posthog',
      path: 'nodejs/src/cdp/templates/_destinations/posthog_tasks/posthog-create-task.template.ts',
    };
    expect(detectCodeCommentConflict(goodThrowFact)?.conflict).toBeFalsy();
    expect(validateFact(goodThrowFact, createTaskTemplateSlice)).toBeNull();

    // SQLite FTS5 retrieval pulls runtime suppression facts alongside error-code facts
    const tmpDir = mkdtempSync(join(tmpdir(), 'triage-fix1-'));
    const sqlitePath = join(tmpDir, 'facts.sqlite');
    const db = openFactsDb(sqlitePath, { reset: true });
    try {
      const fillerFacts = Array.from({ length: 35 }, (_, idx) => ({
        _idx: idx,
        factCode: `WF-UI-F-${String(idx + 1).padStart(6, '0')}`,
        leafKey: `filler-${idx}`,
        def: 'posthog:products/workflows/frontend/Workflows/hogflows/workflowStepCatalog.ts#AI_TASK_ACTION_NODE',
        repo: 'posthog',
        path: 'products/workflows/frontend/Workflows/hogflows/workflowStepCatalog.ts',
        symbol: 'AI_TASK_ACTION_NODE',
        surface: 'UI',
        sectionKey: 'sec-ai',
        type: 'behavior',
        claim: `Workflow canvas helper fact number ${idx}`,
        quote: 'name: Create AI task',
      }));
      const coreFacts = [
        ...fillerFacts,
        {
          _idx: 35,
          factCode: 'WF-API-F-000500',
          leafKey: 'api-suppressed',
          def: 'posthog:products/messaging/backend/services/transactional_email.py#send_transactional_email',
          repo: 'posthog',
          path: 'products/messaging/backend/services/transactional_email.py',
          symbol: 'send_transactional_email',
          surface: 'API',
          sectionKey: 'sec-transactional',
          type: 'error',
          claim: 'Returns 422 recipient_suppressed when the recipient address is suppressed for transactional sends.',
          quote: 'Refusal("recipient_suppressed"',
        },
        {
          _idx: 36,
          factCode: 'WF-API-F-000501',
          leafKey: 'cdp-blocks-transactional',
          def: 'posthog:nodejs/src/cdp/services/messaging/email-suppression.service.ts#EmailSuppressionService.recordComplaints',
          repo: 'posthog',
          path: 'nodejs/src/cdp/services/messaging/email-suppression.service.ts',
          symbol: 'EmailSuppressionService.recordComplaints',
          surface: 'API',
          sectionKey: 'sec-transactional',
          type: 'guard',
          claim:
            'Transactional email suppression checks blocksTransactional (hard_bounced_at IS NOT NULL); spam complaints recorded via recordComplaints do not set hard_bounced_at.',
          quote: 'const blocksTransactional = Boolean(row.hard_bounced_at);',
        },
      ];
      insertFactsIntoDb(db, 'workflows', coreFacts);

      const suppressionPiece = {
        id: 'transactional#p12',
        kind: 'paragraph',
        headingPath: 'Errors and retries',
        text: 'PostHog returns `recipient_suppressed` if the address previously hard bounced or reported a spam complaint.',
        plainText: 'PostHog returns recipient_suppressed if the address previously hard bounced or reported a spam complaint.',
      };
      const { inProductIndices } = queryFactsForPieces(db, [suppressionPiece], { product: 'workflows', limit: 20 });
      expect(inProductIndices).toContain(35);
      expect(inProductIndices).toContain(36);
    } finally {
      closeAndCleanupFactsDb(db, sqlitePath, { removeFiles: true });
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Fix #2: resolves HogQL table names from database.py (AppMetrics2Table -> app_metrics) and excludes hidden tables', async () => {
    const tsRes = await createTreeSitterAstParser();
    const parseAst = tsRes.available ? tsRes.parseAst : null;

    const sampleDatabasePy = [
      'class Database:',
      '    tables = TableNode(children={',
      '        "app_metrics": TableNode(name="app_metrics", table=AppMetrics2Table()),',
      '        "log_entries": TableNode(name="log_entries", table=LogEntriesTable()),',
      '        "raw_sessions": TableNode(name="raw_sessions", table=RawSessionsTable(), hidden=True),',
      '        "posthog": TableNode(children={',
      '            "hog_invocation_results": TableNode(name="hog_invocation_results", table=HogInvocationResultsTable()),',
      '        }),',
      '    })',
    ].join('\n');
    const hogqlRegs = parseHogqlDatabaseRegistrations(sampleDatabasePy);
    expect(hogqlRegs.byClass.get('AppMetrics2Table')).toMatchObject({ hogqlName: 'app_metrics', hidden: false });
    expect(hogqlRegs.byClass.get('HogInvocationResultsTable')).toMatchObject({
      hogqlName: 'posthog.hog_invocation_results',
      hidden: false,
    });
    expect(hogqlRegs.byClass.get('RawSessionsTable')).toMatchObject({ hogqlName: 'raw_sessions', hidden: true });

    const appMetricsDefs = await indexSourceFile({
      repo: 'posthog',
      commit: 'c1',
      path: 'posthog/hogql/database/schema/app_metrics2.py',
      text: [
        'APP_METRICS2_FIELDS = {"app_source": StringDatabaseField(name="app_source")}',
        'class AppMetrics2Table(Table):',
        '    fields = APP_METRICS2_FIELDS',
        '    def to_printed_clickhouse(self, context):',
        '        return "app_metrics2"',
      ].join('\n'),
      productConfig: { ...WF_PRODUCT_CONFIG, hogqlRegistrations: hogqlRegs },
      parseAst,
    });
    const tableDef = appMetricsDefs.find(d => d.symbol === 'AppMetrics2Table');
    expect(tableDef?.hogqlTable).toBe('app_metrics');
    // Constant `APP_METRICS2_FIELDS` also resolves to `app_metrics` via resolveHogqlTableForDef
    expect(
      resolveHogqlTableForDef(
        { repo: 'posthog', path: 'posthog/hogql/database/schema/app_metrics2.py', symbol: 'APP_METRICS2_FIELDS' },
        hogqlRegs
      )?.hogqlName
    ).toBe('app_metrics');

    const fixedFact = normalizeHogqlFactClaim(
      {
        claim: '`app_metrics2` exposes non-nullable HogQL fields `app_source` and `metric_name`.',
        quote: 'APP_METRICS2_FIELDS = {"app_source": StringDatabaseField(name="app_source")}',
      },
      tableDef
    );
    expect(fixedFact.claim).toBe('`app_metrics` exposes non-nullable HogQL fields `app_source` and `metric_name`.');

    // Hidden HogQL tables in database.py are excluded from public exposure
    const hiddenDefs = await indexSourceFile({
      repo: 'posthog',
      commit: 'c1',
      path: 'posthog/hogql/database/schema/raw_sessions.py',
      text: 'class RawSessionsTable(Table):\n    fields = {}\n    def to_printed_clickhouse(self):\n        return "raw_sessions"\n',
      productConfig: { ...WF_PRODUCT_CONFIG, hogqlRegistrations: hogqlRegs },
    });
    expect(classifySymbolExternalExclusion(hiddenDefs[0], WF_PRODUCT_CONFIG)).toMatchObject({
      category: 'internal',
      decisionCode: 'WF-API-D-EXCL-HOGQL-HIDDEN',
    });
  });

  it('Fix #3: enforces real public-visibility filtering across TS, C#, Swift, Ruby, Rust, RN, Go, Kotlin, and Elixir SDKs and slices shared PostHogConfig.kt', async () => {
    // 1. TypeScript (`EmailSender` short public methods vs `private` helpers)
    const tsText = [
      'export class EmailSender {',
      '  async send(req: SendEmailRequest): Promise<SendEmailResult> {',
      '    return this.sendUntracked(req)',
      '  }',
      '  async setPreferences(req: any): Promise<any> {',
      '    return this.setPreferencesUntracked(req)',
      '  }',
      '  private async setPreferencesUntracked(req: any): Promise<any> {',
      '    const path = "/preferences"',
      '    return this.request(path, req)',
      '  }',
      '  private async uploadFile(att: any): Promise<void> {',
      '    const res = await fetch(att.url)',
      '    if (!res.ok) throw new Error("upload failed")',
      '  }',
      '  private async request(path: string, body: any): Promise<any> {',
      '    const res = await fetch(path, { method: "POST", body: JSON.stringify(body) })',
      '    return res.json()',
      '  }',
      '}',
    ].join('\n');
    const tsEmailsDefs = await indexSourceFile({
      repo: 'posthog-js',
      commit: 'c1',
      path: 'packages/node/src/emails/emails.ts',
      text: tsText,
      productConfig: WF_PRODUCT_CONFIG,
      parseAst: () => [
        { symbol: 'EmailSender.send', kind: 'function', ownLines: [2, 3, 4], visibility: 'public' },
        { symbol: 'EmailSender.setPreferences', kind: 'function', ownLines: [5, 6, 7], visibility: 'public' },
        { symbol: 'EmailSender.setPreferencesUntracked', kind: 'function', ownLines: [8, 9, 10, 11], visibility: 'private' },
        { symbol: 'EmailSender.uploadFile', kind: 'function', ownLines: [12, 13, 14, 15], visibility: 'private' },
        { symbol: 'EmailSender.request', kind: 'function', ownLines: [16, 17, 18, 19], visibility: 'private' },
      ],
    });
    expect(tsEmailsDefs.find(d => d.symbol === 'EmailSender.send')).toMatchObject({
      visibility: 'public',
      internalExecution: false,
    });
    expect(tsEmailsDefs.find(d => d.symbol === 'EmailSender.setPreferences')).toMatchObject({
      visibility: 'public',
      internalExecution: false,
    });
    for (const privSym of ['EmailSender.setPreferencesUntracked', 'EmailSender.uploadFile', 'EmailSender.request']) {
      expect(tsEmailsDefs.find(d => d.symbol === privSym), privSym).toMatchObject({
        visibility: 'private',
        internalExecution: true,
      });
    }

    // foldMembers keeps 1+ line SDK callables with visibility standalone
    const { holderOf } = foldMembers(
      new Map([
        ['posthog-js:emails.ts#EmailSender', { id: 'posthog-js:emails.ts#EmailSender', repo: 'posthog-js', path: 'emails.ts', symbol: 'EmailSender', kind: 'class', inScope: true, lines: [1, 20], ownLines: [1, 20] }],
        ['posthog-js:emails.ts#EmailSender.send', { id: 'posthog-js:emails.ts#EmailSender.send', repo: 'posthog-js', path: 'emails.ts', symbol: 'EmailSender.send', kind: 'function', visibility: 'public', inScope: true, lines: [2, 4], ownLines: [2, 3, 4] }],
      ])
    );
    expect(holderOf.get('posthog-js:emails.ts#EmailSender.send')).toBe('posthog-js:emails.ts#EmailSender.send');

    // 2. C# (`public interface IPostHogEmails` vs `internal sealed class EmailSender` & `EmailTrackingJsonConverter`)
    const csText = [
      'public interface IPostHogEmails {',
      '    Task<SendEmailResult> SendAsync(SendEmailOptions options, CancellationToken ct = default);',
      '}',
      'internal sealed class EmailSender : IPostHogEmails {',
      '    public async Task<SendEmailResult> SendAsync(SendEmailOptions options, CancellationToken ct = default) {',
      '        await DelayAsync(1, ct);',
      '        return new SendEmailResult();',
      '    }',
      '    private static bool IsVisibleAscii(string s) {',
      '        foreach (var ch in s) { if (ch < 32 || ch > 126) return false; }',
      '        return true;',
      '    }',
      '    private static async Task DelayAsync(int attempt, CancellationToken ct) {',
      '        await Task.Delay(attempt * 100, ct);',
      '    }',
      '}',
      'internal sealed class EmailTrackingJsonConverter {',
      '    public void Write(object writer, object value) {',
      '        if (value == null) return;',
      '        writer.ToString();',
      '    }',
      '}',
    ].join('\n');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-dotnet',
        path: 'src/PostHog/Emails/EmailSender.cs',
        ext: '.cs',
        symbol: 'IPostHogEmails.SendAsync',
        kind: 'function',
        sliceText: 'Task<SendEmailResult> SendAsync(SendEmailOptions options, CancellationToken ct = default);',
        fullText: csText,
        startLine: 2,
      })
    ).toBe('public');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-dotnet',
        path: 'src/PostHog/Emails/EmailSender.cs',
        ext: '.cs',
        symbol: 'EmailSender.IsVisibleAscii',
        kind: 'function',
        sliceText: 'private static bool IsVisibleAscii(string s) {',
        fullText: csText,
        startLine: 9,
      })
    ).toBe('internal');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-dotnet',
        path: 'src/PostHog/Emails/EmailSender.cs',
        ext: '.cs',
        symbol: 'EmailTrackingJsonConverter.Write',
        kind: 'function',
        sliceText: 'public void Write(object writer, object value) {',
        fullText: csText,
        startLine: 18,
      })
    ).toBe('internal');

    // 3. Swift/iOS (`public` vs implicit `internal` class & `ph_swizzled_*`)
    const swiftText = [
      'public class PostHogSDK {',
      '    @objc public func capturePushNotificationOpened(_ userInfo: [AnyHashable: Any]) {',
      '        print(userInfo)',
      '    }',
      '}',
      'final class PostHogPushSubscriptionHandler {',
      '    func attemptIfAllowed(token: String) {',
      '        let rec = loadRecordLocked()',
      '        print(rec, token)',
      '    }',
      '    private func loadRecordLocked() -> String {',
      '        return "ok"',
      '    }',
      '}',
      'extension NSObject {',
      '    @objc func ph_swizzled_application(_ app: Any, didRegister token: Data) {',
      '        print(app, token)',
      '    }',
      '}',
    ].join('\n');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-ios',
        path: 'PostHog/PushNotifications/PostHogPushSubscriptionHandler.swift',
        ext: '.swift',
        symbol: 'PostHogSDK.capturePushNotificationOpened',
        kind: 'function',
        sliceText: '@objc public func capturePushNotificationOpened(_ userInfo: [AnyHashable: Any]) {',
        fullText: swiftText,
        startLine: 2,
      })
    ).toBe('public');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-ios',
        path: 'PostHog/PushNotifications/PostHogPushSubscriptionHandler.swift',
        ext: '.swift',
        symbol: 'PostHogPushSubscriptionHandler.attemptIfAllowed',
        kind: 'function',
        sliceText: 'func attemptIfAllowed(token: String) {',
        fullText: swiftText,
        startLine: 7,
      })
    ).toBe('internal');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-ios',
        path: 'PostHog/PushNotifications/PostHogPushSubscriptionHandler.swift',
        ext: '.swift',
        symbol: 'NSObject.ph_swizzled_application',
        kind: 'function',
        sliceText: '@objc func ph_swizzled_application(_ app: Any, didRegister token: Data) {',
        fullText: swiftText,
        startLine: 16,
      })
    ).toBe('private');

    // 4. Ruby (`# @api private` + `private` section)
    const rubyLines = [
      'module PostHog',
      '  class Emails',
      '    # @api private',
      '    def initialize(secret_key)',
      '      @secret_key = secret_key',
      '      @slots = 4',
      '      @mutex = Mutex.new',
      '      @closed = false',
      '    end',
      '',
      '    def send(**params)',
      '      call(:post, "/emails/send", params)',
      '    end',
      '',
      '    private',
      '',
      '    def slot?',
      '      @mutex.synchronize do',
      '        return false if @slots <= 0',
      '        @slots -= 1',
      '        true',
      '      end',
      '    end',
      '',
      '    def call(method, path, body)',
      '      raise ArgumentError, "closed" if @closed',
      '      [method, path, body]',
      '    end',
      '  end',
      'end',
    ];
    const rubyVis = analyzeRubyVisibility(rubyLines);
    expect(rubyVis.bySymbol.get('PostHog.Emails.send')).toBe('public');
    expect(rubyVis.bySymbol.get('PostHog.Emails.initialize')).toBe('internal');
    expect(rubyVis.bySymbol.get('PostHog.Emails.slot?')).toBe('private');
    expect(rubyVis.bySymbol.get('PostHog.Emails.call')).toBe('private');

    // 5. Rust (`pub fn` vs non-`pub` & `pub(crate) fn`)
    const rustText = [
      'impl Emails {',
      '    pub fn send(&self, req: SendEmail) -> Result<SendEmailResult, Error> {',
      '        self.request("/send", &req)',
      '    }',
      '    fn request(&self, path: &str, body: &SendEmail) -> Result<SendEmailResult, Error> {',
      '        let url = format!("{}{}", self.host, path);',
      '        self.attempt(&url, body)',
      '    }',
      '    pub(crate) fn check_reply(status: u16) -> bool {',
      '        let ok = (200..300).contains(&status);',
      '        ok',
      '    }',
      '}',
    ].join('\n');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-rs',
        path: 'src/emails/client.rs',
        ext: '.rs',
        symbol: 'Emails.send',
        kind: 'function',
        sliceText: '    pub fn send(&self, req: SendEmail) -> Result<SendEmailResult, Error> {',
        fullText: rustText,
        startLine: 2,
      })
    ).toBe('public');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-rs',
        path: 'src/emails/client.rs',
        ext: '.rs',
        symbol: 'Emails.request',
        kind: 'function',
        sliceText: '    fn request(&self, path: &str, body: &SendEmail) -> Result<SendEmailResult, Error> {',
        fullText: rustText,
        startLine: 5,
      })
    ).toBe('private');
    expect(
      inferSdkSymbolVisibility({
        repo: 'posthog-rs',
        path: 'src/emails/client.rs',
        ext: '.rs',
        symbol: 'Emails.check_reply',
        kind: 'function',
        sliceText: '    pub(crate) fn check_reply(status: u16) -> bool {',
        fullText: rustText,
        startLine: 9,
      })
    ).toBe('internal');

    // 6. React Native plugin & Go `MarshalJSON` & Elixir `def`/`defp`
    expect(
      isInternalExecutionDef({
        repo: 'posthog-js',
        path: 'packages/react-native-plugin/android/src/main/java/com/posthogreactnativeplugin/PosthogReactNativePluginModule.kt',
        symbol: 'PosthogReactNativePluginModule.setup',
      })
    ).toBe(true);

    const goDefs = await indexSourceFile({
      repo: 'posthog-go',
      commit: 'c1',
      path: 'emails.go',
      text: [
        'package posthog',
        'func (c *EmailsClient) Send(params SendEmailParams) (*SendEmailResult, error) {',
        '    return c.sendInternal(params)',
        '}',
        'func (t EmailTracking) MarshalJSON() ([]byte, error) {',
        '    if !t.Opens && !t.Links {',
        '        return []byte("false"), nil',
        '    }',
        '    return []byte("true"), nil',
        '}',
      ].join('\n'),
      productConfig: WF_PRODUCT_CONFIG,
    });
    expect(goDefs.find(d => /(?:^|\.)Send$/.test(d.symbol))?.internalExecution).toBe(false);
    expect(goDefs.find(d => /(?:^|\.)MarshalJSON$/.test(d.symbol))?.internalExecution).toBe(true);

    const exDefs = await indexSourceFile({
      repo: 'posthog-elixir',
      commit: 'c1',
      path: 'lib/posthog/emails.ex',
      text: [
        'defmodule PostHog.Emails do',
        '  def send(params, opts \\\\ []) do',
        '    do_request(:post, "/emails/send", params, opts)',
        '  end',
        '  defp do_request(method, path, params, opts) do',
        '    {method, path, params, opts}',
        '  end',
        'end',
      ].join('\n'),
      productConfig: WF_PRODUCT_CONFIG,
    });
    expect(exDefs.find(d => d.symbol === 'PostHog.Emails.send')).toMatchObject({
      surface: 'EX',
      visibility: 'public',
      internalExecution: false,
    });
    expect(exDefs.find(d => d.symbol === 'PostHog.Emails.do_request')).toMatchObject({
      surface: 'EX',
      visibility: 'private',
      internalExecution: true,
    });

    // 7. Cross-product `PostHogConfig.kt` field slicing
    const ktLines = [
      'public open class PostHogConfig(val apiKey: String) {',
      '    public var disableGeoIp: Boolean = false',
      '    public var captureAiTimeout: Int = 30000',
      '    public var captureAiCompression: Boolean = true',
      '    public var compression: Boolean = false',
      '    public var pushIdentityProvider: PushIdentityProvider? = null',
      '}',
    ];
    const cfgDef = {
      id: 'posthog-android:posthog/src/main/java/com/posthog/PostHogConfig.kt#PostHogConfig',
      repo: 'posthog-android',
      path: 'posthog/src/main/java/com/posthog/PostHogConfig.kt',
      symbol: 'PostHogConfig',
      ownLines: ktLines.map((_, idx) => idx + 1),
    };
    const sliced = filterSharedConfigDefLines(cfgDef, ktLines, 'c1', /\bpush[A-Za-z0-9_]*\b/i);
    expect(sliced.sliceText).toContain('pushIdentityProvider');
    expect(sliced.sliceText).not.toContain('disableGeoIp');
    expect(sliced.sliceText).not.toContain('captureAiTimeout');
    expect(sliced.sliceText).not.toContain('captureAiCompression');
    expect(sliced.sliceText).not.toContain('var compression');

    // When web-tree-sitter is available via default resolution or env, verify real AST parsing across all SDKs
    const tsRes = await createTreeSitterAstParser();
    if (tsRes.available) {
      const astRubyDefs = await indexSourceFile({
        repo: 'posthog-ruby',
        commit: 'c1',
        path: 'lib/posthog/emails.rb',
        text: rubyLines.join('\n'),
        productConfig: WF_PRODUCT_CONFIG,
        parseAst: tsRes.parseAst,
      });
      expect(astRubyDefs.find(d => d.symbol === 'PostHog.Emails.send')).toMatchObject({
        visibility: 'public',
        internalExecution: false,
      });
      expect(astRubyDefs.find(d => d.symbol === 'PostHog.Emails.slot?')?.internalExecution).toBe(true);
    }
  });

  it('Fix #4 & #6: expands confirmed_action MCP YAML tools to -prepare/-execute, reads feature_flag, and excludes AdventCalendar* files/symbols', async () => {
    const mcpYaml = [
      'category: Workflows',
      'tools:',
      '    workflows-send-email-template:',
      '        operation: messaging_templates_send_create',
      '        enabled: true',
      '        confirmed_action:',
      '            summary: Send email template',
      '        title: Send an email template',
      '    suppressions-bulk-add:',
      '        operation: messaging_suppressions_bulk_add_create',
      '        enabled: true',
      '        feature_flag: workflows-bulk-suppressions-mcp',
      '        title: Bulk add suppressions',
      '    workflows-disabled-internal:',
      '        operation: hog_flows_noop',
      '        enabled: false',
      '        title: Disabled tool',
    ].join('\n');

    const yamlDefs = await indexSourceFile({
      repo: 'posthog',
      commit: 'c1',
      path: 'products/workflows/mcp/tools.yaml',
      text: mcpYaml,
      productConfig: WF_PRODUCT_CONFIG,
    });
    expect(yamlDefs.map(d => d.symbol)).toEqual([
      'workflows-send-email-template-prepare',
      'workflows-send-email-template-execute',
      'suppressions-bulk-add',
    ]);
    expect(yamlDefs[0].unexpandedTool).toBe('workflows-send-email-template');
    expect(yamlDefs[1].confirmedActionPhase).toBe('execute');
    expect(yamlDefs[2].featureFlag).toBe('workflows-bulk-suppressions-mcp');

    // Fix #6: AdventCalendar symbol & file exclusion (`WF-ALL-D-EXCL-001`)
    expect(
      classifyFileExclusion(
        'posthog',
        'products/workflows/backend/presentation/views/workflow_advent_calendar.py',
        WF_PRODUCT_CONFIG
      )
    ).toMatchObject({ excluded: true, decisionCode: 'WF-ALL-D-EXCL-001' });

    for (const sym of ['AdventCalendarDay', 'AdventCalendarOption']) {
      expect(
        classifySymbolExternalExclusion(
          {
            repo: 'posthog',
            path: 'products/workflows/backend/facade/enums.py',
            symbol: sym,
            kind: 'class',
            sliceText: `class ${sym}(StrEnum):\n    DAY_1 = "1"`,
          },
          WF_PRODUCT_CONFIG
        )
      ).toMatchObject({ category: 'internal', decisionCode: 'WF-ALL-D-EXCL-001' });
    }
    expect(
      classifySymbolExternalExclusion(
        {
          repo: 'posthog',
          path: 'products/workflows/backend/facade/enums.py',
          symbol: 'EmailDeliveryStatus',
          kind: 'class',
          sliceText: 'class EmailDeliveryStatus(StrEnum):\n    SENT = "sent"',
        },
        WF_PRODUCT_CONFIG
      )
    ).toBeNull();
  });
});
