// Product-agnostic AST/YAML symbol indexer and detached `{ commit, code_hash }` pin builder.
//
// Accepts an optional Tree-sitter `declarationIndex` adapter (e.g. `web-tree-sitter` from docmap)
// and falls back to a deterministic built-in JS/TS/Python/Rust/YAML declaration extractor when
// Tree-sitter WASM is not passed, so unit tests and lightweight runs work with zero extra deps.
import { extname } from 'node:path';
import yaml from 'js-yaml';
import { createDetachedPin, normalizeLineEndings } from '../models/pin.mjs';

export const MODULE_SYMBOL = '<module>';
const DEFAULT_BATCH_LINES = 250;
const MEGA_DEF_LINES = 500;
const WINDOW_LINES = 380;
const WINDOW_OVERLAP = 20;

const TEST_OR_GEN_RE = /(\/tests?\/|\/__tests__\/|\/__mocks__\/|(\/|^)test_[^/]+\.py$|\.test\.|\.spec\.|\.stories\.|\/migrations\/|(?<!\/tools)\/generated\/|\/harness\/|\/examples\/|\/testdata\/|_test\.go$|vitest\.config|tsconfig\.json|package\.json|turbo\.json|\.scss$|\.md$)/i;
const PYTHON_INIT_RE = /(\/|^)__init__\.py$/i;
const UNIFIED_DIFF_RE = /^(?:diff --git |--- |\+\+\+ |@@ |\+|-)/m;

const PRODUCT_META_YAML_RE = /(?:^|\/)(?:product|owners)\.ya?ml$/i;
const INTERNAL_ADMIN_OR_COMMANDS_RE =
  /^products\/[^/]+\/backend\/(?:admin(?:\.py$|\/)|apps\.py$|management\/commands\/)/i;
const RAW_CLICKHOUSE_DDL_RE =
  /^(?:posthog\/models\/.*\/sql\.py$|posthog\/clickhouse\/)|(?:^|\/)[^/]*_sql\.py$|(?:^|\/)due-rows-sql\.ts$/i;
const INTERNAL_SERVICE_JWT_FILE_RE =
  /(?:^|\/)(?:service_jwt|workflow_step_auth|scoped-service-jwt)\.(?:py|ts)$/i;
const INTERNAL_NON_BEHAVIORAL_PLUMBING_RE =
  /^products\/[^/]+\/backend\/(?:metrics\.py$|console\.py$|presentation\/(?:views\/)?(?:docs_order|query_concurrency)\.py$)|^nodejs\/src\/cdp\/(?:async-function-registry\.ts$|async-functions\/(?:index|example|internal-api-call)\.ts$|cdp-services\.ts$|consumers\/metrics\.ts$|outputs\/|schema\/cyclotron\.ts$|services\/(?:cyclotron-v2|job-queue|poison-batch)\/|services\/messaging\/sandbox\/|templates\/(?:compiler|hog-helpers|index)\.ts$|templates\/_destinations\/coming-soon\/)/i;
const INTERNAL_HOGQL_SCHEMA_UTIL_RE = /^posthog\/hogql\/database\/schema\/(?:util\/|table_descriptions\.py$|system\.py$)/i;

const PRESENTATION_OR_API_PY_RE = /^products\/[^/]+\/backend\/(?:presentation|api)\/.*\.py$/i;
export const PUBLIC_CDP_API_SYMBOLS = new Set([
  'CdpApi.handleWebhook',
  'handleWebhook',
  'CdpApi.handleWarehouseSourceWebhook',
  'handleWarehouseSourceWebhook',
  'CdpApi.getEmailTrackingPixel',
  'getEmailTrackingPixel',
  'CdpApi.getEmailTrackingRedirect',
  'getEmailTrackingRedirect',
  'CdpApi.postSesWebhook',
  'postSesWebhook',
  'CdpApi.postSesSandboxWebhook',
  'postSesSandboxWebhook',
  'publicBodySizeLimit',
]);

const CDP_API_PURE_PLUMBING_SYMBOLS = new Set([
  MODULE_SYMBOL,
  'CdpApiConfig',
  'CdpApiDeps',
  'CdpApi.constructor',
  'CdpApi.service',
  'CdpApi.start',
  'CdpApi.stop',
  'CdpApi.verifyScopedWorkflowJwt',
  'CdpApi.getFunctionStates',
  'CdpApi.patchFunctionStatus',
  'CdpApi.getHogFlowInFlightCount',
  'CdpApi.scheduledRuns',
  'CdpApi.scheduledRunsTeamIds',
  'CdpApi.handleBatchExportHogFunction',
]);

const INTERNAL_EXECUTION_POSTHOG_PATH_RE =
  /^products\/[^/]+\/backend\/(?:services|logic|core|providers|provider_imports|today_highlights|agent_evals|wrapped|ai|learning|emission|scout_harness|reviewer|sandbox|delivery|alerts|utils|tasks|temporal|facade|models)\/|^products\/[^/]+\/backend\/(?:models|tasks|receivers|webhook_consumers|integration_hooks|integration_usages|github_workflow_events|data_freshness|activity_log_config|activity_logging|task_profiles|unlayer|signals)\.py$|^posthog\/(?:temporal|tasks|models|rate_limit\.py)\b|^nodejs\/src\/(?:cdp\/(?:services|consumers|async-functions|intake|rerun|utils)\/|cdp\/(?:config|types|utils|schema|managed-alert-events|read-guarded-internal-events)\.ts$|ingestion\/)|^rust\/logs-ingestion\/|^services\/mcp\/src\/hono\/guidance\//i;

const INTERNAL_EXECUTION_SDK_PATH_RE =
  /(?:^|\/)(?:internal|_internal|bounds|sanitization|serialization|transport|utils|helpers|packages\/react-native-plugin)\/|\/_[^/]+\.(?:py|ts|tsx|rb|go|rs|php|cs|swift|kt|dart|ex|exs)$/i;

/**
 * Parse `posthog/hogql/database/database.py` to resolve exact user-queryable HogQL table names
 * (`TableNode(name="...", table=ClassName())`) and `hidden=True` internal tables.
 */
export function parseHogqlDatabaseRegistrations(databasePyText) {
  const byClass = new Map();
  const bySchemaPath = new Map();
  if (!databasePyText || typeof databasePyText !== 'string') {
    return { byClass, bySchemaPath };
  }
  const src = normalizeLineEndings(databasePyText);

  // 1. Map imported Table class names -> `posthog/hogql/database/schema/<mod>.py`
  const schemaPathByClass = new Map();
  for (const m of src.matchAll(
    /^from\s+posthog\.hogql\.database\.schema\.([A-Za-z0-9_.]+)\s+import\s+(?:\(([\s\S]*?)\)|([^\n#]+))/gm
  )) {
    const modRel = `posthog/hogql/database/schema/${m[1].replace(/\./g, '/')}.py`;
    const namesRaw = m[2] ?? m[3] ?? '';
    for (const part of namesRaw.split(',')) {
      const clean = part.replace(/#.*$/, '').trim();
      if (!clean) continue;
      const [orig, alias] = clean.split(/\s+as\s+/).map(s => s.trim());
      if (orig) schemaPathByClass.set(alias || orig, modRel);
    }
  }

  // 2. Locate `"posthog": TableNode(` and `"system":` spans so root vs `posthog.<name>` is exact
  const findCallSpan = markerRe => {
    const m = markerRe.exec(src);
    if (!m) return null;
    const openParen = src.indexOf('(', m.index);
    if (openParen < 0) return null;
    let depth = 0;
    for (let i = openParen; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') {
        depth--;
        if (depth === 0) return [m.index, i + 1];
      }
    }
    return null;
  };
  const posthogSpan = findCallSpan(/"posthog"\s*:\s*TableNode\s*\(/);
  const systemSpan = findCallSpan(/"system"\s*:\s*(?:TableNode|SystemTables)\s*\(/);

  // 3. Extract all `TableNode(name="...", table=ClassName(...), ...)` registrations
  const tableNodeRe = /TableNode\(\s*name\s*=\s*["']([a-z0-9_]+)["']\s*,\s*table\s*=\s*([A-Z][A-Za-z0-9_]*)\s*\([^)]*\)([^)]*)\)/g;
  const staged = [];
  let tm;
  while ((tm = tableNodeRe.exec(src)) !== null) {
    const idx = tm.index;
    if (systemSpan && idx >= systemSpan[0] && idx <= systemSpan[1]) continue;
    const inPosthogNs = Boolean(posthogSpan && idx >= posthogSpan[0] && idx <= posthogSpan[1]);
    const name = tm[1];
    const className = tm[2];
    const extra = tm[3] || '';
    const hidden = /\bhidden\s*=\s*True\b/.test(extra);
    staged.push({ name, className, inPosthogNs, hidden });
  }

  // Root registrations win first (`app_metrics` at root, plus `posthog.app_metrics` alias);
  // tables registered ONLY inside `"posthog"` get `posthog.<name>` (e.g. `posthog.hog_invocation_results`).
  for (const item of staged.filter(x => !x.inPosthogNs)) {
    const schemaPath = schemaPathByClass.get(item.className) || null;
    byClass.set(item.className, {
      className: item.className,
      hogqlName: item.name,
      shortName: item.name,
      aliases: [item.name, `posthog.${item.name}`],
      namespace: 'root',
      hidden: item.hidden,
      schemaPath,
    });
  }
  for (const item of staged.filter(x => x.inPosthogNs)) {
    if (byClass.has(item.className)) continue;
    const schemaPath = schemaPathByClass.get(item.className) || null;
    byClass.set(item.className, {
      className: item.className,
      hogqlName: `posthog.${item.name}`,
      shortName: item.name,
      aliases: [`posthog.${item.name}`],
      namespace: 'posthog',
      hidden: item.hidden,
      schemaPath,
    });
  }

  for (const reg of byClass.values()) {
    if (!reg.schemaPath || reg.hidden) continue;
    if (!bySchemaPath.has(reg.schemaPath)) bySchemaPath.set(reg.schemaPath, []);
    bySchemaPath.get(reg.schemaPath).push(reg);
  }
  return { byClass, bySchemaPath };
}

export function resolveHogqlTableForDef(def, hogqlRegistrations = null, siblingRawDefs = null) {
  if (!def || (def.repo && def.repo !== 'posthog') || !hogqlRegistrations?.byClass) return null;
  const relPath = String(def.path || '');
  if (!/^posthog\/hogql\/database\/schema\/.*\.py$/i.test(relPath)) return null;
  const rootSym = String(def.symbol || '').split('.')[0];
  if (hogqlRegistrations.byClass.has(rootSym)) {
    return hogqlRegistrations.byClass.get(rootSym);
  }
  const fieldsMatch = /^([A-Z0-9_]+)_FIELDS$/.exec(rootSym);
  if (fieldsMatch) {
    const pascalTable =
      fieldsMatch[1]
        .toLowerCase()
        .split('_')
        .filter(Boolean)
        .map(w => w[0].toUpperCase() + w.slice(1))
        .join('') + 'Table';
    if (hogqlRegistrations.byClass.has(pascalTable)) {
      return hogqlRegistrations.byClass.get(pascalTable);
    }
  }
  const fileRegs = hogqlRegistrations.bySchemaPath?.get(relPath) || [];
  if (fileRegs.length === 1) {
    return fileRegs[0];
  }
  if (Array.isArray(siblingRawDefs)) {
    const siblingMatches = [
      ...new Set(
        siblingRawDefs
          .map(sd => String(sd.symbol || '').split('.')[0])
          .filter(sym => hogqlRegistrations.byClass.has(sym))
      ),
    ];
    if (siblingMatches.length === 1) {
      return hogqlRegistrations.byClass.get(siblingMatches[0]);
    }
  }
  return null;
}

/**
 * Return true when a definition lives in a non-entry-point internal execution module (backend
 * services, workers/tasks/Temporal, consumers, async functions, facades, ORM models, internal
 * `cdp-api.ts` helpers, SDK `/internal/` or native bridge packages, or non-`public` SDK helpers).
 * These definitions remain indexed so their outward user-observable runtime behavior backs docs
 * accuracy and contradiction checks, but they never count in `Public surfaces` entry-point denominators.
 */
export function isInternalExecutionDef(def) {
  if (!def) return false;
  const repo = String(def.repo || '');
  const relPath = String(def.path || '');
  const sym = String(def.symbol || '');

  if (repo === 'posthog') {
    if (relPath === 'nodejs/src/cdp/cdp-api.ts') {
      return !PUBLIC_CDP_API_SYMBOLS.has(sym);
    }
    return INTERNAL_EXECUTION_POSTHOG_PATH_RE.test(relPath);
  }
  if (repo && repo !== 'posthog-com') {
    if (def.visibility && def.visibility !== 'public') return true;
    return INTERNAL_EXECUTION_SDK_PATH_RE.test(relPath);
  }
  return false;
}

/**
 * Return true when a presentation/API Python module defines ONLY internal service-to-service
 * endpoints (authenticated via `ScopedServiceJWTAuthentication`, `WorkflowStepJWTAuthentication`,
 * `*JWTAuthentication` subclassing them, `InternalAPIAuthentication`, or `scope_object = "INTERNAL"`).
 */
export function isInternalOnlyApiViewModule(text) {
  if (!text || typeof text !== 'string' || UNIFIED_DIFF_RE.test(text)) return false;
  const viewClassMatches = [
    ...text.matchAll(/^class\s+([A-Za-z0-9_]+)\(([^)]*(?:ViewSet|APIView|GenericAPIView|View)[^)]*)\):/gm),
  ];
  if (viewClassMatches.length === 0) {
    // Pure service-JWT authenticator helper module with zero ViewSets/serializers
    return (
      /\b(?:ScopedServiceJWTAuthentication|WorkflowStepJWTAuthentication|InternalAPIAuthentication)\b/.test(text) &&
      !/^class\s+[A-Za-z0-9_]+\([^)]*Serializer\b/m.test(text)
    );
  }

  const lines = normalizeLineEndings(text).split('\n');
  for (let i = 0; i < viewClassMatches.length; i++) {
    const startIdx = text.slice(0, viewClassMatches[i].index).split('\n').length - 1;
    const endIdx =
      i + 1 < viewClassMatches.length
        ? text.slice(0, viewClassMatches[i + 1].index).split('\n').length - 1
        : lines.length;
    const body = lines.slice(startIdx, endIdx).join('\n');
    const hasInternalAuth =
      /authentication_classes\s*=\s*\[[^\]]*(?:InternalAPIAuthentication|ScopedServiceJWTAuthentication|WorkflowStepJWTAuthentication|[A-Za-z0-9_]*JWTAuthentication)\b/.test(
        body
      ) || /\bscope_object\s*=\s*["']INTERNAL["']/.test(body);
    if (!hasInternalAuth) return false;
  }
  return true;
}

/**
 * Classify strictly non-behavioral / purely internal plumbing files in `posthog`, while keeping
 * behavior-affecting services, consumers, workers (`tasks/`, `temporal/`), facades, `async-functions/*`,
 * `cdp-api.ts`, and domain models indexed for outward user-observable runtime behavior.
 */
export function classifyExternalShapeFileExclusion(repo, relPath, productConfig = {}, contentOrDiff = undefined) {
  if (productConfig?.disableExternalShapeFilter) return null;
  const codePrefix = productConfig?.code || 'IA';

  if (repo === 'posthog') {
    if (PRODUCT_META_YAML_RE.test(relPath)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-ALL-D-EXCL-META`,
        reason: 'Internal PostHog product ownership metadata',
      };
    }
    if (INTERNAL_ADMIN_OR_COMMANDS_RE.test(relPath)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-ADMIN-CMD`,
        reason: 'Internal Django admin registration, app config, and management commands',
      };
    }
    if (RAW_CLICKHOUSE_DDL_RE.test(relPath)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-RAW-DDL`,
        reason: 'Raw ClickHouse DDL tables and materialized views not exposed in HogQL',
      };
    }
    if (INTERNAL_SERVICE_JWT_FILE_RE.test(relPath)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-SERVICE-JWT`,
        reason: 'Internal service-to-service JWT signing and verification plumbing',
      };
    }
    if (PRESENTATION_OR_API_PY_RE.test(relPath) && isInternalOnlyApiViewModule(contentOrDiff)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-INTERNAL-AUTH`,
        reason: 'Internal worker-JWT / InternalAPI callback endpoint not callable by external clients',
      };
    }
    if (INTERNAL_NON_BEHAVIORAL_PLUMBING_RE.test(relPath)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-PLUMBING`,
        reason: 'Internal registry, Cyclotron/job-queue/poison-batch/sandbox cluster plumbing, or telemetry helper with no user-facing behavior',
      };
    }
    if (INTERNAL_HOGQL_SCHEMA_UTIL_RE.test(relPath)) {
      return {
        excluded: true,
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-HOGQL-UTIL`,
        reason: 'Internal HogQL schema helper or system table metadata',
      };
    }
  }
  return null;
}

/**
 * Symbol-level exclusion for strictly internal auth/JWT/cluster/telemetry plumbing inside indexed modules
 * (e.g. `InternalHogFlowViewSet`, worker-JWT callback actions, `ScopedServiceJwt` factories, pure cluster
 * lifecycle/JWT methods on `CdpApi`, and Prometheus counters).
 */
export function classifySymbolExternalExclusion(def, productConfig = {}) {
  if (!def) return null;
  const codePrefix = productConfig?.code || 'IA';
  const relPath = String(def.path || '');
  const sym = String(def.symbol || '');
  const src = String(def.sliceText || '');

  for (const rule of productConfig?.exclusions || []) {
    if (rule.repo && rule.repo !== def.repo) continue;
    if (!rule.symbol_pattern) continue;
    const symRe = rule.symbol_pattern instanceof RegExp ? rule.symbol_pattern : new RegExp(rule.symbol_pattern, 'i');
    if (symRe.test(sym)) {
      return {
        category: rule.category || 'internal',
        decisionCode: rule.code || `${codePrefix}-ALL-D-EXCL-001`,
        reason: rule.reason || 'Explicit product IA symbol exclusion rule',
      };
    }
  }

  if (productConfig?.disableExternalShapeFilter) return null;

  if (def.repo === 'posthog') {
    if (def.hogqlHidden) {
      return {
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-HOGQL-HIDDEN`,
        reason: 'Internal HogQL table registered with hidden=True in database.py',
      };
    }
    if (relPath === 'nodejs/src/cdp/cdp-api.ts' && CDP_API_PURE_PLUMBING_SYMBOLS.has(sym)) {
      return {
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-CDP-PLUMBING`,
        reason: 'Internal CdpApi service lifecycle, cluster state RPC, or worker-JWT verification helper',
      };
    }

    if (/(?:Jwt|JWT)$/.test(sym) && /\bScopedServiceJwt\b/.test(src)) {
      return {
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-SERVICE-JWT`,
        reason: 'Internal ScopedServiceJwt token holder or factory',
      };
    }

    if (PRESENTATION_OR_API_PY_RE.test(relPath)) {
      if (
        /(?:^|\.)(?:Internal[A-Z][A-Za-z0-9_]*|internal_[a-z0-9_]+)$/.test(sym) ||
        /\bauthentication_classes\s*=\s*\[[^\]]*(?:InternalAPIAuthentication|ScopedServiceJWTAuthentication|WorkflowStepJWTAuthentication)\b/.test(
          src
        ) ||
        /\bscope_object\s*=\s*["']INTERNAL["']/.test(src) ||
        /@extend_schema\([^)]*\bexclude\s*=\s*True\b/.test(src)
      ) {
        return {
          category: 'internal',
          decisionCode: `${codePrefix}-API-D-EXCL-INTERNAL-AUTH`,
          reason: 'Internal service-authenticated ViewSet/action or OpenAPI-excluded endpoint',
        };
      }
    }

    if (
      (/^[A-Z0-9_]+$/.test(sym) && /^\s*[A-Z0-9_]+\s*=\s*(?:Counter|Histogram|Gauge|Summary)\s*\(/m.test(src)) ||
      (/^(?:counter|histogram|gauge)[A-Z]/.test(sym) && /\bnew\s+(?:Counter|Histogram|Gauge|Summary)\s*\(/.test(src))
    ) {
      return {
        category: 'internal',
        decisionCode: `${codePrefix}-API-D-EXCL-METRICS`,
        reason: 'Internal Prometheus telemetry metric definition',
      };
    }
  }

  return null;
}

/**
 * Return true when a Python `__init__.py` file defines at least one real function or class
 * outside docstrings and comments (as opposed to an empty or re-export-only package marker).
 */
export function hasPythonInitDefinitions(text) {
  if (!text) return false;
  const stripped = normalizeLineEndings(String(text))
    .replace(/("""[\s\S]*?"""|'''[\s\S]*?''')/g, '')
    .replace(/^[ \t]*#.*$/gm, '');
  return /^[ \t]*(?:async[ \t]+)?def[ \t]+[A-Za-z_][A-Za-z0-9_]*\s*\(|^[ \t]*class[ \t]+[A-Za-z_][A-Za-z0-9_]*\b/m.test(stripped);
}

export function isWatchedManifest(repo, relPath, productConfig = {}, contentOrDiff = '') {
  for (const rule of productConfig.watched_manifests || []) {
    if (rule.repo && rule.repo !== repo) continue;
    const pathRe = rule.pattern instanceof RegExp ? rule.pattern : new RegExp(rule.pattern, 'i');
    if (!pathRe.test(relPath)) continue;
    if (rule.content_pattern) {
      const contentRe = rule.content_pattern instanceof RegExp ? rule.content_pattern : new RegExp(rule.content_pattern, 'i');
      if (!contentRe.test(relPath) && !contentRe.test(contentOrDiff)) continue;
    }
    return true;
  }
  return false;
}

export function classifyFileExclusion(repo, relPath, productConfig = {}, contentOrDiff = undefined) {
  if (isWatchedManifest(repo, relPath, productConfig, contentOrDiff || '')) {
    return { excluded: false, category: null, decisionCode: null, reason: null };
  }
  if (TEST_OR_GEN_RE.test(relPath)) {
    const category = /\/migrations\//i.test(relPath)
      ? 'migration'
      : /(?<!\/tools)\/generated\//i.test(relPath)
        ? 'type-only'
        : 'internal';
    return {
      excluded: true,
      category,
      decisionCode: `${productConfig.code || 'IA'}-ALL-D-EXCL-001`,
      reason: 'Tests, migrations, generated schemas, build configs, and markdown files',
    };
  }
  if (
    PYTHON_INIT_RE.test(relPath) &&
    typeof contentOrDiff === 'string' &&
    !UNIFIED_DIFF_RE.test(contentOrDiff) &&
    !hasPythonInitDefinitions(contentOrDiff)
  ) {
    return {
      excluded: true,
      category: 'internal',
      decisionCode: `${productConfig.code || 'IA'}-ALL-D-EXCL-001`,
      reason: 'Empty or re-export-only Python __init__.py',
    };
  }
  for (const rule of productConfig.exclusions || []) {
    if (rule.repo && rule.repo !== repo) continue;
    const re = rule.pattern instanceof RegExp ? rule.pattern : new RegExp(rule.pattern, 'i');
    if (re.test(relPath)) {
      const category =
        rule.category ||
        (/migrations\//i.test(relPath)
          ? 'migration'
          : /types\.tsx?$|generated\/|\.d\.ts$/i.test(relPath)
            ? 'type-only'
            : 'internal');
      return {
        excluded: true,
        category,
        decisionCode: rule.code,
        reason: rule.reason || 'Explicit product IA exclusion rule',
      };
    }
  }
  const extShapeExcl = classifyExternalShapeFileExclusion(repo, relPath, productConfig, contentOrDiff);
  if (extShapeExcl) return extShapeExcl;
  return { excluded: false, category: null, decisionCode: null, reason: null };
}

export function surfaceForPath(repo, relPath, productConfig = {}) {
  for (const rule of productConfig.surface_rules || []) {
    if (rule.repo && rule.repo !== repo) continue;
    if (!rule.pattern) return rule.surface;
    const re = rule.pattern instanceof RegExp ? rule.pattern : new RegExp(rule.pattern, 'i');
    if (re.test(relPath)) return rule.surface;
  }
  if (repo === 'posthog') {
    if (relPath.includes('/mcp/') || relPath.endsWith('tools.yaml')) return 'MCP';
    if (relPath.includes('/frontend/') || relPath.endsWith('manifest.tsx')) return 'UI';
    return 'API';
  }
  if (repo === 'posthog-js') {
    if (relPath.includes('packages/react-native')) return 'RN';
    if (relPath.includes('packages/browser')) return 'WEB';
    return 'TS';
  }
  if (repo === 'posthog-ios') return 'IOS';
  if (repo === 'posthog-android') return 'AND';
  if (repo === 'posthog-flutter') return 'FLT';
  if (repo === 'posthog-python') return 'PY';
  if (repo === 'posthog-rs') return 'RS';
  if (repo === 'posthog-go') return 'GO';
  if (repo === 'posthog-ruby') return 'RB';
  if (repo === 'posthog-php') return 'PHP';
  if (repo === 'posthog-dotnet') return 'CS';
  if (repo === 'posthog-java') return 'JAVA';
  if (repo === 'posthog-elixir') return 'EX';
  return 'API';
}

function extractYamlTools(repo, commit, relPath, text, surface) {
  const lines = normalizeLineEndings(text).split('\n');
  let doc = null;
  try { doc = yaml.load(text); } catch { doc = null; }
  const out = [];

  if (doc?.tools && typeof doc.tools === 'object') {
    const keys = Object.keys(doc.tools);
    const toolsHeaderIdx = lines.findIndex(l => /^tools\s*:/.test(l));
    const searchFrom = toolsHeaderIdx >= 0 ? toolsHeaderIdx + 1 : 0;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const toolVal = doc.tools[key];
      if (toolVal && typeof toolVal === 'object' && toolVal.enabled === false) {
        continue;
      }
      const keyRe = new RegExp(`^(\\s+)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
      let startIdx = -1;
      let indent = 2;
      for (let idx = searchFrom; idx < lines.length; idx++) {
        const m = keyRe.exec(lines[idx]);
        if (m) {
          startIdx = idx;
          indent = m[1].length;
          break;
        }
      }
      if (startIdx < 0) continue;
      const siblingRe = new RegExp(`^\\s{${indent}}[a-zA-Z0-9_-]+\\s*:`);
      let endIdx = startIdx;
      while (endIdx + 1 < lines.length) {
        const nextLine = lines[endIdx + 1];
        if (/^\S/.test(nextLine) || siblingRe.test(nextLine)) break;
        endIdx++;
      }
      const ownLines = [];
      for (let ln = startIdx + 1; ln <= endIdx + 1; ln++) ownLines.push(ln);
      const sliceText = ownLines.map(ln => lines[ln - 1]).join('\n');
      const pin = createDetachedPin({ commit, text: sliceText, ownLines });
      const featureFlag =
        typeof toolVal?.feature_flag === 'string' && toolVal.feature_flag.trim()
          ? toolVal.feature_flag.trim()
          : null;
      const hasConfirmedAction = Boolean(toolVal && typeof toolVal === 'object' && toolVal.confirmed_action);
      if (hasConfirmedAction) {
        for (const phase of ['prepare', 'execute']) {
          const expandedSym = `${key}-${phase}`;
          out.push({
            id: `${repo}:${relPath}#${expandedSym}`,
            repo,
            path: relPath,
            symbol: expandedSym,
            unexpandedTool: key,
            confirmedActionPhase: phase,
            ...(featureFlag ? { featureFlag } : {}),
            kind: 'yaml_tool',
            surface,
            start: ownLines[0],
            end: ownLines.at(-1),
            ownLines,
            lines: ownLines.length,
            sliceText,
            pin,
          });
        }
      } else {
        out.push({
          id: `${repo}:${relPath}#${key}`,
          repo,
          path: relPath,
          symbol: key,
          ...(featureFlag ? { featureFlag } : {}),
          kind: 'yaml_tool',
          surface,
          start: ownLines[0],
          end: ownLines.at(-1),
          ownLines,
          lines: ownLines.length,
          sliceText,
          pin,
        });
      }
    }
  }

  if (!out.length) {
    const ownLines = lines.map((_, idx) => idx + 1);
    out.push({
      id: `${repo}:${relPath}#${MODULE_SYMBOL}`,
      repo,
      path: relPath,
      symbol: MODULE_SYMBOL,
      kind: 'yaml_doc',
      surface,
      start: 1,
      end: lines.length,
      ownLines,
      lines: lines.length,
      sliceText: normalizeLineEndings(text),
      pin: createDetachedPin({ commit, text, ownLines }),
    });
  }
  return out;
}

function extractElixirDecls(lines) {
  const defs = [];
  let currentMod = null;
  let modDocFalse = false;
  let pendingDocFalse = false;
  let inDocHeredoc = false;

  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (inDocHeredoc) {
      if (/"""\s*$/.test(trimmed)) inDocHeredoc = false;
      continue;
    }
    if (/^@(?:moduledoc|doc)\s+"""/.test(trimmed) && !/""".*"""/.test(trimmed)) {
      inDocHeredoc = true;
      continue;
    }
    const modM = /^\s*defmodule\s+([A-Za-z0-9_.]+)\s+do\b/.exec(line);
    if (modM) {
      currentMod = modM[1];
      modDocFalse = false;
      pendingDocFalse = false;
      starts.push({ lineIdx: i, symbol: currentMod, kind: 'class', visibility: 'public', isMod: true });
      continue;
    }
    if (/^\s*@moduledoc\s+false\b/.test(line)) {
      modDocFalse = true;
      const lastMod = [...starts].reverse().find(s => s.isMod && s.symbol === currentMod);
      if (lastMod) lastMod.visibility = 'internal';
      continue;
    }
    if (/^\s*@doc\s+false\b/.test(line)) {
      pendingDocFalse = true;
      continue;
    }
    if (/^\s*@doc\b/.test(line)) {
      pendingDocFalse = false;
      continue;
    }
    const fnM = /^\s*(defp?|defmacrop?)\s+([a-z_][a-zA-Z0-9_?!]*)\b/.exec(line);
    if (fnM) {
      const kw = fnM[1];
      const fnName = fnM[2];
      const sym = currentMod ? `${currentMod}.${fnName}` : fnName;
      const isPriv = kw === 'defp' || kw === 'defmacrop';
      const vis = isPriv ? 'private' : (modDocFalse || pendingDocFalse ? 'internal' : 'public');
      pendingDocFalse = false;
      starts.push({ lineIdx: i, symbol: sym, kind: 'function', visibility: vis, isMod: false });
    }
  }

  for (let i = 0; i < starts.length; i++) {
    const cur = starts[i];
    if (cur.isMod) {
      // Module header + struct/type lines before the first function (or until EOF if struct-only module)
      const end = i + 1 < starts.length ? starts[i + 1].lineIdx - 1 : lines.length - 1;
      const ownLines = [];
      for (let ln = cur.lineIdx + 1; ln <= end + 1; ln++) {
        if ((lines[ln - 1] ?? '').trim() !== '') ownLines.push(ln);
      }
      if (ownLines.length) {
        defs.push({ symbol: cur.symbol, kind: cur.kind, ownLines, visibility: cur.visibility });
      }
      continue;
    }
    // Merge consecutive multi-clause Elixir `def`/`defp` declarations sharing the same symbol
    let lastClauseIdx = i;
    while (lastClauseIdx + 1 < starts.length && starts[lastClauseIdx + 1].symbol === cur.symbol) {
      lastClauseIdx++;
    }
    const end = lastClauseIdx + 1 < starts.length ? starts[lastClauseIdx + 1].lineIdx - 1 : lines.length - 1;
    let trimmedEnd = end;
    while (trimmedEnd > cur.lineIdx && (lines[trimmedEnd] ?? '').trim() === '') trimmedEnd--;
    const ownLines = [];
    for (let ln = cur.lineIdx + 1; ln <= trimmedEnd + 1; ln++) {
      if ((lines[ln - 1] ?? '').trim() !== '') ownLines.push(ln);
    }
    if (ownLines.length) {
      defs.push({ symbol: cur.symbol, kind: cur.kind, ownLines, visibility: cur.visibility });
    }
    i = lastClauseIdx;
  }
  return defs;
}

export function analyzeRubyVisibility(lines) {
  const byStartLine = new Map();
  const bySymbol = new Map();
  const stack = [];
  let pendingApiPrivate = false;
  let inPrivateClassMethodList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      inPrivateClassMethodList = false;
      continue;
    }
    if (/^#\s*@(?:api\s+private|private)\b/i.test(trimmed)) {
      pendingApiPrivate = true;
      continue;
    }
    if (trimmed.startsWith('#')) continue;

    if (inPrivateClassMethodList) {
      const top = stack.at(-1);
      if (top) {
        for (const sm of trimmed.matchAll(/:([A-Za-z0-9_?!=]+)/g)) top.privateClassMethods.add(sm[1]);
      }
      inPrivateClassMethodList = trimmed.endsWith(',');
      continue;
    }

    const indent = line.match(/^\s*/)[0].length;
    if (/^end\b/.test(trimmed)) {
      while (stack.length && stack.at(-1).indent >= indent) {
        if (stack.at(-1).indent === indent) {
          stack.pop();
          break;
        }
        stack.pop();
      }
      pendingApiPrivate = false;
      continue;
    }

    const modM = /^(\s*)(?:module|class)\s+([A-Za-z_][A-Za-z0-9_:]*)/.exec(line);
    if (modM) {
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      const parentApiPriv = stack.some(s => s.apiPrivate);
      const apiPriv = parentApiPriv || pendingApiPrivate;
      const scope = {
        name: modM[2].replace(/::/g, '.'),
        indent,
        visibility: 'public',
        apiPrivate: apiPriv,
        privateClassMethods: new Set(),
      };
      stack.push(scope);
      const fullSym = stack.map(s => s.name).join('.');
      const vis = apiPriv ? 'internal' : 'public';
      byStartLine.set(i + 1, vis);
      bySymbol.set(fullSym, vis);
      pendingApiPrivate = false;
      continue;
    }

    const visSwitch = /^(public|protected|private)\s*(?:#.*)?$/.exec(trimmed);
    if (visSwitch && stack.length) {
      stack.at(-1).visibility = visSwitch[1];
      pendingApiPrivate = false;
      continue;
    }

    if (/^private_class_method\b/.test(trimmed) && stack.length) {
      const top = stack.at(-1);
      for (const sm of trimmed.matchAll(/:([A-Za-z0-9_?!=]+)/g)) {
        top.privateClassMethods.add(sm[1]);
        const fullSym = [...stack.map(s => s.name), sm[1]].join('.');
        bySymbol.set(fullSym, 'private');
      }
      inPrivateClassMethodList = trimmed.endsWith(',');
      pendingApiPrivate = false;
      continue;
    }

    const defM = /^(\s*)(?:(private|protected)\s+)?def\s+(self\.)?([A-Za-z_][A-Za-z0-9_?!=]*)/.exec(line);
    if (defM) {
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      const inlineVis = defM[2] || null;
      const isSelf = Boolean(defM[3]);
      const meth = defM[4];
      const top = stack.at(-1);
      const anyApiPriv = stack.some(s => s.apiPrivate) || pendingApiPrivate;
      let vis = 'public';
      if (anyApiPriv) vis = 'internal';
      else if (inlineVis) vis = inlineVis;
      else if (isSelf) vis = top?.privateClassMethods.has(meth) ? 'private' : 'public';
      else if (top && top.visibility !== 'public') vis = top.visibility;
      const fullSym = [...stack.map(s => s.name), meth].filter(Boolean).join('.');
      byStartLine.set(i + 1, vis);
      if (!bySymbol.has(fullSym) || vis !== 'public') bySymbol.set(fullSym, vis);
      pendingApiPrivate = false;
      continue;
    }
    pendingApiPrivate = false;
  }
  return { byStartLine, bySymbol };
}

const GO_STDLIB_INTERFACE_METHODS = new Set([
  'MarshalJSON',
  'UnmarshalJSON',
  'MarshalText',
  'UnmarshalText',
  'MarshalBinary',
  'UnmarshalBinary',
  'Error',
  'Unwrap',
  'String',
]);

function hasDirectExportPrefix(src) {
  let i = 0;
  const n = src.length;
  while (i < n) {
    while (i < n && /\s/.test(src[i])) i++;
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    if (src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) return false;
      i = nl + 1;
      continue;
    }
    if (src[i] === '@') {
      const start = i + 1;
      let j = start;
      while (j < n && /[A-Za-z0-9_$.()]/.test(src[j])) j++;
      if (j === start) break;
      i = j;
      continue;
    }
    break;
  }
  return /^export\b/.test(src.slice(i));
}

export function inferSdkSymbolVisibility({
  repo,
  path: relPath,
  ext,
  symbol,
  kind,
  sliceText,
  fullText,
  startLine,
  astVisibility,
  rubyVis = null,
}) {
  if (!repo || repo === 'posthog' || repo === 'posthog-com') return astVisibility;
  if (!symbol || symbol === MODULE_SYMBOL || symbol === '<release_manifest>') return astVisibility;

  const src = String(sliceText || '');
  const fileSrc = String(fullText || '');
  const parts = symbol.split('.');
  const leaf = parts.at(-1) || '';
  const owner = parts.length > 1 ? parts[0] : null;
  const escSym = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (ext === '.rb') {
    if (rubyVis) {
      const bySym = rubyVis.bySymbol.get(symbol);
      if (bySym) return bySym;
      const byLn = rubyVis.byStartLine.get(startLine);
      if (byLn) return byLn;
      if (owner) {
        const ownerSym = parts.slice(0, -1).join('.');
        const ownerVis = rubyVis.bySymbol.get(ownerSym);
        if (ownerVis && ownerVis !== 'public') return ownerVis;
      }
    }
    return astVisibility || 'public';
  }

  if (ext === '.ex' || ext === '.exs') {
    return astVisibility || 'public';
  }

  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
    if (/(?:^|\/)packages\/react-native-plugin\//i.test(relPath)) return 'internal';
    if (astVisibility === 'private' || astVisibility === 'protected' || astVisibility === 'internal') {
      return astVisibility;
    }
    const headerLines = src.split('\n').slice(0, 6).join('\n');
    if (/@internal\b/.test(headerLines)) return 'internal';
    if (owner) {
      const codeHeader = src
        .split('\n')
        .map(l => l.trim())
        .find(l => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*')) || '';
      if (/^(?:private|protected)\b|^#/.test(codeHeader) || leaf.startsWith('#')) return 'private';
      const ownerDeclRe = new RegExp(`(^|\\n)\\s*(export\\s+)?(?:default\\s+)?(?:abstract\\s+)?(?:class|interface|enum|const|type)\\s+${escSym(owner)}\\b`);
      const om = ownerDeclRe.exec(fileSrc);
      const isOwnerReExported = new RegExp(`export\\s+(?:type\\s+)?\\{[^}]*\\b${escSym(owner)}\\b|export\\s+default\\s+${escSym(owner)}\\b`).test(fileSrc);
      if (om && !om[2] && !isOwnerReExported) return 'internal';
      return 'public';
    }
    if (!/\bexport\b|\bmodule\.exports\b/.test(fileSrc)) return astVisibility;
    const isDirectExport = hasDirectExportPrefix(src);
    const isNamedReExport = new RegExp(`export\\s+(?:type\\s+)?\\{[^}]*\\b${escSym(symbol)}\\b|export\\s+default\\s+${escSym(symbol)}\\b`).test(fileSrc);
    return isDirectExport || isNamedReExport ? 'public' : 'internal';
  }

  if (ext === '.cs') {
    if (owner) {
      const ownerRe = new RegExp(
        `(^|\\n)[ \\t]*(?:\\[[^\\]\\n]+\\][ \\t]*\\n[ \\t]*)*((?:public|internal|private|protected)[ \\t]+)?(?:(?:static|sealed|abstract|partial|readonly)[ \\t]+)*(class|struct|record|interface|enum)[ \\t]+${escSym(owner)}\\b`
      );
      const om = ownerRe.exec(fileSrc);
      if (om) {
        const ownerMods = om[2] || '';
        const ownerKind = om[3] || '';
        if (!/\bpublic\b/.test(ownerMods)) return 'internal';
        if (ownerKind === 'interface') {
          const mHeader = src.split(/[({=;]/)[0] || '';
          return /\b(?:private|internal|protected)\b/.test(mHeader) ? 'internal' : 'public';
        }
      }
    }
    const sig = src
      .split('\n')
      .filter(l => {
        const t = l.trim();
        return t && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*') && !t.startsWith('[');
      })
      .slice(0, 3)
      .join(' ')
      .split(/[({=;]/)[0] || '';
    if (/\b(?:private|internal)\b/.test(sig)) return 'internal';
    if (/\bpublic\b/.test(sig)) return 'public';
    return owner ? 'private' : 'internal';
  }

  if (ext === '.swift') {
    if (/^(?:ph_swizzled_|ph_forwarded_|swizzle)/i.test(leaf) || /\.(?:ph_swizzled_|ph_forwarded_)/.test(symbol)) {
      return 'private';
    }
    if (owner) {
      const ownerDecls = [
        ...fileSrc.matchAll(
          new RegExp(`(^|\\n)([^\\n]*\\b(?:class|struct|enum|protocol|extension|actor)\\s+${escSym(owner)}\\b)`, 'g')
        ),
      ];
      if (ownerDecls.length > 0 && !ownerDecls.some(m => /\b(?:public|open)\b/.test(m[2]))) {
        return 'internal';
      }
    }
    const sig = src
      .split('\n')
      .filter(l => {
        const t = l.trim();
        return t && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*');
      })
      .slice(0, 4)
      .join(' ')
      .split(/[{]/)[0] || '';
    if (/\b(?:private|fileprivate)\b/.test(sig)) return 'private';
    if (/\binternal\b|@_spi\s*\(/.test(sig)) return 'internal';
    if (/\b(?:public|open)\b/.test(sig)) return 'public';
    if (astVisibility === 'public') return 'public';
    return 'internal';
  }

  if (ext === '.rs') {
    if (astVisibility === 'internal' || astVisibility === 'private') return astVisibility;
    if (owner) {
      const ownerDecl = new RegExp(`(^|\\n)\\s*(pub(?:\\s*\\([^)]*\\))?\\s+)?(?:struct|enum|trait)\\s+${escSym(owner)}\\b`).exec(fileSrc);
      if (ownerDecl && (!ownerDecl[2] || /\(/.test(ownerDecl[2]))) return 'internal';
    }
    const codeLine = src
      .split('\n')
      .map(l => l.trim())
      .find(l => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*') && !l.startsWith('#[')) || '';
    if (/^pub\s*\(/.test(codeLine)) return 'internal';
    if (/^pub\b/.test(codeLine)) return 'public';
    return 'private';
  }

  if (ext === '.go') {
    if (GO_STDLIB_INTERFACE_METHODS.has(leaf)) return 'internal';
    if (owner && /^[a-z_]/.test(owner)) return 'private';
    return /^[A-Z]/.test(leaf) ? 'public' : 'private';
  }

  if (ext === '.kt') {
    if (/@PostHogInternal\b|@VisibleForTesting\b/.test(src)) return 'internal';
    const codeLine = src
      .split('\n')
      .map(l => l.trim())
      .find(l => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*') && !l.startsWith('@')) || '';
    if (/^(?:private|protected|internal)\b/.test(codeLine)) return 'internal';
    return astVisibility || 'public';
  }

  return astVisibility;
}

/**
 * Slice a cross-product shared SDK config class/module (`PostHogConfig.kt`, `PostHogConfig.swift`,
 * `PostHogAndroidConfig.kt`, `posthog_config.dart`, `config_schema.ex`) down to its class header
 * plus ONLY the property/field declarations matching `allowMemberRe`, keeping exact line numbers and pins.
 */
export function filterSharedConfigDefLines(def, fileLines, commit, allowMemberRe) {
  if (!def || !Array.isArray(def.ownLines) || !allowMemberRe) return def;
  const re = allowMemberRe instanceof RegExp ? allowMemberRe : new RegExp(allowMemberRe, 'i');
  const ownSet = new Set(def.ownLines);
  const minLn = def.ownLines[0];
  const maxLn = def.ownLines.at(-1);

  const memberStartRe =
    /^\s*(?:(?:public|open|internal|private|protected|override|final|lateinit|@objc|@JvmField|@Volatile)\s+)*(?:var|val|let|final\s+[A-Za-z0-9_<>?]+|field|opt|[a-z][A-Za-z0-9_]*\s*:)\b/;
  const classHeaderRe = /^\s*(?:@[A-Za-z0-9_()]+\s+)*(?:public\s+|open\s+|final\s+)*(?:class|struct|defmodule|interface)\b/;

  const kept = new Set();
  // Always keep class/module opening header line and closing line
  kept.add(minLn);
  if ((fileLines[maxLn - 1] ?? '').trim().match(/^(?:\}|\)|end\b)/)) {
    kept.add(maxLn);
  }

  let docBuf = [];
  let inBlockComment = false;
  let i = minLn;
  while (i <= maxLn) {
    if (!ownSet.has(i)) {
      i++;
      continue;
    }
    const raw = fileLines[i - 1] ?? '';
    const t = raw.trim();
    if (!t) {
      i++;
      continue;
    }
    if (i === minLn && classHeaderRe.test(raw)) {
      kept.add(i);
      i++;
      continue;
    }
    if (inBlockComment) {
      docBuf.push(i);
      if (t.includes('*/')) inBlockComment = false;
      i++;
      continue;
    }
    if (t.startsWith('/**') || t.startsWith('/*')) {
      docBuf.push(i);
      if (!t.includes('*/')) inBlockComment = true;
      i++;
      continue;
    }
    if (t.startsWith('///') || t.startsWith('//') || t.startsWith('#') || t.startsWith('@')) {
      docBuf.push(i);
      i++;
      continue;
    }

    if (memberStartRe.test(raw)) {
      // Collect multi-line property/parameter signature (balanced parens/braces on this declaration)
      const declLines = [i];
      let parenDepth = (raw.match(/\(/g) || []).length - (raw.match(/\)/g) || []).length;
      let j = i + 1;
      while (j <= maxLn && parenDepth > 0) {
        const nextRaw = fileLines[j - 1] ?? '';
        if (ownSet.has(j)) declLines.push(j);
        parenDepth += (nextRaw.match(/\(/g) || []).length - (nextRaw.match(/\)/g) || []).length;
        j++;
      }
      const blockLines = [...docBuf, ...declLines];
      const blockText = blockLines.map(ln => fileLines[ln - 1] ?? '').join('\n');
      const declOnlyText = declLines.map(ln => fileLines[ln - 1] ?? '').join('\n');
      if (re.test(declOnlyText) || (re.test(blockText) && !/\b(?:disableGeoIp|captureAi|sessionReplay|surveys|errorTracking|logs\b)/i.test(declOnlyText))) {
        for (const ln of blockLines) kept.add(ln);
      }
      docBuf = [];
      i = j;
      continue;
    }

    docBuf = [];
    i++;
  }

  const nextOwn = [...kept].filter(ln => ownSet.has(ln)).sort((a, b) => a - b);
  // If nothing beyond header/footer matched, return null so caller can exclude the symbol cleanly
  const substantive = nextOwn.filter(ln => ln !== minLn && ln !== maxLn);
  if (substantive.length === 0) return null;

  const sliceText = nextOwn.map(ln => fileLines[ln - 1] ?? '').join('\n');
  return {
    ...def,
    start: nextOwn[0],
    end: nextOwn.at(-1),
    ownLines: nextOwn,
    lines: nextOwn.length,
    sliceText,
    pin: createDetachedPin({ commit: commit || def.pin?.commit || 'HEAD', text: sliceText, ownLines: nextOwn }),
  };
}

function extractHeuristicDecls(lines, ext) {
  if (ext === '.ex' || ext === '.exs') {
    return extractElixirDecls(lines);
  }
  const declStarts = [];
  let patterns;
  if (ext === '.py') {
    patterns = [
      /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
      /^class\s+([A-Za-z_][A-Za-z0-9_]*)/,
      /^([A-Z][A-Z0-9_]+)\s*(?::[^=\n]{1,80})?=/,
    ];
  } else if (ext === '.go') {
    patterns = [
      /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
      /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/,
      /^(?:const|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/,
    ];
  } else if (ext === '.rb') {
    patterns = [
      /^\s*(?:class|module)\s+([A-Za-z_][A-Za-z0-9_:]*)/,
      /^\s*def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_?!]*)/,
    ];
  } else if (ext === '.php') {
    patterns = [
      /^\s*(?:final\s+|abstract\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      /^\s*(?:public|protected|private)?\s*(?:static\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
    ];
  } else if (ext === '.cs' || ext === '.java') {
    patterns = [
      /^\s*(?:public|internal|protected|private)?\s*(?:static\s+|sealed\s+|abstract\s+|partial\s+|final\s+)*(?:class|struct|record|interface|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      /^\s*(?:public|internal|protected)\s+(?:static\s+|async\s+|virtual\s+|override\s+)*[A-Za-z0-9_<>,?.\[\]]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
    ];
  } else if (ext === '.json') {
    patterns = [/^\s{2}"([A-Za-z0-9_$-]+)"\s*:/];
  } else {
    patterns = [
      /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      /^(?:export\s+)?(?:abstract\s+)?(?:class|interface|enum|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=\n]{1,120})?=/,
      /^(?:pub(?:\([^)\n]{1,40}\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|type)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      /^(?:pub(?:\([^)\n]{1,40}\))?\s+)?(?:const|static)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/,
    ];
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const re of patterns) {
      const m = re.exec(line);
      if (m) {
        const kind = /\b(interface|type_alias)\b/.test(line)
          ? 'interface'
          : /\b(class|struct|module)\b/.test(line)
            ? 'class'
            : 'function';
        declStarts.push({ lineIdx: i, symbol: m[1], kind });
        break;
      }
    }
  }

  const defs = [];
  for (let i = 0; i < declStarts.length; i++) {
    const start = declStarts[i].lineIdx;
    const end = i + 1 < declStarts.length ? declStarts[i + 1].lineIdx - 1 : lines.length - 1;
    let trimmedEnd = end;
    while (trimmedEnd > start && lines[trimmedEnd].trim() === '') trimmedEnd--;
    const ownLines = [];
    for (let ln = start + 1; ln <= trimmedEnd + 1; ln++) {
      if (lines[ln - 1].trim() !== '') ownLines.push(ln);
    }
    if (ownLines.length) {
      defs.push({ symbol: declStarts[i].symbol, kind: declStarts[i].kind, ownLines });
    }
  }
  return defs;
}

function extractPostHogTaxonomyEntries(repo, commit, relPath, lines, surface) {
  const out = [];
  const seen = new Set();
  const entryStartRe = /^(\s{8})"(\$[a-zA-Z0-9_]+)"\s*:\s*\{\s*$/;
  for (let i = 0; i < lines.length; i++) {
    const m = entryStartRe.exec(lines[i]);
    if (!m) continue;
    const indent = m[1];
    const key = m[2];
    const closeRe = new RegExp(`^${indent}\\},?\\s*$`);
    let endIdx = i + 1;
    while (endIdx < lines.length && !closeRe.test(lines[endIdx])) endIdx++;
    if (endIdx >= lines.length) continue;
    const sym = seen.has(key) ? `${key}@L${i + 1}` : key;
    seen.add(key);
    const ownLines = [];
    for (let ln = i + 1; ln <= endIdx + 1; ln++) ownLines.push(ln);
    const sliceText = ownLines.map(ln => lines[ln - 1] ?? '').join('\n');
    out.push({
      id: `${repo}:${relPath}#${sym}`,
      repo,
      path: relPath,
      symbol: sym,
      kind: 'schema',
      surface,
      start: ownLines[0],
      end: ownLines.at(-1),
      ownLines,
      lines: ownLines.length,
      sliceText,
      pin: createDetachedPin({ commit, text: sliceText, ownLines }),
    });
    i = endIdx;
  }
  return out;
}

/**
 * Index one source file into standalone symbol definitions with exact `ownLines`
 * and detached `{ commit, code_hash, own_runs }` pins.
 */
export async function indexSourceFile({
  repo,
  commit,
  path: relPath,
  text,
  productConfig = {},
  parseAst = null,
}) {
  if (text === null || text === undefined) return [];
  const norm = normalizeLineEndings(text);
  const ext = extname(relPath).toLowerCase();
  const isPythonInit = PYTHON_INIT_RE.test(relPath);
  if (isPythonInit && !hasPythonInitDefinitions(norm)) {
    return [];
  }
  const surface = surfaceForPath(repo, relPath, productConfig);

  if (ext === '.yml' || ext === '.yaml') {
    return extractYamlTools(repo, commit, relPath, norm, surface);
  }

  const lines = norm.split('\n');
  if (repo === 'posthog' && relPath === 'posthog/taxonomy/taxonomy.py') {
    const taxEntries = extractPostHogTaxonomyEntries(repo, commit, relPath, lines, surface);
    if (taxEntries.length > 0) return taxEntries;
  }
  if ((ext === '.md' || ext === '.mdx') && isWatchedManifest(repo, relPath, productConfig, norm)) {
    const ownLines = lines.map((_, idx) => idx + 1);
    return [{
      id: `${repo}:${relPath}#<release_manifest>`,
      repo,
      path: relPath,
      symbol: '<release_manifest>',
      kind: 'release_manifest',
      surface,
      start: 1,
      end: lines.length,
      ownLines,
      lines: lines.length,
      sliceText: norm,
      pin: createDetachedPin({ commit, text: norm, ownLines }),
    }];
  }
  let rawDefs = null;
  if (typeof parseAst === 'function') {
    rawDefs = await parseAst({ repo, commit, path: relPath, ext, text: norm, lines });
  }
  if (!rawDefs) {
    rawDefs = extractHeuristicDecls(lines, ext);
  }
  if (isPythonInit) {
    rawDefs = rawDefs.filter(d => d.kind === 'function' || d.kind === 'class');
    if (!rawDefs.length) return [];
  }

  if (!rawDefs.length) {
    const nonImport = lines
      .map((t, idx) => [idx + 1, t.trim()])
      .filter(([, t]) => t && !/^(import\s|export\s+\*\s+from\s|from\s+\S+\s+import\s|use\s+|\/\/|#)/.test(t))
      .map(([ln]) => ln);
    if (!nonImport.length) return [];
    rawDefs = [{ symbol: MODULE_SYMBOL, kind: 'module', ownLines: nonImport }];
  }

  const rubyVis = ext === '.rb' ? analyzeRubyVisibility(lines) : null;
  const hogqlRegs = productConfig?.hogqlRegistrations || null;

  return rawDefs
    .filter(d => Array.isArray(d.ownLines) && d.ownLines.length > 0)
    .map(d => {
      const sliceText = d.ownLines.map(ln => lines[ln - 1] ?? '').join('\n');
      const visibility = inferSdkSymbolVisibility({
        repo,
        path: relPath,
        ext,
        symbol: d.symbol,
        kind: d.kind || 'function',
        sliceText,
        fullText: norm,
        startLine: d.ownLines[0],
        astVisibility: d.visibility,
        rubyVis,
      });
      const hogqlReg = resolveHogqlTableForDef({ repo, path: relPath, symbol: d.symbol }, hogqlRegs, rawDefs);
      return {
        id: `${repo}:${relPath}#${d.symbol}`,
        repo,
        path: relPath,
        symbol: d.symbol,
        kind: d.kind || 'function',
        surface,
        ...(visibility ? { visibility } : {}),
        ...(hogqlReg && !hogqlReg.hidden ? { hogqlTable: hogqlReg.hogqlName } : {}),
        ...(hogqlReg?.hidden ? { hogqlHidden: true } : {}),
        internalExecution: isInternalExecutionDef({
          repo,
          path: relPath,
          symbol: d.symbol,
          surface,
          visibility,
        }),
        start: d.ownLines[0],
        end: d.ownLines.at(-1),
        ownLines: d.ownLines,
        lines: d.ownLines.length,
        sliceText,
        pin: createDetachedPin({ commit, text: sliceText, ownLines: d.ownLines }),
      };
    })
    .sort((a, b) => a.start - b.start);
}

/**
 * Split oversized definitions (>500 lines) into overlapping 380-line windows and group smaller
 * definitions by file into bounded line batches for cheap extraction models.
 */
export function planSymbolBatches(defs, { batchLines = DEFAULT_BATCH_LINES } = {}) {
  const expanded = [];
  for (const d of defs) {
    if (d.lines <= MEGA_DEF_LINES) {
      expanded.push({ ...d, window: null });
      continue;
    }
    for (let start = 0; start < d.ownLines.length; start += WINDOW_LINES - WINDOW_OVERLAP) {
      const winLines = d.ownLines.slice(start, start + WINDOW_LINES);
      if (!winLines.length) break;
      const lines = normalizeLineEndings(d.sliceText).split('\n');
      const winText = lines.slice(start, start + WINDOW_LINES).join('\n');
      expanded.push({
        ...d,
        ownLines: winLines,
        lines: winLines.length,
        sliceText: winText,
        window: `${winLines[0]}-${winLines.at(-1)}`,
      });
      if (start + WINDOW_LINES >= d.ownLines.length) break;
    }
  }

  const byFile = new Map();
  for (const d of expanded) {
    const key = `${d.repo}:${d.path}`;
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push(d);
  }

  const batches = [];
  for (const [fileKey, fileDefs] of byFile.entries()) {
    let cur = [];
    let curLines = 0;
    for (const d of fileDefs) {
      if (cur.length && curLines + d.lines > batchLines) {
        batches.push({ fileKey, defs: cur, totalLines: curLines, large: curLines >= 150 });
        cur = [];
        curLines = 0;
      }
      cur.push(d);
      curLines += d.lines;
    }
    if (cur.length) {
      batches.push({ fileKey, defs: cur, totalLines: curLines, large: curLines >= 150 });
    }
  }
  return batches;
}
