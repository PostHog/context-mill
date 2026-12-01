import { test } from 'vitest';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyFileExclusion,
  filterSharedConfigDefLines,
  indexSourceFile,
} from '../../tools/ast-pins.mjs';
import {
  closeAndCleanupFactsDb,
  insertFactsIntoDb,
  openFactsDb,
  queryFactsForPieces,
} from '../../tools/facts-sqlite.mjs';
import { createTreeSitterAstParser } from '../../tools/tree-sitter-parser.mjs';
import {
  GROUNDING_PROMPT_SALT,
  PIPELINE_CACHE_VERSION,
  POINTING_AND_CALLING_MD,
  PRODUCT_SPECS,
  REPO_DIRS,
  assignAllFactsToSections,
  attachEnclosingFeatureFlags,
  buildDocPageCacheSig,
  buildFactBatchCacheSig,
  buildJudgeCacheSig,
  classifySymbolExclusionMeta,
  excludeUnreleasedSubfeatureDefs,
  expandCrossServiceFactIndices,
  prepareSectionMatcher,
  resolveJudgeDefsForPiece,
  syncLatestSnapshotPointers,
} from '../08-build-product-docs-coverage.mjs';
import {
  PROCEDURES_CACHE_VERSION,
  SURFACE_ORDER,
  buildProcedureCacheSig,
} from '../08c-synthesize-procedures.mjs';
import { resolveTreeSitterSearchPaths } from '../lib/repos.mjs';

test('08 pipeline: classifies symbol exclusions (Temporal kept, InternalHogFlowViewSet & AdventCalendar excluded) and slices taxonomy.py', async () => {
  const wfSpec = PRODUCT_SPECS.workflows;
  const wfConfig = wfSpec.productConfig;

  // Temporal & LLM worker symbols must NOT be excluded by classifySymbolExclusionMeta
  assert.equal(
    classifySymbolExclusionMeta(
      {
        repo: 'posthog',
        path: 'products/messaging/backend/temporal/workflow.py',
        symbol: 'CustomerIOSyncWorkflow',
        kind: 'class',
        sliceText: 'class CustomerIOSyncWorkflow:\n    pass',
      },
      wfSpec,
      wfConfig
    ),
    null
  );

  // InternalHogFlowViewSet stays excluded
  const internalViewExcl = classifySymbolExclusionMeta(
    {
      repo: 'posthog',
      path: 'products/workflows/backend/presentation/views/hog_flow.py',
      symbol: 'InternalHogFlowViewSet',
      kind: 'class',
      sliceText:
        'class InternalHogFlowViewSet(viewsets.ModelViewSet):\n    scope_object = "INTERNAL"\n    authentication_classes = [InternalAPIAuthentication]',
    },
    wfSpec,
    wfConfig
  );
  assert.equal(internalViewExcl?.category, 'internal');
  assert.equal(internalViewExcl?.decisionCode, 'WF-API-D-EXCL-INTERNAL-AUTH');

  // Shared taxonomy.py filter keeps only workflows events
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
    productConfig: wfConfig,
  });
  assert.deepEqual(
    defs.filter(wfSpec.sharedFileSymbolFilters['posthog:posthog/taxonomy/taxonomy.py']).map(d => d.symbol),
    ['$workflows_email_sent']
  );

  // AdventCalendar symbols excluded while domain enums stay indexed
  for (const sym of ['AdventCalendarDay', 'AdventCalendarOption']) {
    const excl = classifySymbolExclusionMeta(
      {
        repo: 'posthog',
        path: 'products/workflows/backend/facade/enums.py',
        symbol: sym,
        kind: 'class',
        sliceText: `class ${sym}(StrEnum):\n    DAY_1 = "1"`,
      },
      wfSpec,
      wfConfig
    );
    assert.equal(excl?.category, 'internal');
    assert.equal(excl?.decisionCode, 'WF-ALL-D-EXCL-001');
  }
  assert.equal(
    classifySymbolExclusionMeta(
      {
        repo: 'posthog',
        path: 'products/workflows/backend/facade/enums.py',
        symbol: 'EmailDeliveryStatus',
        kind: 'class',
        sliceText: 'class EmailDeliveryStatus(StrEnum):\n    SENT = "sent"',
      },
      wfSpec,
      wfConfig
    ),
    null
  );
});

test('08 + 08c pipeline: wires pointing-and-calling grounding rules and salts cache keys with extshape-22945-v3', () => {
  assert.match(
    POINTING_AND_CALLING_MD,
    /Frame every fact and binding around outward, user-observable behavior and external shapes, never internal plumbing\./
  );
  assert.match(POINTING_AND_CALLING_MD, /outward, user-observable runtime behavior/);
  assert.match(
    POINTING_AND_CALLING_MD,
    /Executable control flow always overrides stale code comments, schema `description` fields, and error copy\./
  );
  assert.match(POINTING_AND_CALLING_MD, /code-comment-conflict/);
  assert.match(POINTING_AND_CALLING_MD, /posthog\/hogql\/database\/database\.py/);
  assert.match(POINTING_AND_CALLING_MD, /Trace UI claims to frontend component branches, never backend API models\./);
  assert.match(POINTING_AND_CALLING_MD, /Read conditional and edge-case branches that small datasets hide\./);
  assert.match(POINTING_AND_CALLING_MD, /Never invent rationales for observed behavior\./);

  assert.equal(PIPELINE_CACHE_VERSION, 'extshape-22945-v3');
  assert.equal(PROCEDURES_CACHE_VERSION, 'extshape-22945-v3');
  assert.equal(GROUNDING_PROMPT_SALT.startsWith('extshape-22945-v3-'), true);
  assert.equal(SURFACE_ORDER.includes('EX'), true);

  const entryDef = [
    { id: 'posthog:a.py#Foo', surface: 'API', internalExecution: false, pin: { code_hash: 'deadbeef' }, windowTag: '', hogqlTable: 'app_metrics' },
  ];
  const execDef = [
    { id: 'posthog:a.py#Foo', surface: 'API', internalExecution: true, pin: { code_hash: 'deadbeef' }, windowTag: '', hogqlTable: 'app_metrics' },
  ];
  const diffTableDef = [
    { id: 'posthog:a.py#Foo', surface: 'API', internalExecution: false, pin: { code_hash: 'deadbeef' }, windowTag: '', hogqlTable: 'other_metrics' },
  ];
  assert.equal(buildFactBatchCacheSig(entryDef, GROUNDING_PROMPT_SALT), buildFactBatchCacheSig(entryDef, GROUNDING_PROMPT_SALT));
  assert.notEqual(buildFactBatchCacheSig(entryDef, 'extshape-22945-v2'), buildFactBatchCacheSig(entryDef, GROUNDING_PROMPT_SALT));
  assert.notEqual(buildFactBatchCacheSig(entryDef, GROUNDING_PROMPT_SALT), buildFactBatchCacheSig(execDef, GROUNDING_PROMPT_SALT));
  assert.notEqual(buildFactBatchCacheSig(entryDef, GROUNDING_PROMPT_SALT), buildFactBatchCacheSig(diffTableDef, GROUNDING_PROMPT_SALT));

  assert.notEqual(
    buildDocPageCacheSig({ pageText: 'hello', postAssignFactsSig: 'a', factsOrderSig: 'b', seamSig: 'c', salt: 'extshape-22945-v2' }),
    buildDocPageCacheSig({ pageText: 'hello', postAssignFactsSig: 'a', factsOrderSig: 'b', seamSig: 'c', salt: GROUNDING_PROMPT_SALT })
  );

  const sampleContras = [{ pc: { id: 'p1', state: 'contradicted', why: 'mismatch', factIndices: [0] } }];
  const sampleFacts = [{ leafKey: 'k0', pinStr: 'c1-h1' }];
  assert.notEqual(
    buildJudgeCacheSig(sampleContras, sampleFacts, 'extshape-22945-v2'),
    buildJudgeCacheSig(sampleContras, sampleFacts, GROUNDING_PROMPT_SALT)
  );

  const sampleRefs = [{ code: 'WF-API-F-000001', surface: 'API', symbol: 'HogFlowViewSet', claim: 'Lists workflows' }];
  assert.notEqual(
    buildProcedureCacheSig({ toolCode: 'WF', secKey: 'sec-1', earlierKeys: [], refs: sampleRefs, salt: 'extshape-22945-v2' }),
    buildProcedureCacheSig({ toolCode: 'WF', secKey: 'sec-1', earlierKeys: [], refs: sampleRefs, salt: PROCEDURES_CACHE_VERSION })
  );
});

test('08 pipeline Fix #1: cross-service retrieval and judge slice resolution', () => {
  const createTaskTemplateSlice = [
    'export const template = {',
    "  id: 'template-posthog-create-task',",
    '  code: `',
    '    let response := fetch(url, options)',
    '    if (response.status >= 400) {',
    "      throw Error(f'Failed to create task ({response.status}): {response.body}')",
    '    }',
    '  `,',
    '}',
  ].join('\n');

  const tmpDir = mkdtempSync(join(tmpdir(), 'triage-fix1-08-'));
  const sqlitePath = join(tmpDir, 'facts.sqlite');
  const db = openFactsDb(sqlitePath, { reset: true });
  try {
    const allDefs = [
      {
        id: 'posthog:products/workflows/frontend/Workflows/hogflows/workflowStepCatalog.ts#AI_TASK_ACTION_NODE',
        repo: 'posthog',
        path: 'products/workflows/frontend/Workflows/hogflows/workflowStepCatalog.ts',
        symbol: 'AI_TASK_ACTION_NODE',
        surface: 'UI',
        start: 58,
        end: 69,
        sliceText:
          "const AI_TASK_ACTION_NODE = { name: 'Create AI task', config: { template_id: 'template-posthog-create-task', inputs: { non_failure_status_codes: { value: [409] } } } }",
      },
      {
        id: 'posthog:nodejs/src/cdp/templates/_destinations/posthog_tasks/posthog-create-task.template.ts#template',
        repo: 'posthog',
        path: 'nodejs/src/cdp/templates/_destinations/posthog_tasks/posthog-create-task.template.ts',
        symbol: 'template',
        surface: 'API',
        start: 1,
        end: 90,
        sliceText: createTaskTemplateSlice,
      },
      {
        id: 'posthog:products/messaging/backend/services/transactional_email.py#send_transactional_email',
        repo: 'posthog',
        path: 'products/messaging/backend/services/transactional_email.py',
        symbol: 'send_transactional_email',
        surface: 'API',
        start: 220,
        end: 250,
        sliceText: 'if suppressed: return Refusal("recipient_suppressed", "Recipient is suppressed after a hard bounce or a spam complaint")',
      },
      {
        id: 'posthog:nodejs/src/cdp/services/messaging/email-suppression.service.ts#EmailSuppressionService.recordComplaints',
        repo: 'posthog',
        path: 'nodejs/src/cdp/services/messaging/email-suppression.service.ts',
        symbol: 'EmailSuppressionService.recordComplaints',
        surface: 'API',
        internalExecution: true,
        start: 490,
        end: 710,
        sliceText:
          'const blocksTransactional = Boolean(row.hard_bounced_at);\nasync recordComplaints(emails) { /* sets complained_at only, never hard_bounced_at */ }',
      },
    ];
    const defById = new Map(allDefs.map(d => [d.id, d]));

    const fillerFacts = Array.from({ length: 35 }, (_, idx) => ({
      _idx: idx,
      factCode: `WF-UI-F-${String(idx + 1).padStart(6, '0')}`,
      leafKey: `filler-${idx}`,
      def: allDefs[0].id,
      repo: 'posthog',
      path: allDefs[0].path,
      symbol: allDefs[0].symbol,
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
        def: allDefs[2].id,
        repo: 'posthog',
        path: allDefs[2].path,
        symbol: allDefs[2].symbol,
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
        def: allDefs[3].id,
        repo: 'posthog',
        path: allDefs[3].path,
        symbol: allDefs[3].symbol,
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
      why: 'Conflicts with blocksTransactional runtime rule.',
      factIndices: [35],
    };
    const { inProductIndices } = queryFactsForPieces(db, [suppressionPiece], { product: 'workflows', limit: 20 });
    const expanded = expandCrossServiceFactIndices(
      inProductIndices,
      [{ idx: 12, p: suppressionPiece }],
      coreFacts,
      allDefs,
      defById
    );
    assert.equal(expanded.includes(35), true);
    assert.equal(expanded.includes(36), true);

    const judgeSupprDefs = resolveJudgeDefsForPiece({
      pc: suppressionPiece,
      allFacts: coreFacts,
      allDefs,
      defById,
      factsDb: db,
      slug: 'workflows',
    });
    assert.equal(judgeSupprDefs.includes(allDefs[2].id), true);
    assert.equal(judgeSupprDefs.includes(allDefs[3].id), true);

    const aiTaskPiece = {
      id: 'ai-tasks#p34',
      kind: 'paragraph',
      headingPath: 'Concurrency limit',
      text: 'When a limit blocks a task, the Create AI task step fails with the reason, and the workflow follows the step On error setting.',
      plainText: 'When a limit blocks a task, the Create AI task step fails with the reason, and the workflow follows the step On error setting.',
      why: 'Catalog comment says 409 skips.',
      factIndices: [0],
    };
    const judgeTaskDefs = resolveJudgeDefsForPiece({
      pc: aiTaskPiece,
      allFacts: coreFacts,
      allDefs,
      defById,
      factsDb: db,
      slug: 'workflows',
    });
    assert.equal(judgeTaskDefs.includes(allDefs[0].id), true);
    assert.equal(judgeTaskDefs.includes(allDefs[1].id), true);
  } finally {
    closeAndCleanupFactsDb(db, sqlitePath, { removeFiles: true });
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('08 pipeline Fix #2, #3, #4, #5, #6, #7: shared file filters, feature flags, repo scopes, and real Tree-sitter WASM', async () => {
  const wfSpec = PRODUCT_SPECS.workflows;
  const wfConfig = wfSpec.productConfig;

  const tsRes = await createTreeSitterAstParser({ moduleSearchPaths: resolveTreeSitterSearchPaths() });
  const parseAst = tsRes.available ? tsRes.parseAst : null;

  // Fix #2: shared log_entries.py filter
  const logFilter = wfSpec.sharedFileSymbolFilters['posthog:posthog/hogql/database/schema/log_entries.py'];
  assert.equal(logFilter({ symbol: 'LogEntriesTable' }), true);
  assert.equal(logFilter({ symbol: 'LOG_ENTRIES_FIELDS' }), true);
  assert.equal(logFilter({ symbol: 'BatchExportLogEntriesTable' }), false);
  assert.equal(logFilter({ symbol: 'ReplayConsoleLogsLogEntriesTable' }), false);

  // Fix #3: PostHogConfig.kt sharedConfigMemberFilters
  const ktLines = [
    'public open class PostHogConfig(val apiKey: String) {',
    '    public var disableGeoIp: Boolean = false',
    '    public var captureAiTimeout: Int = 30000',
    '    public var captureAiCompression: Boolean = true',
    '    public var compression: Boolean = false',
    '    public var pushIdentityProvider: PushIdentityProvider? = null',
    '}',
  ];
  const rawKtDefs = await indexSourceFile({
    repo: 'posthog-android',
    commit: 'c1',
    path: 'posthog/src/main/java/com/posthog/PostHogConfig.kt',
    text: ktLines.join('\n'),
    productConfig: wfConfig,
    parseAst,
  });
  const cfgDef = rawKtDefs.find(d => d.symbol === 'PostHogConfig') || rawKtDefs[0];
  const sliced = filterSharedConfigDefLines(
    cfgDef,
    ktLines,
    'c1',
    wfSpec.sharedConfigMemberFilters['posthog-android:posthog/src/main/java/com/posthog/PostHogConfig.kt']
  );
  assert.match(sliced.sliceText, /pushIdentityProvider/);
  assert.doesNotMatch(sliced.sliceText, /disableGeoIp/);
  assert.doesNotMatch(sliced.sliceText, /captureAiTimeout/);
  assert.doesNotMatch(sliced.sliceText, /captureAiCompression/);
  assert.doesNotMatch(sliced.sliceText, /var compression/);

  // Fix #4 & #5: attachEnclosingFeatureFlags & excludeUnreleasedSubfeatureDefs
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
    productConfig: wfConfig,
  });

  const generatedMcpTs = 'export const suppressionsBulkAdd = (): ToolBase => ({ name: "suppressions-bulk-add" })\n';
  const pyEmailLog = [
    'FEATURE_FLAG = "workflows-email-activity"',
    'class WorkflowEmailLogViewSet(viewsets.ViewSet):',
    '    def initial(self, request, *args, **kwargs):',
    '        super().initial(request, *args, **kwargs)',
    '        if not posthoganalytics.feature_enabled(FEATURE_FLAG, "u1"):',
    '            raise PermissionDenied()',
    '    def list(self, request):',
    '        self._require_access("person")',
    '        page = list_workflow_emails(self.team)',
    '        if page is None:',
    '            return Response({"results": []})',
    '        return Response({"results": page})',
    '    def activity(self, request, pk=None):',
    '        self._require_access("person", "query")',
    '        act = get_workflow_email_activity(self.team, pk)',
    '        if act is None:',
    '            raise NotFound()',
    '        return Response(act)',
  ].join('\n');
  const pyDestSuggestions = [
    'DESTINATION_SUGGESTION_FLAG_KEY = "workflows-destination-suggestion"',
    'class WorkflowDataSuggestionsViewSet(viewsets.ViewSet):',
    '    def list(self, request):',
    '        self._require_access("hog_flow")',
    '        items = list_suggestions(self.team)',
    '        if not items:',
    '            return Response([])',
    '        return Response(items)',
    '    def destination(self, request):',
    '        user = self._user_with_feature(request, DESTINATION_SUGGESTION_FLAG_KEY)',
    '        if not user:',
    '            raise PermissionDenied()',
    '        suggestion = build_destination_suggestion(self.team, user)',
    '        return Response({"user": user, "suggestion": suggestion})',
  ].join('\n');
  const stepCatalogTs = [
    "import { FEATURE_FLAGS } from 'lib/constants'",
    "const CLASSIFY_ACTION_NODE = { config: { template_id: 'template-posthog-classify' } }",
    "const ADD_TO_STATIC_COHORT_ACTION_NODE = { config: { template_id: 'template-posthog-add-to-static-cohort' } }",
    "const OPT_OUT_OF_MESSAGES_ACTION_NODE = { config: { template_id: 'template-posthog-opt-out-of-messages' } }",
    "const PUSH_NOTIFICATION_ACTION_NODE = { config: { template_id: 'template-native-push' } }",
    'function steps({ featureFlags }: any) {',
    '  return [',
    '    ...(featureFlags[FEATURE_FLAGS.WORKFLOW_CLASSIFY_ACTION] ? [CLASSIFY_ACTION_NODE] : []),',
    '    ...(featureFlags[FEATURE_FLAGS.WORKFLOW_ADD_TO_STATIC_COHORT_ACTION] ? [ADD_TO_STATIC_COHORT_ACTION_NODE] : []),',
    '    ...(featureFlags[FEATURE_FLAGS.WORKFLOW_OPT_OUT_OF_MESSAGES_ACTION] ? [OPT_OUT_OF_MESSAGES_ACTION_NODE] : []),',
    '    ...(featureFlags[FEATURE_FLAGS.WORKFLOWS_PUSH_NOTIFICATIONS] ? [PUSH_NOTIFICATION_ACTION_NODE] : []),',
    '  ]',
    '}',
  ].join('\n');
  const surveysRegistryTs = [
    'registerActionNodeCategory({',
    "  label: 'In-app',",
    '  featureFlag: FEATURE_FLAGS.WORKFLOWS_SURVEY_STEP,',
    '  nodes: [',
    "    { type: 'function', name: 'Show survey', config: { template_id: 'template-posthog-show-survey', inputs: {} } },",
    '  ],',
    '})',
  ].join('\n');
  const customerAnalyticsRegistryTs = [
    'registerActionNodeCategory({',
    "  label: 'Customer analytics',",
    '  featureFlag: FEATURE_FLAGS.CUSTOMER_ANALYTICS_CSP,',
    '  nodes: [',
    "    { type: 'function', name: 'Create task', featureFlag: FEATURE_FLAGS.CUSTOMER_ANALYTICS_CUSTOMER_TASKS, config: { template_id: 'template-posthog-create-customer-task', inputs: {} } },",
    "    { type: 'function', name: 'Create account', config: { template_id: 'template-posthog-create-account', inputs: {} } },",
    '  ],',
    '})',
  ].join('\n');
  const broadcastsSceneTsx = [
    'export function BroadcastsScene(): JSX.Element {',
    '  const nav = useFeatureFlag("TODAY_RAIL_NAV")',
    '  const bar = useFeatureFlag("SCENE_MENU_BAR")',
    '  const advent = useFeatureFlag("ADVENT_CALENDAR")',
    '  return <div>{String(nav || bar || advent)}</div>',
    '}',
  ].join('\n');

  const allDefs = [
    ...yamlDefs,
    {
      id: 'posthog:services/mcp/src/tools/generated/messaging.ts#suppressionsBulkAdd',
      repo: 'posthog',
      path: 'services/mcp/src/tools/generated/messaging.ts',
      symbol: 'suppressionsBulkAdd',
      kind: 'function',
      sliceText: generatedMcpTs,
    },
    ...(await indexSourceFile({
      repo: 'posthog',
      commit: 'c1',
      path: 'products/messaging/backend/presentation/views/workflow_email_log.py',
      text: pyEmailLog,
      productConfig: wfConfig,
      parseAst,
    })),
    ...(await indexSourceFile({
      repo: 'posthog',
      commit: 'c1',
      path: 'products/workflows/backend/presentation/views/workflow_data_suggestions.py',
      text: pyDestSuggestions,
      productConfig: wfConfig,
      parseAst,
    })),
    {
      id: 'posthog:nodejs/src/cdp/templates/_destinations/posthog_classify/classify.template.ts#template',
      repo: 'posthog',
      path: 'nodejs/src/cdp/templates/_destinations/posthog_classify/classify.template.ts',
      symbol: 'template',
      kind: 'const',
      sliceText: "export const template = { id: 'template-posthog-classify' }",
    },
    {
      id: 'posthog:nodejs/src/cdp/templates/_destinations/posthog_surveys/show-survey.template.ts#template',
      repo: 'posthog',
      path: 'nodejs/src/cdp/templates/_destinations/posthog_surveys/show-survey.template.ts',
      symbol: 'template',
      kind: 'const',
      sliceText: "export const template = { id: 'template-posthog-show-survey' }",
    },
    {
      id: 'posthog:nodejs/src/cdp/templates/_destinations/posthog_customer_analytics/create-task.template.ts#template',
      repo: 'posthog',
      path: 'nodejs/src/cdp/templates/_destinations/posthog_customer_analytics/create-task.template.ts',
      symbol: 'template',
      kind: 'const',
      sliceText: "export const template = { id: 'template-posthog-create-customer-task' }",
    },
    {
      id: 'posthog:nodejs/src/cdp/templates/_destinations/push/push.template.ts#template',
      repo: 'posthog',
      path: 'nodejs/src/cdp/templates/_destinations/push/push.template.ts',
      symbol: 'template',
      kind: 'const',
      sliceText: "export const template = { id: 'template-native-push' }",
    },
    {
      id: 'posthog:products/workflows/frontend/Channels/SenderRotationSection.tsx#SenderRotationSection',
      repo: 'posthog',
      path: 'products/workflows/frontend/Channels/SenderRotationSection.tsx',
      symbol: 'SenderRotationSection',
      kind: 'function',
      sliceText:
        'export function SenderRotationSection() { const on = useFeatureFlag(FEATURE_FLAGS.WORKFLOWS_EMAIL_SENDER_ROTATION); return null; }',
    },
    {
      id: 'posthog:products/workflows/frontend/Broadcasts/BroadcastsScene.tsx#BroadcastsScene',
      repo: 'posthog',
      path: 'products/workflows/frontend/Broadcasts/BroadcastsScene.tsx',
      symbol: 'BroadcastsScene',
      kind: 'function',
      sliceText: broadcastsSceneTsx,
    },
  ];

  const fileTextByKey = new Map([
    ['posthog:products/workflows/mcp/tools.yaml', mcpYaml],
    ['posthog:services/mcp/src/tools/generated/messaging.ts', generatedMcpTs],
    ['posthog:products/messaging/backend/presentation/views/workflow_email_log.py', pyEmailLog],
    ['posthog:products/workflows/backend/presentation/views/workflow_data_suggestions.py', pyDestSuggestions],
    ['posthog:products/workflows/frontend/Workflows/hogflows/workflowStepCatalog.ts', stepCatalogTs],
    ['posthog:products/workflows/frontend/Workflows/hogflows/registry/actions/surveys.ts', surveysRegistryTs],
    ['posthog:products/workflows/frontend/Workflows/hogflows/registry/actions/customer_analytics.ts', customerAnalyticsRegistryTs],
    ['posthog:products/workflows/frontend/Broadcasts/BroadcastsScene.tsx', broadcastsSceneTsx],
  ]);

  attachEnclosingFeatureFlags(allDefs, fileTextByKey, wfSpec);
  excludeUnreleasedSubfeatureDefs(allDefs, wfSpec, fileTextByKey, [
    'contents/docs/workflows/index.mdx',
    'contents/docs/workflows/push-notifications/ios.mdx',
  ]);

  const byId = id => allDefs.find(d => d.id === id || d.symbol === id);
  assert.equal(byId('suppressionsBulkAdd')?.featureFlag, 'workflows-bulk-suppressions-mcp');
  if (tsRes.available) {
    assert.equal(byId('WorkflowEmailLogViewSet.list')?.featureFlag, 'workflows-email-activity');
    assert.equal(byId('WorkflowEmailLogViewSet.activity')?.featureFlag, 'workflows-email-activity');
    assert.equal(byId('WorkflowDataSuggestionsViewSet.destination')?.featureFlag, 'workflows-destination-suggestion');
    assert.equal(byId('WorkflowDataSuggestionsViewSet.list')?.featureFlag, null);
  }
  assert.equal(
    byId('posthog:nodejs/src/cdp/templates/_destinations/posthog_classify/classify.template.ts#template')?.featureFlag,
    'WORKFLOW_CLASSIFY_ACTION'
  );
  assert.equal(
    byId('posthog:nodejs/src/cdp/templates/_destinations/posthog_surveys/show-survey.template.ts#template')?.featureFlag,
    'WORKFLOWS_SURVEY_STEP'
  );
  assert.equal(
    byId('posthog:nodejs/src/cdp/templates/_destinations/posthog_customer_analytics/create-task.template.ts#template')?.featureFlag,
    'CUSTOMER_ANALYTICS_CUSTOMER_TASKS'
  );
  assert.equal(byId('SenderRotationSection')?.featureFlag, 'WORKFLOWS_EMAIL_SENDER_ROTATION');
  assert.equal(byId('BroadcastsScene')?.featureFlag, null);
  assert.equal(byId('posthog:nodejs/src/cdp/templates/_destinations/push/push.template.ts#template')?.featureFlag, null);
  assert.equal(allDefs.every(d => !d.excludedReason), true);

  // Fix #7: repoScopes & sharedFileSymbolFilters
  const phScope = wfSpec.repoScopes.find(r => r.repo === 'posthog');
  const jsScope = wfSpec.repoScopes.find(r => r.repo === 'posthog-js');
  const exScope = wfSpec.repoScopes.find(r => r.repo === 'posthog-elixir');
  assert.equal(phScope?.prefixes.includes('posthog/api/integration.py'), true);
  assert.equal(jsScope?.prefixes.includes('packages/node/src/client.ts'), true);
  assert.equal(exScope?.prefixes.includes('lib/posthog/emails.ex'), true);
  if (existsSync(REPO_DIRS['posthog-elixir'])) {
    assert.equal(existsSync(join(REPO_DIRS['posthog-elixir'], 'lib/posthog/emails.ex')), true);
  }

  const nodeClientFilter = wfSpec.sharedFileSymbolFilters['posthog-js:packages/node/src/client.ts'];
  assert.equal(
    nodeClientFilter({
      symbol: 'PostHogBackendClient.constructor',
      sliceText: 'if (options.secretKey && options.enableLocalEvaluation !== false) { this._initFeatureFlags() }',
    }),
    true
  );
  assert.equal(
    nodeClientFilter({
      symbol: 'PostHogBackendClient.emails',
      sliceText: 'get emails(): EmailSender { return this._emails }',
    }),
    true
  );
  assert.equal(
    nodeClientFilter({
      symbol: 'PostHogBackendClient.getAllFlags',
      sliceText: 'async getAllFlags(distinctId: string) { return {} }',
    }),
    false
  );

  const integrationFilter = wfSpec.sharedFileSymbolFilters['posthog:posthog/api/integration.py'];
  assert.equal(integrationFilter({ symbol: 'IntegrationViewSet.create' }), true);
  assert.equal(integrationFilter({ symbol: 'IntegrationViewSet.push_tokens' }), true);
  assert.equal(integrationFilter({ symbol: 'IntegrationManagementPermission.has_object_permission' }), true);
  assert.equal(integrationFilter({ symbol: 'IntegrationViewSet.github_repos' }), false);
  assert.equal(integrationFilter({ symbol: 'GitHubIntegration' }), false);

  // Also confirm AdventCalendar file exclusion via wfConfig
  assert.equal(
    classifyFileExclusion('posthog', 'products/workflows/backend/presentation/views/workflow_advent_calendar.py', wfConfig).decisionCode,
    'WF-ALL-D-EXCL-001'
  );
});

test('08 pipeline Fix #8: routes generic workflow step-panel UI components and syncs un-suffixed snapshot files', () => {
  const wfSpec = PRODUCT_SPECS.workflows;
  const sections = [
    {
      key: 'sec-canvas-branching-waits',
      code: 'WF-1.2',
      chapterTitle: 'Automations',
      title: 'Canvas branching, variables & waits',
      summary: 'Configure step names, conditions, variables, and wait windows.',
      keywords: ['conditional_branch', 'wait_until', 'step_name', 'variables'],
    },
    {
      key: 'sec-channel-actions-ai-tasks',
      code: 'WF-1.3',
      chapterTitle: 'Automations',
      title: 'Channel actions & AI task steps',
      summary: 'Configure email, Slack, webhook, and AI task step inputs and rate limits.',
      keywords: ['function_email', 'create_task', 'rate_limit', 'step_function'],
    },
    {
      key: 'sec-ai-optimization-proposals',
      code: 'WF-6.2',
      chapterTitle: 'Optimization',
      title: 'Automated AI optimization proposals & email comparisons',
      summary: 'Review proposed workflow edits and side-by-side email diff comparisons.',
      keywords: ['proposals', 'email', 'diff', 'comparisons', 'suggestions'],
    },
  ];

  const sampleFacts = [
    {
      repo: 'posthog',
      path: 'products/workflows/frontend/Workflows/hogflows/panel/HogFlowStepNameFields.tsx',
      symbol: 'HogFlowStepNameFields',
      claim: 'Renders editable step name and description inputs in the side panel.',
    },
    {
      repo: 'posthog',
      path: 'products/workflows/frontend/Workflows/hogflows/steps/components/EmailSendingRateLimitPicker.tsx',
      symbol: 'EmailSendingRateLimitPicker',
      claim: 'Lets users cap per-step email sending rate per minute, hour, or day.',
    },
    {
      repo: 'posthog',
      path: 'products/workflows/frontend/Workflows/hogflows/steps/components/HogFlowFunctionMappings.tsx',
      symbol: 'HogFlowFunctionMappings',
      claim: 'Maps workflow event properties into step function inputs.',
    },
    {
      repo: 'posthog',
      path: 'products/workflows/frontend/Workflows/hogflows/steps/components/InstructionsDiff.tsx',
      symbol: 'InstructionsDiff',
      claim: 'Shows inline diff of AI task instructions before applying changes.',
    },
    {
      repo: 'posthog',
      path: 'products/workflows/frontend/Workflows/hogflows/steps/components/AiTaskInstructionsCompare.tsx',
      symbol: 'AiTaskInstructionsCompare',
      claim: 'Compares proposed optimization instructions in a diff view.',
    },
    {
      repo: 'posthog',
      path: 'products/workflows/frontend/Workflows/suggestions/WorkflowProposalCard.tsx',
      symbol: 'WorkflowProposalCard',
      claim: 'Displays an automated AI optimization proposal with email diff comparisons.',
    },
  ];

  const prepared = prepareSectionMatcher(sections, sampleFacts, wfSpec);
  const assigned = assignAllFactsToSections(sampleFacts, prepared);
  const codeFor = sym => assigned.find(r => r.f.symbol === sym)?.sec.code;

  assert.equal(codeFor('HogFlowStepNameFields'), 'WF-1.2');
  assert.equal(codeFor('EmailSendingRateLimitPicker'), 'WF-1.3');
  assert.equal(codeFor('HogFlowFunctionMappings'), 'WF-1.3');
  assert.equal(codeFor('InstructionsDiff'), 'WF-1.3');
  assert.equal(codeFor('WorkflowProposalCard'), 'WF-6.2');

  const tmpOut = mkdtempSync(join(tmpdir(), 'wf-snapshot-sync-'));
  try {
    writeFileSync(join(tmpOut, 'taxonomy-outline.json'), JSON.stringify({ stale: true }));
    writeFileSync(join(tmpOut, 'judge-verdicts.json'), JSON.stringify({ verdicts: [{ pieceId: 'old#p1' }] }));

    syncLatestSnapshotPointers(tmpOut, {
      outline: { chapters: [{ key: 'ch-1', title: 'Fresh' }], use_cases: [] },
      judgePayload: {
        pipelineVersion: GROUNDING_PROMPT_SALT,
        judgeSig: 'abc123',
        verdicts: [{ pieceId: 'fresh#p2', newState: 'contradicted' }],
      },
    });

    const syncedOutline = JSON.parse(readFileSync(join(tmpOut, 'taxonomy-outline.json'), 'utf8'));
    const syncedJudge = JSON.parse(readFileSync(join(tmpOut, 'judge-verdicts.json'), 'utf8'));
    assert.equal(syncedOutline.pipelineVersion, 'extshape-22945-v3');
    assert.equal(syncedOutline.chapters[0].title, 'Fresh');
    assert.equal(syncedOutline.stale, undefined);
    assert.equal(syncedJudge.pipelineVersion, GROUNDING_PROMPT_SALT);
    assert.deepEqual(syncedJudge.verdicts, [{ pieceId: 'fresh#p2', newState: 'contradicted' }]);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});
