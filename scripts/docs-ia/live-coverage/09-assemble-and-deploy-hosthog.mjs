#!/usr/bin/env node
// Assemble the multi-tool PostHog 3000 Docs Coverage Leaderboard,
// render via `scripts/facts/clean-run.js`, verify 0 problems + Surveys PR citation parity,
// and optionally publish to `https://docs-coverage.hosthog.dev` via HostHog MCP (`--deploy`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

import { closeAndCleanupFactsDb, exportFactsFromDb, insertFactsIntoDb, openFactsDb } from '../tools/facts-sqlite.mjs';
import { buildCleanRun, describeRun } from '../../facts/clean-run.js';
import { verifyProductProcedures } from './08c-synthesize-procedures.mjs';
import { resolveLocalRepos, resolveOutDir } from './lib/repos.mjs';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

const OUT_PARENT = resolveOutDir();
const SURVEYS_ROOT = resolve(process.env.DOCS_IA_SURVEYS_ROOT || join(OUT_PARENT, 'surveys', 'docmap-root'));
const COMBINED_ROOT = resolve(process.env.DOCS_IA_COMBINED_ROOT || join(OUT_PARENT, 'combined-root'));
const SITE_OUT_DIR = resolve(process.env.DOCS_IA_SITE_OUT_DIR || join(OUT_PARENT, 'site'));
const HOSTHOG_MCP = process.env.HOSTHOG_MCP_URL || 'https://hosthog-api-prod-us.hedgehog-kitefin.ts.net/mcp';
const SLUG = process.env.HOSTHOG_SITE_SLUG || 'docs-coverage';

const LOCAL_REPOS = resolveLocalRepos();

const TOOL_FRESHNESS_SCOPES = {
  surveys: {
    posthog: ['products/surveys', 'posthog/api/survey.py', 'posthog/models/surveys'],
    'posthog-js': ['packages/browser/src/extensions/surveys'],
    'posthog-ios': ['PostHog/Surveys'],
    'posthog-android': ['posthog-android/src/main/java/com/posthog/android/surveys'],
    'posthog-flutter': ['lib/src/surveys'],
    'posthog-com': ['contents/docs/surveys'],
  },
  endpoints: {
    posthog: ['products/endpoints', 'services/mcp/src/tools/generated/endpoints.ts'],
    'posthog-com': ['contents/docs/endpoints'],
  },
  'business-knowledge': {
    posthog: ['products/business_knowledge', 'services/mcp/src/tools/generated/business_knowledge.ts'],
    'posthog-com': ['contents/docs/business-knowledge'],
  },
  'mcp-analytics': {
    posthog: ['products/mcp_analytics'],
    'posthog-js': ['packages/mcp/src', 'packages/browser/src/extensions/webmcp.ts'],
    'posthog-python': ['posthog/mcp'],
    'posthog-rs': ['src/mcp'],
    'posthog-go': ['posthogmcp', 'posthogmcpgo', 'posthogmcpsdk'],
    'posthog-ruby': ['lib/posthog/mcp.rb', 'lib/posthog/mcp'],
    'posthog-com': ['contents/docs/mcp-analytics'],
  },
  support: {
    posthog: ['products/conversations', 'services/mcp/src/tools/generated/conversations.ts'],
    'posthog-js': ['packages/browser/src/entrypoints/conversations.ts', 'packages/browser/src/extensions/conversations', 'packages/browser/src/posthog-conversations-types.ts'],
    'posthog-com': ['contents/docs/support'],
  },
  'replay-vision': {
    posthog: ['products/replay_vision', 'services/mcp/src/tools/generated/replay_vision.ts'],
    'posthog-com': ['contents/docs/replay-vision'],
  },
  tracing: {
    posthog: ['products/tracing', 'services/mcp/src/tools/generated/tracing.ts', 'services/mcp/src/hono/guidance/rules/tracing.ts', 'rust/capture/src/otel'],
    'posthog-js': ['packages/core/src/traces', 'packages/core/src/tracing-headers.ts', 'packages/node/src/entrypoints/otel.ts', 'packages/node/src/extensions/express.ts', 'packages/node/src/extensions/tracing-headers.ts', 'packages/node/src/extensions/error-tracking/trace-context.ts', 'packages/next/src/otel.ts', 'packages/next/src/shared/tracing-headers.ts', 'packages/browser/src/entrypoints/tracing-headers.ts', 'packages/browser/src/extensions/tracing-headers.ts', 'packages/browser/src/extensions/tracing-headers-types.ts'],
    'posthog-python': ['posthog/tracing', 'posthog/integrations/otel.py', 'posthog/integrations/_tracing_headers.py'],
    'posthog-go': ['otel'],
    'posthog-ruby': ['lib/posthog/otel', 'posthog-rails/lib/posthog/rails/tracing_headers.rb'],
    'posthog-php': ['lib/Internal/SpanContext.php', 'lib/OpenTelemetry/ContextSpanProcessor.php'],
    'posthog-dotnet': ['src/PostHog.AspNetCore/Tracing'],
    'posthog-com': ['contents/docs/distributed-tracing'],
  },
  'ai-observability': {
    posthog: [
      'products/ai_observability',
      'services/mcp/src/tools/generated/ai_observability.ts',
      'posthog/hogql/database/schema/ai_events.py',
      'nodejs/src/ingestion/pipelines/ai',
      'rust/capture/src/ai_endpoint.rs',
      'rust/capture/src/ai_event_limits.rs',
      'rust/capture/src/ai_event_size_caps.rs',
      'rust/capture/src/ai_rejection.rs',
      'rust/capture/src/otel',
      'rust/capture/src/events/ai_byte_limit.rs',
      'posthog/temporal/ai_observability/trace_clustering',
      'posthog/rate_limit.py',
    ],
    'posthog-js': ['packages/ai/src', 'packages/node/src/ai-capture'],
    'posthog-python': ['posthog/ai', 'posthog/client.py'],
    'posthog-go': ['ai/evaluations'],
    'posthog-dotnet': ['src/PostHog.AI'],
    'posthog-com': ['contents/docs/ai-observability', 'contents/docs/ai-evals', 'contents/docs/prompt-management'],
  },
  logs: {
    posthog: [
      'products/logs',
      'rust/logs-ingestion',
      'rust/capture-logs',
      'frontend/src/scenes/settings/environment/LogsCaptureSettings.tsx',
      'services/mcp/src/tools/generated/logs.ts',
      'services/mcp/src/hono/guidance/rules/logs.ts',
      'posthog/hogql/database/schema/logs.py',
      'posthog/hogql/database/schema/spans.py',
    ],
    'posthog-js': [
      'packages/core/src/logs',
      'packages/browser/src/entrypoints/logs.ts',
      'packages/browser/src/logs-defaults.ts',
      'packages/browser/src/logs-types.ts',
      'packages/browser/src/posthog-logs.ts',
      'packages/browser-common/src/console-logs.ts',
      'packages/browser-common/src/logs-config.ts',
      'packages/browser-common/src/logs-types.ts',
      'packages/browser-common/src/logs.ts',
      'packages/node/src/logs-config.ts',
      'packages/react-native/src/logs-defaults.ts',
      'packages/react-native/src/posthog-rn.ts',
      'packages/react-native/src/types.ts',
    ],
    'posthog-ios': ['PostHog/Logs', 'PostHog/PostHogSDK.swift', 'PostHog/PostHogConfig.swift'],
    'posthog-android': [
      'posthog/src/main/java/com/posthog/logs',
      'posthog/src/main/java/com/posthog/internal/logs',
      'posthog/src/main/java/com/posthog/PostHog.kt',
      'posthog/src/main/java/com/posthog/PostHogConfig.kt',
      'posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt',
    ],
    'posthog-flutter': [
      'posthog_flutter/lib/src/logs',
      'posthog_flutter/lib/src/posthog.dart',
      'posthog_flutter/lib/src/posthog_config.dart',
    ],
    'posthog-ruby': ['posthog-rails/lib/posthog/rails/logs'],
    'posthog-com': ['contents/docs/logs'],
  },
  workflows: {
    posthog: [
      'products/workflows',
      'products/messaging',
      'products/cdp/backend/flag_gated_templates.py',
      'nodejs/src/cdp',
      'posthog/api/integration.py',
      'posthog/hogql/database/schema/hog_invocation_results.py',
      'posthog/hogql/database/schema/app_metrics2.py',
      'posthog/hogql/database/schema/log_entries.py',
      'posthog/taxonomy/taxonomy.py',
      'services/mcp/src/tools/generated/workflows.ts',
      'services/mcp/src/tools/generated/workflow_email_log.ts',
      'services/mcp/src/tools/generated/transactional_email_log.ts',
      'services/mcp/src/tools/generated/messaging.ts',
      'services/mcp/src/tools/generated/email_templates.ts',
    ],
    'posthog-js': [
      'packages/node/src/emails',
      'packages/node/src/client.ts',
      'packages/react-native/src/posthog-rn.ts',
      'packages/react-native/src/types.ts',
      'packages/react-native-plugin/src/index.tsx',
      'packages/react-native-plugin/ios/PosthogReactNativePlugin.swift',
      'packages/react-native-plugin/android/src/main/java/com/posthogreactnativeplugin/PosthogReactNativePluginModule.kt',
    ],
    'posthog-python': ['posthog/emails.py'],
    'posthog-ruby': ['lib/posthog/emails.rb', 'lib/posthog/email_attachments.rb', 'lib/posthog/email_error.rb'],
    'posthog-go': ['emails.go', 'emails_attachments.go', 'emails_error.go'],
    'posthog-php': ['lib/Emails.php', 'lib/EmailError.php', 'lib/EmailStatus.php', 'lib/EmailWarning.php', 'lib/SendEmailResult.php'],
    'posthog-dotnet': ['src/PostHog/Emails'],
    'posthog-rs': ['src/emails'],
    'posthog-elixir': ['lib/posthog/emails.ex', 'lib/posthog/emails', 'lib/posthog/config_schema.ex'],
    'posthog-ios': ['PostHog/PushNotifications', 'PostHog/PostHogSDK.swift', 'PostHog/PostHogConfig.swift'],
    'posthog-android': [
      'posthog-android/src/main/java/com/posthog/android/PostHogAndroid.kt',
      'posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt',
      'posthog-android/src/main/java/com/posthog/android/internal/PostHogPushSubscriptionIntegration.kt',
      'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionManager.kt',
      'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionReceiver.kt',
      'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionRequest.kt',
      'posthog/src/main/java/com/posthog/PostHog.kt',
      'posthog/src/main/java/com/posthog/PostHogConfig.kt',
    ],
    'posthog-flutter': [
      'posthog_flutter/lib/src/posthog.dart',
      'posthog_flutter/lib/src/posthog_config.dart',
      'posthog_flutter/android/src/main/kotlin/com/posthog/flutter/PosthogFlutterPlugin.kt',
      'posthog_flutter/darwin/posthog_flutter/Sources/posthog_flutter/PosthogFlutterPlugin.swift',
    ],
    'posthog-com': ['contents/docs/workflows'],
  },
};

function computeFreshnessByTool(combinedRoot, reposDoc, skipFetch = false) {
  if (!skipFetch) {
    for (const [repo, info] of Object.entries(LOCAL_REPOS)) {
      if (!existsSync(info.dir)) continue;
      try {
        execFileSync('git', ['-C', info.dir, 'fetch', '--quiet', 'origin', info.branch], { stdio: 'ignore', timeout: 25_000 });
      } catch {}
    }
  }
  const checkedAt = new Date().toISOString();
  const dataDir = join(combinedRoot, 'data');
  for (const [slug, scopeMap] of Object.entries(TOOL_FRESHNESS_SCOPES)) {
    const reachPath = join(dataDir, `${slug}.reach.json`);
    if (!existsSync(reachPath)) continue;
    const reach = JSON.parse(readFileSync(reachPath, 'utf8'));
    let scopedTotal = 0;
    let repoTotal = 0;
    const byRepo = [];
    for (const [repo, paths] of Object.entries(scopeMap)) {
      const info = LOCAL_REPOS[repo];
      if (!info || !existsSync(info.dir)) continue;
      const rawPin = reach.pins?.[repo] ?? reposDoc?.[repo]?.commit;
      const pinned = typeof rawPin === 'string' ? rawPin : rawPin?.commit;
      if (!pinned) continue;
      let head = null;
      for (const ref of ['origin/HEAD', `origin/${info.branch}`, 'origin/main', 'origin/master', 'HEAD']) {
        try {
          head = execFileSync('git', ['-C', info.dir, 'rev-parse', '--verify', ref], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
          if (head) break;
        } catch {}
      }
      if (!head) continue;
      try {
        const behind = Number(execFileSync('git', ['-C', info.dir, 'rev-list', '--count', `${pinned}..${head}`, '--', ...paths], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()) || 0;
        const repoBehind = Number(execFileSync('git', ['-C', info.dir, 'rev-list', '--count', `${pinned}..${head}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()) || 0;
        scopedTotal += behind;
        repoTotal += repoBehind;
        byRepo.push({ repo, pinned, head, behind, repoBehind });
      } catch {}
    }
    reach.freshness = { commitsBehind: scopedTotal, repoCommitsBehind: repoTotal, scope: 'product', checkedAt, byRepo };
    writeFileSync(reachPath, JSON.stringify(reach, null, 2));
    console.log(`  [freshness] ${slug.padEnd(20)} ${scopedTotal} scoped commits behind (${byRepo.map(x => `${x.repo}:${x.behind}`).join(', ')})`);
  }
}

function countInvertedFences(mdxText) {
  const lines = String(mdxText || '').split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inverted = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence) {
      const m = trimmed.match(/^(`{3,}|~{3,})/);
      if (m) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
      }
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        inFence = false;
      } else if (/^(`{3,}|~{3,})[a-zA-Z0-9_.-]+/.test(trimmed)) {
        inverted++;
      }
    }
  }
  if (inFence) inverted++;
  return inverted;
}

function runFailFastGates(combinedRoot) {
  const outlineParent = join(combinedRoot, 'outline');
  const dataDir = join(combinedRoot, 'data');
  const slugs = readdirSync(outlineParent, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(outlineParent, d.name, 'tool.yml')))
    .map(d => d.name)
    .sort((a, b) => (a === 'surveys' ? -1 : b === 'surveys' ? 1 : a.localeCompare(b)));

  console.log(`\n[gates] Running fail-fast deterministic gates across ${slugs.length} indexed tools...`);
  const failures = [];
  for (const slug of slugs) {
    const v = verifyProductProcedures({ slug, docmapRoot: combinedRoot });
    let invertedFences = 0;
    const docsmapPath = join(dataDir, `${slug}.docsmap.json`);
    if (existsSync(docsmapPath)) {
      const dm = JSON.parse(readFileSync(docsmapPath, 'utf8'));
      for (const pg of dm.pages || []) {
        if (pg.live === false) continue;
        for (const pc of pg.pieces || []) {
          if (pc.text && /[`~]{3}/.test(pc.text)) invertedFences += countInvertedFences(pc.text);
        }
      }
    }
    const toolErrors = [...v.errors];
    if (v.totalProcedures <= 0) toolErrors.push(`${slug} has totalProcedures=${v.totalProcedures} (must be > 0)`);
    if (v.emptyUcPaths > 0) toolErrors.push(`${slug} has ${v.emptyUcPaths} empty UC paths`);
    if (v.minPrPerUc < 1 && v.useCases > 0) toolErrors.push(`${slug} has UC with < 1 resolved PR-* procedure`);
    if (v.zeroStepProcs > 0) toolErrors.push(`${slug} has ${v.zeroStepProcs} 0-step procedures`);
    if (v.brokenCitations > 0) toolErrors.push(`${slug} has ${v.brokenCitations} broken fact citations`);
    if (invertedFences > 0) toolErrors.push(`${slug} has ${invertedFences} inverted markdown fences`);

    const status = toolErrors.length === 0 ? 'PASS' : 'FAIL';
    console.log(
      `  [gate:${status}] ${slug.padEnd(20)} PR=${String(v.totalProcedures).padStart(4)} ` +
      `steps=${String(v.totalSteps).padStart(4)} P=${String(v.totalPrereqCodes).padStart(3)} ` +
      `UC-PR=[${v.minPrPerUc}..${v.maxPrPerUc}] broken=${v.brokenCitations} zeroStep=${v.zeroStepProcs} invFence=${invertedFences}`
    );
    if (toolErrors.length > 0) {
      failures.push({ slug, errors: toolErrors });
    }
  }
  if (failures.length > 0) {
    console.error('\n[gates] FAIL-FAST ABORT! Deterministic gate violations:');
    for (const f of failures) {
      console.error(`  ${f.slug}:`);
      for (const e of f.errors.slice(0, 15)) console.error(`    - ${e}`);
      if (f.errors.length > 15) console.error(`    ... (+${f.errors.length - 15} more)`);
    }
    process.exit(1);
  }
  console.log(`[gates] ALL ${slugs.length} indexed tools PASSED every deterministic gate!`);
}

async function callHostHogMcp(name, args) {
  const res = await fetch(HOSTHOG_MCP, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`HostHog MCP HTTP ${res.status}: ${raw.slice(0, 400)}`);
  const jsonStr = raw.startsWith('{') ? raw : (raw.match(/data:\s*(\{[\s\S]*\})/)?.[1] || raw);
  const msg = JSON.parse(jsonStr);
  if (msg.error) throw new Error(`HostHog MCP error: ${JSON.stringify(msg.error)}`);
  const text = msg.result?.content?.[0]?.text || '';
  if (msg.result?.isError) throw new Error(`HostHog tool error: ${text}`);
  try { return JSON.parse(text); } catch { return { text }; }
}

async function main() {
  const doDeploy = process.argv.includes('--deploy');

  // 1. Assemble combined 3-tool docmap root (starting verbatim from live Surveys baseline!)
  rmSync(COMBINED_ROOT, { recursive: true, force: true });
  mkdirSync(COMBINED_ROOT, { recursive: true });
  cpSync(SURVEYS_ROOT, COMBINED_ROOT, { recursive: true });

  // Auto-discover every completed `out/live-coverage-<slug>/docmap-root`
  const builtDirs = readdirSync(OUT_PARENT, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name.startsWith('live-coverage-'))
    .map(d => ({
      slug: d.name.replace(/^live-coverage-/, ''),
      srcRoot: join(OUT_PARENT, d.name, 'docmap-root'),
    }))
    .filter(({ slug, srcRoot }) => existsSync(join(srcRoot, 'outline', slug, 'tool.yml')) && existsSync(join(srcRoot, 'data', `${slug}.docsmap.json`)))
    .sort((a, b) => a.slug.localeCompare(b.slug));

  for (const { slug, srcRoot } of builtDirs) {
    cpSync(join(srcRoot, 'outline', slug), join(COMBINED_ROOT, 'outline', slug), { recursive: true });
    for (const fn of [`${slug}.codes.yml`, `${slug}.reach.json`, `${slug}.docsmap.json`]) {
      cpSync(join(srcRoot, 'data', fn), join(COMBINED_ROOT, 'data', fn));
    }
  }

  // Ensure `business-knowledge` is listed cleanly in `public-tools.yml`
  const pubPath = join(COMBINED_ROOT, 'public-tools.yml');
  const pubDoc = yaml.load(readFileSync(pubPath, 'utf8'));
  pubDoc.tools = pubDoc.tools || [];
  if (!pubDoc.tools.some(t => t.slug === 'business-knowledge')) {
    const mcpaIdx = pubDoc.tools.findIndex(t => t.slug === 'mcp-analytics');
    const bkEntry = {
      slug: 'business-knowledge',
      name: 'Business Knowledge',
      site_handle: 'business_knowledge',
      source_file: 'products/business_knowledge/product.yaml',
      docs_path: '/docs/business-knowledge',
      status: 'beta',
      scopes: [{ slug: 'business-knowledge', match: 'exact' }],
      note: 'Customer knowledge-base product powering Business Knowledge, Support, and PostHog AI.',
    };
    if (mcpaIdx >= 0) pubDoc.tools.splice(mcpaIdx + 1, 0, bkEntry);
    else pubDoc.tools.push(bkEntry);
  }
  writeFileSync(pubPath, yaml.dump(pubDoc, { lineWidth: 120 }));

  // Ensure `repos.yml` includes python, rust, go, ruby, php, and dotnet repos for source links
  const reposPath = join(COMBINED_ROOT, 'repos.yml');
  const reposDoc = yaml.load(readFileSync(reposPath, 'utf8')) || {};
  const EXTRA_REPO_GH = {
    'posthog-python': 'PostHog/posthog-python',
    'posthog-rs': 'PostHog/posthog-rs',
    'posthog-go': 'PostHog/posthog-go',
    'posthog-ruby': 'PostHog/posthog-ruby',
    'posthog-php': 'PostHog/posthog-php',
    'posthog-dotnet': 'PostHog/posthog-dotnet',
    'posthog-java': 'PostHog/posthog-java',
    'posthog-elixir': 'PostHog/posthog-elixir',
    'posthog-ios': 'PostHog/posthog-ios',
    'posthog-android': 'PostHog/posthog-android',
    'posthog-flutter': 'PostHog/posthog-flutter',
  };
  for (const { slug } of builtDirs) {
    const reachPath = join(COMBINED_ROOT, 'data', `${slug}.reach.json`);
    if (!existsSync(reachPath)) continue;
    const reach = JSON.parse(readFileSync(reachPath, 'utf8'));
    for (const [repoKey, ghRepo] of Object.entries(EXTRA_REPO_GH)) {
      if (!reposDoc[repoKey] && reach.pins?.[repoKey]) {
        reposDoc[repoKey] = { repo: ghRepo, commit: reach.pins[repoKey] };
      }
    }
  }
  writeFileSync(reposPath, yaml.dump(reposDoc, { lineWidth: 120 }));

  // 1b. Fail-fast deterministic gates across ALL indexed tools BEFORE rendering or deploying!
  runFailFastGates(COMBINED_ROOT);

  // 1c. Compute real product-scoped commits-behind freshness against origin/master|main
  computeFreshnessByTool(COMBINED_ROOT, reposDoc, process.argv.includes('--no-fetch'));

  // 2. Render the sharded static site via `clean-run.js` (`writeStaticSite`): shell + hashed assets + lazy JSON shards
  rmSync(SITE_OUT_DIR, { recursive: true, force: true });
  mkdirSync(SITE_OUT_DIR, { recursive: true });
  const result = buildCleanRun({ docmapRoot: COMBINED_ROOT, outDir: SITE_OUT_DIR, sharded: true });
  console.log(describeRun(result, COMBINED_ROOT).join('\n'));
  const site = result.site;
  const mb = n => (n / 1024 / 1024).toFixed(2);
  const kb = n => (n / 1024).toFixed(1);
  const fileOf = p => site.files.find(f => f.path === p);
  const initial = ['index.html', site.cssName, site.jsName, 'data/manifest.json'].map(fileOf);
  const sum = (arr, k) => arr.reduce((s, f) => s + f[k], 0);
  console.log(`\nRendered sharded site ${SITE_OUT_DIR}: ${site.files.length} files, ${mb(sum(site.files, 'bytes'))} MB raw / ${mb(sum(site.files, 'gzipBytes'))} MB gzip | problems=${result.problems.length}`);
  console.log(`Initial load (#leaderboard): ${initial.map(f => `${f.path} ${kb(f.bytes)} KB (${kb(f.gzipBytes)} KB gz)`).join(' + ')} = ${kb(sum(initial, 'bytes'))} KB raw / ${kb(sum(initial, 'gzipBytes'))} KB gzip`);
  console.log('Valid HostHog SPA routes: #leaderboard | #tool/<slug>?tab={surfaces|docs|graph|use-cases}&q=<query> | #fact/<CODE> | #proc/<CODE>');
  if (result.problems.length > 0) {
    console.error('CLEAN RUN PROBLEMS:', JSON.stringify(result.problems, null, 2));
    process.exit(1);
  }

  // Verify Surveys fact codes remain intact inside payload
  const svCodes = new Set();
  for (const ch of result.payload.toolsBySlug.surveys.toolFacts.chapters) {
    for (const sec of ch.sections) {
      for (const ref of sec.refs) if (ref.code) svCodes.add(ref.code);
    }
  }
  console.log(`Surveys live fact codes intact: ${svCodes.size}`);

  // 2b. Build combined local SQLite FTS5 + BM25 index containing ALL 7 tools + all seam facts
  const combinedSqlitePath = join(COMBINED_ROOT, 'facts.sqlite');
  const combinedDb = openFactsDb(combinedSqlitePath, { reset: true });
  const sqliteCounts = {};
  const insertedProducts = new Set();

  const extractOutlineFacts = (slug) => {
    const bundle = result.payload.toolsBySlug[slug];
    const out = [];
    let idx = 0;
    for (const ch of bundle?.toolFacts?.chapters || []) {
      for (const sec of ch.sections || []) {
        for (const ref of sec.refs || []) {
          const lineStr = Array.isArray(ref.lines) ? ref.lines.filter(Boolean).join('-') : String(ref.lines || '');
          out.push({
            _idx: idx++,
            factCode: ref.code || ref.id || '',
            leafKey: ref.code || ref.id || `${slug}:${idx}`,
            def: `${ref.repo || ''}:${ref.path || ''}#${ref.symbol || ''}`,
            repo: ref.repo || '',
            path: ref.path || '',
            symbol: ref.symbol || '',
            surface: ref.surface || '',
            sectionKey: sec.key || '',
            type: ref.claim_type || 'fact',
            claim: ref.claim || '',
            quote: ref.quote || '',
            lines: lineStr,
            pinStr: ref.pin || '',
          });
        }
      }
    }
    return out;
  };

  // Surveys from verified live outline
  const surveysFacts = extractOutlineFacts('surveys');
  insertFactsIntoDb(combinedDb, 'surveys', surveysFacts);
  sqliteCounts.surveys = surveysFacts.length;
  insertedProducts.add('surveys');

  // All live-coverage tools (prefer full `<outDir>/facts.sqlite` so uncapped facts are included, fallback to outline)
  for (const { slug } of builtDirs) {
    const srcSqlite = join(OUT_PARENT, `live-coverage-${slug}`, 'facts.sqlite');
    let rows = null;
    if (existsSync(srcSqlite)) {
      const srcDb = new DatabaseSync(srcSqlite, { open: true, readOnly: true });
      try {
        rows = exportFactsFromDb(srcDb, slug);
      } finally {
        srcDb.close();
      }
    }
    if (!rows || rows.length === 0) rows = extractOutlineFacts(slug);
    insertFactsIntoDb(combinedDb, slug, rows);
    sqliteCounts[slug] = rows.length;
    insertedProducts.add(slug);
  }

  // Adjacent cross-product seam facts (`out/seam-facts/*/facts.json`)
  const seamRoot = join(OUT_PARENT, 'seam-facts');
  if (existsSync(seamRoot)) {
    for (const ent of readdirSync(seamRoot, { withFileTypes: true }).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (insertedProducts.has(ent.name)) continue;
      const fp = join(seamRoot, ent.name, 'facts.json');
      if (!existsSync(fp)) continue;
      try {
        const sFacts = JSON.parse(readFileSync(fp, 'utf8'));
        insertFactsIntoDb(combinedDb, ent.name, sFacts);
        sqliteCounts[ent.name] = sFacts.length;
        insertedProducts.add(ent.name);
      } catch {}
    }
  }
  const totalSqliteFacts = Object.values(sqliteCounts).reduce((a, b) => a + b, 0);
  closeAndCleanupFactsDb(combinedDb, combinedSqlitePath, { removeFiles: false });
  console.log(`Built combined SQLite FTS5 index: ${combinedSqlitePath} (${totalSqliteFacts.toLocaleString()} total facts: ${Object.entries(sqliteCounts).map(([k, v]) => `${k}=${v}`).join(', ')})`);

  if (!doDeploy) {
    console.log('\nLocal build verified! Pass --deploy to publish to https://docs-coverage.hosthog.dev');
    return;
  }

  // 3. Zip every sharded file (relative paths: index.html, app.<hash>.{js,css}, data/...) & publish to HostHog (`docs-coverage`)
  const zipDir = mkdtempSync(join(tmpdir(), 'docs-coverage-zip-'));
  const zipPath = join(zipDir, 'docs-coverage-sharded.zip');
  let commit;
  try {
    execFileSync('zip', ['-q', '-r', '-X', zipPath, ...site.files.map(f => f.path)], { cwd: SITE_OUT_DIR, maxBuffer: 64 * 1024 * 1024 });
    const zipBytes = readFileSync(zipPath).length;
    const zipEntries = execFileSync('zipinfo', ['-1', zipPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(l => l && !l.endsWith('/')).length;
    if (zipEntries !== site.files.length) throw new Error(`zip holds ${zipEntries} files, expected ${site.files.length}`);
    console.log(`\nPublishing ${zipPath} (${mb(zipBytes)} MB, ${zipEntries} files) to https://${SLUG}.hosthog.dev ...`);

    const start = await callHostHogMcp('publish_start', { slug: SLUG, name: 'PostHog Docs Coverage Leaderboard' });
    console.log('publish_start:', JSON.stringify({ uploadId: start.uploadId || start.upload_id }));
    const uploadId = start.uploadId || start.upload_id;
    const uploadUrl = start.uploadUrl || start.upload_url;
    if (!uploadId || !uploadUrl) throw new Error(`Unexpected publish_start response: ${JSON.stringify(start)}`);

    execFileSync('curl', ['-fsS', '-X', 'PUT', '-H', 'Content-Type: application/zip', '--data-binary', `@${zipPath}`, uploadUrl], {
      stdio: 'inherit',
    });
    commit = await callHostHogMcp('publish_commit', { slug: SLUG, upload_id: uploadId });
    console.log('publish_commit:', JSON.stringify(commit, null, 2));
    if (commit.status !== 'live') throw new Error(`HostHog version is ${commit.status}, not live`);
    if (commit.filesUploaded !== site.files.length) throw new Error(`HostHog uploaded ${commit.filesUploaded} files, expected ${site.files.length}`);
  } finally {
    rmSync(zipDir, { recursive: true, force: true });
  }

  // 4. Probe the live version through HostHog's control plane (`project_status` + `fetch_site`), never by bypassing SSO.
  await verifyDeployedSite(site, commit.versionId);
}

async function verifyDeployedSite(site, versionId) {
  const status = await callHostHogMcp('project_status', { project: SLUG });
  console.log(`project_status: status=${status.status} liveVersionId=${status.liveVersionId} visibility=${status.access?.visibility}`);
  if (status.liveVersionId !== versionId) throw new Error(`live version ${status.liveVersionId} is not the new ${versionId}`);
  const sha = buf => createHash('sha256').update(buf).digest('hex');
  const slugs = Object.keys(site.manifest.tools);
  const probes = ['/', '/index.html', `/${site.jsName}`, `/${site.cssName}`, '/data/manifest.json'];
  for (const slug of slugs) {
    probes.push(`/data/tools/${slug}/summary.json`, `/data/tools/${slug}/graph.json`);
    const firstPage = site.files.find(f => f.path.startsWith(`data/tools/${slug}/pages/`));
    if (firstPage) probes.push(`/${firstPage.path}`);
  }
  const failures = [];
  for (const p of probes) {
    const res = await callHostHogMcp('fetch_site', { site: SLUG, path: p });
    const local = readFileSync(join(SITE_OUT_DIR, p === '/' ? 'index.html' : p.slice(1)));
    const same = res.status === 200 && sha(Buffer.from(res.body, 'utf8')) === sha(local);
    if (!same) failures.push(`${p}: status=${res.status} type=${res.contentType} bytes=${Buffer.byteLength(res.body || '')} local=${local.length}`);
    console.log(`  fetch_site ${p.padEnd(72)} ${res.status} ${String(res.contentType).padEnd(32)} ${same ? 'matches local' : 'MISMATCH'}`);
  }
  // A missing shard must be a real miss, never the SPA fallback page answering 200 with HTML.
  try {
    const missing = await callHostHogMcp('fetch_site', { site: SLUG, path: '/data/tools/does-not-exist/summary.json' });
    failures.push(`missing shard answered ${missing.status} ${missing.contentType} instead of not found`);
  } catch (err) {
    if (!/not_found|File not found/.test(String(err.message))) throw err;
    console.log('  fetch_site /data/tools/does-not-exist/summary.json -> not found (no SPA fallback for JSON)');
  }
  if (failures.length) throw new Error(`Live probes failed:\n${failures.join('\n')}`);
  console.log(`Live probes: ${probes.length}/${probes.length} match the local build byte-for-byte`);
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
