#!/usr/bin/env node
// Build verified cross-product seam facts for adjacent PostHog products (AI Observability, Logs,
// Batch Exports, Workflows, Signals, HogQL/Platform Core) into a shared local SQLite FTS5 index
// (`out/seam-facts/seam-facts.sqlite`) so any tool's live docs mapper can verify cross-product claims
// without inflating the tool's own code-coverage denominator.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

import { pool, runAgy as rawRunAgy, writeSchemas } from './lib/agy.mjs';
import {
  CONTEXT_MILL_ROOT,
  resolveOutDir,
  resolveRepoDirs,
  resolveTreeSitterSearchPaths,
} from './lib/repos.mjs';
import { FACT_TYPES, PORT_DIRS, PORT_KINDS } from './lib/schema.mjs';

import { stableFactKey } from '../models/fact.mjs';
import { classifyFileExclusion, indexSourceFile } from '../tools/ast-pins.mjs';
import { closeAndCleanupFactsDb, insertFactsIntoDb, openFactsDb } from '../tools/facts-sqlite.mjs';
import { createTreeSitterAstParser } from '../tools/tree-sitter-parser.mjs';

const ROOT = CONTEXT_MILL_ROOT;
const OUT_PARENT = resolveOutDir();
const OUT_DIR = join(OUT_PARENT, 'seam-facts');
const SURVEYS_OUTLINE_DIR = resolve(
  process.env.DOCS_IA_SURVEYS_OUTLINE_DIR ||
    join(process.env.DOCS_IA_SURVEYS_ROOT || join(OUT_PARENT, 'surveys', 'docmap-root'), 'outline', 'surveys')
);

const REPO_DIRS = resolveRepoDirs();

export const CANON_SURFACE = {
  UI: 'ui',
  API: 'api',
  MCP: 'mcp',
  TS: 'sdk:typescript',
  WEB: 'sdk:web',
  RN: 'sdk:react-native',
  IOS: 'sdk:ios',
  AND: 'sdk:android',
  FLT: 'sdk:flutter',
  PY: 'sdk:python',
  RS: 'sdk:rust',
  GO: 'sdk:go',
  RB: 'sdk:ruby',
  PHP: 'sdk:php',
  CS: 'sdk:dotnet',
  JAVA: 'sdk:java',
  ALL: 'all',
};

const SEAM_SPECS = [
  {
    slug: 'ai-observability',
    name: 'AI Observability (adjacent seam)',
    seedCacheDirs: [join(OUT_PARENT, 'live-coverage-ai-observability', 'cache-facts')],
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/ai_observability/backend/ai_event_limits.py',
          'products/ai_observability/backend/ai_event_lookup.py',
          'products/ai_observability/backend/dataset_limits.py',
          'products/ai_observability/backend/dataset_retention.py',
          'products/ai_observability/backend/api',
          'services/mcp/src/tools/generated/ai_observability.ts',
          'posthog/hogql/database/schema/ai_events.py',
        ],
      },
      { repo: 'posthog-js', prefixes: ['packages/ai/src'] },
      { repo: 'posthog-python', prefixes: ['posthog/ai'] },
    ],
  },
  {
    slug: 'logs',
    name: 'Logs (adjacent seam)',
    seedCacheDirs: [join(OUT_PARENT, 'live-coverage-logs', 'cache-facts')],
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/logs/backend/api.py',
          'products/logs/backend/logs_query_runner.py',
          'products/logs/backend/retention.py',
          'products/logs/backend/models.py',
          'products/logs/mcp/tools.yaml',
          'rust/capture-logs/src/endpoints',
          'frontend/src/scenes/settings/environment/LogsCaptureSettings.tsx',
          'services/mcp/src/tools/generated/logs.ts',
          'posthog/hogql/database/schema/logs.py',
          'posthog/hogql/database/schema/spans.py',
        ],
      },
      { repo: 'posthog-js', prefixes: ['packages/core/src/logs', 'packages/react-native/src/logs-defaults.ts'] },
      { repo: 'posthog-ios', prefixes: ['PostHog/Logs'] },
      { repo: 'posthog-android', prefixes: ['posthog/src/main/java/com/posthog/logs'] },
      { repo: 'posthog-flutter', prefixes: ['posthog_flutter/lib/src/logs'] },
      { repo: 'posthog-ruby', prefixes: ['posthog-rails/lib/posthog/rails/logs'] },
    ],
  },
  {
    slug: 'batch-exports',
    name: 'Batch Exports (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/batch_exports/backend/service.py',
          'products/batch_exports/backend/routes.py',
          'products/batch_exports/backend/api',
        ],
      },
    ],
  },
  {
    slug: 'workflows',
    name: 'Workflows & Messaging (adjacent seam)',
    seedCacheDirs: [join(OUT_PARENT, 'live-coverage-workflows', 'cache-facts')],
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/workflows/backend/models',
          'products/workflows/backend/routes.py',
          'products/workflows/backend/services',
          'products/workflows/mcp/tools.yaml',
          'products/messaging/backend/facade',
          'products/messaging/mcp/tools.yaml',
          'services/mcp/src/tools/generated/workflows.ts',
          'services/mcp/src/tools/generated/messaging.ts',
          'services/mcp/src/tools/generated/email_templates.ts',
        ],
      },
      { repo: 'posthog-js', prefixes: ['packages/node/src/emails', 'packages/react-native-plugin/src/index.tsx'] },
      { repo: 'posthog-python', prefixes: ['posthog/emails.py'] },
      { repo: 'posthog-ios', prefixes: ['PostHog/PushNotifications'] },
      {
        repo: 'posthog-android',
        prefixes: [
          'posthog-android/src/main/java/com/posthog/android/internal/PostHogPushSubscriptionIntegration.kt',
          'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionManager.kt',
        ],
      },
    ],
  },
  {
    slug: 'signals',
    name: 'Signals (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/signals/backend/contracts.py',
          'products/signals/backend/constants.py',
          'products/signals/backend/billing.py',
          'products/signals/backend/daily_limit.py',
        ],
      },
    ],
  },
  {
    slug: 'platform-core',
    name: 'Platform Core (HogQL, Query API, AI Consent)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'posthog/hogql/database/schema/query_log_archive.py',
          'posthog/api/query.py',
          'posthog/api/organization.py',
        ],
      },
    ],
  },
  {
    slug: 'surveys',
    name: 'Surveys & @posthog/react useThumbSurvey (adjacent seam)',
    seedOutlineDir: SURVEYS_OUTLINE_DIR,
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'posthog/api/survey.py',
          'frontend/src/scenes/surveys/quick-create',
          'services/mcp/src/tools/generated/surveys.ts',
        ],
      },
      {
        repo: 'posthog-js',
        prefixes: [
          'packages/react/src/hooks/useThumbSurvey.ts',
          'packages/react/src/surveys',
          'packages/browser/src/posthog-surveys-types.ts',
        ],
      },
    ],
  },
  {
    slug: 'posthog-ai',
    name: 'PostHog AI / Max ee/hogai (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'ee/hogai/api',
          'ee/hogai/core/agent_modes',
          'ee/hogai/llm_traces_summaries',
          'ee/hogai/tools/search_traces.py',
          'ee/hogai/tools/read_data/tool.py',
          'ee/hogai/tools/execute_sql/tool.py',
          'ee/hogai/tools/create_insight.py',
          'ee/hogai/chat_agent/mode_manager.py',
          'ee/hogai/chat_agent/slash_commands',
          'services/mcp/src/tools/generated/posthog_ai.ts',
        ],
      },
    ],
  },
  {
    slug: 'self-driving',
    name: 'Self-Driving Product / Scouts & Inbox (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/signals/backend/enums.py',
          'products/signals/backend/first_report_scout.py',
          'products/signals/backend/inbox_status.py',
          'products/signals/backend/scout_harness/config_registry.py',
          'products/signals/backend/scout_harness/limits.py',
          'products/signals/backend/scout_harness/team_limits.py',
          'products/signals/backend/scout_harness/runner.py',
          'products/signals/backend/scout_harness/slack_delivery.py',
          'products/signals/backend/temporal/agentic/scout_coordinator.py',
          'products/inbox/manifest.tsx',
          'services/mcp/src/tools/generated/signals.ts',
          'services/mcp/src/tools/generated/tasks.ts',
        ],
      },
    ],
  },
  {
    slug: 'error-tracking',
    name: 'Error Tracking & Exception Capture (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/error_tracking/backend/facade/api.py',
          'products/error_tracking/backend/facade/alerts.py',
          'products/error_tracking/backend/facade/issues.py',
          'products/error_tracking/backend/facade/query_utils.py',
          'products/error_tracking/frontend/components/EventsTable/EventActions.tsx',
          'products/error_tracking/mcp/tools.yaml',
          'services/mcp/src/tools/generated/error_tracking.ts',
          'services/mcp/src/tools/generated/error_tracking_alerts.ts',
        ],
      },
      {
        repo: 'posthog-js',
        prefixes: [
          'packages/node/src/extensions/error-tracking',
          'packages/browser/src/entrypoints/exception-autocapture.ts',
        ],
      },
      {
        repo: 'posthog-python',
        prefixes: ['posthog/exception_capture.py'],
      },
    ],
  },
  {
    slug: 'session-replay',
    name: 'Session Replay & Recording Linking (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'posthog/hogql/database/schema/session_replay_events.py',
          'posthog/session_recordings/models/session_recording.py',
          'frontend/src/scenes/session-recordings/player/inspector/components/AIEventItems.tsx',
          'frontend/src/scenes/session-recordings/player/inspector/components/ItemEvent.tsx',
          'services/mcp/src/tools/generated/replay.ts',
        ],
      },
      {
        repo: 'posthog-js',
        prefixes: [
          'packages/browser/src/extensions/replay/session-recording.ts',
          'packages/browser/src/sessionid.ts',
        ],
      },
      {
        repo: 'posthog-python',
        prefixes: ['posthog/contexts.py'],
      },
    ],
  },
  {
    slug: 'tracing',
    name: 'Distributed Tracing & tracing_headers (adjacent seam)',
    seedCacheDirs: [join(OUT_PARENT, 'live-coverage-tracing', 'cache-facts')],
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/tracing',
          'services/mcp/src/tools/generated/tracing.ts',
          'services/mcp/src/hono/guidance/rules/tracing.ts',
          'rust/capture/src/otel',
        ],
      },
      {
        repo: 'posthog-js',
        prefixes: [
          'packages/core/src/traces',
          'packages/core/src/tracing-headers.ts',
          'packages/node/src/entrypoints/otel.ts',
          'packages/node/src/extensions/express.ts',
          'packages/node/src/extensions/tracing-headers.ts',
          'packages/node/src/extensions/error-tracking/trace-context.ts',
          'packages/next/src/otel.ts',
          'packages/next/src/shared/tracing-headers.ts',
          'packages/browser/src/entrypoints/tracing-headers.ts',
          'packages/browser/src/extensions/tracing-headers.ts',
          'packages/browser/src/extensions/tracing-headers-types.ts',
        ],
      },
      {
        repo: 'posthog-python',
        prefixes: [
          'posthog/tracing',
          'posthog/integrations/otel.py',
          'posthog/integrations/_tracing_headers.py',
        ],
      },
      { repo: 'posthog-go', prefixes: ['otel'] },
      { repo: 'posthog-ruby', prefixes: ['lib/posthog/otel', 'posthog-rails/lib/posthog/rails/tracing_headers.rb'] },
      { repo: 'posthog-php', prefixes: ['lib/Internal/SpanContext.php', 'lib/OpenTelemetry/ContextSpanProcessor.php'] },
      { repo: 'posthog-dotnet', prefixes: ['src/PostHog.AspNetCore/Tracing'] },
    ],
  },
  {
    slug: 'alerts',
    name: 'Alerts & Platform Alerting (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/alerts/backend/facade',
          'products/alerts/backend/logic/destination_configs.py',
          'products/alerts/backend/logic/destinations.py',
          'products/alerts/backend/logic/alert_validation.py',
          'products/alerts/backend/models/alert.py',
          'products/alerts/backend/presentation/views',
          'products/alerts/backend/routes.py',
          'products/alerts/mcp/tools.yaml',
          'services/mcp/src/tools/generated/alerts.ts',
          'services/mcp/src/tools/generated/alerts_platform.ts',
        ],
      },
    ],
  },
  {
    slug: 'replay-vision',
    name: 'Replay Vision (adjacent seam)',
    seedCacheDirs: [join(OUT_PARENT, 'live-coverage-replay-vision', 'cache-facts')],
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/replay_vision',
          'services/mcp/src/tools/generated/replay_vision.ts',
        ],
      },
    ],
  },
  {
    slug: 'support',
    name: 'Support & Conversations (adjacent seam)',
    seedCacheDirs: [join(OUT_PARENT, 'live-coverage-support', 'cache-facts')],
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/conversations',
          'services/mcp/src/tools/generated/conversations.ts',
        ],
      },
      {
        repo: 'posthog-js',
        prefixes: [
          'packages/browser/src/entrypoints/conversations.ts',
          'packages/browser/src/extensions/conversations',
          'packages/browser/src/posthog-conversations-types.ts',
        ],
      },
    ],
  },
  {
    slug: 'integrations',
    name: 'Integrations, Channels, Email Domains & Push Token Import (adjacent seam)',
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'posthog/api/integration.py',
          'posthog/api/integration_domain_serializers.py',
          'posthog/api/integration_email_status_serializers.py',
          'posthog/api/integration_push_tokens.py',
          'posthog/integrations/contracts.py',
          'posthog/integrations/enums.py',
          'posthog/integrations/kinds_generated.py',
          'posthog/integrations/source_kinds.py',
          'products/integrations/mcp/tools.yaml',
          'services/mcp/src/tools/generated/integrations.ts',
        ],
      },
    ],
  },
];

async function runAgy(opts, maxRetries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await rawRunAgy(opts);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      if (attempt < maxRetries && /500|502|503|504|429|ECONNRESET|ETIMEDOUT|fetch|Eligibility|timeout|timed out/i.test(msg)) {
        await new Promise(r => setTimeout(r, 2000 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function getOriginHead(repo) {
  const dir = REPO_DIRS[repo];
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'HEAD']) {
    try {
      return execFileSync('git', ['-C', dir, 'rev-parse', '--verify', ref], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {}
  }
  throw new Error(`Unable to resolve commit for ${repo}`);
}

function listTreeFiles(repo, commit, prefixes) {
  const dir = REPO_DIRS[repo];
  const out = [];
  for (const prefix of prefixes) {
    const clean = prefix.replace(/\/+$/, '');
    try {
      const raw = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', commit, clean], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      });
      for (const line of raw.split('\n')) {
        const p = line.trim();
        if (p) out.push(p);
      }
    } catch {}
  }
  return [...new Set(out)].sort();
}

function readGitFile(repo, commit, relPath) {
  try {
    return execFileSync('git', ['-C', REPO_DIRS[repo], 'show', `${commit}:${relPath}`], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function expandWindowDefs(defs, windowLines = 320, overlap = 20) {
  const out = [];
  for (const d of defs) {
    const splitLines = String(d.sliceText || '').split('\n');
    if (splitLines.length <= windowLines) {
      out.push({ ...d, promptSlice: d.sliceText, windowTag: '' });
      continue;
    }
    for (let s = 0; s < splitLines.length; s += windowLines - overlap) {
      const chunk = splitLines.slice(s, s + windowLines).join('\n');
      out.push({ ...d, promptSlice: chunk, windowTag: ` [lines ${s + 1}-${Math.min(splitLines.length, s + windowLines)}]` });
      if (s + windowLines >= splitLines.length) break;
    }
  }
  return out;
}

function batchDefinitions(defs, maxLines = 560, maxDefs = 40) {
  const expanded = expandWindowDefs(defs);
  const batches = [];
  let cur = null;
  for (const d of expanded) {
    const eff = d.promptSlice.split('\n').length;
    if (!cur || cur.lines + eff > maxLines || cur.defs.length >= maxDefs || cur.repo !== d.repo) {
      cur = { id: `b${batches.length}`, repo: d.repo, defs: [], lines: 0 };
      batches.push(cur);
    }
    cur.defs.push(d);
    cur.lines += eff;
  }
  return batches;
}

const EXTRACT_SCHEMA = {
  type: 'object',
  required: ['facts'],
  properties: {
    facts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['def', 'type', 'claim', 'quote'],
        properties: {
          def: { type: 'string' },
          type: { type: 'string', enum: FACT_TYPES },
          claim: { type: 'string' },
          quote: { type: 'string' },
          port: {
            type: 'object',
            required: ['kind', 'dir', 'key'],
            properties: {
              kind: { type: 'string', enum: PORT_KINDS },
              dir: { type: 'string', enum: PORT_DIRS },
              key: { type: 'string' },
            },
          },
        },
      },
    },
  },
};

function loadOutlineSeedFacts(outlineDir) {
  if (!outlineDir || !existsSync(outlineDir)) return [];
  const toolPath = join(outlineDir, 'tool.yml');
  if (!existsSync(toolPath)) return [];
  const out = [];
  const seenCode = new Set();
  const toolDoc = yaml.load(readFileSync(toolPath, 'utf8')) || {};
  for (const chKey of toolDoc.chapters || []) {
    const chPath = join(outlineDir, `${chKey}.yml`);
    if (!existsSync(chPath)) continue;
    const chDoc = yaml.load(readFileSync(chPath, 'utf8')) || {};
    for (const sec of chDoc.sections || []) {
      for (const ref of sec.refs || []) {
        const code = ref.code || '';
        if (code && seenCode.has(code)) continue;
        if (code) seenCode.add(code);
        const def = `${ref.repo || ''}:${ref.path || ''}#${ref.symbol || ''}`;
        const pinParts = String(ref.pin || '').split('-');
        const pin =
          pinParts.length >= 2
            ? { commit: pinParts[0], code_hash: pinParts.slice(1).join('-') }
            : ref.pin || '';
        out.push({
          factCode: code,
          def,
          repo: ref.repo || '',
          path: ref.path || '',
          symbol: ref.symbol || '',
          surface: ref.surface || 'API',
          type: ref.claim_type || 'fact',
          claim: String(ref.claim || '').trim(),
          quote: String(ref.quote || '').trim(),
          port: ref.port || null,
          pin,
          lines: Array.isArray(ref.lines) ? ref.lines.filter(Boolean).join('-') : String(ref.lines || ''),
        });
      }
    }
  }
  return out;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const schemas = writeSchemas(OUT_DIR, { extract: EXTRACT_SCHEMA });
  const tsRes = await createTreeSitterAstParser({
    moduleSearchPaths: resolveTreeSitterSearchPaths(),
  });
  const parseAst = tsRes.available ? tsRes.parseAst : null;
  const commits = {};
  for (const repo of Object.keys(REPO_DIRS)) {
    if (existsSync(REPO_DIRS[repo])) commits[repo] = getOriginHead(repo);
  }

  const sqlitePath = join(OUT_DIR, 'seam-facts.sqlite');
  const db = openFactsDb(sqlitePath, { reset: true });
  const manifest = { commits, seams: {} };

  for (const seam of SEAM_SPECS) {
    const seamDir = join(OUT_DIR, seam.slug);
    const cacheDir = join(seamDir, 'cache-facts');
    mkdirSync(cacheDir, { recursive: true });

    const allDefs = [];
    for (const { repo, prefixes } of seam.repoScopes) {
      const commit = commits[repo];
      if (!commit) continue;
      const files = listTreeFiles(repo, commit, prefixes).filter(
        p =>
          /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|rb|php|cs|java|swift|kt|dart|yml|yaml)$/i.test(p) &&
          !/(?:^|\/)test_[^/]+\.py$|_test\.py$|_test\.go$|_test\.rs$|_tests\.rs$|_test\.dart$|Test\.swift$|Tests\.swift$|Test\.kt$|Tests\.kt$|\/PostHogTests|\/PostHogExample|test-helpers\.ts$|testFixtures\.ts$/i.test(p)
      );
      for (const relPath of files) {
        const text = readGitFile(repo, commit, relPath);
        if (text === null) continue;
        const ex = classifyFileExclusion(repo, relPath, { code: seam.slug.toUpperCase() });
        if (ex.excluded) continue;
        const defs = await indexSourceFile({ repo, commit, path: relPath, text, parseAst });
        for (const d of defs) {
          if (d.symbol && /^_[a-z]/.test(d.symbol) && !/^__(init|call)__$/.test(d.symbol)) continue;
          if (repo === 'posthog' && ['interface', 'type_alias'].includes(d.kind)) continue;
          if (repo === 'posthog' && /^products\/[^/]+\/backend\/(?:llm|temporal|admin|apps|management\/commands)\//i.test(d.path)) continue;
          allDefs.push(d);
        }
      }
    }

    const cachedByDefHash = new Map();
    const cachedByDefId = new Map();
    const registerCachedFact = f => {
      if (!f?.def || !f?.quote) return;
      const hk = `${f.def}::${f.pin?.code_hash || ''}`;
      if (!cachedByDefHash.has(hk)) cachedByDefHash.set(hk, []);
      cachedByDefHash.get(hk).push(f);
      if (!cachedByDefId.has(f.def)) cachedByDefId.set(f.def, []);
      cachedByDefId.get(f.def).push(f);
    };

    const existingFactsFile = join(seamDir, 'facts.json');
    if (existsSync(existingFactsFile)) {
      try {
        for (const f of JSON.parse(readFileSync(existingFactsFile, 'utf8'))) registerCachedFact(f);
      } catch {}
    }
    for (const dir of [cacheDir, ...(seam.seedCacheDirs || [])]) {
      if (!existsSync(dir)) continue;
      for (const fn of readdirSync(dir).filter(x => x.endsWith('.json')).sort()) {
        try {
          const payload = JSON.parse(readFileSync(join(dir, fn), 'utf8'));
          for (const f of payload.verified || []) registerCachedFact(f);
        } catch {}
      }
    }

    const outlineSeedFacts = loadOutlineSeedFacts(seam.seedOutlineDir);
    for (const f of outlineSeedFacts) registerCachedFact(f);

    const reused = [];
    const toExtract = [];
    for (const d of allDefs) {
      const exactHit = cachedByDefHash.get(`${d.id}::${d.pin.code_hash}`) || [];
      const fallbackHit = exactHit.length > 0 ? exactHit : (cachedByDefId.get(d.id) || []);
      const valid = fallbackHit.filter(f => d.sliceText.includes(f.quote));
      if (valid.length > 0) {
        for (const f of valid) reused.push({ ...f, pin: { ...d.pin }, lines: `${d.start}-${d.end}` });
      } else {
        toExtract.push(d);
      }
    }

    const defById = new Map(allDefs.map(d => [d.id, d]));
    const batches = batchDefinitions(toExtract);
    console.log(`[seam:${seam.slug}] defs=${allDefs.length} outlineSeed=${outlineSeedFacts.length} reused=${reused.length} extracting=${toExtract.length} (${batches.length} batches)`);
    let done = 0;
    const extracted = await pool(batches, 10, async batch => {
      const sig = createHash('sha256')
        .update(JSON.stringify(batch.defs.map(d => [d.id, d.pin.code_hash, d.windowTag])))
        .digest('hex')
        .slice(0, 16);
      const cf = join(cacheDir, `${batch.id}-${sig}.json`);
      if (existsSync(cf)) {
        done++;
        return JSON.parse(readFileSync(cf, 'utf8'));
      }
      const blocks = batch.defs
        .map(d => `### DEF: ${d.id} (surface=${d.surface}, kind=${d.kind}, ${d.lines} lines${d.windowTag})\n${String(d.promptSlice || '').replace(/\u0000/g, '')}`)
        .join('\n\n');
      const prompt = [
        `Extract all externally observable customer, SDK, API, HogQL, MCP, or platform behaviors for PostHog ${seam.name} from the definitions below.`,
        `Return ONLY raw JSON matching the schema. Do NOT call any tools.`,
        `Rules:`,
        `1. State exact option names, event names (e.g. $ai_trace_id, $ai_generation, $ai_total_cost_usd, $survey_response, $exception), ClickHouse/HogQL table schemas and column encodings, React hooks/props/return fields, limits, defaults, HTTP routes, headers (e.g. X-POSTHOG-SESSION-ID), MCP tool names, and permissions/consent gates.`,
        `2. \`def\` MUST match an exact "### DEF: ..." ID below.`,
        `3. \`quote\` MUST be a single verbatim line >=8 chars copied directly from that definition.`,
        `4. Extract ALL distinct public contracts (1 to 10 crisp facts per definition depending on size). Skip internal boilerplate.`,
        ``,
        blocks,
      ].join('\n');
      const res = await runAgy({
        prompt,
        model: 'gemini-4-hydrogen',
        effort: 'medium',
        schemaPath: schemas.extract,
        cwd: ROOT,
        timeoutMs: 180_000,
      });
      const verified = [];
      for (const f of res.data?.facts || []) {
        const d = defById.get(f.def);
        if (!d) continue;
        const q = String(f.quote || '').trim();
        if (!q || q.length < 8 || q.includes('\n')) continue;
        if (!d.sliceText.includes(f.quote) && !d.sliceText.includes(q)) continue;
        verified.push({
          def: d.id,
          repo: d.repo,
          path: d.path,
          symbol: d.symbol,
          surface: d.surface,
          type: f.type || 'fact',
          claim: String(f.claim || '').trim(),
          quote: d.sliceText.includes(f.quote) ? f.quote : q,
          port: f.port || null,
          pin: { ...d.pin },
          lines: `${d.start}-${d.end}`,
        });
      }
      const payload = { batchId: batch.id, verified };
      writeFileSync(cf, JSON.stringify(payload, null, 2));
      done++;
      if (done % 10 === 0 || done === batches.length) console.log(`  [seam:${seam.slug}] batches ${done}/${batches.length}`);
      return payload;
    });

    const seen = new Set();
    const seamFacts = [];
    for (const f of [...outlineSeedFacts, ...reused, ...extracted.flatMap(b => b.verified)]) {
      const leafKey = stableFactKey({ surface: f.surface, defId: f.def, factType: f.type, quote: f.quote });
      if (seen.has(leafKey)) continue;
      seen.add(leafKey);
      const preservedCode = f.factCode && /^SV-/.test(f.factCode) ? f.factCode : null;
      seamFacts.push({
        ...f,
        leafKey,
        factCode: preservedCode || `${seam.slug.toUpperCase()}-${f.surface}-F-${String(seamFacts.length + 1).padStart(5, '0')}`,
      });
    }
    seamFacts.sort((a, b) => a.leafKey.localeCompare(b.leafKey));
    seamFacts.forEach((f, idx) => { f._idx = idx; });
    writeFileSync(join(seamDir, 'facts.json'), JSON.stringify(seamFacts, null, 2));
    insertFactsIntoDb(db, seam.slug, seamFacts);
    manifest.seams[seam.slug] = { facts: seamFacts.length, defs: allDefs.length, ...(outlineSeedFacts.length ? { outlineSeedFacts: outlineSeedFacts.length } : {}) };
    console.log(`  [seam:${seam.slug}] DONE: ${seamFacts.length} verified facts`);
  }

  closeAndCleanupFactsDb(db, sqlitePath, { removeFiles: false });
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`\nBuilt shared seam SQLite index: ${sqlitePath}`);
  console.log(JSON.stringify(manifest.seams, null, 2));
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
