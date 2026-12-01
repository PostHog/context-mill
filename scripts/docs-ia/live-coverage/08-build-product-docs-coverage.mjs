#!/usr/bin/env node
// Real end-to-end Docs IA + Live Docs Coverage Mapper for PostHog products (`mcp-analytics`, `business-knowledge`).
// Runs against live `origin/master` across product repos + `posthog.com`:
//   1. Tree-sitter WASM AST indexing + exclusion classification (migration / type-only / internal)
//   2. Verbatim-quote-gated fact extraction (`gemini-4-hydrogen`, hash-reusing unchanged symbols when available)
//   3. Deterministic 0-LLM port linking (1-hop reach) + capability outline (`gemini-4-neon`) + Dewey codes
//   4. Per-page live `.mdx` mapping (`gemini-4-neon`, medium) + full-slice second-pass contradiction judge (`gemini-4-neon`, high)
//   5. Exact `clean-run.js` `docmap-root/` export (`outline/<slug>/*`, `data/<slug>.{codes.yml,reach.json,docsmap.json}`)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

import { pool, runAgy as rawRunAgy, writeSchemas } from './lib/agy.mjs';
import {
  CONTEXT_MILL_ROOT,
  resolveOutDir,
  resolveRepoDirs,
  resolveTreeSitterSearchPaths,
} from './lib/repos.mjs';

async function runAgy(opts, maxRetries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await rawRunAgy(opts);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      if (attempt < maxRetries && /500|502|503|504|429|ECONNRESET|ETIMEDOUT|fetch|Eligibility|timeout|timed out/i.test(msg)) {
        const waitMs = 2000 * attempt;
        console.warn(`  [retry ${attempt}/${maxRetries}] transient agy error: ${msg.slice(0, 120)} (waiting ${waitMs}ms)`);
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
import { FACT_TYPES, PORT_DIRS, PORT_KINDS } from './lib/schema.mjs';

import {
  detectCodeCommentConflict,
  normalizeHogqlFactClaim,
  normalizeQuoteForIdentity,
  stableFactKey,
} from '../models/fact.mjs';
import { shortSha256 } from '../models/pin.mjs';
import { padLeafNum } from '../models/register.mjs';
import {
  classifyFileExclusion,
  classifySymbolExternalExclusion,
  filterSharedConfigDefLines,
  indexSourceFile,
  isInternalExecutionDef,
  isWatchedManifest,
  parseHogqlDatabaseRegistrations,
  surfaceForPath,
} from '../tools/ast-pins.mjs';
import { closeAndCleanupFactsDb, insertFactsIntoDb, openFactsDb, queryFactsForPieces } from '../tools/facts-sqlite.mjs';
import { splitMdxFile } from '../tools/mdx-splitter.mjs';
import { wireDeterministicPorts } from '../tools/port-linker.mjs';
import { createTreeSitterAstParser } from '../tools/tree-sitter-parser.mjs';
import { synthesizeProceduresForProduct } from './08c-synthesize-procedures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = CONTEXT_MILL_ROOT;
const OUT_PARENT = resolveOutDir();
const POINTING_AND_CALLING_PATH = resolve(
  HERE,
  '..',
  'prompts',
  'shared',
  'pointing-and-calling.md'
);
export const POINTING_AND_CALLING_MD = readFileSync(POINTING_AND_CALLING_PATH, 'utf8').trim();
export const PIPELINE_CACHE_VERSION = 'extshape-22945-v3';
export const GROUNDING_PROMPT_SALT = `${PIPELINE_CACHE_VERSION}-${createHash('sha256')
  .update(POINTING_AND_CALLING_MD)
  .digest('hex')
  .slice(0, 8)}`;

export function buildFactBatchCacheSig(defs, salt = GROUNDING_PROMPT_SALT) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        salt,
        defs: defs.map(d => [
          d.id,
          d.surface || '',
          d.internalExecution ? 'exec' : 'entry',
          d.pin?.code_hash || '',
          d.windowTag || '',
          d.hogqlTable || '',
        ]),
      })
    )
    .digest('hex')
    .slice(0, 16);
}

export function buildDocPageCacheSig({ pageText, postAssignFactsSig, factsOrderSig, seamSig, salt = GROUNDING_PROMPT_SALT }) {
  return createHash('sha256')
    .update(`fts5:${salt}:${pageText}${postAssignFactsSig}${factsOrderSig}${seamSig}`)
    .digest('hex')
    .slice(0, 14);
}

export function buildJudgeCacheSig(candidateContras, allFacts, salt = GROUNDING_PROMPT_SALT) {
  const items = (candidateContras || []).map(({ pc }) => [
    pc.id,
    pc.state,
    pc.why || '',
    (pc.factIndices || []).map(i => `${allFacts[i]?.leafKey || i}:${allFacts[i]?.pinStr || ''}`),
  ]);
  return createHash('sha256')
    .update(JSON.stringify({ salt, items }))
    .digest('hex')
    .slice(0, 14);
}

export const REPO_DIRS = resolveRepoDirs();

const CANON_SURFACE = {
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
  EX: 'sdk:elixir',
  ALL: 'all',
};

export const PRODUCT_SPECS = {
  'mcp-analytics': {
    slug: 'mcp-analytics',
    code: 'MCPA',
    name: 'MCP Analytics',
    status: 'beta',
    preface: 'https://posthog.com/docs/mcp-analytics',
    docs_path: '/docs/mcp-analytics',
    docs_prefix: 'contents/docs/mcp-analytics',
    surfaces: ['UI', 'API', 'MCP', 'TS', 'WEB', 'PY', 'RS', 'GO', 'RB'],
    lifecycle: ['Install an SDK', 'Capture MCP events', 'Identify users', 'Inspect tools and sessions', 'Track missing capabilities', 'Query via HogQL or API'],
    productYmlPath: resolve(CONTEXT_MILL_ROOT, 'facts', 'products', 'mcp-analytics.yml'),
    repoScopes: [
      { repo: 'posthog', prefixes: ['products/mcp_analytics'] },
      { repo: 'posthog-js', prefixes: ['packages/mcp/src', 'packages/browser/src/extensions/webmcp.ts'] },
      { repo: 'posthog-python', prefixes: ['posthog/mcp'] },
      { repo: 'posthog-rs', prefixes: ['src/mcp'] },
      { repo: 'posthog-go', prefixes: ['posthogmcp', 'posthogmcpgo', 'posthogmcpsdk'] },
      { repo: 'posthog-ruby', prefixes: ['lib/posthog/mcp.rb', 'lib/posthog/mcp'] },
    ],
    seedFactsPath: join(OUT_PARENT, 't0-baseline', 't0-facts.json'),
    seedOutlinePath: join(OUT_PARENT, 't0-baseline', 't0-outline.json'),
  },
  'business-knowledge': {
    slug: 'business-knowledge',
    code: 'BK',
    name: 'Business Knowledge',
    status: 'beta',
    preface: 'https://posthog.com/docs/business-knowledge',
    docs_path: '/docs/business-knowledge',
    docs_prefix: 'contents/docs/business-knowledge',
    surfaces: ['UI', 'API', 'MCP'],
    lifecycle: ['Create a library', 'Add knowledge sources', 'Connect GitHub or support', 'Test in Playground', 'Connect external agents via MCP/API', 'Track citations and usage'],
    productConfig: {
      slug: 'business-knowledge',
      name: 'Business Knowledge',
      code: 'BK',
      docs_prefix: 'contents/docs/business-knowledge',
      surfaces: ['UI', 'API', 'MCP'],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
      ],
      doc_surface_hints: [
        { scope: 'path', pattern: '/connect-your-agent\\.mdx$|/build-a-support-agent\\.mdx$', surface: 'MCP' },
        { scope: 'path', pattern: '/playground\\.mdx$|/usage\\.mdx$|/sources\\.mdx$|/libraries\\.mdx$', surface: 'UI' },
        { scope: 'text', pattern: '\\bmcp\\b|business-knowledge-documents-search|business-knowledge-document-window', surface: 'MCP' },
        { scope: 'text', pattern: '/api/projects/|/business_knowledge/|rest api|bearer', surface: 'API' },
      ],
      exclusions: [
        { code: 'BK-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|\\.test\\.|\\.spec\\.|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures)', reason: 'Tests, mocks, stories, migrations, fixtures, and internal skill scripts' },
        { code: 'BK-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated frontend types' },
        { code: 'BK-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
      ],
    },
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/business_knowledge',
          'services/mcp/src/tools/generated/business_knowledge.ts',
        ],
      },
    ],
    seedFactsPath: null,
    seedOutlinePath: null,
  },
  tracing: {
    slug: 'tracing',
    code: 'TR',
    name: 'Tracing',
    status: 'beta',
    preface: 'https://posthog.com/docs/distributed-tracing',
    docs_path: '/docs/distributed-tracing',
    docs_prefix: 'contents/docs/distributed-tracing',
    surfaces: ['UI', 'API', 'MCP', 'TS', 'WEB', 'PY', 'GO', 'RB', 'PHP', 'CS'],
    lifecycle: ['Instrument OpenTelemetry', 'Configure OTLP exporter', 'Ingest spans and traces', 'Search and filter traces', 'Inspect span waterfalls', 'Correlate with logs and errors'],
    productConfig: {
      slug: 'tracing',
      name: 'Tracing',
      code: 'TR',
      docs_prefix: 'contents/docs/distributed-tracing',
      surfaces: ['UI', 'API', 'MCP', 'TS', 'WEB', 'PY', 'GO', 'RB', 'PHP', 'CS'],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
        { repo: 'posthog-js', pattern: 'packages/browser/', surface: 'WEB' },
        { repo: 'posthog-js', surface: 'TS' },
        { repo: 'posthog-python', surface: 'PY' },
        { repo: 'posthog-go', surface: 'GO' },
        { repo: 'posthog-ruby', surface: 'RB' },
        { repo: 'posthog-php', surface: 'PHP' },
        { repo: 'posthog-dotnet', surface: 'CS' },
      ],
      doc_surface_hints: [
        { scope: 'path', pattern: '/installation/python\\.mdx$', surface: 'PY' },
        { scope: 'path', pattern: '/installation/(nodejs|node|nextjs|react)\\.mdx$', surface: 'TS' },
        { scope: 'path', pattern: '/installation/(web|browser)\\.mdx$', surface: 'WEB' },
        { scope: 'path', pattern: '/installation/go\\.mdx$', surface: 'GO' },
        { scope: 'path', pattern: '/installation/ruby\\.mdx$', surface: 'RB' },
        { scope: 'path', pattern: '/installation/php\\.mdx$', surface: 'PHP' },
        { scope: 'path', pattern: '/installation/dotnet\\.mdx$', surface: 'CS' },
        { scope: 'text', pattern: '\\bmcp\\b|apm-trace-|tracing-', surface: 'MCP' },
        { scope: 'text', pattern: 'posthog-node|PostHogContextSpanProcessor|setupExpressRequestContext|withSpan|tracing-headers', surface: 'TS' },
        { scope: 'text', pattern: 'posthog\\.integrations\\.otel|posthog\\.tracing|PostHogSpanProcessor', surface: 'PY' },
        { scope: 'text', pattern: 'posthog-go/otel|NewContextSpanProcessor|NewRequestContextMiddleware', surface: 'GO' },
        { scope: 'text', pattern: 'PostHog::OTel|ContextSpanProcessor|posthog-rails', surface: 'RB' },
        { scope: 'text', pattern: 'PostHogActivityListener|PostHogRequestContext|PostHog\\.AspNetCore', surface: 'CS' },
        { scope: 'text', pattern: '/api/projects/|/i/v1/traces|/v1/traces|otlp|opentelemetry', surface: 'API' },
      ],
      exclusions: [
        { code: 'TR-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|\\.test\\.|\\.spec\\.|_test\\.go$|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures|/example/|/examples/|/testdata/)', reason: 'Tests, mocks, stories, examples, migrations, fixtures, and internal skill scripts' },
        { code: 'TR-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated frontend types' },
        { code: 'TR-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
      ],
    },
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
      {
        repo: 'posthog-go',
        prefixes: ['otel'],
      },
      {
        repo: 'posthog-ruby',
        prefixes: ['lib/posthog/otel', 'posthog-rails/lib/posthog/rails/tracing_headers.rb'],
      },
      {
        repo: 'posthog-php',
        prefixes: ['lib/Internal/SpanContext.php', 'lib/OpenTelemetry/ContextSpanProcessor.php'],
      },
      {
        repo: 'posthog-dotnet',
        prefixes: ['src/PostHog.AspNetCore/Tracing'],
      },
    ],
    seedFactsPath: null,
    seedOutlinePath: null,
  },
  'replay-vision': {
    slug: 'replay-vision',
    code: 'RV',
    name: 'Replay Vision',
    status: 'beta',
    preface: 'https://posthog.com/docs/replay-vision',
    docs_path: '/docs/replay-vision',
    docs_prefix: 'contents/docs/replay-vision',
    surfaces: ['UI', 'API', 'MCP'],
    lifecycle: ['Enable Replay Vision', 'Select sessions to analyze', 'Run scanners and flow analysis', 'Review detected problems and frustration', 'Inspect evidence clips', 'Automate via API or MCP'],
    productConfig: {
      slug: 'replay-vision',
      name: 'Replay Vision',
      code: 'RV',
      docs_prefix: 'contents/docs/replay-vision',
      surfaces: ['UI', 'API', 'MCP'],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
      ],
      doc_surface_hints: [
        { scope: 'text', pattern: '\\bmcp\\b|replay-vision-', surface: 'MCP' },
        { scope: 'text', pattern: '/api/projects/|rest api|webhook', surface: 'API' },
      ],
      exclusions: [
        { code: 'RV-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|\\.test\\.|\\.spec\\.|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures)', reason: 'Tests, mocks, stories, migrations, fixtures, and internal skill scripts' },
        { code: 'RV-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated types' },
        { code: 'RV-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands|evals?)/', reason: 'Internal Django admin, commands, and offline evals' },
      ],
    },
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/replay_vision',
          'services/mcp/src/tools/generated/replay_vision.ts',
        ],
      },
    ],
    seedFactsPath: null,
    seedOutlinePath: null,
  },
  support: {
    slug: 'support',
    code: 'SUP',
    name: 'Support',
    status: 'beta',
    preface: 'https://posthog.com/docs/support',
    docs_path: '/docs/support',
    docs_prefix: 'contents/docs/support',
    surfaces: ['UI', 'API', 'MCP', 'WEB'],
    lifecycle: ['Enable Support widget or channels', 'Receive customer tickets', 'Route and assign conversations', 'Reply with macros and AI drafts', 'Link sessions and knowledge', 'Track SLA and support metrics'],
    productConfig: {
      slug: 'support',
      name: 'Support',
      code: 'SUP',
      docs_prefix: 'contents/docs/support',
      surfaces: ['UI', 'API', 'MCP', 'WEB'],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
        { repo: 'posthog-js', surface: 'WEB' },
      ],
      doc_surface_hints: [
        { scope: 'path', pattern: '/widget\\.mdx$', surface: 'WEB' },
        { scope: 'text', pattern: 'posthog\\.conversations|conversations\\.(show|hide|open|close|reset|isVisible)', surface: 'WEB' },
        { scope: 'text', pattern: '\\bmcp\\b|conversations-', surface: 'MCP' },
        { scope: 'text', pattern: '/api/projects/|/conversations/|rest api|webhook', surface: 'API' },
      ],
      exclusions: [
        { code: 'SUP-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|\\.test\\.|\\.spec\\.|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures)', reason: 'Tests, mocks, stories, migrations, fixtures, and internal skill scripts' },
        { code: 'SUP-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated types' },
        { code: 'SUP-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
      ],
    },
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
    seedFactsPath: null,
    seedOutlinePath: null,
  },
  endpoints: {
    slug: 'endpoints',
    code: 'EP',
    name: 'Endpoints',
    status: 'beta',
    preface: 'https://posthog.com/docs/endpoints',
    docs_path: '/docs/endpoints',
    docs_prefix: 'contents/docs/endpoints',
    surfaces: ['UI', 'API', 'MCP'],
    lifecycle: ['Create an endpoint from SQL or insight', 'Define variables and versioning', 'Configure materialization and caching', 'Call the endpoint via REST API', 'Monitor execution latency and errors', 'Manage via MCP or Terraform'],
    productConfig: {
      slug: 'endpoints',
      name: 'Endpoints',
      code: 'EP',
      docs_prefix: 'contents/docs/endpoints',
      surfaces: ['UI', 'API', 'MCP'],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
      ],
      doc_surface_hints: [
        { scope: 'text', pattern: '\\bmcp\\b|endpoints-', surface: 'MCP' },
        { scope: 'text', pattern: '/api/environments/|/api/projects/|/endpoints/|curl|bearer', surface: 'API' },
      ],
      exclusions: [
        { code: 'EP-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|\\.test\\.|\\.spec\\.|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures)', reason: 'Tests, mocks, stories, migrations, fixtures, and internal skill scripts' },
        { code: 'EP-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated types' },
        { code: 'EP-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
      ],
    },
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/endpoints',
          'services/mcp/src/tools/generated/endpoints.ts',
        ],
      },
    ],
    seedFactsPath: null,
    seedOutlinePath: null,
  },
  'ai-observability': {
    slug: 'ai-observability',
    code: 'AIO',
    name: 'AI Observability',
    status: 'ga',
    preface: 'https://posthog.com/docs/ai-observability',
    docs_path: '/docs/ai-observability',
    docs_prefix: 'contents/docs/ai-observability',
    docs_prefixes: [
      'contents/docs/ai-observability',
      'contents/docs/ai-evals',
      'contents/docs/prompt-management',
    ],
    surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'CS'],
    lifecycle: ['Instrument an LLM SDK', 'Capture generations and traces', 'Track token usage and cost', 'Inspect traces and spans', 'Run evaluations and datasets', 'Monitor errors and clusters'],
    productConfig: {
      slug: 'ai-observability',
      name: 'AI Observability',
      code: 'AIO',
      docs_prefix: 'contents/docs/ai-observability',
      docs_prefixes: [
        'contents/docs/ai-observability',
        'contents/docs/ai-evals',
        'contents/docs/prompt-management',
      ],
      surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'CS'],
      watched_manifests: [
        { repo: 'posthog', pattern: '^products/ai_observability/skills/[^/]+/SKILL\\.md$' },
      ],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|/skills/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
        { repo: 'posthog-js', surface: 'TS' },
        { repo: 'posthog-python', surface: 'PY' },
        { repo: 'posthog-go', surface: 'GO' },
        { repo: 'posthog-dotnet', surface: 'CS' },
      ],
      doc_surface_hints: [
        { scope: 'path', pattern: '/skills\\.mdx$', surface: 'MCP' },
        { scope: 'text', pattern: '\\bmcp\\b|ai-observability-|llm-analytics-|exploring-llm-|analyzing-expensive-users|analyzing-offline-evaluations|creating-online-evaluations|exploring-ai-failures', surface: 'MCP' },
        { scope: 'text', pattern: '@posthog/ai|withTracing|posthog-node', surface: 'TS' },
        { scope: 'text', pattern: 'posthog\\.ai|CallbackHandler|from posthog\\.ai|capture_ai', surface: 'PY' },
        { scope: 'text', pattern: 'posthog-go/ai|ai/evaluations', surface: 'GO' },
        { scope: 'text', pattern: 'PostHog\\.AI|PostHogOpenAIHandler|AddPostHogOpenAI', surface: 'CS' },
        { scope: 'text', pattern: '/api/projects/|/i/v0/ai|/i/v1/traces|ai_events|\\$ai_generation|\\$ai_trace', surface: 'API' },
      ],
      exclusions: [
        { code: 'AIO-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|(?<=^|/)test_[^/]+\\.py$|_test\\.py$|\\.test\\.|\\.spec\\.|_test\\.go$|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures|/harness/|/examples?/|/testdata/|/costs/scripts/|test-helpers\\.ts$|testFixtures\\.ts$)', reason: 'Tests, mocks, stories, harness, examples, migrations, fixtures, and internal scripts' },
        { code: 'AIO-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated frontend types' },
        { code: 'AIO-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
      ],
    },
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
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
      },
      { repo: 'posthog-js', prefixes: ['packages/ai/src', 'packages/node/src/ai-capture'] },
      { repo: 'posthog-python', prefixes: ['posthog/ai', 'posthog/client.py'] },
      { repo: 'posthog-go', prefixes: ['ai/evaluations'] },
      { repo: 'posthog-dotnet', prefixes: ['src/PostHog.AI'] },
    ],
    sharedFileSymbolFilters: {
      'posthog:posthog/rate_limit.py': d =>
        /AIObservability|LLMProxy|LLMPrompt|AlertLLMSimulation|llma_|llm_analytics|llm_proxy/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-python:posthog/client.py': d =>
        /^(?:Client\.(?:capture_ai|__init__|capture)|capture_ai)$/.test(d.symbol || '') &&
        /\b(?:capture_ai|ai_endpoint|ai_lane|multimodal_capture|privacy_mode|super_properties)\b|\$ai_/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
    },
    seedFactsPath: join(OUT_PARENT, 'seam-facts', 'ai-observability', 'facts.json'),
    seedOutlinePath: null,
  },
  logs: {
    slug: 'logs',
    code: 'LOG',
    name: 'Logs',
    status: 'beta',
    preface: 'https://posthog.com/docs/logs',
    docs_path: '/docs/logs',
    docs_prefix: 'contents/docs/logs',
    surfaces: ['UI', 'API', 'MCP', 'TS', 'WEB', 'RN', 'IOS', 'AND', 'FLT', 'RB'],
    lifecycle: ['Instrument OpenTelemetry logs', 'Configure OTLP log exporter', 'Ingest and scrub PII', 'Search and filter logs', 'Configure log alerts and patterns', 'Correlate with traces and replay'],
    productConfig: {
      slug: 'logs',
      name: 'Logs',
      code: 'LOG',
      docs_prefix: 'contents/docs/logs',
      surfaces: ['UI', 'API', 'MCP', 'TS', 'WEB', 'RN', 'IOS', 'AND', 'FLT', 'RB'],
      surface_rules: [
        { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$|services/mcp/)', surface: 'MCP' },
        { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
        { repo: 'posthog', surface: 'API' },
        { repo: 'posthog-js', pattern: 'packages/react-native', surface: 'RN' },
        { repo: 'posthog-js', pattern: 'packages/browser', surface: 'WEB' },
        { repo: 'posthog-js', surface: 'TS' },
        { repo: 'posthog-ios', surface: 'IOS' },
        { repo: 'posthog-android', surface: 'AND' },
        { repo: 'posthog-flutter', surface: 'FLT' },
        { repo: 'posthog-ruby', surface: 'RB' },
      ],
      doc_surface_hints: [
        { scope: 'path', pattern: '/surfaces/mcp\\.mdx$', surface: 'MCP' },
        { scope: 'path', pattern: '/surfaces/api\\.mdx$', surface: 'API' },
        { scope: 'path', pattern: '/surfaces/web-app\\.mdx$', surface: 'UI' },
        { scope: 'path', pattern: '/installation/(javascript|nextjs)\\.mdx$', surface: 'WEB' },
        { scope: 'path', pattern: '/installation/(nodejs|pino|winston)\\.mdx$', surface: 'TS' },
        { scope: 'path', pattern: '/installation/react-native\\.mdx$', surface: 'RN' },
        { scope: 'path', pattern: '/installation/ios\\.mdx$', surface: 'IOS' },
        { scope: 'path', pattern: '/installation/android\\.mdx$', surface: 'AND' },
        { scope: 'path', pattern: '/installation/flutter\\.mdx$', surface: 'FLT' },
        { scope: 'path', pattern: '/installation/ruby-on-rails\\.mdx$', surface: 'RB' },
        { scope: 'text', pattern: '\\bmcp\\b|logs-query|logs-list', surface: 'MCP' },
        { scope: 'text', pattern: '/api/projects/|/i/v1/logs|/v1/logs|otlp', surface: 'API' },
      ],
      exclusions: [
        { code: 'LOG-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/scripts/|/benches/|-bench\\.rs$|_test\\.rs$|_tests\\.rs$|_test\\.dart$|Test\\.swift$|Tests\\.swift$|Test\\.kt$|Tests\\.kt$|/PostHogTests|/PostHogExample|/tests?/|\\.test\\.|\\.spec\\.|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures|/vendor/)', reason: 'Tests, benchmarks, mocks, stories, vendor, migrations, fixtures, and internal scripts' },
        { code: 'LOG-UI-D-EXCL-002', repo: 'posthog', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated frontend types' },
        { code: 'LOG-API-D-EXCL-003', repo: 'posthog', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
      ],
    },
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
          'products/logs',
          'rust/logs-ingestion',
          'rust/capture-logs',
          'frontend/src/scenes/settings/environment/LogsCaptureSettings.tsx',
          'services/mcp/src/tools/generated/logs.ts',
          'services/mcp/src/hono/guidance/rules/logs.ts',
          'posthog/hogql/database/schema/logs.py',
          'posthog/hogql/database/schema/spans.py',
        ],
      },
      {
        repo: 'posthog-js',
        prefixes: [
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
      },
      {
        repo: 'posthog-ios',
        prefixes: [
          'PostHog/Logs',
          'PostHog/PostHogSDK.swift',
          'PostHog/PostHogConfig.swift',
        ],
      },
      {
        repo: 'posthog-android',
        prefixes: [
          'posthog/src/main/java/com/posthog/logs',
          'posthog/src/main/java/com/posthog/internal/logs',
          'posthog/src/main/java/com/posthog/PostHog.kt',
          'posthog/src/main/java/com/posthog/PostHogConfig.kt',
          'posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt',
        ],
      },
      {
        repo: 'posthog-flutter',
        prefixes: [
          'posthog_flutter/lib/src/logs',
          'posthog_flutter/lib/src/posthog.dart',
          'posthog_flutter/lib/src/posthog_config.dart',
        ],
      },
      {
        repo: 'posthog-ruby',
        prefixes: ['posthog-rails/lib/posthog/rails/logs'],
      },
    ],
    sharedFileSymbolFilters: {
      'posthog-js:packages/react-native/src/posthog-rn.ts': d =>
        /Logs|\.logger$|^PostHog$/i.test(d.symbol || '') &&
        /\blogs\b|\blogger\b|captureLog|PostHogLogger/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-js:packages/react-native/src/types.ts': d =>
        /Log/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-ios:PostHog/PostHogSDK.swift': d =>
        /^(?:PostHogSDK(?:\.(?:captureLog|captureLogInternal|logger))?)$/.test(d.symbol || '') &&
        /captureLog|\blogger\b|PostHogLogger/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-ios:PostHog/PostHogConfig.swift': d =>
        (d.symbol === 'PostHogConfig' || /logs/i.test(d.symbol || '')) &&
        /\blogs\b|PostHogLogsConfig/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-android:posthog/src/main/java/com/posthog/PostHog.kt': d =>
        /captureLog|LogsRateCap|safeLog|^PostHog$/i.test(d.symbol || '') &&
        /captureLog|logs|PostHogLogger/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-android:posthog/src/main/java/com/posthog/PostHogConfig.kt': d =>
        (d.symbol === 'PostHogConfig' || /logs/i.test(d.symbol || '')) &&
        /\blogs\b|PostHogLogsConfig/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-android:posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt': d =>
        (d.symbol === 'PostHogAndroidConfig' || /logs/i.test(d.symbol || '')) &&
        /\blogs\b|PostHogLogsConfig|serviceName|serviceVersion/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-flutter:posthog_flutter/lib/src/posthog.dart': d =>
        /^(?:Posthog|Posthog\.captureLog)$/.test(d.symbol || ''),
      'posthog-flutter:posthog_flutter/lib/src/posthog_config.dart': d =>
        /^(?:BeforeSendLogCallback|PostHogLogsConfig|PostHogConfig)$/.test(d.symbol || ''),
    },
    seedFactsPath: join(OUT_PARENT, 'seam-facts', 'logs', 'facts.json'),
    seedOutlinePath: null,
  },
  workflows: {
    slug: 'workflows',
    code: 'WF',
    name: 'Workflows',
    status: 'beta',
    preface: 'https://posthog.com/docs/workflows',
    docs_path: '/docs/workflows',
    docs_prefix: 'contents/docs/workflows',
    surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'RB', 'GO', 'PHP', 'CS', 'RS', 'EX', 'RN', 'IOS', 'AND', 'FLT'],
    lifecycle: ['Configure messaging channels', 'Design workflow triggers and steps', 'Build emails and templates', 'Manage opt-outs and frequency caps', 'Send broadcasts and transactional emails', 'Monitor delivery and engagement'],
    productConfig: {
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
      doc_surface_hints: [
        { scope: 'path', pattern: '/surfaces/mcp\\.mdx$', surface: 'MCP' },
        { scope: 'path', pattern: '/surfaces/api\\.mdx$|/transactional-emails/api\\.mdx$', surface: 'API' },
        { scope: 'path', pattern: '/surfaces/web-app\\.mdx$', surface: 'UI' },
        { scope: 'path', pattern: '/transactional-emails/(node|react-email)\\.mdx$', surface: 'TS' },
        { scope: 'path', pattern: '/transactional-emails/python\\.mdx$', surface: 'PY' },
        { scope: 'path', pattern: '/transactional-emails/ruby\\.mdx$', surface: 'RB' },
        { scope: 'path', pattern: '/transactional-emails/go\\.mdx$', surface: 'GO' },
        { scope: 'path', pattern: '/transactional-emails/php\\.mdx$', surface: 'PHP' },
        { scope: 'path', pattern: '/transactional-emails/dotnet\\.mdx$', surface: 'CS' },
        { scope: 'path', pattern: '/transactional-emails/rust\\.mdx$', surface: 'RS' },
        { scope: 'path', pattern: '/(?:transactional-emails|installation)/elixir\\.mdx$', surface: 'EX' },
        { scope: 'path', pattern: '/push-notifications/react-native\\.mdx$', surface: 'RN' },
        { scope: 'path', pattern: '/push-notifications/ios\\.mdx$', surface: 'IOS' },
        { scope: 'path', pattern: '/push-notifications/android\\.mdx$', surface: 'AND' },
        { scope: 'path', pattern: '/push-notifications/flutter\\.mdx$', surface: 'FLT' },
        { scope: 'text', pattern: '\\bmcp\\b|workflows-|workflow-email-log|transactional-email-log|message-categories-|supabase-auth-emails-', surface: 'MCP' },
        { scope: 'text', pattern: '/api/projects/|/hog_flows/|/messaging/|rest api', surface: 'API' },
      ],
      exclusions: [
        { code: 'WF-ALL-D-EXCL-001', pattern: '(migrations/|__tests__|__mocks__|/skills/[^/]+/scripts/|/tests?/|/_tests/|\\.test\\.|\\.spec\\.|_test\\.go$|_test\\.rs$|_tests\\.rs$|_test\\.dart$|Test\\.swift$|Tests\\.swift$|Test\\.kt$|Tests\\.kt$|/PostHogTests|/PostHogExample|\\.stories\\.|__snapshots__|conftest\\.py|factories\\.py|fixtures|/AdventCalendar/|advent_calendar)', symbol_pattern: '(?:AdventCalendar|advent_calendar)', reason: 'Tests, mocks, stories, migrations, fixtures, internal skill scripts, and Advent Calendar promo symbols' },
        { code: 'WF-UI-D-EXCL-002', repo: 'posthog', category: 'type-only', pattern: 'frontend/.*(types\\.ts|types\\.tsx|generated/|\\.d\\.ts$)', reason: 'Type-only declarations and generated frontend types' },
        { code: 'WF-API-D-EXCL-003', repo: 'posthog', category: 'internal', pattern: 'backend/(admin|apps|management/commands)/', reason: 'Internal Django admin and management plumbing' },
        { code: 'WF-API-D-EXCL-004', repo: 'posthog', category: 'internal', pattern: 'nodejs/src/cdp/(legacy-plugins/|hog-transformations/|templates/_transformations|templates/_sources/|segment/|dev/|services/cyclotron-v2/|services/job-queue/|services/poison-batch/|services/messaging/sandbox/)', reason: 'Legacy 1.0 plugins, event transformations, and internal Cyclotron/sandbox queue plumbing outside Workflows' },
        { code: 'WF-API-D-EXCL-005', repo: 'posthog', category: 'internal', pattern: '^nodejs/src/cdp/templates/_destinations/(?!(?:email|push|twilio|whatsapp|slack|webhook|native_webhook|posthog_[a-z0-9_]+)/)', reason: 'Data Pipelines third-party event destination templates outside Workflows' },
      ],
      section_routing_rules: [
        {
          path_pattern: 'hogflows/(?:panel/HogFlowStepNameFields|editor/|steps/Step(?:Conditional|Delay|Wait|RandomCohort))',
          prefer_section_pattern: 'canvas|branching|variables|waits',
          avoid_section_pattern: 'proposal|optimization',
          boost: 10,
        },
        {
          path_pattern: 'hogflows/steps/(?:components/(?:EmailSendingRateLimitPicker|HogFlowFunctionMappings|InstructionsDiff|StepSchemaErrors)|StepFunction|email/|registry/)',
          prefer_section_pattern: 'channel-actions|ai-tasks|task steps|messaging.*step',
          avoid_section_pattern: 'proposal|optimization',
          boost: 10,
        },
        {
          path_pattern: '(?:Workflows/suggestions/|workflow_proposals?|services/proposals/)',
          prefer_section_pattern: 'proposal|optimization',
          boost: 12,
        },
      ],
    },
    repoScopes: [
      {
        repo: 'posthog',
        prefixes: [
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
      },
      {
        repo: 'posthog-js',
        prefixes: [
          'packages/node/src/emails',
          'packages/node/src/client.ts',
          'packages/react-native/src/posthog-rn.ts',
          'packages/react-native/src/types.ts',
          'packages/react-native-plugin/src/index.tsx',
          'packages/react-native-plugin/ios/PosthogReactNativePlugin.swift',
          'packages/react-native-plugin/android/src/main/java/com/posthogreactnativeplugin/PosthogReactNativePluginModule.kt',
        ],
      },
      { repo: 'posthog-python', prefixes: ['posthog/emails.py'] },
      { repo: 'posthog-ruby', prefixes: ['lib/posthog/emails.rb', 'lib/posthog/email_attachments.rb', 'lib/posthog/email_error.rb'] },
      { repo: 'posthog-go', prefixes: ['emails.go', 'emails_attachments.go', 'emails_error.go'] },
      { repo: 'posthog-php', prefixes: ['lib/Emails.php', 'lib/EmailError.php', 'lib/EmailStatus.php', 'lib/EmailWarning.php', 'lib/SendEmailResult.php'] },
      { repo: 'posthog-dotnet', prefixes: ['src/PostHog/Emails'] },
      { repo: 'posthog-rs', prefixes: ['src/emails'] },
      { repo: 'posthog-elixir', prefixes: ['lib/posthog/emails.ex', 'lib/posthog/emails', 'lib/posthog/config_schema.ex'] },
      {
        repo: 'posthog-ios',
        prefixes: [
          'PostHog/PushNotifications',
          'PostHog/PostHogSDK.swift',
          'PostHog/PostHogConfig.swift',
        ],
      },
      {
        repo: 'posthog-android',
        prefixes: [
          'posthog-android/src/main/java/com/posthog/android/PostHogAndroid.kt',
          'posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt',
          'posthog-android/src/main/java/com/posthog/android/internal/PostHogPushSubscriptionIntegration.kt',
          'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionManager.kt',
          'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionReceiver.kt',
          'posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionRequest.kt',
          'posthog/src/main/java/com/posthog/PostHog.kt',
          'posthog/src/main/java/com/posthog/PostHogConfig.kt',
        ],
      },
      {
        repo: 'posthog-flutter',
        prefixes: [
          'posthog_flutter/lib/src/posthog.dart',
          'posthog_flutter/lib/src/posthog_config.dart',
          'posthog_flutter/android/src/main/kotlin/com/posthog/flutter/PosthogFlutterPlugin.kt',
          'posthog_flutter/darwin/posthog_flutter/Sources/posthog_flutter/PosthogFlutterPlugin.swift',
        ],
      },
    ],
    sharedFileSymbolFilters: {
      'posthog:posthog/taxonomy/taxonomy.py': d =>
        /^\$workflows_/i.test(d.symbol || ''),
      'posthog:posthog/hogql/database/schema/log_entries.py': d =>
        /^(?:LogEntriesTable(?:\..*)?|LOG_ENTRIES_FIELDS)$/.test(d.symbol || ''),
      'posthog:posthog/api/integration.py': d =>
        !/^(?:GitHub|GitLab|Jira|Linear|ClickUp|LinkedIn|Anthropic|_GITHUB|DenyWorkloadTokenGitHub|validate_github|github_|_verify_stripe|_anthropic)/i.test(
          d.symbol || ''
        ) &&
        !/\.(?:github_|gitlab_|jira_|linear_|clickup_|linkedin_|conversion_actions|accessible_accounts|_anthropic_|get_installation_|get_needs_webhook_reconnect)/.test(
          d.symbol || ''
        ) &&
        /^(?:IntegrationViewSet(?:\.(?:create|perform_create|destroy|perform_destroy|list|retrieve|authorize|request_access|dangerously_get_permissions|push_tokens|email_verify|email_status|email_update|domain_connect_check|domain_connect_apply_url|twilio_phone_numbers|channels|users))?|IntegrationSerializer(?:\.(?:create|_build_integration|validate_kind|get_files_write_requestable))?|IntegrationCreateRequestSerializer|IntegrationAccessRequest(?:Response)?Serializer|IntegrationManagementPermission(?:\.has_object_permission)?|EmailDomainAgentSetupPermission(?:\.has_permission)?|NativeEmailProvider|NativeEmailIntegrationSerializer|EmailSenderUpdateRequestSerializer|EmailProviderUnavailable|Slack[A-Za-z0-9_]*|take_slack_channels_info_budget|email_flag_enabled|email_from_code_enabled)$/.test(
          d.symbol || ''
        ),
      'posthog-js:packages/node/src/client.ts': d =>
        /^(?:PostHogBackendClient\.(?:constructor|emails|shutdown|flush)|normalizePersonalApiKey|normalizeHost|apiKeyProblem)$/.test(
          d.symbol || ''
        ) &&
        /\b(?:secretKey|personalApiKey|enableLocalEvaluation|appHost|_emails|EmailSender)\b/.test(
          `${d.symbol || ''} ${d.sliceText || ''}`
        ),
      'posthog-elixir:lib/posthog/config_schema.ex': d =>
        /secret_key|app_host|email/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-js:packages/react-native/src/posthog-rn.ts': d =>
        /Push/i.test(d.symbol || ''),
      'posthog-js:packages/react-native/src/types.ts': d =>
        /Push/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-js:packages/react-native-plugin/src/index.tsx': d =>
        /Push|Notification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-js:packages/react-native-plugin/ios/PosthogReactNativePlugin.swift': d =>
        /Push|Notification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-js:packages/react-native-plugin/android/src/main/java/com/posthogreactnativeplugin/PosthogReactNativePluginModule.kt': d =>
        /Push|Notification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-ios:PostHog/PostHogSDK.swift': d =>
        /PushNotification|PushOpen/i.test(d.symbol || ''),
      'posthog-ios:PostHog/PostHogConfig.swift': d =>
        (d.symbol === 'PostHogConfig' || /Push/i.test(d.symbol || '')) &&
        /capturePushNotification|pushIdentityProvider/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-android:posthog-android/src/main/java/com/posthog/android/PostHogAndroid.kt': d =>
        /PushNotification|capturePushNotificationOpened|^PostHogAndroid$/i.test(d.symbol || '') &&
        /capturePushNotificationOpened|PushNotification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-android:posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt': d =>
        (d.symbol === 'PostHogAndroidConfig' || /Push/i.test(d.symbol || '')) &&
        /capturePushNotification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-android:posthog/src/main/java/com/posthog/PostHog.kt': d =>
        /PushNotification|PushOpen|PUSH_/i.test(d.symbol || ''),
      'posthog-android:posthog/src/main/java/com/posthog/PostHogConfig.kt': d =>
        (d.symbol === 'PostHogConfig' || /Push/i.test(d.symbol || '')) &&
        /pushNotification|pushIdentityProvider/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-flutter:posthog_flutter/lib/src/posthog.dart': d =>
        /^(?:Posthog|Posthog\.capturePushNotificationOpened|Posthog\.setup)$/.test(d.symbol || ''),
      'posthog-flutter:posthog_flutter/lib/src/posthog_config.dart': d =>
        /^(?:PushIdentityProvider|PostHogConfig)$/.test(d.symbol || ''),
      'posthog-flutter:posthog_flutter/android/src/main/kotlin/com/posthog/flutter/PosthogFlutterPlugin.kt': d =>
        /Push|Notification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
      'posthog-flutter:posthog_flutter/darwin/posthog_flutter/Sources/posthog_flutter/PosthogFlutterPlugin.swift': d =>
        /Push|Notification/i.test(`${d.symbol || ''} ${d.sliceText || ''}`),
    },
    sharedConfigMemberFilters: {
      'posthog-android:posthog/src/main/java/com/posthog/PostHogConfig.kt': /\b(?:pushNotification|pushIdentityProvider)\b/i,
      'posthog-android:posthog-android/src/main/java/com/posthog/android/PostHogAndroidConfig.kt': /\b(?:capturePushNotification|push)\b/i,
      'posthog-ios:PostHog/PostHogConfig.swift': /\b(?:capturePushNotification|pushIdentityProvider)\b/i,
      'posthog-flutter:posthog_flutter/lib/src/posthog_config.dart': /\b(?:push|PushIdentityProvider)\b/i,
      'posthog-elixir:lib/posthog/config_schema.ex': /\b(?:secret_key|app_host|email)\b/i,
    },
    seedFactsPath: join(OUT_PARENT, 'seam-facts', 'workflows', 'facts.json'),
    seedOutlinePath: null,
  },
};

export function getOriginMaster(repo) {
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
  const dir = REPO_DIRS[repo];
  try {
    return execFileSync('git', ['-C', dir, 'show', `${commit}:${relPath}`], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

export function classifySymbolExclusionMeta(def, spec = null, productConfig = null) {
  const codePrefix = spec?.code || productConfig?.code || 'IA';
  if (
    /migrations\/|__tests__|__mocks__|\/skills\/[^/]+\/scripts\/|\/tests?\/|(?:^|\/)test_[^/]+\.py$|_test\.py$|\.test\.|\.spec\.|_test\.go$|_test\.rs$|_tests\.rs$|_test\.dart$|Test\.swift$|Tests\.swift$|Test\.kt$|Tests\.kt$|\/PostHogTests|\/PostHogExample|\.stories\.|\/testdata\/|\/costs\/scripts\/|test-helpers\.ts$|testFixtures\.ts$/i.test(
      def.path
    )
  ) {
    const isMig = /migrations\//i.test(def.path);
    return {
      category: isMig ? 'migration' : 'internal',
      decisionCode: `${codePrefix}-ALL-D-EXCL-001`,
      reason: isMig ? 'Database migration file' : 'Test, fixture, mock, story, or internal script',
    };
  }
  const sharedFilter = spec?.sharedFileSymbolFilters?.[`${def.repo}:${def.path}`];
  if (typeof sharedFilter === 'function' && !sharedFilter(def)) {
    return {
      category: 'internal',
      decisionCode: `${codePrefix}-ALL-D-EXCL-SHARED`,
      reason: 'Out-of-product symbol inside a shared repository file',
    };
  }
  const extSymExcl = classifySymbolExternalExclusion(def, productConfig || spec?.productConfig || { code: codePrefix });
  if (extSymExcl) {
    return extSymExcl;
  }
  if (
    def.repo === 'posthog' &&
    /^products\/[^/]+\/backend\/(?:admin|apps|management\/commands)\//i.test(def.path)
  ) {
    return {
      category: 'internal',
      decisionCode: `${codePrefix}-API-D-EXCL-ADMIN-CMD`,
      reason: 'Internal Django admin, app config, or management command symbol',
    };
  }
  // Keep executable classes/enums/structs/impls everywhere, and keep public SDK interfaces/types in SDK repos
  // so documented JS/TS/Go/Rust/C# SDK type contracts (e.g. SendMessageResponse) remain verifiable.
  const isSdkRepo = def.repo && def.repo !== 'posthog';
  if (!isSdkRepo && (['interface', 'type_alias'].includes(def.kind) || /frontend\/.*types\.(ts|tsx)$/i.test(def.path))) {
    return {
      category: 'type-only',
      decisionCode: `${codePrefix}-UI-D-EXCL-002`,
      reason: 'Type-only TypeScript interface or type alias declaration',
    };
  }
  if (def.symbol && /(?:^|\.)_[a-z]/.test(def.symbol) && !/(?:^|\.)__(init|call)__$/.test(def.symbol)) {
    return {
      category: 'internal',
      decisionCode: `${codePrefix}-ALL-D-EXCL-PRIVATE`,
      reason: 'Private underscore-prefixed internal helper symbol',
    };
  }
  if (isSdkRepo && def.symbol && /\.(?:resetAndroidConfig|[a-zA-Z0-9_]*Internal)$/.test(def.symbol)) {
    return {
      category: 'internal',
      decisionCode: `${codePrefix}-SDK-D-EXCL-INTERNAL`,
      reason: 'Internal SDK helper method not part of public caller API',
    };
  }
  if (/formatters\.ts$|colors\.ts$|utils\.ts$/i.test(def.path) && (def.lines || 0) < 15) {
    const src = String(def.sliceText || '');
    const isExportedUtilityFn =
      !/colors\.ts$/i.test(def.path) &&
      /^\s*export\s+(?:default\s+)?(?:async\s+)?function\b|^\s*export\s+const\s+[A-Za-z0-9_$]+\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/m.test(
        src
      );
    if (!isExportedUtilityFn) {
      return {
        category: 'internal',
        decisionCode: `${codePrefix}-UI-D-EXCL-UTIL`,
        reason: 'Unexported presentational color/formatter/utility constant',
      };
    }
  }
  return null;
}

export function classifySymbolExclusion(def, spec = null) {
  const meta = classifySymbolExclusionMeta(def, spec, spec?.productConfig || null);
  return meta ? meta.category : null;
}

// --- Deterministic enclosing feature-flag extraction & propagation (Bug #4 & Triage §2.3) ---

const NON_GATING_CHROME_FLAGS = new Set([
  'today_rail_nav',
  'scene_menu_bar',
  'nav_panel_broadcast',
  'email_messaging_home',
  'advent_calendar',
  'workflows_advent_calendar',
  'posthog_3000_nav',
  'artificial_hog',
  'hedgehog_mode',
]);

function isNonGatingChromeFlag(flagName) {
  const norm = String(flagName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return !norm || NON_GATING_CHROME_FLAGS.has(norm);
}

function kebabOrSnakeToCamel(s) {
  return String(s || '')
    .trim()
    .replace(/[-_]+([a-zA-Z0-9])/g, (_, ch) => ch.toUpperCase());
}

function extractFlagKeyAliases(fileTextByKey) {
  const aliases = new Map();
  const globalCounts = new Map();
  const globalValues = new Map();

  for (const [fk, text] of fileTextByKey) {
    for (const m of text.matchAll(/(?:export\s+)?const\s+([A-Za-z0-9_]*FlagKeys[A-Za-z0-9_]*)\s*=\s*\{([\s\S]*?)\}/g)) {
      const objName = m[1];
      for (const kv of m[2].matchAll(/([A-Za-z0-9_]+)\s*:\s*['"]([A-Za-z0-9_-]+)['"]/g)) {
        aliases.set(`${objName}.${kv[1]}`, kv[2]);
        aliases.set(`${fk}::${objName}.${kv[1]}`, kv[2]);
      }
    }
    // Python & TS module-level flag constants (e.g. `FEATURE_FLAG = "workflows-email-activity"`, `DESTINATION_SUGGESTION_FLAG_KEY = "..."`)
    for (const m of text.matchAll(/^\s*(?:export\s+const\s+)?([A-Z][A-Z0-9_]*FLAG(?:_KEY)?)\s*(?::\s*[^=\n]+)?=\s*['"]([A-Za-z0-9][A-Za-z0-9_-]+)['"]/gm)) {
      const constName = m[1];
      const flagVal = m[2];
      aliases.set(`${fk}::${constName}`, flagVal);
      globalCounts.set(constName, (globalCounts.get(constName) || 0) + 1);
      globalValues.set(constName, flagVal);
    }
  }
  for (const [constName, cnt] of globalCounts) {
    if (cnt === 1 && constName !== 'FEATURE_FLAG') {
      aliases.set(constName, globalValues.get(constName));
    }
  }
  return aliases;
}

function resolveFlagConst(rawIdent, aliases, fileKey = null) {
  if (!rawIdent) return null;
  if (fileKey && aliases.has(`${fileKey}::${rawIdent}`)) return aliases.get(`${fileKey}::${rawIdent}`);
  if (aliases.has(rawIdent)) return aliases.get(rawIdent);
  return null;
}

export function extractFlagsFromText(text, aliases = new Map(), fileKey = null) {
  const found = new Set();
  const add = raw => {
    const clean = String(raw || '').trim();
    if (clean && !isNonGatingChromeFlag(clean)) found.add(clean);
  };
  const src = String(text || '');
  for (const m of src.matchAll(/\bFEATURE_FLAGS\.([A-Z0-9_]+)\b/g)) add(m[1]);
  for (const m of src.matchAll(/\buseFeatureFlag\(\s*['"]([A-Za-z0-9_-]+)['"]\s*\)/g)) add(m[1]);
  for (const m of src.matchAll(/\buseFeatureFlag\(\s*([A-Za-z0-9_]+\.[A-Za-z0-9_]+)\s*\)/g)) {
    add(resolveFlagConst(m[1], aliases, fileKey) || m[1]);
  }
  for (const m of src.matchAll(/<FlaggedFeature\b[^>]*\bflag=\{\s*(?:FEATURE_FLAGS\.([A-Z0-9_]+)|['"]([A-Za-z0-9_-]+)['"]|([A-Za-z0-9_]+\.[A-Za-z0-9_]+))\s*\}/g)) {
    const raw = m[1] || m[2] || (m[3] ? resolveFlagConst(m[3], aliases, fileKey) || m[3] : null);
    if (raw) add(raw);
  }
  for (const m of src.matchAll(/<FlaggedFeature\b[^>]*\bflag=['"]([A-Za-z0-9_-]+)['"]/g)) add(m[1]);
  for (const m of src.matchAll(/\bposthog_feature_flag\s*=\s*(?:['"]([A-Za-z0-9_-]+)['"]|([A-Z][A-Z0-9_]*FLAG(?:_KEY)?))\b/g)) {
    add(m[1] || resolveFlagConst(m[2], aliases, fileKey));
  }
  for (const m of src.matchAll(
    /\b(?:posthoganalytics\.feature_enabled|feature_enabled_or_false|posthog_feature_flag_enabled|is_feature_flag_enabled)\(\s*(?:['"]([A-Za-z0-9_-]+)['"]|([A-Z][A-Z0-9_]*FLAG(?:_KEY)?))\b/gs
  )) {
    add(m[1] || resolveFlagConst(m[2], aliases, fileKey));
  }
  for (const m of src.matchAll(
    /\b(?:_require_flag|_flag_enabled|gated_template_enabled|self\._user_with_feature|self\._check_flag|_workflows_flag_rolled_out)\(\s*(?:[^,)\n]+,\s*)?(?:['"]([A-Za-z0-9_-]+)['"]|([A-Z][A-Z0-9_]*FLAG(?:_KEY)?))\b/gs
  )) {
    add(m[1] || resolveFlagConst(m[2], aliases, fileKey));
  }
  for (const m of src.matchAll(/^\s*feature_flag:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/gm)) add(m[1]);
  return [...found];
}

function classifyFlagScope(flagName, spec) {
  const norm = String(flagName || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const slugNorm = spec.slug.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const productEquivs = new Set([
    slugNorm,
    `product_${slugNorm}`,
    `${slugNorm}_beta`,
    slugNorm.replace(/^support$/, 'conversations'),
    `product_${slugNorm.replace(/^support$/, 'conversations')}`,
    'conversations',
    'product_conversations',
  ]);
  if (slugNorm === 'ai_observability') {
    productEquivs.add('llm_analytics');
    productEquivs.add('product_llm_analytics');
    productEquivs.add('llm_observability');
  }
  if (productEquivs.has(norm)) return 'product';
  return 'subfeature';
}

function flagDistinctiveTokens(flagName, spec) {
  const stop = new Set([
    ...spec.slug.toLowerCase().split(/[-_]+/),
    ...spec.name.toLowerCase().split(/\s+/),
    'product', 'feature', 'flag', 'settings', 'platform', 'source', 'beta', 'enabled', 'enable',
    'posthog', 'conversations', 'traces', 'trace', 'llm', 'analytics', 'analytic', 'observability',
  ]);
  return String(flagName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 2 && !stop.has(t))
    .map(t => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t));
}

export function attachEnclosingFeatureFlags(allDefs, fileTextByKey, spec) {
  const aliases = extractFlagKeyAliases(fileTextByKey);
  const fileDirectFlags = new Map();
  const fileGateFlags = new Map();
  const allSubfeatureFlags = new Map(); // flag -> Set(sourceFiles)

  // Track gated workflow/CDP template IDs (`template-posthog-*`) and catalog step nodes
  const gatedTemplateFlags = new Map(); // templateId -> Set<{ flag, sourceFile }>
  const catalogNodeFlags = new Map(); // `${fk}::${nodeSym}` -> Set<flag>
  const mcpGeneratedToolFlags = new Map(); // camelCase or kebab tool/op -> Set<{ flag, sourceFile }>

  const addTemplateFlag = (templateId, flag, sourceFile) => {
    if (!templateId || !flag || isNonGatingChromeFlag(flag)) return;
    if (!gatedTemplateFlags.has(templateId)) gatedTemplateFlags.set(templateId, new Map());
    gatedTemplateFlags.get(templateId).set(flag, sourceFile);
  };

  for (const [fk, text] of fileTextByKey) {
    const [, relPath = ''] = fk.split(':');
    const flags = extractFlagsFromText(text, aliases, fk);
    fileDirectFlags.set(fk, flags);
    const lineCount = text.split('\n').length;
    const isYamlFile = /\.(?:ya?ml)$/i.test(fk);
    const hasExplicitFileGate = isYamlFile
      ? /^feature_flag:\s*['"]?[A-Za-z0-9_-]+['"]?\s*$/m.test(text)
      : (/\bposthog_feature_flag\s*=/.test(text) || /^\s*feature_flag:/m.test(text));
    if (hasExplicitFileGate) {
      const gateFlags = isYamlFile
        ? extractFlagsFromText((text.match(/^feature_flag:.*$/gm) || []).join('\n'), aliases, fk)
        : flags;
      fileGateFlags.set(fk, gateFlags);
    } else if (
      !isYamlFile &&
      flags.length > 0 &&
      flags.length <= 2 &&
      lineCount <= 260 &&
      !/Scene\.tsx$/i.test(relPath) &&
      !(/\.py$/i.test(relPath) && /\bclass\s+[A-Za-z0-9_]*(?:ViewSet|APIView|View)\b/.test(text))
    ) {
      fileGateFlags.set(fk, flags);
    } else {
      fileGateFlags.set(fk, []);
    }
    for (const fl of flags) {
      if (classifyFlagScope(fl, spec) === 'subfeature') {
        if (!allSubfeatureFlags.has(fl)) allSubfeatureFlags.set(fl, new Set());
        allSubfeatureFlags.get(fl).add(fk);
      }
    }

    // 1. Python `FLAG_GATED_TEMPLATE_IDS = { "template-...": "flag-..." }`
    for (const dictMatch of text.matchAll(/\bFLAG_GATED_TEMPLATE_IDS\s*(?::[^=]+)?=\s*\{([\s\S]*?)\}/g)) {
      for (const kv of dictMatch[1].matchAll(/['"](template-[a-z0-9_-]+)['"]\s*:\s*['"]([A-Za-z0-9_-]+)['"]/g)) {
        addTemplateFlag(kv[1], kv[2], relPath);
      }
    }

    // 2. TS `registerActionNodeCategory({ ... featureFlag: FEATURE_FLAGS.X, nodes: [...] })`
    for (const catMatch of text.matchAll(/registerActionNodeCategory\(\s*\{([\s\S]*?)\n\}\s*\)/g)) {
      const body = catMatch[1];
      const bodyLines = body.split('\n');
      const nodesIdx = bodyLines.findIndex(ln => /^\s*nodes\s*:/.test(ln));
      const headerPart = (nodesIdx >= 0 ? bodyLines.slice(0, nodesIdx) : bodyLines).join('\n');
      const catFlagMatch = /\bfeatureFlag:\s*(?:FEATURE_FLAGS\.([A-Z0-9_]+)|['"]([A-Za-z0-9_-]+)['"])/.exec(headerPart);
      const catFlag = catFlagMatch?.[1] || catFlagMatch?.[2] || null;
      for (let li = 0; li < bodyLines.length; li++) {
        const tmplMatch = /\btemplate_id:\s*['"](template-[a-z0-9_-]+)['"]/.exec(bodyLines[li]);
        if (!tmplMatch) continue;
        const tmplId = tmplMatch[1];
        const nearNode = bodyLines.slice(Math.max(nodesIdx >= 0 ? nodesIdx : 0, li - 6), Math.min(bodyLines.length, li + 4)).join('\n');
        const nodeFlagMatch = /\bfeatureFlag:\s*(?:FEATURE_FLAGS\.([A-Z0-9_]+)|['"]([A-Za-z0-9_-]+)['"])/.exec(nearNode);
        const nodeFlag = nodeFlagMatch?.[1] || nodeFlagMatch?.[2] || null;
        if (nodeFlag) addTemplateFlag(tmplId, nodeFlag, relPath);
        else if (catFlag) addTemplateFlag(tmplId, catFlag, relPath);
      }
    }

    // 3. TS catalog ternary gates: `featureFlags[FEATURE_FLAGS.X] ? [NODE_SYM] : []`
    for (const tern of text.matchAll(/featureFlags\[\s*FEATURE_FLAGS\.([A-Z0-9_]+)\s*\]\s*\?\s*\[\s*([A-Za-z0-9_]+)\s*\]/g)) {
      const flag = tern[1];
      const nodeSym = tern[2];
      if (isNonGatingChromeFlag(flag)) continue;
      const k = `${fk}::${nodeSym}`;
      if (!catalogNodeFlags.has(k)) catalogNodeFlags.set(k, new Set());
      catalogNodeFlags.get(k).add(flag);
      const nodeDeclRe = new RegExp(`const\\s+${escapeRegex(nodeSym)}\\b[\\s\\S]{0,600}?template_id:\\s*['"](template-[a-z0-9_-]+)['"]`);
      const tmplMatch = nodeDeclRe.exec(text);
      if (tmplMatch) addTemplateFlag(tmplMatch[1], flag, relPath);
    }
  }

  // 4. Propagate MCP YAML `feature_flag:` onto generated TS MCP tool definitions (`services/mcp/src/tools/generated/*.ts`)
  for (const d of allDefs) {
    if (d.kind !== 'yaml_tool') continue;
    const yamlFlag = d.featureFlag || extractFlagsFromText(d.sliceText, aliases, `${d.repo}:${d.path}`)[0];
    if (!yamlFlag || isNonGatingChromeFlag(yamlFlag)) continue;
    const keysToRegister = new Set([
      d.symbol,
      kebabOrSnakeToCamel(d.symbol),
      ...(d.unexpandedTool ? [d.unexpandedTool, kebabOrSnakeToCamel(d.unexpandedTool)] : []),
    ]);
    const opMatch = /^\s*operation:\s*['"]?([A-Za-z0-9_-]+)['"]?\s*$/m.exec(d.sliceText || '');
    if (opMatch) {
      keysToRegister.add(opMatch[1]);
      keysToRegister.add(kebabOrSnakeToCamel(opMatch[1]));
      if (d.confirmedActionPhase) {
        keysToRegister.add(`${opMatch[1]}_${d.confirmedActionPhase}`);
        keysToRegister.add(kebabOrSnakeToCamel(`${opMatch[1]}_${d.confirmedActionPhase}`));
      }
    }
    for (const k of keysToRegister) {
      if (!k) continue;
      if (!mcpGeneratedToolFlags.has(k)) mcpGeneratedToolFlags.set(k, new Map());
      mcpGeneratedToolFlags.get(k).set(yamlFlag, d.path);
    }
  }

  // 5. Propagate DRF ViewSet class/initial/guard flags to sibling ViewSet action methods in the same Python file
  const pyClassGuardFlags = new Map(); // `${fk}::${ClassName}` -> Set<flag>
  const pyHelperGuardFlags = new Map(); // `${fk}::${helperMethod}` -> Set<flag>
  for (const d of allDefs) {
    if (!/\.py$/i.test(d.path)) continue;
    const fk = `${d.repo}:${d.path}`;
    const direct = extractFlagsFromText(d.sliceText, aliases, fk);
    if (direct.length === 0) continue;
    const parts = String(d.symbol || '').split('.');
    if (
      parts.length === 1 &&
      /ViewSet$|APIView$|View$/.test(parts[0]) &&
      /(?:\bposthog_feature_flag\s*=|\bdef\s+(?:initial|get_permissions|check_permissions|check_object_permissions|_require_flag|_ensure_flag)\s*\()/.test(
        d.sliceText || ''
      )
    ) {
      const ck = `${fk}::${parts[0]}`;
      if (!pyClassGuardFlags.has(ck)) pyClassGuardFlags.set(ck, new Set());
      for (const fl of direct) pyClassGuardFlags.get(ck).add(fl);
    } else if (parts.length === 2) {
      const [cls, meth] = parts;
      if (/^(?:initial|get_permissions|check_permissions|check_object_permissions|_require_flag|_ensure_flag)$/.test(meth)) {
        const ck = `${fk}::${cls}`;
        if (!pyClassGuardFlags.has(ck)) pyClassGuardFlags.set(ck, new Set());
        for (const fl of direct) pyClassGuardFlags.get(ck).add(fl);
      } else if (
        /^_(?:require|ensure|check)_/.test(meth) &&
        !/\bif\s+[a-z_][a-z0-9_]*\s*(?:!=|==|\bin\b|\bnot\s+in\b)/.test(d.sliceText || '')
      ) {
        const hk = `${fk}::${cls}.${meth}`;
        if (!pyHelperGuardFlags.has(hk)) pyHelperGuardFlags.set(hk, new Set());
        for (const fl of direct) pyHelperGuardFlags.get(hk).add(fl);
      }
    }
  }

  // Pre-split lines per file for fast caller-site ±8-line guard checks
  const fileLinesByKey = new Map();
  for (const [fk, text] of fileTextByKey) fileLinesByKey.set(fk, text.split('\n'));

  // Map file basename stem -> importing file keys (same repo, supporting ./, ../, ~/, and products/ imports)
  const importersByFile = new Map();
  for (const [fk, text] of fileTextByKey) {
    const [repo] = fk.split(':');
    for (const m of text.matchAll(/from\s+['"]((?:\.\.?\/|~\/|products\/)[^'"]+)['"]/g)) {
      const stem = basename(m[1]).replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '');
      if (!stem || stem === 'index') continue;
      const k = `${repo}:${stem}`;
      if (!importersByFile.has(k)) importersByFile.set(k, new Set());
      importersByFile.get(k).add(fk);
    }
  }

  const subfeatureMatchers = [...allSubfeatureFlags.entries()]
    .map(([flag, sources]) => ({
      flag,
      tokens: [...new Set(flagDistinctiveTokens(flag, spec))],
      sources: [...sources],
    }))
    .filter(m => m.tokens.length >= 2);

  for (const d of allDefs) {
    const fk = `${d.repo}:${d.path}`;
    const byFlag = new Map();
    const addFlag = (flag, via, sourceFile = null) => {
      if (!flag || isNonGatingChromeFlag(flag)) return;
      if (!byFlag.has(flag)) {
        byFlag.set(flag, { flag, scope: classifyFlagScope(flag, spec), via, ...(sourceFile ? { sourceFile } : {}) });
      }
    };

    if (d.featureFlag) addFlag(d.featureFlag, 'direct');
    for (const fl of extractFlagsFromText(d.sliceText, aliases, fk)) addFlag(fl, 'direct');
    for (const fl of fileGateFlags.get(fk) || []) addFlag(fl, 'file');
    for (const fl of catalogNodeFlags.get(`${fk}::${d.symbol}`) || []) addFlag(fl, 'catalog', d.path);

    // Generated MCP TypeScript tools inherit their YAML tool's `feature_flag:`
    if (/services\/mcp\/src\/tools\/generated\//.test(d.path)) {
      const mcpHits =
        mcpGeneratedToolFlags.get(d.symbol) ||
        mcpGeneratedToolFlags.get(String(d.symbol || '').replace(/Schema$/, ''));
      if (mcpHits) {
        for (const [fl, srcYaml] of mcpHits) addFlag(fl, 'mcp-yaml', srcYaml);
      }
      for (const m of String(d.sliceText || '').matchAll(/\bname:\s*['"]([a-z0-9][a-z0-9_-]+)['"]/g)) {
        const byToolName = mcpGeneratedToolFlags.get(m[1]);
        if (byToolName) {
          for (const [fl, srcYaml] of byToolName) addFlag(fl, 'mcp-yaml', srcYaml);
        }
      }
    }

    // DRF ViewSet class / helper guard propagation
    if (/\.py$/i.test(d.path) && d.symbol) {
      const [cls] = String(d.symbol).split('.');
      for (const fl of pyClassGuardFlags.get(`${fk}::${cls}`) || []) addFlag(fl, 'viewset-guard', d.path);
      for (const callMatch of String(d.sliceText || '').matchAll(/\bself\.(_(?:require|ensure|check)_[A-Za-z0-9_]+)\s*\(/g)) {
        for (const fl of pyHelperGuardFlags.get(`${fk}::${cls}.${callMatch[1]}`) || []) {
          addFlag(fl, 'helper-guard', d.path);
        }
      }
    }

    // Gated workflow/CDP `template_id` propagation (e.g. `id: 'template-posthog-classify'` in `nodejs/src/cdp/templates/**`)
    for (const tmplMatch of String(d.sliceText || '').matchAll(/\b(?:id|template_id)\s*:\s*['"](template-[a-z0-9_-]+)['"]/g)) {
      const tfMap = gatedTemplateFlags.get(tmplMatch[1]);
      if (tfMap && (/nodejs\/src\/cdp\/templates\//.test(d.path) || /hogflows\/(?:registry|steps)\//.test(d.path))) {
        for (const [fl, srcFile] of tfMap) addFlag(fl, 'template-gate', srcFile);
      }
    }

    // Caller-site guard check: look ±8 lines around `<Symbol` or `Symbol(` in importing files
    const stem = basename(d.path).replace(/\.(ts|tsx|js|jsx|mjs|cjs|py|rs)$/, '');
    const importers = importersByFile.get(`${d.repo}:${stem}`);
    if (importers && d.symbol && d.symbol.length >= 3) {
      const symRe = new RegExp(`(?:<|\\b)${d.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\b|\\s|>|\\()`);
      for (const impKey of importers) {
        if (impKey === fk) continue;
        const lines = fileLinesByKey.get(impKey) || [];
        for (let idx = 0; idx < lines.length; idx++) {
          if (!symRe.test(lines[idx])) continue;
          const windowText = lines.slice(Math.max(0, idx - 8), Math.min(lines.length, idx + 9)).join('\n');
          for (const fl of extractFlagsFromText(windowText, aliases, impKey)) {
            addFlag(fl, 'caller', impKey.split(':')[1]);
          }
          for (const tmplMatch of windowText.matchAll(/['"](template-[a-z0-9_-]+)['"]/g)) {
            const tfMap = gatedTemplateFlags.get(tmplMatch[1]);
            if (tfMap) {
              for (const [fl, srcFile] of tfMap) addFlag(fl, 'caller-template', srcFile);
            }
          }
        }
      }
    }

    // Subsystem-matched subfeature flag propagation
    const pathAndSymLower = `${d.path} ${d.symbol || ''}`.toLowerCase();
    for (const m of subfeatureMatchers) {
      if (m.tokens.every(tok => pathAndSymLower.includes(tok))) {
        addFlag(m.flag, 'subsystem', m.sources[0]?.split(':')[1]);
      }
    }

    d.featureFlags = [...byFlag.values()];
    const primarySubFlag = d.featureFlags.find(f => f.scope === 'subfeature');
    d.featureFlag = primarySubFlag ? primarySubFlag.flag : null;
  }
}

function buildLiveDocSlugTokenSets(spec, liveDocPaths = null) {
  const configuredDocPrefixes =
    Array.isArray(spec?.docs_prefixes) && spec.docs_prefixes.length > 0
      ? spec.docs_prefixes
      : Array.isArray(spec?.productConfig?.docs_prefixes) && spec.productConfig.docs_prefixes.length > 0
        ? spec.productConfig.docs_prefixes
        : spec?.docs_prefix
          ? [spec.docs_prefix]
          : [];
  let paths = liveDocPaths;
  if (!Array.isArray(paths) && configuredDocPrefixes.length > 0) {
    try {
      const phcomCommit = getOriginMaster('posthog-com');
      paths = listTreeFiles('posthog-com', phcomCommit, configuredDocPrefixes).filter(
        p => /\.(md|mdx)$/i.test(p) && !p.includes('/_snippets/') && !p.includes('/_examples/')
      );
    } catch {
      paths = [];
    }
  }
  const sing = t => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t);
  const tokenizeSlug = s =>
    new Set(
      String(s || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(t => t.length >= 2 && t !== 'index')
        .map(sing)
    );
  const pageSets = [];
  for (const p of paths || []) {
    const matchedPrefix = configuredDocPrefixes
      .map(pr => pr.replace(/\/+$/, ''))
      .find(pr => p.startsWith(`${pr}/`));
    const rel = (matchedPrefix ? p.slice(matchedPrefix.length + 1) : basename(p)).replace(/\.(?:mdx|md)$/i, '');
    const base = basename(rel);
    const fullToks = tokenizeSlug(rel);
    const baseToks = tokenizeSlug(base);
    if (fullToks.size > 0) pageSets.push({ fullToks, baseToks });
  }
  return pageSets;
}

export function excludeUnreleasedSubfeatureDefs(allDefs, spec, fileTextByKey = null, liveDocPaths = null) {
  const pageSlugSets = buildLiveDocSlugTokenSets(spec, liveDocPaths);
  const isFlagDocumentedByLivePage = flagName => {
    const toks = [...new Set(flagDistinctiveTokens(flagName, spec))];
    if (toks.length === 0) return false;
    if (toks.length === 1) {
      return pageSlugSets.some(ps => ps.baseToks.size === 1 && ps.baseToks.has(toks[0]));
    }
    return pageSlugSets.some(ps => toks.every(t => ps.fullToks.has(t)));
  };

  let flaggedUnreleasedCount = 0;
  for (const d of allDefs) {
    if (d.excludedReason) continue;
    const unreleasedSubFlags = (d.featureFlags || []).filter(
      f => f.scope === 'subfeature' && !isFlagDocumentedByLivePage(f.flag)
    );
    if (unreleasedSubFlags.length === 0) {
      // Any subfeature flag on this unit already has a dedicated live docs page (e.g. `WORKFLOWS_PUSH_NOTIFICATIONS` -> `/push-notifications/*`),
      // so keep it in the GA `Public surfaces` denominator rather than marking it flag-gated.
      d.featureFlag = null;
      continue;
    }
    d.featureFlag = unreleasedSubFlags[0].flag;
    flaggedUnreleasedCount++;
    if (spec?.excludeFlaggedFromIndex) {
      d.excludedReason = 'internal';
      d.excludedCode = `${spec?.code || 'IA'}-ALL-D-EXCL-FLAG`;
      d.excludedDetail = `Unreleased subfeature flag (${unreleasedSubFlags[0].flag})`;
      d.excludedSubfeatureFlag = unreleasedSubFlags[0].flag;
    }
  }
  return flaggedUnreleasedCount;
}

// --- Deterministic 1-hop intra-product TS/JS/Python import graph ---

const ROUTER_OR_BARREL_HUB_RE = /(?:^|\/)(?:manifest\.tsx?|routes\.py|urls\.(?:py|ts)|apps\.py|facade\/(?:api|contracts|__init__)\.py)$/i;
const SHARED_UTIL_LEAF_RE = /(?:^|\/)(?:constants|utils|helpers|types|colors|formatters)\.(?:ts|tsx|js|py)$/i;

export function buildIntraProductImportGraph(fileTextByKey) {
  const inScopeKeys = new Set(fileTextByKey.keys());
  const forward = new Map(); // srcKey -> Set<dstKey>
  const reverse = new Map(); // dstKey -> Set<srcKey>

  const link = (src, dst) => {
    if (!src || !dst || src === dst || !inScopeKeys.has(src) || !inScopeKeys.has(dst)) return;
    if (!forward.has(src)) forward.set(src, new Set());
    forward.get(src).add(dst);
    if (!reverse.has(dst)) reverse.set(dst, new Set());
    reverse.get(dst).add(src);
  };

  const resolveJsTarget = (repo, fromPath, rawSpec) => {
    let base = null;
    if (rawSpec.startsWith('.')) {
      base = posix.normalize(posix.join(posix.dirname(fromPath), rawSpec));
    } else if (repo === 'posthog' && /^(?:~\/)?products\//.test(rawSpec)) {
      base = posix.normalize(rawSpec.replace(/^~\//, ''));
    }
    if (!base) return null;
    const stripped = base.replace(/\.(?:ts|tsx|js|jsx|mjs|cjs)$/, '');
    for (const cand of [
      base,
      `${stripped}.ts`,
      `${stripped}.tsx`,
      `${stripped}.js`,
      `${stripped}.jsx`,
      `${stripped}.mjs`,
      `${stripped}/index.ts`,
      `${stripped}/index.tsx`,
      `${stripped}/index.js`,
    ]) {
      const k = `${repo}:${cand}`;
      if (inScopeKeys.has(k)) return k;
    }
    return null;
  };

  const resolvePyTargets = (repo, fromPath, rawMod, importedNames = []) => {
    const hits = [];
    let modBase = null;
    if (rawMod.startsWith('.')) {
      const dotsMatch = /^(\.+)(.*)$/.exec(rawMod);
      if (!dotsMatch) return hits;
      const dots = dotsMatch[1].length;
      const rest = dotsMatch[2].replace(/\./g, '/');
      let dir = posix.dirname(fromPath);
      for (let up = 1; up < dots; up++) dir = posix.dirname(dir);
      modBase = rest ? posix.normalize(posix.join(dir, rest)) : posix.normalize(dir);
    } else {
      modBase = posix.normalize(rawMod.replace(/\./g, '/'));
    }
    for (const cand of [`${modBase}.py`, `${modBase}/__init__.py`]) {
      const k = `${repo}:${cand}`;
      if (inScopeKeys.has(k)) hits.push(k);
    }
    for (const nm of importedNames) {
      if (!nm || nm === '*') continue;
      for (const cand of [`${modBase}/${nm}.py`, `${modBase}/${nm}/__init__.py`]) {
        const k = `${repo}:${cand}`;
        if (inScopeKeys.has(k)) hits.push(k);
      }
    }
    return hits;
  };

  for (const [fk, text] of fileTextByKey) {
    const colonIdx = fk.indexOf(':');
    const repo = fk.slice(0, colonIdx);
    const relPath = fk.slice(colonIdx + 1);
    const ext = extname(relPath).toLowerCase();
    const src = String(text || '');

    if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
      for (const m of src.matchAll(/^[ \t]*(?:import(?!\s+type\b)|export)\s+(?:(?:[^;\n'"]|\n(?![ \t]*(?:import|export)\s))*?\s+from\s+)?['"]([^'"]+)['"][ \t]*;?/gm)) {
        const target = resolveJsTarget(repo, relPath, m[1].trim());
        if (target) link(fk, target);
      }
    } else if (ext === '.py') {
      for (const m of src.matchAll(/^[ \t]*from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+\(?([^#\n)]+)\)?/gm)) {
        const names = m[2]
          .split(',')
          .map(s => s.trim().split(/\s+as\s+/)[0].trim())
          .filter(Boolean);
        for (const target of resolvePyTargets(repo, relPath, m[1].trim(), names)) link(fk, target);
      }
      for (const m of src.matchAll(/^[ \t]*import\s+([A-Za-z_][A-Za-z0-9_.]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_.]*)*)/gm)) {
        for (const part of m[1].split(',')) {
          const mod = part.trim().split(/\s+as\s+/)[0].trim();
          for (const target of resolvePyTargets(repo, relPath, mod, [])) link(fk, target);
        }
      }
    }
  }

  return { forward, reverse };
}

export function propagateOneHopImportCoverage(coveredFileKeys, importGraph) {
  const expanded = new Set(coveredFileKeys);
  const { forward, reverse } = importGraph;
  for (const fk of coveredFileKeys) {
    const relPath = fk.slice(fk.indexOf(':') + 1);
    if (!ROUTER_OR_BARREL_HUB_RE.test(relPath)) {
      const outs = forward.get(fk);
      if (outs && outs.size <= 45) {
        for (const dst of outs) expanded.add(dst);
      }
    }
    if (!SHARED_UTIL_LEAF_RE.test(relPath)) {
      const ins = reverse.get(fk);
      if (ins && ins.size <= 4) {
        for (const src of ins) {
          const srcRel = src.slice(src.indexOf(':') + 1);
          if (!ROUTER_OR_BARREL_HUB_RE.test(srcRel)) expanded.add(src);
        }
      }
    }
  }
  return expanded;
}

// --- General onboarding TSX (`onboarding/...` -> `posthog:docs/onboarding/...`) & `_snippets/*` MDX inliner ---

function skipJsToken(src, i) {
  const ch = src[i];
  const next = src[i + 1];
  if (ch === '/' && next === '/') {
    let k = i + 2;
    while (k < src.length && src[k] !== '\n') k++;
    return k;
  }
  if (ch === '/' && next === '*') {
    let k = i + 2;
    while (k + 1 < src.length && !(src[k] === '*' && src[k + 1] === '/')) k++;
    return Math.min(src.length, k + 2);
  }
  if (ch === "'" || ch === '"') {
    // English contractions/possessives in JSX text (`PostHog's`, `users'`, `doesn't`) follow `[A-Za-z0-9_]`
    if (ch === "'" && i > 0 && /[A-Za-z0-9_]/.test(src[i - 1])) return i + 1;
    let k = i + 1;
    while (k < src.length && src[k] !== ch && src[k] !== '\n') {
      if (src[k] === '\\') k += 2;
      else k++;
    }
    return src[k] === ch ? k + 1 : k;
  }
  if (ch === '`') {
    let k = i + 1;
    while (k < src.length && src[k] !== '`') {
      if (src[k] === '\\') {
        k += 2;
      } else if (src[k] === '$' && src[k + 1] === '{') {
        const endExpr = scanBalanced(src, k + 1, '{', '}');
        k = endExpr >= 0 ? endExpr + 1 : k + 2;
      } else {
        k++;
      }
    }
    return k < src.length ? k + 1 : k;
  }
  return -1;
}

function scanBalanced(src, startIdx, openCh, closeCh) {
  if (src[startIdx] !== openCh) return -1;
  let depth = 0;
  let i = startIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === openCh) {
      depth++;
      i++;
      continue;
    }
    if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
      i++;
      continue;
    }
    const jumped = skipJsToken(src, i);
    if (jumped > i) {
      i = jumped;
      continue;
    }
    i++;
  }
  return -1;
}

function scanJsxOpenTagEnd(src, ltIdx) {
  let i = ltIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const jumped = skipJsToken(src, i);
      i = jumped > i ? jumped : i + 1;
      continue;
    }
    if (ch === '{') {
      const endBrace = scanBalanced(src, i, '{', '}');
      if (endBrace < 0) return -1;
      i = endBrace + 1;
      continue;
    }
    if (ch === '>') return i;
    i++;
  }
  return -1;
}

function scanMatchingJsxElement(src, ltIdx, tagName) {
  const openEnd = scanJsxOpenTagEnd(src, ltIdx);
  if (openEnd < 0) return null;
  const openTagRaw = src.slice(ltIdx, openEnd + 1);
  if (/\/\s*>$/.test(openTagRaw)) {
    return { openEnd, closeEnd: openEnd + 1, attrs: openTagRaw.slice(tagName.length + 1, -2), inner: '' };
  }
  let depth = 1;
  let i = openEnd + 1;
  const openRe = new RegExp(`^<${escapeRegex(tagName)}(?:\\s|>|\\/)`);
  const closeRe = new RegExp(`^<\\/${escapeRegex(tagName)}\\s*>`);
  while (i < src.length) {
    if (src[i] === '{') {
      // Check if JSX element appears inside brace expression only when scanning outer content; for matching tag, skip balanced braces unless nested same-tag
      const sub = src.slice(i);
      if (!sub.includes(`<${tagName}`) && !sub.includes(`</${tagName}`)) {
        const eb = scanBalanced(src, i, '{', '}');
        if (eb >= 0) { i = eb + 1; continue; }
      }
    }
    if (src[i] === '<') {
      const rest = src.slice(i);
      const cm = closeRe.exec(rest);
      if (cm) {
        depth--;
        if (depth === 0) {
          return {
            openEnd,
            closeEnd: i + cm[0].length,
            attrs: openTagRaw.slice(tagName.length + 1, -1),
            inner: src.slice(openEnd + 1, i),
          };
        }
        i += cm[0].length;
        continue;
      }
      const om = openRe.exec(rest);
      if (om) {
        const nestedOpenEnd = scanJsxOpenTagEnd(src, i);
        if (nestedOpenEnd >= 0) {
          if (!/\/\s*>$/.test(src.slice(i, nestedOpenEnd + 1))) depth++;
          i = nestedOpenEnd + 1;
          continue;
        }
      }
    }
    i++;
  }
  return null;
}

function dedentString(raw) {
  const unescaped = String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\\`/g, '`')
    .replace(/\\\$\{/g, '${');
  const lines = unescaped.split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  let minIndent = Infinity;
  for (const ln of lines) {
    if (!ln.trim()) continue;
    const ind = ln.match(/^[ \t]*/)[0].length;
    if (ind < minIndent) minIndent = ind;
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return lines.join('\n');
  return lines.map(ln => (ln.trim() ? ln.slice(minIndent) : '')).join('\n');
}

function extractStringOrDedentValue(expr) {
  const s = String(expr || '').trim();
  const dedentMatch = /^(?:dedent)?`([\s\S]*)`$/.exec(s);
  if (dedentMatch) return dedentString(dedentMatch[1]);
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1).replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\"/g, '"');
  }
  return null;
}

function extractPropValueFromAttrs(attrs, propName) {
  const re = new RegExp(`\\b${escapeRegex(propName)}\\s*=\\s*`);
  const m = re.exec(attrs);
  if (!m) return null;
  let i = m.index + m[0].length;
  if (attrs[i] === "'" || attrs[i] === '"') {
    const q = attrs[i];
    let end = i + 1;
    while (end < attrs.length && attrs[end] !== q) {
      if (attrs[end] === '\\') end += 2;
      else end++;
    }
    return extractStringOrDedentValue(attrs.slice(i, end + 1));
  }
  if (attrs[i] === '{') {
    const endBrace = scanBalanced(attrs, i, '{', '}');
    if (endBrace < 0) return null;
    const inner = attrs.slice(i + 1, endBrace).trim();
    return extractStringOrDedentValue(inner) ?? inner;
  }
  return null;
}

function formatSafeCodeFence(lang, codeText, label = '') {
  const cleanCode = String(codeText || '').replace(/\s+$/, '');
  if (!cleanCode.trim()) return '';
  const normLang = String(lang || '').trim();
  if (/^(?:prose|PROSE_LANGUAGE)$/i.test(normLang)) {
    return label ? `\n\n**${label}:** ${cleanCode.trim()}\n\n` : `\n\n${cleanCode.trim()}\n\n`;
  }
  let maxTicks = 2;
  for (const m of cleanCode.matchAll(/`+/g)) {
    if (m[0].length > maxTicks) maxTicks = m[0].length;
  }
  const fence = '`'.repeat(maxTicks + 1);
  const info = normLang.replace(/[^a-zA-Z0-9_+-]/g, '');
  return `\n\n${fence}${info}\n${cleanCode}\n${fence}\n\n`;
}

function cleanJsxMarkdownBody(inner) {
  const trimmed = String(inner || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const val = extractStringOrDedentValue(trimmed.slice(1, -1).trim());
    if (val !== null) return val;
  }
  const dedented = dedentString(
    String(inner || '')
      .replace(/\{\s*['"]\s*['"]\s*\}/g, ' ')
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  );
  return dedented;
}

function renderCodeBlockElement(attrs, constBlocksMap) {
  const blocksIdx = attrs.search(/\bblocks\s*=\s*\{/);
  if (blocksIdx >= 0) {
    const braceStart = attrs.indexOf('{', blocksIdx);
    const braceEnd = scanBalanced(attrs, braceStart, '{', '}');
    if (braceEnd > braceStart) {
      const arrSrc = attrs.slice(braceStart + 1, braceEnd).trim();
      if (arrSrc.startsWith('[')) {
        const arrEnd = scanBalanced(arrSrc, 0, '[', ']');
        const body = arrEnd > 0 ? arrSrc.slice(1, arrEnd) : arrSrc.slice(1);
        const out = [];
        let k = 0;
        while (k < body.length) {
          while (k < body.length && /[\s,]/.test(body[k])) k++;
          if (k >= body.length) break;
          if (body[k] === '{') {
            const objEnd = scanBalanced(body, k, '{', '}');
            if (objEnd < 0) break;
            const objStr = body.slice(k + 1, objEnd);
            const lang = extractPropFieldFromObject(objStr, 'language') || '';
            const file = extractPropFieldFromObject(objStr, 'file') || '';
            const code = extractPropFieldFromObject(objStr, 'code') || '';
            if (code) out.push(formatSafeCodeFence(lang, code, file));
            k = objEnd + 1;
          } else {
            const idm = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(body.slice(k));
            if (idm) {
              const cb = constBlocksMap.get(idm[0]);
              if (cb) out.push(formatSafeCodeFence(cb.language, cb.code, cb.file));
              k += idm[0].length;
            } else {
              k++;
            }
          }
        }
        return out.join('\n');
      }
    }
  }
  const lang = extractPropValueFromAttrs(attrs, 'language') || '';
  const code = extractPropValueFromAttrs(attrs, 'code') || '';
  return formatSafeCodeFence(lang, code);
}

function extractPropFieldFromObject(objStr, fieldName) {
  const re = new RegExp(`\\b${escapeRegex(fieldName)}\\s*:\\s*`);
  const m = re.exec(objStr);
  if (!m) return null;
  let i = m.index + m[0].length;
  while (i < objStr.length && /\s/.test(objStr[i])) i++;
  if (objStr[i] === "'" || objStr[i] === '"') {
    const q = objStr[i];
    let end = i + 1;
    while (end < objStr.length && objStr[end] !== q) {
      if (objStr[end] === '\\') end += 2;
      else end++;
    }
    return extractStringOrDedentValue(objStr.slice(i, end + 1));
  }
  if (objStr.slice(i).startsWith('dedent`') || objStr[i] === '`') {
    const tickStart = objStr.indexOf('`', i);
    let end = tickStart + 1;
    while (end < objStr.length && objStr[end] !== '`') {
      if (objStr[end] === '\\') end += 2;
      else if (objStr[end] === '$' && objStr[end + 1] === '{') {
        const eb = scanBalanced(objStr, end + 1, '{', '}');
        end = eb >= 0 ? eb + 1 : end + 2;
      } else end++;
    }
    return dedentString(objStr.slice(tickStart + 1, end));
  }
  const idm = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(objStr.slice(i));
  return idm ? idm[0] : null;
}

function renderHtmlTableToMarkdown(tableInner) {
  const rows = [];
  for (const rm of String(tableInner || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const cleaned = cm[2]
        .replace(/\{\s*['"]\s*['"]\s*\}/g, ' ')
        .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => `\`${c.trim().replace(/\|/g, '\\|')}\``)
        .replace(/<a\b[^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
        .replace(/<br\s*\/?>/gi, '; ')
        .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
        .replace(/\|/g, '\\|')
        .replace(/\s+/g, ' ')
        .trim();
      cells.push(cleaned);
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map(r => r.length));
  const fmtRow = r => `| ${Array.from({ length: colCount }, (_, idx) => r[idx] || '').join(' | ')} |`;
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  return [fmtRow(rows[0]), sep, ...rows.slice(1).map(fmtRow)].join('\n');
}

function renderJsxFragmentToMarkdown(jsxSrc, { snippetMap = new Map(), constBlocksMap = new Map() } = {}) {
  const parts = [];
  let i = 0;
  while (i < jsxSrc.length) {
    // Check `{SnippetName && <SnippetName ... />}` or function-body/conditional JSX `{ ... <Markdown>... }`
    if (jsxSrc[i] === '{') {
      const eb = scanBalanced(jsxSrc, i, '{', '}');
      if (eb > i) {
        const expr = jsxSrc.slice(i + 1, eb).trim();
        const condComp = /^[^<]*<([A-Z][A-Za-z0-9_]*)\b[^>]*\/\s*>$/.exec(expr);
        if (condComp && snippetMap.has(condComp[1])) {
          parts.push(snippetMap.get(condComp[1]).trim());
        } else if (/<(?:Markdown|CodeBlock|Blockquote|CalloutBox|table)\b/.test(expr)) {
          const nested = renderJsxFragmentToMarkdown(expr, { snippetMap, constBlocksMap });
          if (nested) parts.push(nested);
        }
        i = eb + 1;
        continue;
      }
    }
    if (jsxSrc[i] === '<') {
      const htmlTableM = /^<table\b/i.exec(jsxSrc.slice(i));
      if (htmlTableM) {
        const el = scanMatchingJsxElement(jsxSrc, i, 'table');
        if (el) {
          const tblMd = renderHtmlTableToMarkdown(el.inner);
          if (tblMd) parts.push(tblMd);
          i = el.closeEnd;
          continue;
        }
      }
      const tagMatch = /^<([A-Z][A-Za-z0-9_.]*)\b/.exec(jsxSrc.slice(i));
      if (tagMatch) {
        const tag = tagMatch[1];
        const el = scanMatchingJsxElement(jsxSrc, i, tag);
        if (el) {
          if (tag === 'CodeBlock') {
            const cb = renderCodeBlockElement(el.attrs, constBlocksMap).trim();
            if (cb) parts.push(cb);
          } else if (tag === 'Markdown') {
            const md = cleanJsxMarkdownBody(el.inner);
            if (md) parts.push(md);
          } else if (tag === 'Blockquote' || tag === 'CalloutBox') {
            const title = tag === 'CalloutBox' ? extractPropValueFromAttrs(el.attrs, 'title') : null;
            const innerMd = renderJsxFragmentToMarkdown(el.inner, { snippetMap, constBlocksMap }).trim() || cleanJsxMarkdownBody(el.inner);
            if (innerMd) {
              const lines = innerMd.split('\n');
              if (title && lines.length > 0) lines[0] = `**${title}:** ${lines[0]}`;
              parts.push(lines.map(l => (l.trim() ? `> ${l}` : '>')).join('\n'));
            }
          } else if (snippetMap.has(tag)) {
            parts.push(snippetMap.get(tag).trim());
          } else if (el.inner) {
            const nested = renderJsxFragmentToMarkdown(el.inner, { snippetMap, constBlocksMap });
            if (nested) parts.push(nested);
          }
          i = el.closeEnd;
          continue;
        }
      }
    }
    i++;
  }
  return parts.filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

function extractTopLevelStepFields(objSlice) {
  let title = null;
  let contentSrc = null;
  let i = 0;
  while (i < objSlice.length) {
    const ch = objSlice[i];
    if (ch === '{' || ch === '(' || ch === '[') {
      const closeCh = ch === '{' ? '}' : ch === '(' ? ')' : ']';
      const eb = scanBalanced(objSlice, i, ch, closeCh);
      i = eb >= 0 ? eb + 1 : i + 1;
      continue;
    }
    const jumped = skipJsToken(objSlice, i);
    if (jumped > i) {
      i = jumped;
      continue;
    }
    const propM = /^(title|content)\s*:\s*/.exec(objSlice.slice(i));
    if (propM && (i === 0 || /[\s,{]/.test(objSlice[i - 1]))) {
      const key = propM[1];
      let valStart = i + propM[0].length;
      while (valStart < objSlice.length && /\s/.test(objSlice[valStart])) valStart++;
      if (key === 'title') {
        title = extractPropFieldFromObject(objSlice.slice(i), 'title');
        i = valStart + 1;
        continue;
      }
      if (key === 'content') {
        if (objSlice[valStart] === '(') {
          const pEnd = scanBalanced(objSlice, valStart, '(', ')');
          if (pEnd > valStart) {
            contentSrc = objSlice.slice(valStart + 1, pEnd);
            i = pEnd + 1;
            continue;
          }
        } else if (objSlice[valStart] === '<') {
          const tagM = /^<([A-Za-z0-9_.]*)/.exec(objSlice.slice(valStart));
          if (tagM && tagM[1]) {
            const el = scanMatchingJsxElement(objSlice, valStart, tagM[1]);
            if (el) {
              contentSrc = objSlice.slice(valStart, el.closeEnd);
              i = el.closeEnd;
              continue;
            }
          } else {
            const closeFrag = objSlice.indexOf('</>', valStart + 2);
            if (closeFrag > valStart) {
              contentSrc = objSlice.slice(valStart + 2, closeFrag);
              i = closeFrag + 3;
              continue;
            }
          }
        }
      }
    }
    i++;
  }
  return title && contentSrc ? { title, contentSrc } : null;
}

function extractStepObjectsFromTsx(tsxText) {
  const steps = [];
  let i = 0;
  while (i < tsxText.length) {
    if (tsxText[i] === '{') {
      const endObj = scanBalanced(tsxText, i, '{', '}');
      if (endObj > i) {
        const step = extractTopLevelStepFields(tsxText.slice(i + 1, endObj));
        if (step) {
          steps.push(step);
          i = endObj + 1;
          continue;
        }
      }
      i++;
      continue;
    }
    const jumped = skipJsToken(tsxText, i);
    if (jumped > i) {
      i = jumped;
      continue;
    }
    i++;
  }
  return steps;
}

function resolveGitCandidate(repo, commit, baseRelPath, exts = ['', '.mdx', '.md', '.tsx', '.ts', '/index.tsx', '/index.ts']) {
  for (const ext of exts) {
    const cand = `${baseRelPath}${ext}`;
    const txt = readGitFile(repo, commit, cand);
    if (txt !== null) return { path: cand, text: txt };
  }
  return null;
}

const ESM_IMPORT_RE = /^[ \t]*import\s+((?:[^;\n'"]|\n(?![ \t]*import\s))+?)\s+from\s+['"]([^'"]+)['"][ \t]*;?/gm;

function renderOnboardingTsxToMarkdown(tsxRelPath, tsxText, posthogCommit, externalSnippets = new Map(), visited = new Set()) {
  const visitKey = `posthog:${tsxRelPath}`;
  if (visited.has(visitKey)) return '';
  const nextVisited = new Set(visited);
  nextVisited.add(visitKey);

  const localSnippets = new Map(externalSnippets);
  const constBlocksMap = new Map();

  // Resolve local relative helper/snippet imports inside `posthog:docs/onboarding/...`
  for (const m of tsxText.matchAll(ESM_IMPORT_RE)) {
    const specStr = m[1].trim();
    const specTarget = m[2].trim();
    if (!specTarget.startsWith('.')) continue;
    const relTarget = posix.normalize(posix.join(posix.dirname(tsxRelPath), specTarget));
    const resolved = resolveGitCandidate('posthog', posthogCommit, relTarget, ['', '.tsx', '.ts', '/index.tsx', '/index.ts']);
    if (!resolved) continue;

    // Extract exported constant code tab objects (e.g. `export const GO_OTEL_TAB = { language: ..., file: 'Go', code: "..." }`)
    for (const cm of resolved.text.matchAll(/export\s+const\s+([A-Za-z0-9_]+)\s*(?::[^=]+)?=\s*\{([\s\S]*?)\n\}/g)) {
      const name = cm[1];
      const body = cm[2];
      const code = extractPropFieldFromObject(body, 'code');
      if (code) {
        constBlocksMap.set(name, {
          language: extractPropFieldFromObject(body, 'language') || 'text',
          file: extractPropFieldFromObject(body, 'file') || '',
          code,
        });
      }
    }

    const importedNames = [];
    const braceM = /\{([^}]+)\}/.exec(specStr);
    if (braceM) {
      for (const part of braceM[1].split(',')) {
        const [orig, alias] = part.trim().split(/\s+as\s+/).map(x => x.trim());
        if (orig) importedNames.push(alias || orig);
      }
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(specStr)) {
      importedNames.push(specStr);
    }
    for (const nm of importedNames) {
      if (!constBlocksMap.has(nm) && /^[A-Z]/.test(nm) && !localSnippets.has(nm)) {
        const rendered = renderOnboardingTsxToMarkdown(resolved.path, resolved.text, posthogCommit, localSnippets, nextVisited);
        if (rendered) localSnippets.set(nm, rendered);
      }
    }
  }

  const steps = extractStepObjectsFromTsx(tsxText);
  if (steps.length > 0) {
    return steps
      .map(st => {
        const body = renderJsxFragmentToMarkdown(st.contentSrc, { snippetMap: localSnippets, constBlocksMap });
        return body ? `## ${st.title}\n\n${body}` : `## ${st.title}`;
      })
      .join('\n\n');
  }
  return renderJsxFragmentToMarkdown(tsxText, { snippetMap: localSnippets, constBlocksMap });
}

function stripFrontmatterAndHtmlComments(mdxText) {
  let s = String(mdxText || '').replace(/\r\n/g, '\n');
  if (s.startsWith('---\n')) {
    const endFm = s.indexOf('\n---\n', 4);
    if (endFm >= 0) s = s.slice(endFm + 5);
  }
  return s.replace(/<!--[\s\S]*?-->/g, '').trim();
}

export function countInvertedFences(mdxText) {
  const lines = String(mdxText || '').replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inverted = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!inFence) {
      const m = /^(`{3,}|~{3,})(.*)$/.exec(t);
      if (m) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
      }
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(t)) {
        inFence = false;
      } else if (/^(`{3,}|~{3,})[a-zA-Z]/.test(t)) {
        // Opening a new language-tagged fence while still inside an unclosed fence signals fence inversion
        inverted++;
      }
    }
  }
  if (inFence) inverted++;
  return inverted;
}

function ensureBalancedCodeFences(mdxText) {
  const lines = String(mdxText || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!inFence) {
      const m = /^(`{3,}|~{3,})/.exec(t);
      if (m) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
      }
      out.push(line);
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(t)) {
        inFence = false;
        out.push(line);
      } else if (/^(`{3,}|~{3,})[a-zA-Z0-9_+-]+$/.test(t) && t[0] === fenceChar && t.match(/^(`+|~+)/)[0].length === fenceLen) {
        // Auto-close missing fence before a new language fence so inversion cannot cascade
        out.push(fenceChar.repeat(fenceLen));
        out.push('');
        out.push(line);
      } else {
        out.push(line);
      }
    }
  }
  if (inFence) out.push(fenceChar.repeat(fenceLen));
  return out.join('\n');
}

function splitOutsideCodeFences(mdxText) {
  const lines = String(mdxText || '').replace(/\r\n/g, '\n').split('\n');
  const segments = [];
  let buf = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!inFence) {
      const m = /^(`{3,}|~{3,})/.exec(t);
      if (m) {
        if (buf.length) {
          segments.push({ fenced: false, text: buf.join('\n') });
          buf = [];
        }
        inFence = true;
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        buf.push(line);
      } else {
        buf.push(line);
      }
    } else {
      buf.push(line);
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(t)) {
        segments.push({ fenced: true, text: buf.join('\n') });
        buf = [];
        inFence = false;
      }
    }
  }
  if (buf.length) segments.push({ fenced: inFence, text: buf.join('\n') });
  return segments;
}

export function inlineMdxOnboardingAndSnippets(sourcePath, rawMdxText, commits, depth = 0, visited = new Set()) {
  if (depth > 5 || !rawMdxText) return rawMdxText || '';
  const visitKey = `phcom:${sourcePath}`;
  if (visited.has(visitKey)) return rawMdxText;
  const nextVisited = new Set(visited);
  nextVisited.add(visitKey);

  const phcomCommit = commits['posthog-com'] || getOriginMaster('posthog-com');
  const getPhCommit = () => {
    if (!commits.posthog) commits.posthog = getOriginMaster('posthog');
    return commits.posthog;
  };

  const segments = splitOutsideCodeFences(rawMdxText);
  const outsideText = segments.filter(s => !s.fenced).map(s => s.text).join('\n');

  const onboardingImports = new Map(); // CompName -> docs/onboarding/... relPath
  const mdxSnippetMap = new Map(); // CompName -> expanded markdown
  const stepModifierMap = new Map(); // fnName -> extra steps markdown

  const parseBindingNames = clause => {
    const out = [];
    const defMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(clause.trim());
    if (defMatch) out.push({ imported: 'default', local: defMatch[1] });
    const braceM = /\{([^}]+)\}/.exec(clause);
    if (braceM) {
      for (const part of braceM[1].split(',')) {
        const clean = part.trim();
        if (!clean) continue;
        const [orig, alias] = clean.split(/\s+as\s+/).map(x => x.trim());
        if (orig) out.push({ imported: orig, local: alias || orig });
      }
    }
    return out;
  };

  for (const m of outsideText.matchAll(ESM_IMPORT_RE)) {
    const clause = m[1];
    const specPath = m[2].trim();
    const bindings = parseBindingNames(clause);

    if (specPath.startsWith('onboarding/')) {
      const phCommit = getPhCommit();
      const targetRel = `docs/${specPath}`;
      const resolved = resolveGitCandidate('posthog', phCommit, targetRel, ['', '.tsx', '.ts', '/index.tsx', '/index.ts']);
      if (resolved) {
        for (const b of bindings) onboardingImports.set(b.local, resolved);
      }
    } else if (specPath.startsWith('.') && (specPath.includes('_snippets/') || /\.(?:mdx|md)$/i.test(specPath))) {
      const targetRel = posix.normalize(posix.join(posix.dirname(sourcePath), specPath));
      const resolved = resolveGitCandidate('posthog-com', phcomCommit, targetRel, ['', '.mdx', '.md', '.tsx', '.ts']);
      if (!resolved) continue;
      if (/\.(?:mdx|md)$/i.test(resolved.path)) {
        const expanded = inlineMdxOnboardingAndSnippets(
          resolved.path,
          stripFrontmatterAndHtmlComments(resolved.text),
          commits,
          depth + 1,
          nextVisited
        );
        const bodyOnly = expanded
          .split('\n')
          .filter(l => !/^\s*import\s+.*\s+from\s+['"]/.test(l))
          .join('\n')
          .trim();
        if (bodyOnly) {
          for (const b of bindings) mdxSnippetMap.set(b.local, bodyOnly);
        }
      } else if (/\.(?:tsx|ts)$/i.test(resolved.path)) {
        // Helper TSX in posthog.com (e.g. `_snippets/shared-helpers.tsx`, `_snippets/claude-platform.tsx`)
        const helperSnippets = new Map();
        for (const hm of resolved.text.matchAll(ESM_IMPORT_RE)) {
          const hSpec = hm[2].trim();
          if (!hSpec.startsWith('.')) continue;
          const hBindings = parseBindingNames(hm[1]);
          const hRel = posix.normalize(posix.join(posix.dirname(resolved.path), hSpec));
          const hRes = resolveGitCandidate('posthog-com', phcomCommit, hRel, ['', '.mdx', '.md']);
          if (hRes) {
            const hExpanded = inlineMdxOnboardingAndSnippets(
              hRes.path,
              stripFrontmatterAndHtmlComments(hRes.text),
              commits,
              depth + 1,
              nextVisited
            );
            const hBody = hExpanded
              .split('\n')
              .filter(l => !/^\s*import\s+.*\s+from\s+['"]/.test(l))
              .join('\n')
              .trim();
            for (const hb of hBindings) if (hBody) helperSnippets.set(hb.local, hBody);
          }
        }
        const helperSteps = extractStepObjectsFromTsx(resolved.text);
        if (helperSteps.length > 0) {
          const renderedSteps = helperSteps
            .map(st => {
              const body = renderJsxFragmentToMarkdown(st.contentSrc, { snippetMap: helperSnippets });
              return body ? `## ${st.title}\n\n${body}` : `## ${st.title}`;
            })
            .join('\n\n');
          for (const b of bindings) {
            if (/^add[A-Z]|Steps/i.test(b.local)) stepModifierMap.set(b.local, renderedSteps);
          }
        }
      }
    }
  }

  if (onboardingImports.size === 0 && mdxSnippetMap.size === 0) {
    return rawMdxText;
  }

  const expandOutsideSegment = segText => {
    let cur = segText;

    // 1. Expand `<OnboardingContentWrapper ...> ... </OnboardingContentWrapper>` blocks
    let searchFrom = 0;
    while (searchFrom < cur.length) {
      const idx = cur.indexOf('<OnboardingContentWrapper', searchFrom);
      if (idx < 0) break;
      const wrapperEl = scanMatchingJsxElement(cur, idx, 'OnboardingContentWrapper');
      if (!wrapperEl) {
        searchFrom = idx + 25;
        continue;
      }
      const passedSnippets = new Map(mdxSnippetMap);
      const snipAttrIdx = wrapperEl.attrs.indexOf('snippets=');
      if (snipAttrIdx >= 0) {
        const bStart = wrapperEl.attrs.indexOf('{', snipAttrIdx);
        const bEnd = bStart >= 0 ? scanBalanced(wrapperEl.attrs, bStart, '{', '}') : -1;
        if (bEnd > bStart) {
          const objTxt = wrapperEl.attrs.slice(bStart + 1, bEnd).replace(/^\s*\{|\}\s*$/g, '');
          for (const part of objTxt.split(',')) {
            const [k, v] = part.split(':').map(x => x?.trim());
            if (k && mdxSnippetMap.has(v || k)) passedSnippets.set(k, mdxSnippetMap.get(v || k));
          }
        }
      }
      const renderedParts = [];
      for (const [compName, resolvedTsx] of onboardingImports) {
        const compRe = new RegExp(`<${escapeRegex(compName)}\\b([^>]*)\\/?>`);
        const cm = compRe.exec(wrapperEl.inner);
        if (!cm) continue;
        const mainMd = renderOnboardingTsxToMarkdown(resolvedTsx.path, resolvedTsx.text, getPhCommit(), passedSnippets, nextVisited);
        if (mainMd) renderedParts.push(mainMd);
        const modMatch = /\bmodifySteps\s*=\s*\{\s*([A-Za-z0-9_$]+)\s*\}/.exec(cm[1] || '');
        if (modMatch && stepModifierMap.has(modMatch[1])) {
          renderedParts.push(stepModifierMap.get(modMatch[1]));
        }
      }
      if (renderedParts.length > 0) {
        const replacement = `\n\n${renderedParts.join('\n\n')}\n\n`;
        cur = cur.slice(0, idx) + replacement + cur.slice(wrapperEl.closeEnd);
        searchFrom = idx + replacement.length;
      } else {
        searchFrom = wrapperEl.closeEnd;
      }
    }

    // 2. Expand standalone `<OnboardingComp ... />` or `<MdxSnippetComp />` usages outside wrappers
    for (const [compName, resolvedTsx] of onboardingImports) {
      const compRe = new RegExp(`<${escapeRegex(compName)}\\b([^>]*)\\/\\s*>`, 'g');
      cur = cur.replace(compRe, (_, attrs) => {
        const parts = [];
        const mainMd = renderOnboardingTsxToMarkdown(resolvedTsx.path, resolvedTsx.text, getPhCommit(), mdxSnippetMap, nextVisited);
        if (mainMd) parts.push(mainMd);
        const modMatch = /\bmodifySteps\s*=\s*\{\s*([A-Za-z0-9_$]+)\s*\}/.exec(attrs || '');
        if (modMatch && stepModifierMap.has(modMatch[1])) parts.push(stepModifierMap.get(modMatch[1]));
        return parts.length ? `\n\n${parts.join('\n\n')}\n\n` : _;
      });
    }

    for (const [compName, snippetMd] of mdxSnippetMap) {
      const snipRe = new RegExp(`<${escapeRegex(compName)}\\b[^>]*\\/\\s*>`, 'g');
      cur = cur.replace(snipRe, () => `\n\n${snippetMd}\n\n`);
    }

    return cur;
  };

  const rebuilt = segments
    .map(seg => (seg.fenced ? seg.text : expandOutsideSegment(seg.text)))
    .join('\n');

  return ensureBalancedCodeFences(rebuilt);
}

function batchDefinitions(defs, maxLines = 560, maxDefs = 40) {
  // Split large definitions (>320 lines) into overlapping 320-line windows instead of truncating at line 300,
  // so methods/constants/tools past line 300 are never dropped before fact extraction.
  const WINDOW = 320;
  const OVERLAP = 20;
  const expanded = [];
  for (const d of defs) {
    const splitLines = String(d.sliceText || '').split('\n');
    if (splitLines.length <= WINDOW) {
      expanded.push({ ...d, promptSlice: d.sliceText, windowTag: '' });
      continue;
    }
    for (let s = 0; s < splitLines.length; s += WINDOW - OVERLAP) {
      const chunk = splitLines.slice(s, s + WINDOW).join('\n');
      expanded.push({
        ...d,
        promptSlice: chunk,
        windowTag: ` [lines ${s + 1}-${Math.min(splitLines.length, s + WINDOW)}]`,
      });
      if (s + WINDOW >= splitLines.length) break;
    }
  }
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

const TAXONOMY_SCHEMA = {
  type: 'object',
  required: ['chapters', 'use_cases'],
  properties: {
    chapters: {
      type: 'array',
      items: {
        type: 'object',
        required: ['key', 'title', 'intro', 'sections'],
        properties: {
          key: { type: 'string' },
          title: { type: 'string' },
          intro: { type: 'string' },
          sections: {
            type: 'array',
            items: {
              type: 'object',
              required: ['key', 'title', 'kind', 'summary', 'keywords'],
              properties: {
                key: { type: 'string' },
                title: { type: 'string' },
                kind: { type: 'string', enum: ['setting', 'behavior', 'workflow', 'api', 'integration', 'limit'] },
                summary: { type: 'string' },
                keywords: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
    },
    use_cases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['code', 'key', 'goal', 'home', 'path', 'live_doc_pages'],
        properties: {
          code: { type: 'string' },
          key: { type: 'string' },
          goal: { type: 'string' },
          home: { type: 'string' },
          path: { type: 'array', items: { type: 'string' } },
          live_doc_pages: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

const DOCMAP_SCHEMA = {
  type: 'object',
  required: ['mappings'],
  properties: {
    mappings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['pieceIndex', 'state', 'factIndices', 'sectionKeys', 'why'],
        properties: {
          pieceIndex: { type: 'integer' },
          state: { type: 'string', enum: ['fresh', 'contradicted', 'stale', 'prose-backed', 'unbound', 'unverified', 'structural'] },
          partialCaveat: { type: 'boolean' },
          factIndices: { type: 'array', items: { type: 'integer' } },
          sectionKeys: { type: 'array', items: { type: 'string' } },
          why: { type: 'string' },
        },
      },
    },
  },
};

const JUDGE_SCHEMA = {
  type: 'object',
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['pieceId', 'confirmed', 'newState', 'codeQuote', 'why'],
        properties: {
          pieceId: { type: 'string' },
          confirmed: { type: 'boolean' },
          newState: { type: 'string', enum: ['contradicted', 'stale', 'fresh', 'unbound'] },
          codeQuote: { type: 'string' },
          why: { type: 'string' },
        },
      },
    },
  },
};

function tokenize(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9_$/-]+/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 3 && !['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'posthog', 'can', 'are', 'you', 'when', 'how', 'use', 'using', 'not'].includes(w));
}

function rankCandidateFacts(piece, facts, topK = 30) {
  const pieceBody = piece.kind === 'code'
    ? String(piece.text || '').slice(0, 1200)
    : String(piece.plainText || piece.text || '');
  const pTokens = new Set(tokenize(`${piece.headingPath || ''} ${pieceBody}`));
  const pLower = pieceBody.toLowerCase();
  const scored = [];
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i];
    let score = 0;
    if (piece.surfaceHint && piece.surfaceHint !== 'ALL' && f.surface === piece.surfaceHint) score += 4;
    for (const tok of f._tokens) {
      if (pTokens.has(tok)) score += tok.startsWith('$') || tok.includes('/') || tok.includes('_') ? 5 : 1.5;
    }
    if (f.symbol && f.symbol.length >= 4 && pLower.includes(f.symbol.toLowerCase())) score += 6;
    if (f.port?.key && pLower.includes(String(f.port.key).toLowerCase())) score += 8;
    if (score > 0) scored.push({ idx: i, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map(s => s.idx);
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PKG_MGR_CMD_RE =
  /^(?:sudo\s+)?(?:npm\s+(?:install|i|add|update|ci)|pnpm\s+(?:add|install|i|update|up)|yarn\s+(?:add|install|upgrade|up)|bun\s+(?:add|install|i|update)|npx\s+(?:expo\s+install|@posthog\/wizard\b)|(?:uv\s+)?pip3?\s+install|uv\s+(?:add|pip\s+install)|poetry\s+add|pipenv\s+install|cargo\s+add|go\s+(?:get|mod\s+(?:init|tidy))|dotnet\s+add\s+package|Install-Package|NuGet\\Install-Package|composer\s+require|bundle\s+(?:add|install|update)|gem\s+install|pod\s+(?:install|update)|flutter\s+pub\s+(?:add|get|upgrade)|dart\s+pub\s+(?:add|get|upgrade)|mix\s+deps\.get)\b/;
const SHELL_BOOTSTRAP_AUX_RE = /^(?:mkdir\s+-p\b|cd\s+\S+)/;

/**
 * Pre-classify pieces whose claims cannot be verified statically from HEAD source code:
 * - Historical SDK minimum-version / release-introduction callouts (`posthog-android@3.46.0+`, `from version 1.40.0`)
 * - Compiler/OS/toolchain floors (`Xcode 26`, `minSdkVersion 23`, `Flutter 3.41+`)
 * - Package-manager CLI install commands and dependency-manifest snippets
 * - Copy-paste LLM / coding-agent setup prompts
 */
export function classifyPreUnverifiedReason(piece, rawPieces = [], idx = 0) {
  const txt = String(piece?.text || '').trim();
  if (!txt) return null;

  // 1. Copy-paste coding-agent / LLM setup prompt wrappers and prompt blocks
  const prevTxt = [rawPieces[idx - 1]?.text, rawPieces[idx - 2]?.text].filter(Boolean).join('\n');
  const isPromptWrapper =
    /<summary>[^<]*\bPrompt\s+for\s+(?:your\s+)?(?:coding\s+|AI\s+)?agent\b[^<]*<\/summary>/i.test(txt) ||
    /^Paste\s+this\s+(?:prompt\s+)?into\s+(?:Claude(?:\s+Code)?|Cursor|Windsurf|Codex|your\s+(?:coding\s+|AI\s+)?agent)\b/i.test(txt);
  if (isPromptWrapper) {
    return 'Copy-paste LLM setup prompt wrapper — not statically verifiable from HEAD source code.';
  }
  if (piece.kind === 'code') {
    const lines = txt.replace(/\r\n/g, '\n').split('\n');
    const openMatch = /^(`{3,}|~{3,})([^\n]*)$/.exec((lines[0] || '').trim());
    const info = (openMatch?.[2] || '').trim().toLowerCase();
    const lang = info.split(/\s+/)[0] || '';
    const innerLines =
      openMatch && lines.length >= 2 && /^(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1].trim())
        ? lines.slice(1, -1)
        : lines;
    const innerBody = innerLines.join('\n').trim();

    if (
      (!lang || /^(?:text|txt|markdown|md|prompt)$/.test(lang)) &&
      (/<summary>[^<]*\bPrompt\s+for\s+(?:your\s+)?(?:coding\s+|AI\s+)?agent\b/i.test(prevTxt) ||
        /^Paste\s+this\s+(?:prompt\s+)?into\s+(?:Claude|Cursor|Windsurf|Codex)/im.test(prevTxt) ||
        /(?:^|\n)Read\s+https?:\/\/posthog\.com\/docs\/[^\s]+\.md\s+first\b/i.test(innerBody) ||
        /\bFollow\s+it\s+over\s+anything\s+you\s+remember\s+about\s+PostHog\b/i.test(innerBody))
    ) {
      return 'Copy-paste LLM setup prompt — not statically verifiable from HEAD source code.';
    }

    // 2. Package-manager install commands & build/dependency manifests
    const joinedCmds = [];
    let acc = '';
    for (const rawLn of innerLines) {
      const t = rawLn.trim();
      if (!t || t.startsWith('#') || t.startsWith('//')) continue;
      const stripped = t.replace(/^\$\s+/, '');
      if (stripped.endsWith('\\')) {
        acc += `${stripped.slice(0, -1).trim()} `;
      } else {
        joinedCmds.push(`${acc}${stripped}`.trim());
        acc = '';
      }
    }
    if (acc.trim()) joinedCmds.push(acc.trim());

    if (
      joinedCmds.length > 0 &&
      joinedCmds.length <= 12 &&
      joinedCmds.some(c => PKG_MGR_CMD_RE.test(c)) &&
      joinedCmds.every(c => PKG_MGR_CMD_RE.test(c) || SHELL_BOOTSTRAP_AUX_RE.test(c))
    ) {
      return 'Package-manager install snippet — not statically verifiable from HEAD source code.';
    }

    const hasSdkRuntimeCall = /\b(?:PostHog(?:SDK|Android|Client)?\s*\.\s*(?:shared|setup|capture|identify|init|logger)|posthog\s*\.\s*(?:init|capture|identify|logger)|new\s+PostHog(?:Client|Config)?\s*\(|PostHogConfig\s*\()/m.test(
      innerBody
    );
    if (!hasSdkRuntimeCall && innerLines.length <= 24) {
      const isDepOrToolchainManifest =
        /^\s*gem\s+['"]posthog/m.test(innerBody) ||
        /\.package\(\s*url:\s*['"]https:\/\/github\.com\/PostHog\//i.test(innerBody) ||
        /\.product\(\s*name:\s*['"]PostHog['"]\s*,\s*package:\s*['"]posthog-ios['"]\s*\)/.test(innerBody) ||
        /\bposthog_flutter\s*:\s*['"]?\^?\d/.test(innerBody) ||
        /^\s*posthog(?:-rs)?\s*=\s*(?:['"]\d|\{[^}]*version\s*=)/m.test(innerBody) ||
        /\{:posthog\s*,\s*['"]~>/.test(innerBody) ||
        /(?:implementation|api)\s*\(?\s*['"]com\.posthog:/.test(innerBody) ||
        /^\s*pod\s+['"]PostHog['"]/m.test(innerBody) ||
        /\bminSdk(?:Version)?\s*(?:=|\s)\s*\d+\b/.test(innerBody);
      if (isDepOrToolchainManifest) {
        return 'Dependency manifest or toolchain version floor snippet — not statically verifiable from HEAD source code.';
      }
    }
    return null;
  }

  // 3. Historical SDK minimum-version notes & compiler/OS/toolchain floors
  const plain = String(piece?.plainText || txt).trim();
  if (/^\s*(?:>\s*)?\*\*Minimum\s+version:?\*\*/i.test(txt)) {
    return 'Historical SDK minimum-version callout — cannot verify release floor from HEAD source code.';
  }
  if (
    piece.kind === 'table_row' &&
    /\b(?:posthog-[a-z0-9-]+|@posthog\/[a-z0-9-]+|posthog_flutter)@v?\d+\.\d+(?:\.\d+)?\+?/i.test(txt)
  ) {
    return 'Historical SDK minimum-version matrix row — cannot verify release floor from HEAD source code.';
  }
  if (plain.length <= 420) {
    const isPureSdkIntroFloor =
      /^The\s+\[[^\]]+\s+SDK\]\([^)]+\)\s+sends\s+transactional\s+emails\s+from\s+version\s+v?\d+\.\d+(?:\.\d+)?\b/i.test(txt) ||
      /^(?:[-*]\s+)?Available\s+in\s+(?:the\s+)?(?:`?[A-Za-z0-9_@/-]+`?\s+)?(?:SDK\s+)?(?:version\s+)?v?\d+\.\d+(?:\.\d+)?\s+(?:and|or)\s+(?:newer|later)\b/i.test(txt) ||
      /^(?:[-*]\s+)?[^.\n]{1,90}\b(?:need|needs|require|requires)\s+(?:the\s+)?(?:[A-Za-z0-9_@/-]+\s+)?(?:SDK\s+)?version\s+v?\d+\.\d+(?:\.\d+)?\s+or\s+(?:later|newer)\.?\s*$/i.test(plain);
    if (isPureSdkIntroFloor) {
      return 'Historical SDK minimum-version note — cannot verify release floor from HEAD source code.';
    }
    const isToolchainFloor =
      /\brequires\s+Xcode\s+\d+\s+or\s+(?:later|newer)\b/i.test(plain) ||
      /\bupdate\s+the\s+minimum\s+Android\s+SDK\s+version\s+to\s+`?\d+`?\b/i.test(plain) ||
      /\bSwift\s+Package\s+Manager\s*\(SPM\)[\s\S]{0,160}\bFlutter\s+\d+\.\d+\s+or\s+(?:later|newer)\b/i.test(plain) ||
      /^[-*]\s*\*\*(?:Go|Python|Node(?:\.js)?|\.NET|Rust|Ruby|PHP|Java):\*\*\s+[A-Za-z0-9.]+\s+v?\d+\.\d+\+/i.test(txt);
    if (isToolchainFloor) {
      return 'Toolchain or platform version floor note — cannot verify from HEAD source code.';
    }
  }
  return null;
}

/**
 * Center a ±`radius`-line source window around the first line matching a cited `fact.quote`
 * (falling back to lines `0..2*radius` if no quote matches), so long definitions (like Kea logic files)
 * expose the actual cited handler body to the second-pass contradiction judge.
 */
export function extractCenteredJudgeSlice(def, citedQuotes = [], radius = 80) {
  const lines = String(def?.sliceText || '').split('\n');
  const windowSize = radius * 2;
  if (lines.length <= windowSize) {
    return {
      sliceText: lines.join('\n'),
      startLine: def?.start ?? 1,
      endLine: def?.end ?? lines.length,
    };
  }
  let hitIdx = -1;
  const cleanQuotes = (citedQuotes || []).map(q => String(q || '')).filter(q => q.trim().length >= 6);
  for (const q of cleanQuotes) {
    hitIdx = lines.findIndex(ln => ln.includes(q));
    if (hitIdx >= 0) break;
    const qt = q.trim();
    hitIdx = lines.findIndex(ln => ln.includes(qt));
    if (hitIdx >= 0) break;
  }
  let startIdx = 0;
  let endIdx = windowSize;
  if (hitIdx >= 0) {
    startIdx = Math.max(0, hitIdx - radius);
    endIdx = Math.min(lines.length, startIdx + windowSize);
    if (endIdx - startIdx < windowSize) {
      startIdx = Math.max(0, endIdx - windowSize);
    }
  }
  const ownLines = Array.isArray(def?.ownLines) ? def.ownLines : null;
  const startLine = ownLines?.[startIdx] ?? ((def?.start ?? 1) + startIdx);
  const endLine = ownLines?.[endIdx - 1] ?? ((def?.start ?? 1) + endIdx - 1);
  return {
    sliceText: lines.slice(startIdx, endIdx).join('\n'),
    startLine,
    endLine,
  };
}

// Bug #5 & Triage §4.1 fix: prevent bare product-slug path tokens or keywords matching >50% of fact paths
// from turning one section into a catch-all sink, and honor explicit `section_routing_rules` + proposal isolation.
export function prepareSectionMatcher(sections, allFacts, spec) {
  const totalPaths = Math.max(1, allFacts.length);
  const pathLowers = allFacts.map(f => String(f.path || '').toLowerCase());

  const slugBare = new Set([
    spec.slug.toLowerCase(),
    spec.slug.toLowerCase().replace(/-/g, '_'),
    `/${spec.slug.toLowerCase()}`,
    `/${spec.slug.toLowerCase().replace(/-/g, '_')}`,
    spec.docs_path.toLowerCase(),
  ]);
  for (const { prefixes } of spec.repoScopes || []) {
    for (const pref of prefixes || []) {
      const segs = pref.toLowerCase().split('/').filter(Boolean);
      for (const s of segs.slice(0, 2)) {
        if (s !== 'products' && s !== 'packages' && s !== 'src' && s !== 'rust' && s !== 'capture' && s !== 'services') {
          slugBare.add(s);
          slugBare.add(`/${s}`);
        }
      }
    }
  }

  const kwCache = new Map();
  const isUbiquitousInPaths = kw => {
    if (slugBare.has(kw)) return true;
    if (!kwCache.has(kw)) {
      let hits = 0;
      for (const pl of pathLowers) if (pl.includes(kw)) hits++;
      kwCache.set(kw, hits / totalPaths > 0.5);
    }
    return kwCache.get(kw);
  };

  const rawRules = spec?.productConfig?.section_routing_rules || spec?.section_routing_rules || [];
  const compiledRules = rawRules.map(r => ({
    pathRe: r.path_pattern ? new RegExp(r.path_pattern, 'i') : null,
    symbolRe: r.symbol_pattern ? new RegExp(r.symbol_pattern, 'i') : null,
    preferRe: r.prefer_section_pattern ? new RegExp(r.prefer_section_pattern, 'i') : null,
    avoidRe: r.avoid_section_pattern ? new RegExp(r.avoid_section_pattern, 'i') : null,
    boost: Number.isFinite(r.boost) ? r.boost : 10,
  }));

  return sections.map(sec => {
    const rawKws = [...new Set((sec.keywords || tokenize(`${sec.title} ${sec.summary || ''}`)).map(k => String(k || '').toLowerCase().trim()).filter(k => k.length >= 3))];
    const parsed = rawKws.map(kw => {
      const isRoute = kw.startsWith('/');
      const routeRe = isRoute ? new RegExp(`(?:^|[^a-z0-9_/-])${escapeRegex(kw)}(?=$|[^a-z0-9_/-])`) : null;
      const allowPath = !isRoute && !isUbiquitousInPaths(kw);
      const weight = kw.includes('_') || kw.includes('-') || isRoute ? 4 : 2;
      return { kw, isRoute, routeRe, allowPath, weight };
    });
    const secText = `${sec.key || ''} ${sec.title || ''} ${sec.summary || ''}`;
    const isProposalSection = /\b(?:proposals?|optimization\s+proposals?)\b/i.test(`${sec.key || ''} ${sec.title || ''}`);
    const fallbackTokens = [...new Set(tokenize(`${sec.chapterTitle || ''} ${sec.title || ''} ${sec.summary || ''} ${sec.key || ''}`))]
      .filter(tok => !slugBare.has(tok) && !isUbiquitousInPaths(tok));
    return { sec, secText, isProposalSection, compiledRules, parsed, fallbackTokens };
  });
}

export function scoreFactForSection(fact, prepared) {
  const claimAndPort = `${fact.claim || ''} ${fact.port?.key || ''}`.toLowerCase();
  const symAndClaim = `${claimAndPort} ${fact.symbol || ''}`.toLowerCase();
  const pathStr = String(fact.path || '');
  const pathLower = pathStr.toLowerCase();
  const symStr = String(fact.symbol || '');
  const isProposalArtifact = /(?:suggestion|proposal|optimize)/i.test(`${pathStr} ${symStr}`);
  let best = prepared[0].sec;
  let bestScore = -Infinity;
  for (const { sec, secText, isProposalSection, compiledRules = [], parsed, fallbackTokens } of prepared) {
    let sc = 0;
    for (const k of parsed) {
      if (k.isRoute) {
        if (k.routeRe.test(claimAndPort)) sc += k.weight;
      } else if (symAndClaim.includes(k.kw)) {
        sc += k.weight;
      } else if (k.allowPath && pathLower.includes(k.kw)) {
        sc += k.weight;
      }
    }
    if (sc === 0) {
      for (const tok of fallbackTokens) {
        if (symAndClaim.includes(tok) || pathLower.includes(tok)) sc += 0.5;
      }
    }
    if (isProposalSection && !isProposalArtifact) {
      sc -= 6;
    }
    for (const r of compiledRules) {
      if (r.pathRe && !r.pathRe.test(pathStr)) continue;
      if (r.symbolRe && !r.symbolRe.test(symStr)) continue;
      if (r.preferRe && r.preferRe.test(secText)) sc += r.boost;
      if (r.avoidRe && r.avoidRe.test(secText)) sc -= r.boost;
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = sec;
    }
  }
  return { sec: best, score: Math.max(0, bestScore) };
}

export function assignAllFactsToSections(allFacts, preparedSections) {
  const results = allFacts.map(f => ({ f, ...scoreFactForSection(f, preparedSections) }));
  // Build majority section votes by file and by directory from strongly matched facts
  const fileVotes = new Map();
  const dirVotes = new Map();
  const dirSecFiles = new Map();
  const inc = (map, key, sec) => {
    if (!map.has(key)) map.set(key, new Map());
    const inner = map.get(key);
    inner.set(sec, (inner.get(sec) || 0) + 1);
  };
  for (const r of results) {
    if (r.score >= 2) {
      const fk = `${r.f.repo}:${r.f.path}`;
      const dk = `${r.f.repo}:${dirname(r.f.path)}`;
      inc(fileVotes, fk, r.sec);
      inc(dirVotes, dk, r.sec);
      if (!dirSecFiles.has(dk)) dirSecFiles.set(dk, new Map());
      const secFiles = dirSecFiles.get(dk);
      if (!secFiles.has(r.sec)) secFiles.set(r.sec, new Set());
      secFiles.get(r.sec).add(fk);
    }
  }
  const topVote = voteMap => {
    if (!voteMap || voteMap.size === 0) return null;
    let best = null, bestCnt = 0;
    for (const [sec, cnt] of voteMap) {
      if (cnt > bestCnt) { bestCnt = cnt; best = sec; }
    }
    return best;
  };
  const topDirVote = (dk, voteMap) => {
    if (!voteMap || voteMap.size === 0) return null;
    let best = null, bestCnt = 0, total = 0;
    for (const [sec, cnt] of voteMap) {
      total += cnt;
      if (cnt > bestCnt) { bestCnt = cnt; best = sec; }
    }
    const distinctFiles = dirSecFiles.get(dk)?.get(best)?.size || 0;
    // Require >=2 distinct files and >50% of directory votes so one outlier file in a shared `components/`
    // directory (e.g. `AiTaskInstructionsCompare.tsx`) never hijacks unrelated sibling step components.
    if (distinctFiles < 2 || bestCnt / Math.max(1, total) <= 0.5) return null;
    return best;
  };
  for (const r of results) {
    if (r.score < 2) {
      const fv = topVote(fileVotes.get(`${r.f.repo}:${r.f.path}`));
      if (fv) { r.sec = fv; continue; }
      if (r.score === 0) {
        const dk = `${r.f.repo}:${dirname(r.f.path)}`;
        const dv = topDirVote(dk, dirVotes.get(dk));
        if (dv) r.sec = dv;
      }
    }
  }
  return results;
}

/**
 * Expand candidate fact indices in Pass 1 with cross-service runtime enforcement facts:
 * - Follow `template_id: 'template-...'` references from UI catalog defs to executable CDP template defs
 *   (e.g. `workflowStepCatalog.ts` -> `posthog-create-task.template.ts`).
 * - Follow refusal/suppression codes (`recipient_suppressed`, `blocks_transactional`, `hard_bounced`, `spam complaint`)
 *   between API entrypoints (`transactional_email.py`) and runtime suppression services (`email-suppression.service.ts`).
 */
export function expandCrossServiceFactIndices(inList, chunkPieces, allFacts, allDefs, defById, maxExtra = 16) {
  const out = [...inList];
  const seen = new Set(out);
  const combinedText = [
    ...chunkPieces.map(cp => `${cp.p?.headingPath || ''} ${cp.p?.plainText || cp.p?.text || ''}`),
    ...inList.slice(0, 30).map(fi => `${allFacts[fi]?.path || ''} ${allFacts[fi]?.symbol || ''} ${allFacts[fi]?.claim || ''}`),
  ].join('\n');

  const wantedDefIds = new Set();

  // 1. Follow `template-...` IDs mentioned in candidate catalog slices or doc text
  const templateIds = new Set();
  for (const m of combinedText.matchAll(/\b(template-[a-z0-9_-]+)\b/gi)) templateIds.add(m[1].toLowerCase());
  for (const fi of inList.slice(0, 35)) {
    const d = defById.get(allFacts[fi]?.def);
    if (!d) continue;
    for (const m of String(d.sliceText || '').matchAll(/\btemplate_id\s*:\s*['"](template-[a-z0-9_-]+)['"]/gi)) {
      templateIds.add(m[1].toLowerCase());
    }
  }
  if (templateIds.size > 0) {
    for (const d of allDefs) {
      if (d.excludedReason) continue;
      for (const tid of templateIds) {
        if (String(d.sliceText || '').toLowerCase().includes(`'${tid}'`) || String(d.sliceText || '').toLowerCase().includes(`"${tid}"`)) {
          if (/templates\//.test(d.path)) wantedDefIds.add(d.id);
        }
      }
    }
  }

  // 2. Link suppression / transactional refusal rules (`recipient_suppressed` <-> `email-suppression.service.ts`)
  if (/\b(?:recipient_suppressed|blocks_transactional|blocksTransactional|hard_bounced|hard\s+bounce|spam\s+complaint|suppressed|suppression)\b/i.test(combinedText)) {
    for (const d of allDefs) {
      if (d.excludedReason) continue;
      if (
        /(?:email-suppression\.service|transactional[-_]email|transactional[-_]send)/i.test(d.path) &&
        /\b(?:blocksTransactional|blocks_transactional|recordComplaints|hard_bounced_at|recipient_suppressed)\b/.test(
          `${d.symbol || ''} ${d.sliceText || ''}`
        )
      ) {
        wantedDefIds.add(d.id);
      }
    }
  }

  if (wantedDefIds.size === 0) return out;
  let added = 0;
  for (let i = 0; i < allFacts.length && added < maxExtra; i++) {
    if (seen.has(i)) continue;
    if (wantedDefIds.has(allFacts[i].def)) {
      seen.add(i);
      out.push(i);
      added++;
    }
  }
  return out;
}

/**
 * Resolve up to `maxDefs` source definitions for the second-pass contradiction judge:
 * combines Pass-1 cited defs, uncapped `facts.sqlite` BM25 matches (never starved by the 24-ref outline cap),
 * and cross-service executable implementation slices (`template_id` targets & `email-suppression.service.ts`).
 */
export function resolveJudgeDefsForPiece({ pc, allFacts, allDefs, defById, factsDb = null, slug = null, maxDefs = 6 }) {
  const orderedDefs = [];
  const addDef = did => {
    if (!did || orderedDefs.includes(did) || !defById.has(did)) return;
    orderedDefs.push(did);
  };

  for (const fi of pc.factIndices || []) {
    addDef(allFacts[fi]?.def);
  }

  if (factsDb && slug) {
    try {
      const probePiece = {
        kind: pc.kind || 'paragraph',
        headingPath: pc.headingPath || '',
        text: `${pc.text || ''}\n${pc.why || ''}`,
        plainText: `${pc.plainText || pc.text || ''}\n${pc.why || ''}`,
      };
      const { inProductIndices } = queryFactsForPieces(factsDb, [probePiece], {
        product: slug,
        limit: 12,
        crossProduct: false,
      });
      for (const fi of inProductIndices) {
        if (orderedDefs.length >= maxDefs) break;
        addDef(allFacts[fi]?.def);
      }
    } catch {}
  }

  // Follow `template_id` references from catalog/UI wrappers to executable CDP templates
  const templateIds = new Set();
  const inspectText = `${pc.text || ''}\n${pc.why || ''}`;
  for (const m of inspectText.matchAll(/\b(template-[a-z0-9_-]+)\b/gi)) templateIds.add(m[1].toLowerCase());
  if (/\bcreate\s+ai\s+task\b|\bai\s+task\s+step\b/i.test(inspectText)) templateIds.add('template-posthog-create-task');
  if (/\brun\s+scout\b|\bscout\s+step\b/i.test(inspectText)) templateIds.add('template-posthog-run-scout');
  for (const did of [...orderedDefs]) {
    const d = defById.get(did);
    if (!d) continue;
    for (const m of String(d.sliceText || '').matchAll(/\btemplate_id\s*:\s*['"](template-[a-z0-9_-]+)['"]/gi)) {
      templateIds.add(m[1].toLowerCase());
    }
  }
  if (templateIds.size > 0) {
    for (const d of allDefs) {
      if (d.excludedReason || !/templates\//.test(d.path)) continue;
      const sl = String(d.sliceText || '').toLowerCase();
      for (const tid of templateIds) {
        if (sl.includes(`id: '${tid}'`) || sl.includes(`id: "${tid}"`)) {
          // Insert executable template slice right after primary cited defs so it never gets truncated!
          if (!orderedDefs.includes(d.id)) orderedDefs.splice(Math.min(1, orderedDefs.length), 0, d.id);
        }
      }
    }
  }

  // Follow cross-service suppression enforcement (`recipient_suppressed` <-> `email-suppression.service.ts`)
  const anySuppressionMention =
    /\b(?:recipient_suppressed|blocks_transactional|blocksTransactional|hard_bounced|hard\s+bounce|spam\s+complaint|suppression)\b/i.test(
      [
        inspectText,
        ...orderedDefs.map(did => `${defById.get(did)?.path || ''} ${defById.get(did)?.sliceText || ''}`),
      ].join('\n')
    );
  if (anySuppressionMention) {
    for (const d of allDefs) {
      if (d.excludedReason) continue;
      if (
        /email-suppression\.service/i.test(d.path) &&
        /\b(?:blocksTransactional|blocks_transactional|recordComplaints|hard_bounced_at)\b/.test(
          `${d.symbol || ''} ${d.sliceText || ''}`
        )
      ) {
        if (!orderedDefs.includes(d.id)) orderedDefs.splice(Math.min(2, orderedDefs.length), 0, d.id);
      }
    }
  }

  return orderedDefs.slice(0, maxDefs);
}

/**
 * Keep un-suffixed `taxonomy-outline.json` and `judge-verdicts.json` in `<outDir>` synchronized with the
 * latest snapshot (and optionally remove stale un-suffixed artifacts) so downstream scripts never read stale files.
 */
export function syncLatestSnapshotPointers(outDir, { outline = null, judgePayload = null, pipelineVersion = PIPELINE_CACHE_VERSION } = {}) {
  mkdirSync(outDir, { recursive: true });
  if (outline) {
    writeFileSync(
      join(outDir, 'taxonomy-outline.json'),
      JSON.stringify({ pipelineVersion, ...outline }, null, 2)
    );
  }
  if (judgePayload) {
    writeFileSync(join(outDir, 'judge-verdicts.json'), JSON.stringify(judgePayload, null, 2));
  }
}

async function runProduct(slug) {
  const spec = PRODUCT_SPECS[slug];
  if (!spec) throw new Error(`Unknown product: ${slug}`);

  const productConfig = spec.productYmlPath ? yaml.load(readFileSync(spec.productYmlPath, 'utf8')) : spec.productConfig;
  const outDir = join(OUT_PARENT, `live-coverage-${slug}`);
  const cacheFactDir = join(outDir, 'cache-facts');
  const cacheDocDir = join(outDir, 'cache-docs');
  const docmapRootDir = join(outDir, 'docmap-root');
  for (const d of [outDir, cacheFactDir, cacheDocDir, docmapRootDir]) mkdirSync(d, { recursive: true });

  const schemas = writeSchemas(outDir, {
    extract: EXTRACT_SCHEMA,
    taxonomy: TAXONOMY_SCHEMA,
    docmap: DOCMAP_SCHEMA,
    judge: JUDGE_SCHEMA,
  });

  const commits = { 'posthog-com': getOriginMaster('posthog-com') };
  for (const { repo } of spec.repoScopes) commits[repo] = getOriginMaster(repo);
  console.log(`\n=== [${slug}] Building live docs coverage against origin/master ===`);
  console.log('  Commits:', JSON.stringify(commits));

  // 1. AST Indexing (real Tree-sitter WASM)
  let parseAst = null;
  const tsRes = await createTreeSitterAstParser({
    moduleSearchPaths: resolveTreeSitterSearchPaths(),
  });
  if (tsRes.available) parseAst = tsRes.parseAst;

  const allDefs = [];
  const excludedFileEntries = [];
  const fileTotals = new Map();
  const fileTextByKey = new Map();
  const configuredDocPrefixes =
    Array.isArray(spec.docs_prefixes) && spec.docs_prefixes.length > 0
      ? spec.docs_prefixes
      : Array.isArray(productConfig?.docs_prefixes) && productConfig.docs_prefixes.length > 0
        ? productConfig.docs_prefixes
        : [spec.docs_prefix];
  const rawDocFiles = listTreeFiles('posthog-com', commits['posthog-com'], configuredDocPrefixes)
    .filter(p => /\.(md|mdx)$/i.test(p) && !p.includes('/_snippets/') && !p.includes('/_examples/'));

  let hogqlRegistrations = null;
  if (commits.posthog) {
    const hogqlDbText = readGitFile('posthog', commits.posthog, 'posthog/hogql/database/database.py');
    if (hogqlDbText) hogqlRegistrations = parseHogqlDatabaseRegistrations(hogqlDbText);
  }
  const effectiveProductConfig = hogqlRegistrations
    ? { ...productConfig, hogqlRegistrations }
    : productConfig;

  for (const { repo, prefixes } of spec.repoScopes) {
    const commit = commits[repo];
    const files = listTreeFiles(repo, commit, prefixes).filter(
      p =>
        /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|rb|php|cs|java|swift|kt|dart|ex|exs|yml|yaml)$/i.test(p) ||
        isWatchedManifest(repo, p, effectiveProductConfig)
    );
    for (const relPath of files) {
      const text = readGitFile(repo, commit, relPath);
      if (text === null) continue;
      const fileLines = text.split('\n');
      const lineCount = fileLines.length;
      const ex = classifyFileExclusion(repo, relPath, effectiveProductConfig, text);
      if (ex.excluded) {
        const rawSurf = surfaceForPath(repo, relPath, effectiveProductConfig);
        excludedFileEntries.push({
          repo,
          path: relPath,
          surface: CANON_SURFACE[rawSurf] || String(rawSurf || 'api').toLowerCase(),
          lines: lineCount,
          reason: ex.category || 'internal',
          code: ex.decisionCode || `${spec.code}-ALL-D-EXCL`,
          detail: ex.reason || 'Explicit non-public exclusion',
        });
        continue;
      }
      fileTextByKey.set(`${repo}:${relPath}`, text);
      const rawDefs = await indexSourceFile({ repo, commit, path: relPath, text, productConfig: effectiveProductConfig, parseAst });
      const configMemberRe = spec.sharedConfigMemberFilters?.[`${repo}:${relPath}`] || null;
      for (let d of rawDefs) {
        if (configMemberRe && d.kind === 'class') {
          d = filterSharedConfigDefLines(d, fileLines, commit, configMemberRe);
          if (!d) continue;
        }
        const symMeta = classifySymbolExclusionMeta(d, spec, effectiveProductConfig);
        d.excludedReason = symMeta ? symMeta.category : null;
        d.excludedCode = symMeta ? symMeta.decisionCode : null;
        d.excludedDetail = symMeta ? symMeta.reason : null;
        d.internalExecution = Boolean(d.internalExecution ?? isInternalExecutionDef(d));
        d.canonSurface = CANON_SURFACE[d.surface] || String(d.surface || 'api').toLowerCase();
        allDefs.push(d);
      }
    }
  }

  attachEnclosingFeatureFlags(allDefs, fileTextByKey, spec);
  const subfeatureFlaggedCount = excludeUnreleasedSubfeatureDefs(allDefs, spec, fileTextByKey, rawDocFiles);
  for (const d of allDefs) {
    const fk = `${d.repo}:${d.path}`;
    if (!fileTotals.has(fk)) fileTotals.set(fk, { repo: d.repo, path: d.path, surfaces: new Set(), worthIndexingLines: 0, defs: [] });
    const ft = fileTotals.get(fk);
    ft.surfaces.add(d.canonSurface);
    if (!d.excludedReason) ft.worthIndexingLines += d.lines || 0;
    ft.defs.push(d);
  }
  const flaggedDefsCount = allDefs.filter(d => !d.excludedReason && d.featureFlags?.length > 0).length;
  const worthDefs = allDefs.filter(d => !d.excludedReason);
  console.log(`  [${slug}] Indexed ${allDefs.length} AST defs (${worthDefs.length} worthIndexing, ${flaggedDefsCount} flag-annotated [${subfeatureFlaggedCount} unreleased-subfeature flag-gated], ${allDefs.length - worthDefs.length} symbol-excluded, ${excludedFileEntries.length} file-excluded) [salt=${GROUNDING_PROMPT_SALT}]`);

  // 2. Fact Extraction (verbatim-quote gated, reusing unchanged symbol hashes ONLY when pipelineVersion matches GROUNDING_PROMPT_SALT)
  const cachedByDefHash = new Map();
  const addCachedFact = f => {
    const k = `${f.def}::${f.pin?.code_hash || ''}`;
    if (!cachedByDefHash.has(k)) cachedByDefHash.set(k, []);
    cachedByDefHash.get(k).push(f);
  };
  if (spec.seedFactsPath && existsSync(spec.seedFactsPath)) {
    const rawSeed = JSON.parse(readFileSync(spec.seedFactsPath, 'utf8'));
    const seedList = Array.isArray(rawSeed)
      ? rawSeed.filter(f => f?.pipelineVersion === GROUNDING_PROMPT_SALT)
      : rawSeed?.pipelineVersion === GROUNDING_PROMPT_SALT
        ? (rawSeed.facts || [])
        : [];
    for (const f of seedList) addCachedFact(f);
  }
  if (existsSync(cacheFactDir)) {
    for (const fn of readdirSync(cacheFactDir).filter(x => x.endsWith('.json')).sort()) {
      try {
        const payload = JSON.parse(readFileSync(join(cacheFactDir, fn), 'utf8'));
        if (payload?.pipelineVersion !== GROUNDING_PROMPT_SALT) continue;
        for (const f of payload.verified || []) addCachedFact(f);
      } catch {}
    }
  }

  const reusedFacts = [];
  const defsToExtract = [];
  const codeCommentConflicts = [];
  for (const d of worthDefs) {
    const hit = cachedByDefHash.get(`${d.id}::${d.pin.code_hash}`);
    if (hit && hit.length > 0 && (d.lines || 0) <= 320) {
      let kept = 0;
      for (const f of hit) {
        if (d.sliceText.includes(f.quote)) {
          const drift = detectCodeCommentConflict(f, d.sliceText);
          if (drift.conflict) {
            codeCommentConflicts.push({ def: d.id, quote: f.quote, claim: f.claim, reason: drift.reason });
            continue;
          }
          const normalized = normalizeHogqlFactClaim(f, d);
          reusedFacts.push({
            def: d.id,
            repo: d.repo,
            path: d.path,
            symbol: d.symbol,
            surface: d.surface,
            canonSurface: d.canonSurface,
            type: normalized.type || 'fact',
            claim: normalized.claim,
            quote: f.quote,
            port: normalized.port || null,
            pin: { ...d.pin },
            lines: `${d.start}-${d.end}`,
          });
          kept++;
        }
      }
      if (kept === 0) defsToExtract.push(d);
    } else {
      defsToExtract.push(d);
    }
  }
  console.log(`  [${slug}] Hash reuse: ${reusedFacts.length} facts; extracting ${defsToExtract.length} worthIndexing defs...`);

  const reuseCachedOnly = process.argv.includes('--reuse-cached-facts');
  const defById = new Map(allDefs.map(d => [d.id, d]));
  const batches = reuseCachedOnly ? [] : batchDefinitions(defsToExtract);
  let doneBatches = 0;
  const extractedBatches = await pool(batches, 10, async batch => {
    const sig = buildFactBatchCacheSig(batch.defs, GROUNDING_PROMPT_SALT);
    const cf = join(cacheFactDir, `${batch.id}-${sig}.json`);
    if (existsSync(cf)) {
      const cachedPayload = JSON.parse(readFileSync(cf, 'utf8'));
      if (cachedPayload?.pipelineVersion === GROUNDING_PROMPT_SALT) {
        doneBatches++;
        return cachedPayload;
      }
    }
    const blocks = batch.defs
      .map(d => {
        const hogqlTag = d.hogqlTable ? `, hogql_table=${d.hogqlTable}` : '';
        const mcpTag = d.unexpandedTool
          ? `, mcp_tool=${d.symbol} (confirmed_action ${d.confirmedActionPhase} of ${d.unexpandedTool})`
          : '';
        const flagTag = d.featureFlag ? `, feature_flag=${d.featureFlag}` : '';
        return `### DEF: ${d.id} (surface=${d.surface}, role=${d.internalExecution ? 'internal-execution-outward-behavior-only' : 'public-entrypoint'}, kind=${d.kind}, ${d.lines} lines${hogqlTag}${mcpTag}${flagTag}${d.windowTag || ''})\n${String(d.promptSlice || '').replace(/\u0000/g, '')}`;
      })
      .join('\n\n');
    const prompt = [
      `Extract external-facing contract shapes and outward, user-observable runtime behavior for PostHog ${spec.name} from the pinned source definitions below.`,
      `Return ONLY raw JSON matching the schema. Do NOT call any tools.`,
      ``,
      POINTING_AND_CALLING_MD,
      ``,
      `## Extraction Rules by Surface & Role`,
      `1. Write each \`claim\` strictly from the outside-in for the exact \`surface\` and \`role\` on that definition:`,
      `   - On \`role=public-entrypoint\`:`,
      `     - \`API\`: externally-callable HTTP/REST/webhook/OpenAPI routes, methods, auth scopes, request/response serializer fields, defaults, numeric limits, status/error codes, customer-facing workflow/messaging step or starter template \`inputs_schema\` & output variables, public event taxonomy schemas, and user-queryable HogQL tables/columns/sort-vs-partition keys in \`posthog/hogql/database/schema/\` (when \`hogql_table=<name>\` is present on \`### DEF:\`, ALWAYS name the table by its exact \`hogql_table\` registration in \`posthog/hogql/database/database.py\`, e.g. \`app_metrics\`, NEVER the Python module/class stem \`app_metrics2\`).`,
      `     - \`MCP\`: MCP tool names (using canonical \`-prepare\` / \`-execute\` names when \`confirmed_action\` is shown), required scopes, input/output parameter schemas, defaults, and constraints.`,
      `     - \`UI\`: visible React/TSX scenes, routes (\`manifest.tsx\`), tabs, buttons, form controls, filter operators, status badges, and conditional/edge-case thresholds (pagination caps, top-N truncations, optional tabs).`,
      `     - SDK surfaces (\`TS\`, \`WEB\`, \`PY\`, \`GO\`, \`RB\`, \`RS\`, \`PHP\`, \`CS\`, \`RN\`, \`IOS\`, \`AND\`, \`FLT\`, \`JAVA\`, \`EX\`): public exported SDK classes/methods/hooks, config options, defaults, return/error types, limits, and emitted event/property shapes.`,
      `   - On \`role=internal-execution-outward-behavior-only\` (backend \`services/\`, \`consumers/\`, \`tasks/\`, \`temporal/\`, \`facade/\`, \`async-functions/\`, domain \`models/\`, internal \`cdp-api.ts\` helpers, or SDK internal/private runtime modules):`,
      `     - Write EVERY \`claim\` strictly about **outward, user-observable runtime behavior**: what happens to a user's workflow run, in-flight edit or cancellation, email send, warm-up daily allowance or transactional bypass, suppression checks (\`blocksTransactional\` / \`hard_bounced_at\` vs \`recordComplaints\`), webhook \`Idempotency-Key\` dedup/retry/status code (\`201 {"status":"queued"}\`), tracking consent fail-closed fallback, conversion deduplication, frequency cap, step cache/billing charge, SDK offline retry/logout token rotation, user-facing error message, numeric limit, timeout, or state transition.`,
      `     - NEVER emit facts about internal helper/class signatures, \`registerAsyncFunction\` or queue/consumer/Cyclotron wiring, internal Django-to-CDP RPC routes, internal \`ScopedServiceJwt\` / \`WORKFLOW_*_JWT_SECRET\` tokens, ORM column plumbing, or Prometheus counters. If an internal execution symbol has NO user-observable runtime effect, emit ZERO facts for it!`,
      `2. EXECUTABLE CONTROL FLOW OVER STALE COMMENTS & DESCRIPTIONS: Executable statements (\`throw\`, \`return\`, \`raise\`, HTTP status checks like \`if (response.status >= 400) throw Error(...)\`, and runtime guard predicates like \`blocksTransactional\`) ALWAYS take precedence over code comments, \`description\` strings, or stale error copy. NEVER emit a fact claiming behavior contradicted by executable code in the same definition (for example, never claim HTTP \`409\` skips a step if the executable \`code\` throws \`Error(...)\` on \`response.status >= 400\`).`,
      `3. NEVER project backend API models onto \`UI\`, NEVER cite raw ClickHouse DDL as user-queryable SQL, and NEVER invent rationales for observed behavior unless explicitly stated in the implementing lines.`,
      `4. \`def\` MUST match an exact "### DEF: ..." ID below, and \`quote\` MUST be a single verbatim line >=8 chars copied directly from that definition.`,
      `5. Attach \`port\` ONLY when a public entry point or outward runtime step emits/handles a public external event, public HTTP/webhook route, MCP tool, exposed HogQL table, or UI route (never internal worker RPC URLs).`,
      `6. Extract ALL distinct checkable outward behaviors and external contracts (1 to 12 crisp facts per definition depending on size). Skip styling-only or internal wiring boilerplate.`,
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
      const rawFact = {
        ...f,
        claim: String(f.claim || '').trim(),
        quote: d.sliceText.includes(f.quote) ? f.quote : q,
      };
      const drift = detectCodeCommentConflict(rawFact, d.sliceText);
      if (drift.conflict) {
        codeCommentConflicts.push({ def: d.id, quote: rawFact.quote, claim: rawFact.claim, reason: drift.reason });
        continue;
      }
      const normalized = normalizeHogqlFactClaim(rawFact, d);
      verified.push({
        def: d.id,
        repo: d.repo,
        path: d.path,
        symbol: d.symbol,
        surface: d.surface,
        canonSurface: d.canonSurface,
        type: normalized.type || 'fact',
        claim: normalized.claim,
        quote: normalized.quote,
        port: normalized.port || null,
        pin: { ...d.pin },
        lines: `${d.start}-${d.end}`,
      });
    }
    const payload = { pipelineVersion: GROUNDING_PROMPT_SALT, batchId: batch.id, verified };
    writeFileSync(cf, JSON.stringify(payload, null, 2));
    doneBatches++;
    if (doneBatches % 5 === 0 || doneBatches === batches.length) {
      console.log(`  [${slug}] Extract batches: ${doneBatches}/${batches.length}`);
    }
    return payload;
  });

  // Deduplicate facts, sort deterministically by leafKey so factIndices never drift across cache hits,
  // and attach deterministic enclosing feature flags from current AST defs.
  const seenKey = new Set();
  const dedupedFacts = [];
  for (const f of [...reusedFacts, ...extractedBatches.flatMap(b => b.verified)]) {
    const key = stableFactKey({ surface: f.surface, defId: f.def, factType: f.type, quote: f.quote });
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    dedupedFacts.push({ key, f });
  }
  dedupedFacts.sort((a, b) => a.key.localeCompare(b.key));
  const allFacts = [];
  for (const { key, f } of dedupedFacts) {
    const id = `f${allFacts.length + 1}`;
    const defObj = defById.get(f.def);
    const featureFlags = defObj?.featureFlags || [];
    const featureFlag = defObj?.featureFlag || null;
    allFacts.push({
      id,
      leafKey: key,
      ...f,
      featureFlags,
      ...(featureFlag ? { featureFlag } : {}),
      pinStr: `${f.pin.commit}-${f.pin.code_hash}`,
      _tokens: tokenize(`${f.claim} ${f.symbol} ${f.path} ${f.port?.key || ''}`),
    });
  }
  if (codeCommentConflicts.length > 0) {
    console.log(`  [${slug}] Filtered ${codeCommentConflicts.length} comment-vs-code drift fact(s)`);
    writeFileSync(join(outDir, 'code-comment-conflicts.json'), JSON.stringify(codeCommentConflicts, null, 2));
  }
  const factsOrderSig = createHash('sha256')
    .update(allFacts.map(f => `${f.leafKey}@${f.sectionKey || ''}`).join('\n'))
    .digest('hex')
    .slice(0, 12);
  console.log(`  [${slug}] Verified facts: ${allFacts.length} (${allFacts.filter(f => f.featureFlags?.some(x => x.scope === 'subfeature')).length} subfeature-flag-gated)`);

  // 3. Deterministic 0-LLM internal port linking (1-hop reach)
  const portLinks = wireDeterministicPorts(allFacts);
  const portLinkList = Array.isArray(portLinks) ? portLinks : (portLinks?.links || []);
  const oneHopAdj = new Map();
  const addEdge = (a, b) => {
    if (!oneHopAdj.has(a)) oneHopAdj.set(a, new Set());
    oneHopAdj.get(a).add(b);
  };
  for (const l of portLinkList) {
    if (l.from && l.to) {
      addEdge(l.from, l.to);
      addEdge(l.to, l.from);
    }
  }
  // Also connect facts sharing the same exact symbol or file-pair API<->UI route tokens
  console.log(`  [${slug}] 0-LLM port links: ${portLinkList.length}`);

  // 4. Load live .mdx docs pages on origin/master + valid routes (contents/docs, src/pages/docs, vercel.json)
  const allPhcomPaths = new Set([
    ...listTreeFiles('posthog-com', commits['posthog-com'], ['contents/docs']),
    ...listTreeFiles('posthog-com', commits['posthog-com'], ['src/pages/docs']),
  ]);
  const vercelRedirects = new Set();
  try {
    const vj = JSON.parse(readGitFile('posthog-com', commits['posthog-com'], 'vercel.json') || '{}');
    for (const r of vj.redirects || []) {
      for (const field of [r.source, r.destination]) {
        if (typeof field === 'string') {
          vercelRedirects.add(field.replace(/:ext\([^)]*\)\??|:ext\?|\/+$/g, '').replace(/\/+$/, ''));
        }
      }
    }
  } catch {}
  const isValidPosthogDocRoute = href => {
    const clean = href.replace(/\/+$/, '');
    if (/^\/docs\/(libraries|api|data-pipelines)\//.test(clean)) return true;
    const rel = `contents${clean}`;
    const pageRel = `src/pages${clean}`;
    return (
      allPhcomPaths.has(`${rel}.mdx`) ||
      allPhcomPaths.has(`${rel}/index.mdx`) ||
      allPhcomPaths.has(`${rel}.md`) ||
      allPhcomPaths.has(`${rel}/index.md`) ||
      allPhcomPaths.has(`${pageRel}.tsx`) ||
      allPhcomPaths.has(`${pageRel}/index.tsx`) ||
      vercelRedirects.has(clean)
    );
  };
  const primaryDocPrefix = configuredDocPrefixes[0].replace(/\/+$/, '');

  const livePages = rawDocFiles.map(sourcePath => {
    const rawMdx = readGitFile('posthog-com', commits['posthog-com'], sourcePath) || '';
    const text = inlineMdxOnboardingAndSnippets(sourcePath, rawMdx, commits);
    const matchedPrefix =
      configuredDocPrefixes.map(pr => pr.replace(/\/+$/, '')).find(pr => sourcePath.startsWith(`${pr}/`)) || primaryDocPrefix;
    const localSlug = sourcePath.slice(matchedPrefix.length + 1).replace(/\.mdx?$/, '');
    const relSlug = matchedPrefix === primaryDocPrefix ? localSlug : `${posix.basename(matchedPrefix)}/${localSlug}`;
    const prefixUrl = `/${matchedPrefix.replace(/^contents\//, '')}`;
    const pageUrl = localSlug === 'index' ? prefixUrl : `${prefixUrl}/${localSlug.replace(/\/index$/, '')}`;
    const rawPieces = splitMdxFile(sourcePath, text, { surfaceHints: productConfig.doc_surface_hints }).map(p =>
      p.kind === 'code'
        ? {
            ...p,
            plainText: String(p.text || '').slice(0, 1200),
            mappable: String(p.text || '').trim().length >= 16,
          }
        : p
    );
    return { sourcePath, slug: relSlug, pageUrl, text, rawPieces };
  });
  console.log(`  [${slug}] Live master docs pages: ${livePages.length} (${livePages.reduce((n, p) => n + p.rawPieces.length, 0)} pieces)`);

  // 5. Build or load cross-surface capability outline (chapters -> sections -> use_cases)
  let outline = null;
  const outlineCacheFile = join(outDir, `taxonomy-outline-${PIPELINE_CACHE_VERSION}.json`);
  if (spec.seedOutlinePath && existsSync(spec.seedOutlinePath)) {
    const seed = JSON.parse(readFileSync(spec.seedOutlinePath, 'utf8'));
    const sectionCodeToKey = new Map();
    for (const ch of seed.chapters || []) {
      for (const s of ch.sections || []) {
        if (s.code && s.key) sectionCodeToKey.set(s.code, s.key);
      }
    }
    outline = {
      chapters: (seed.chapters || []).map(ch => ({
        key: ch.key,
        title: ch.title,
        intro: ch.intro || '',
        sections: (ch.sections || []).map(s => ({
          key: s.key,
          title: s.title,
          kind: s.kind || 'behavior',
          summary: s.summary || '',
          keywords: tokenize(`${s.title} ${s.summary || ''} ${s.key}`),
        })),
      })),
      use_cases: (seed.useCases || seed.use_cases || []).map((u, idx) => {
        const resolvedPath = u.path?.length
          ? u.path
          : (u.sectionCodes || []).map(c => sectionCodeToKey.get(c)).filter(Boolean);
        return {
          code: u.code || `UC-${idx + 1}`,
          key: u.key,
          goal: u.goal,
          home: u.home || resolvedPath[0] || '',
          path: resolvedPath,
          live_doc_pages: u.live_doc_pages || [],
        };
      }),
    };
  } else if (existsSync(outlineCacheFile)) {
    outline = JSON.parse(readFileSync(outlineCacheFile, 'utf8'));
  } else {
    console.log(`  [${slug}] Synthesizing cross-surface taxonomy & use cases (gemini-4-neon)...`);
    const sampleFacts = allFacts
      .filter((_, i) => i % Math.max(1, Math.floor(allFacts.length / 260)) === 0)
      .slice(0, 260)
      .map(f => `[${f.surface}] ${f.path}#${f.symbol}: ${f.claim}`)
      .join('\n');
    const docList = livePages.map(p => `${p.pageUrl} (${p.sourcePath})`).join('\n');
    const taxPrompt = [
      `Design a clean, cross-surface product Information Architecture (chapters, capability sections, and end-to-end use cases) for PostHog ${spec.name}.`,
      `Return ONLY raw JSON matching the schema. Do NOT call any tools.`,
      `Rules:`,
      `1. Organize into 5 to 7 chapters (\`ch-...\`), each with 3 to 5 capability sections (\`sec-...\`). Group by external user/caller capability, NOT by repo/file or internal implementation layer.`,
      `2. Every section needs 6 to 12 concrete external-facing \`keywords\` (public UI component/scene stems, HTTP routes/ViewSet/serializer names, MCP tool names, public SDK symbols, or HogQL exposed table names) so external-shape code facts match accurately. NEVER use bare product-slug catch-all tokens (such as "${spec.slug}" or "/${spec.slug}") or internal worker/DDL/JWT symbols as keywords.`,
      `3. Include 6 to 10 realistic end-to-end \`use_cases\` (\`UC-1..UC-N\`) with \`home\` and \`path\` referencing exact \`sec-...\` keys and \`live_doc_pages\` referencing the live URLs below.`,
      ``,
      `### Live docs pages`,
      docList,
      ``,
      `### Sample verified code facts (${allFacts.length} total)`,
      sampleFacts,
    ].join('\n');
    const taxRes = await runAgy({
      prompt: taxPrompt,
      model: 'gemini-4-neon',
      effort: 'high',
      schemaPath: schemas.taxonomy,
      cwd: ROOT,
      timeoutMs: 240_000,
    });
    outline = taxRes.data;
    writeFileSync(outlineCacheFile, JSON.stringify(outline, null, 2));
  }

  const allSections = outline.chapters.flatMap(ch => ch.sections.map(sec => { sec.chapterTitle = ch.title; return sec; }));
  const sectionByKey = new Map(allSections.map(s => [s.key, s]));
  const codesLive = {};
  const codeBySecKey = new Map();
  outline.chapters.forEach((ch, ci) => {
    const chCode = `${spec.code}-${ci}`;
    codesLive[chCode] = ch.key;
    ch.code = chCode;
    ch.sections.forEach((sec, si) => {
      const secCode = `${spec.code}-${ci}.${si + 1}`;
      codesLive[secCode] = sec.key;
      sec.code = secCode;
      codeBySecKey.set(sec.key, secCode);
    });
  });

  // Assign every fact to its best capability section + mint permanent Dewey fact code
  const preparedSections = prepareSectionMatcher(allSections, allFacts, spec);
  const surfSeq = new Map();
  const nextFactCode = surf => {
    const n = (surfSeq.get(surf) || 0) + 1;
    surfSeq.set(surf, n);
    return `${spec.code}-${surf}-F-${padLeafNum('F', n)}`;
  };
  for (const { f, sec } of assignAllFactsToSections(allFacts, preparedSections)) {
    f.sectionKey = sec.key;
    f.sectionCode = sec.code;
    f.factCode = nextFactCode(f.surface);
    codesLive[f.factCode] = f.leafKey;
  }

  // 5b. Build local SQLite FTS5 + BM25 index (`<outDir>/facts.sqlite`) with this product's facts
  //     plus adjacent cross-product seam facts (from `out/seam-facts/*/facts.json`) for fast BM25 + exact lookup.
  const productSqlitePath = join(outDir, 'facts.sqlite');
  const factsDb = openFactsDb(productSqlitePath, { reset: true });
  allFacts.forEach((f, idx) => { f._idx = idx; });
  insertFactsIntoDb(factsDb, slug, allFacts);

  const seamFactsByProduct = new Map();
  const seamRoot = join(OUT_PARENT, 'seam-facts');
  let totalSeamFacts = 0;
  if (existsSync(seamRoot)) {
    for (const ent of readdirSync(seamRoot, { withFileTypes: true }).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name === slug) continue;
      const fp = join(seamRoot, ent.name, 'facts.json');
      if (!existsSync(fp)) continue;
      try {
        const sFacts = JSON.parse(readFileSync(fp, 'utf8'));
        sFacts.forEach((f, idx) => { f._idx = idx; f._seamProduct = ent.name; });
        seamFactsByProduct.set(ent.name, sFacts);
        insertFactsIntoDb(factsDb, ent.name, sFacts);
        totalSeamFacts += sFacts.length;
      } catch {}
    }
  }
  const hasSeamFacts = totalSeamFacts > 0;
  const seamSig = createHash('sha256')
    .update([...seamFactsByProduct.entries()].map(([k, v]) => `${k}:${v.length}`).join(','))
    .digest('hex')
    .slice(0, 8);
  console.log(`  [${slug}] Built local SQLite FTS5 index (${allFacts.length} product facts + ${totalSeamFacts} cross-product seam facts -> ${productSqlitePath})`);

  // 6. Map every live .mdx page in 22-piece chunks via SQLite FTS5 BM25 retrieval (`gemini-4-neon`, medium)
  console.log(`  [${slug}] Mapping ${livePages.length} live docs pages against ${allFacts.length} product + ${totalSeamFacts} seam facts...`);
  const sectionMenu = allSections.map(s => `${s.key} (${s.code}): ${s.title}`).join('\n');
  const postAssignFactsSig = createHash('sha256')
    .update(allFacts.map(f => `${f.leafKey}@${f.sectionKey}`).join('\n'))
    .digest('hex')
    .slice(0, 12);
  let donePages = 0;
  const pageResults = await pool(livePages, 6, async pg => {
    const sig = buildDocPageCacheSig({
      pageText: pg.text,
      postAssignFactsSig,
      factsOrderSig,
      seamSig,
      salt: GROUNDING_PROMPT_SALT,
    });
    const cf = join(cacheDocDir, `${pg.slug.replaceAll('/', '__')}-${sig}.json`);
    if (existsSync(cf)) {
      donePages++;
      return JSON.parse(readFileSync(cf, 'utf8'));
    }

    const mappedPieces = [];
    const checkable = [];
    pg.rawPieces.forEach((p, idx) => {
      const txt = String(p.text || '');
      const isImg = /<ProductScreenshot|<img\b|!\[[^\]]*\]\(/i.test(txt);
      const preUnverifiedWhy = !['frontmatter', 'import', 'heading'].includes(p.kind) && p.mappable
        ? classifyPreUnverifiedReason(p, pg.rawPieces, idx)
        : null;
      if (['frontmatter', 'import', 'heading'].includes(p.kind) || !p.mappable) {
        mappedPieces[idx] = {
          pieceIndex: idx,
          state: isImg ? 'unverified' : 'structural',
          factIndices: [],
          crossFacts: [],
          sectionKeys: [],
          why: isImg ? 'Visual screenshot or media — cannot verify statically from code.' : p.kind,
        };
      } else if (isImg || preUnverifiedWhy) {
        mappedPieces[idx] = {
          pieceIndex: idx,
          state: 'unverified',
          factIndices: [],
          crossFacts: [],
          sectionKeys: [],
          why: preUnverifiedWhy || 'Screenshot or visual media cannot be verified from source code alone.',
        };
      } else {
        checkable.push({ idx, p });
      }
    });

    if (checkable.length > 0) {
      // Split large pages into ~22-piece chunks so every section gets its own focused FTS5 BM25 candidate set
      // instead of starving middle/bottom pieces behind a single page-wide 110-fact cap.
      const CHUNK_SIZE = 22;
      const chunks = [];
      for (let ci = 0; ci < checkable.length; ci += CHUNK_SIZE) {
        chunks.push(checkable.slice(ci, ci + CHUNK_SIZE));
      }

      for (const chunk of chunks) {
        const { inProductIndices, crossHits } = queryFactsForPieces(
          factsDb,
          chunk.map(({ p }) =>
            p.kind === 'code'
              ? { ...p, text: String(p.text || '').slice(0, 1200), plainText: String(p.text || '').slice(0, 1200) }
              : p
          ),
          { product: slug, limit: 95, crossProduct: hasSeamFacts, crossLimit: 25 }
        );
        // Backfill with lightweight lexical overlap if FTS5 returned very few rows on a sparse chunk
        let inList = inProductIndices;
        if (inList.length < 25) {
          const seenIn = new Set(inList);
          for (const { p } of chunk) {
            for (const fi of rankCandidateFacts(p, allFacts, 10)) {
              if (!seenIn.has(fi)) { seenIn.add(fi); inList.push(fi); }
              if (inList.length >= 60) break;
            }
          }
        }
        inList = expandCrossServiceFactIndices(inList, chunk, allFacts, allDefs, defById, 16);

        const crossFactList = [];
        for (const h of crossHits) {
          const arr = seamFactsByProduct.get(h.product);
          const sf = arr?.[h.fact_idx];
          if (sf) crossFactList.push(sf);
        }

        const inLines = inList.map(fi => {
          const f = allFacts[fi];
          const flagTag = f.featureFlags?.length
            ? ` [FEATURE_FLAGS: ${f.featureFlags.map(x => `${x.flag}(${x.scope})`).join(', ')}]`
            : '';
          return `[${fi}] ${f.factCode} (${f.surface}, ${f.sectionKey}, ${f.path}#${f.symbol})${flagTag}: ${f.claim} | quote: ${f.quote.slice(0, 120)}`;
        });
        const crossOffset = allFacts.length;
        const crossLines = crossFactList.map((sf, ci) => {
          const fi = crossOffset + ci;
          return `[${fi}] [CROSS-PRODUCT:${sf._seamProduct}] ${sf.factCode} (${sf.surface}, ${sf.repo}:${sf.path}#${sf.symbol}): ${sf.claim} | quote: ${sf.quote.slice(0, 120)}`;
        });
        const factsBlock = [...inLines, ...crossLines].join('\n');

        const piecesBlock = chunk
          .map(({ idx, p }) => {
            const bodySnippet =
              p.kind === 'code'
                ? String(p.text || '').slice(0, 1200)
                : String(p.plainText || p.text || '').slice(0, 600);
            return `[piece ${idx}] (${p.kind}, L${p.startLine}-L${p.endLine}, heading="${p.headingPath || ''}"):\n${bodySnippet}`;
          })
          .join('\n\n');

        const mapPrompt = [
          `Map each checkable documentation piece from \`${pg.sourcePath}\` (${pg.pageUrl}) to the verified external-facing code facts below.`,
          `Return ONLY raw JSON matching the schema. Do NOT call any tools.`,
          ``,
          POINTING_AND_CALLING_MD,
          ``,
          `## Mapping Rules`,
          `1. Return ONE entry in \`mappings\` for EVERY \`[piece N]\` listed below.`,
          `2. States:`,
          `   - \`fresh\`: statement accurately matches one or more verified external-facing code facts listed below on the appropriate surface layer (either in-product or \`[CROSS-PRODUCT:...]\`; cite their integer indices in \`factIndices\`). Set \`partialCaveat: true\` only if minor caveat exists. Direct links to \`/docs/api/${spec.slug}\` or \`/docs/api/...\` OpenAPI docs are valid without requiring a \`surfaces/api.mdx\` wrapper.`,
          `   - \`contradicted\`: statement directly contradicts verified GA external-facing code facts on the matching surface layer (wrong default, wrong limit, wrong UI label/operator/tab in \`UI\` React/TSX facts, wrong HTTP route/field, wrong HogQL exposed table/column or sort vs partition key in \`posthog/hogql/database/schema/\` & \`database.py\`, wrong MCP tool name/schema including unexpanded \`confirmed_action\` names where only \`-prepare\`/\`-execute\` exist, wrong SDK method/option, or wrong runtime outcome/suppression rule). Cite the proving \`factIndices\`. EXECUTABLE CONTROL FLOW OVER STALE COMMENTS/COPY: when runtime enforcement facts (e.g. \`throw Error(...)\` on \`response.status >= 400\` including \`409\`, or \`blocksTransactional\` checking \`hard_bounced_at\` rather than \`recordComplaints\`) conflict with stale code comments, \`description\` strings, or stale error copy, trust the executable runtime enforcement fact! NEVER project backend \`API\` serializer/model shapes onto \`UI\` claims when UI components differ, NEVER cite raw ClickHouse DDL against SQL/HogQL claims, NEVER invent rationales not in code, and NEVER mark \`contradicted\` solely because the doc omits or says PostHog does not support a capability whose code fact is tagged \`(subfeature)\` in \`[FEATURE_FLAGS: ...]\` — mark that \`fresh\` (accurate for GA users) or \`stale\` (needs review upon flag rollout).`,
          `   - \`stale\`: minor outdated wording/drift without a hard factual contradiction, or a doc statement awaiting a sub-feature flag rollout.`,
          `   - \`unbound\`: ONLY for concrete, falsifiable PostHog product technical claims (specific SDK methods/options, event/property names, HTTP routes, HogQL tables/columns, CLI/MCP tools, numeric limits/defaults, or specific named UI controls/tabs) that have NO matching fact in the candidate list. NEVER mark example natural-language prompts, generic analytics/insight inspiration bullets, or roadmap/policy notes \`unbound\`.`,
          `   - \`unverified\`: historical SDK minimum-version / release-introduction notes (e.g. "posthog-android@3.46.0+", "from version 1.40.0", "needs version 2.25.0 or later"), compiler/OS/toolchain floors (e.g. "Xcode 26", "minSdkVersion 23", "Flutter 3.41+"), package-manager install commands/dependency manifests, copy-paste setup prompts for coding agents, third-party vendor/framework setup instructions, external/app deep links (e.g. \`app.posthog.com/#panel=max:...\`), pricing/billing/credits/SLA, beta/preview/roadmap/availability notes, EU/US cloud region or org-policy/compliance copy, or purely visual/runtime assertions not statically verifiable from code.`,
          `   - \`structural\`: pure intro framing, navigation cues, callout wrappers, high-level capability/marketing overview bullets, example natural-language user prompts (e.g. "Ask PostHog AI / Max: ...", sample questions to ask an assistant), or generic analytics/dashboard/funnel inspiration ideas that assert no specific code contract.`,
          `3. Pick 1 to 2 matching \`sectionKeys\` from the section menu below.`,
          ``,
          `### Section menu`,
          sectionMenu,
          ``,
          `### Candidate verified code facts`,
          factsBlock,
          ``,
          `### Checkable pieces on ${pg.sourcePath}`,
          piecesBlock,
        ].join('\n');

        const res = await runAgy({
          prompt: mapPrompt,
          model: 'gemini-4-neon',
          effort: 'medium',
          schemaPath: schemas.docmap,
          cwd: ROOT,
          timeoutMs: 360_000,
        });

        const byIdx = new Map((res.data?.mappings || []).map(m => [m.pieceIndex, m]));
        for (const { idx } of chunk) {
          const m = byIdx.get(idx);
          if (!m) {
            mappedPieces[idx] = { pieceIndex: idx, state: 'unbound', factIndices: [], crossFacts: [], sectionKeys: [], why: 'Not bound in pass 1.' };
            continue;
          }
          const rawIndices = [...new Set((m.factIndices || []).filter(i => Number.isInteger(i) && i >= 0))];
          const validInFacts = rawIndices.filter(i => i < allFacts.length);
          const validCrossFacts = rawIndices
            .filter(i => i >= crossOffset && i < crossOffset + crossFactList.length)
            .map(i => {
              const sf = crossFactList[i - crossOffset];
              return { product: sf._seamProduct, code: sf.factCode, repo: sf.repo, path: sf.path, symbol: sf.symbol, claim: sf.claim, quote: sf.quote };
            });
          const validSecs = [...new Set((m.sectionKeys || []).filter(k => sectionByKey.has(k)))];
          let state = m.state;
          if ((state === 'fresh' || state === 'contradicted') && validInFacts.length === 0 && validCrossFacts.length === 0) {
            state = 'unbound';
          }
          mappedPieces[idx] = {
            pieceIndex: idx,
            state,
            partialCaveat: Boolean(m.partialCaveat),
            factIndices: validInFacts,
            crossFacts: validCrossFacts,
            sectionKeys: validSecs.length ? validSecs : [...new Set(validInFacts.map(i => allFacts[i].sectionKey))],
            why: String(m.why || '').trim(),
          };
        }
      }
    }

    // Check for broken internal `/docs/...` links in raw text on origin/master
    const brokenByPiece = new Map();
    pg.rawPieces.forEach((p, idx) => {
      const broken = [];
      for (const m of String(p.text || '').matchAll(/\]\((\/docs\/[a-z0-9/_-]+)(?:#[^)]*)?\)/gi)) {
        const href = m[1].replace(/\/+$/, '');
        if (!isValidPosthogDocRoute(href)) {
          broken.push(href);
        }
      }
      if (broken.length) brokenByPiece.set(idx, [...new Set(broken)]);
    });

    const out = {
      slug: pg.slug,
      pageUrl: pg.pageUrl,
      sourcePath: pg.sourcePath,
      pieces: pg.rawPieces.map((p, idx) => ({
        id: `${pg.slug}#p${idx}`,
        kind: p.kind,
        lines: [p.startLine, p.endLine],
        headingPath: p.headingPath || '',
        text: p.text,
        plainText: p.plainText || p.text,
        brokenLinks: brokenByPiece.get(idx) || [],
        ...mappedPieces[idx],
      })),
    };
    writeFileSync(cf, JSON.stringify(out, null, 2));
    donePages++;
    console.log(`  [${slug}] Mapped page ${donePages}/${livePages.length}: ${pg.pageUrl} (${out.pieces.filter(x => x.state === 'fresh').length} fresh, ${out.pieces.filter(x => x.state === 'contradicted').length} candidate contra)`);
    return out;
  });

  // 7. Second-pass Contradiction Judge (`gemini-4-neon`, high effort, reading FULL pinned symbol slices!)
  const candidateContras = [];
  for (const pr of pageResults) {
    for (const pc of pr.pieces) {
      if (pc.state === 'contradicted' || pc.state === 'stale') {
        candidateContras.push({ page: pr, pc });
      }
    }
  }
  const judgeSig = buildJudgeCacheSig(candidateContras, allFacts, GROUNDING_PROMPT_SALT);
  const judgeCacheFile = join(outDir, `judge-verdicts-${judgeSig}.json`);
  let verdictsById = new Map();
  let latestJudgePayload = { pipelineVersion: GROUNDING_PROMPT_SALT, judgeSig, verdicts: [] };
  if (candidateContras.length > 0) {
    if (existsSync(judgeCacheFile)) {
      const cached = JSON.parse(readFileSync(judgeCacheFile, 'utf8'));
      const list = Array.isArray(cached) ? cached : (cached.verdicts || []);
      verdictsById = new Map(list.map(v => [v.pieceId, v]));
      latestJudgePayload = { pipelineVersion: GROUNDING_PROMPT_SALT, judgeSig, verdicts: list };
    } else {
      console.log(`  [${slug}] Running second-pass full-slice contradiction judge on ${candidateContras.length} flagged pieces (sig=${judgeSig})...`);
      const chunks = [];
      for (let i = 0; i < candidateContras.length; i += 8) chunks.push(candidateContras.slice(i, i + 8));
      const allVerdicts = [];
      for (const chunk of chunks) {
        const itemsBlock = chunk.map(({ page, pc }) => {
          const citedDefs = resolveJudgeDefsForPiece({
            pc,
            allFacts,
            allDefs,
            defById,
            factsDb,
            slug,
            maxDefs: 6,
          });
          const enclosingFlags = [];
          const seenFl = new Set();
          const slices = citedDefs.map(did => {
            const d = defById.get(did);
            if (!d) return '';
            for (const fl of d.featureFlags || []) {
              const k = `${fl.flag}:${fl.scope}`;
              if (!seenFl.has(k)) {
                seenFl.add(k);
                enclosingFlags.push(`${fl.flag} (scope=${fl.scope}, via=${fl.via}${fl.sourceFile ? ` from ${fl.sourceFile}` : ''})`);
              }
            }
            const quotesForDef = [
              ...pc.factIndices
                .map(i => allFacts[i])
                .filter(f => f?.def === did && f.quote)
                .map(f => f.quote),
              'response.status >= 400',
              'blocksTransactional',
              'recordComplaints',
            ];
            const win = extractCenteredJudgeSlice(d, quotesForDef, 80);
            const hogqlNote = d.hogqlTable ? `, hogql_table=${d.hogqlTable}` : '';
            return `--- SOURCE ${d.repo}:${d.path}#${d.symbol} (surface=${d.surface}${hogqlNote}, L${win.startLine}-L${win.endLine} of L${d.start}-L${d.end}) ---\n${win.sliceText}`;
          }).join('\n');
          const crossBlock = (pc.crossFacts || []).length
            ? `\n--- CROSS-PRODUCT SEAM FACTS ---\n${pc.crossFacts.map(cf => `[${cf.product}] ${cf.repo}:${cf.path}#${cf.symbol}: ${cf.claim} | quote: ${cf.quote}`).join('\n')}`
            : '';
          return [
            `### PIECE: ${pc.id} (${page.sourcePath} L${pc.lines[0]}-L${pc.lines[1]}, pass1=${pc.state})`,
            `Doc text: ${pc.kind === 'code' ? pc.text.slice(0, 1200) : pc.text.slice(0, 600)}`,
            `Pass-1 reason: ${pc.why}`,
            `Enclosing feature flags on cited defs: ${enclosingFlags.length ? enclosingFlags.join('; ') : 'none detected'}`,
            slices + crossBlock,
          ].join('\n');
        }).join('\n\n');

        const judgePrompt = [
          `You are the strict second-pass contradiction judge for PostHog ${spec.name} docs.`,
          `Read the FULL source slices and enclosing feature flags below for each flagged doc piece. Confirm \`contradicted\` ONLY when the doc statement is provably wrong against the actual GA external-facing surface or outward runtime execution code shown (wrong default, wrong limit, wrong UI label/operator/tab in React/TSX, wrong HTTP route/field, wrong HogQL exposed table/column or sort vs partition key in \`posthog/hogql/database/schema/\` & \`database.py\`, wrong MCP tool name/schema, wrong SDK method/option, or wrong runtime failure/suppression behavior).`,
          ``,
          POINTING_AND_CALLING_MD,
          ``,
          `EXECUTABLE CONTROL FLOW, SURFACE-LAYER & FEATURE-FLAG JUDGE RULES:`,
          `1. EXECUTABLE CONTROL FLOW OVERRIDES STALE COMMENTS, DESCRIPTIONS & ERROR COPY: Executable control flow (\`throw\`, \`return\`, \`raise\`, HTTP status checks like \`if (response.status >= 400) throw Error(...)\`, and runtime guard predicates like \`blocksTransactional\` / \`hard_bounced_at\` vs \`recordComplaints\`) ALWAYS wins over code comments, \`inputs_schema\` \`description\` strings, or stale Django error copy:`,
          `   - Never mark a doc piece \`contradicted\` by trusting a stale comment claiming HTTP \`409\` skips a step when the executable template code throws \`Error(...)\` on \`response.status >= 400\` (if only a UI label like "On error" -> "Error handling" drifted, note the exact UI label drift or mark \`stale\`/\`contradicted\` strictly for the UI label, never for the false skip claim). Conversely, DO confirm \`contradicted\` when a doc repeats the stale skip claim against executable \`throw Error(...)\`!`,
          `   - Confirm \`contradicted\` when a doc repeats stale error copy (e.g. claiming spam complaints block transactional email with \`recipient_suppressed\`) that is disproved by the actual runtime enforcement slice (\`blocksTransactional\` only checking \`hard_bounced_at\`, while \`recordComplaints\` does not set \`hard_bounced_at\`).`,
          `2. NEVER confirm \`contradicted\` by projecting a backend \`API\` serializer/ViewSet onto a \`UI\` claim when the frontend React/TSX component controls what users see, or by citing raw ClickHouse DDL instead of \`posthog/hogql/database/schema/\` (and \`hogql_table=\` from \`database.py\`), or by overlooking conditional/edge-case branches (pagination thresholds, top-N caps, optional tabs/badges), or by inventing rationales not stated in the implementing lines, or by penalizing direct \`/docs/api/...\` OpenAPI links.`,
          `3. FEATURE-FLAG GATE RULE: Never confirm \`contradicted\` when the conflicting code behavior is gated behind a \`subfeature\` rollout flag (listed under "Enclosing feature flags" or visible via FEATURE_FLAGS.*, useFeatureFlag, FlaggedFeature, feature_enabled, or feature_flag) not known to be 100% GA and the doc simply states current GA behavior (e.g. says PostHog does not link/support that feature yet). Downgrade such flag-gated mismatches to \`fresh\` (if accurate for GA users) or \`stale\` (needs review once the flag ships) and note the flag name in \`why\`. Only confirm \`contradicted\` for unflagged/GA behavior OR when the doc actively documents a product/feature inside its own \`product\` flag and gets its actual UI label, default, parameter type, route, or output field wrong.`,
          `4. Downgrade false alarms, valid high-level summaries, or behavior handled elsewhere to \`fresh\` or \`unbound\`. Keep minor wording drift as \`stale\`.`,
          `Return ONLY raw JSON matching the schema. Do NOT call any tools.`,
          ``,
          itemsBlock,
        ].join('\n');

        const jRes = await runAgy({
          prompt: judgePrompt,
          model: 'gemini-4-neon',
          effort: 'high',
          schemaPath: schemas.judge,
          cwd: ROOT,
          timeoutMs: 240_000,
        });
        allVerdicts.push(...(jRes.data?.verdicts || []));
      }
      latestJudgePayload = { pipelineVersion: GROUNDING_PROMPT_SALT, judgeSig, verdicts: allVerdicts };
      writeFileSync(judgeCacheFile, JSON.stringify(latestJudgePayload, null, 2));
      verdictsById = new Map(allVerdicts.map(v => [v.pieceId, v]));
    }

    for (const { pc } of candidateContras) {
      const v = verdictsById.get(pc.id);
      if (!v) continue;
      pc.state = v.newState;
      if (v.why) pc.why = v.why;
      if (v.codeQuote) pc.codeQuote = v.codeQuote;
    }
  }
  syncLatestSnapshotPointers(outDir, { outline, judgePayload: latestJudgePayload });

  // 8. Compute real coverage metrics (Direct -> 1-hop port -> Section/Procedure reach) & export exact `clean-run.js` docmap-root
  const boundFactIds = new Set();
  const factPieceCounts = new Map();
  const stateTotals = { fresh: 0, 'prose-backed': 0, stale: 0, contradicted: 0, structural: 0, unverified: 0, unbound: 0 };
  const boundSections = new Set();

  for (const pr of pageResults) {
    for (const pc of pr.pieces) {
      stateTotals[pc.state] = (stateTotals[pc.state] || 0) + 1;
      if (pc.state === 'fresh' || pc.state === 'contradicted' || pc.state === 'stale') {
        for (const fi of pc.factIndices || []) {
          const f = allFacts[fi];
          if (!f) continue;
          boundFactIds.add(f.id);
          factPieceCounts.set(f.id, (factPieceCounts.get(f.id) || 0) + 1);
          boundSections.add(f.sectionKey);
        }
        for (const sk of pc.sectionKeys || []) boundSections.add(sk);
      }
    }
  }

  const oneHopFactIds = new Set(boundFactIds);
  for (const fid of boundFactIds) {
    for (const nb of oneHopAdj.get(fid) || []) oneHopFactIds.add(nb);
  }
  // Credit direct, 1-hop port-linked, same-file co-located sibling units, and 1-hop intra-product TS/JS/Python imports
  const directDefs = new Set(allFacts.filter(f => boundFactIds.has(f.id)).map(f => f.def));
  const oneHopDefs = new Set(allFacts.filter(f => oneHopFactIds.has(f.id)).map(f => f.def));
  const directCoveredFileKeys = new Set(
    allDefs.filter(d => oneHopDefs.has(d.id)).map(d => `${d.repo}:${d.path}`)
  );
  const intraImportGraph = buildIntraProductImportGraph(fileTextByKey);
  const coveredFileKeys = propagateOneHopImportCoverage(directCoveredFileKeys, intraImportGraph);
  const procDefs = new Set(
    allDefs
      .filter(d => !d.excludedReason && (oneHopDefs.has(d.id) || coveredFileKeys.has(`${d.repo}:${d.path}`)))
      .map(d => d.id)
  );
  const defsWithAnyFact = new Set(allFacts.map(f => f.def));

  const outlineDir = join(docmapRootDir, 'outline', slug);
  const dataDir = join(docmapRootDir, 'data');
  rmSync(outlineDir, { recursive: true, force: true });
  mkdirSync(outlineDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  // Write tool.yml
  writeFileSync(join(outlineDir, 'tool.yml'), yaml.dump({
    tool: { code: spec.code, name: spec.name, preface: spec.preface },
    docs_path: spec.docs_path,
    lifecycle: spec.lifecycle,
    chapters: outline.chapters.map(c => c.key),
    use_cases: (outline.use_cases || []).map((u, idx) => ({
      code: u.code || `UC-${idx + 1}`,
      key: u.key,
      goal: u.goal,
      home: u.home || u.path?.[0] || allSections[0]?.key || '',
      path: (u.path || []).filter(k => sectionByKey.has(k)),
      source: 'live-docs',
      live_doc_pages: u.live_doc_pages || [],
      evidence: [],
    })),
  }, { lineWidth: 120 }));

  // Write chapter YAML files + build reachFacts & refIdByFactId
  const refIdByFactId = new Map();
  const reachFacts = [];
  for (const ch of outline.chapters) {
    const chYaml = {
      key: ch.key,
      title: ch.title,
      status: 'stable',
      prereqs: [],
      intro: ch.intro || '',
      sections: ch.sections.map(sec => {
        const secFacts = allFacts.filter(f => f.sectionKey === sec.key);
        const boundFirst = secFacts.filter(f => boundFactIds.has(f.id));
        const otherHigh = secFacts.filter(f => !boundFactIds.has(f.id)).slice(0, 24);
        const chosen = [...boundFirst, ...otherHigh];
        const refs = chosen.map((f, idx) => {
          const refId = `${sec.key}#${idx + 1}`;
          const defObj = defById.get(f.def);
          const isInternalExec = Boolean(defObj?.internalExecution);
          const featureFlag = f.featureFlag || defObj?.featureFlag || null;
          refIdByFactId.set(f.id, refId);
          reachFacts.push({
            id: refId,
            deweyCode: f.factCode,
            section: sec.key,
            repo: f.repo,
            path: f.path,
            symbol: f.symbol,
            surfaces: [f.canonSurface],
            ...(isInternalExec ? { internalExecution: true } : {}),
            ...(featureFlag ? { featureFlag } : {}),
            docsCovered: oneHopFactIds.has(f.id),
            pieces: factPieceCounts.get(f.id) || (oneHopFactIds.has(f.id) ? 1 : 0),
          });
          return {
            code: f.factCode,
            surface: f.surface,
            repo: f.repo,
            path: f.path,
            symbol: f.symbol,
            lines: f.lines,
            claim_type: f.type || 'fact',
            claim: f.claim,
            quote: f.quote.slice(0, 320),
            pin: f.pinStr,
            affirmed: f.pinStr,
            ...(isInternalExec ? { internal_execution: true } : {}),
            ...(featureFlag ? { feature_flag: featureFlag } : {}),
          };
        });
        return {
          key: sec.key,
          title: sec.title,
          kind: sec.kind || 'behavior',
          status: 'stable',
          prereqs: [],
          summary: sec.summary || '',
          refs,
        };
      }),
    };
    writeFileSync(join(outlineDir, `${ch.key}.yml`), yaml.dump(chYaml, { lineWidth: 120 }));
  }

  // Write data/<slug>.codes.yml (preserving previously minted leaves ONLY when pipelineVersion matches PIPELINE_CACHE_VERSION)
  const codesPath = join(dataDir, `${slug}.codes.yml`);
  let prevCodesDoc = null;
  if (existsSync(codesPath)) {
    try {
      const parsed = yaml.load(readFileSync(codesPath, 'utf8'));
      if (parsed?.pipelineVersion === PIPELINE_CACHE_VERSION) prevCodesDoc = parsed;
    } catch {}
  }
  const preservedNonFactLeaves = {};
  const preservedLeafTitles = {};
  const leafRe = new RegExp(`^${spec.code}-[A-Z0-9]+-(P|PR|D|C)-\\d+$`);
  for (const mapObj of [prevCodesDoc?.leaves, prevCodesDoc?.live]) {
    if (!mapObj || typeof mapObj !== 'object') continue;
    for (const [c, v] of Object.entries(mapObj)) {
      if (leafRe.test(c)) {
        preservedNonFactLeaves[c] = v;
        if (prevCodesDoc?.leafTitles?.[c]) preservedLeafTitles[c] = prevCodesDoc.leafTitles[c];
      }
    }
  }
  const initialCodesDoc = { pipelineVersion: PIPELINE_CACHE_VERSION, live: codesLive };
  if (Object.keys(preservedNonFactLeaves).length) {
    initialCodesDoc.leaves = preservedNonFactLeaves;
    initialCodesDoc.leafTitles = preservedLeafTitles;
  }
  if (Array.isArray(prevCodesDoc?.retired) && prevCodesDoc.retired.length) {
    initialCodesDoc.retired = prevCodesDoc.retired;
  }
  writeFileSync(codesPath, yaml.dump(initialCodesDoc, { lineWidth: 120 }));

  // Build reach.json
  const secByDef = new Map();
  for (const f of allFacts) if (!secByDef.has(f.def)) secByDef.set(f.def, f.sectionKey);

  const reachUnits = allDefs.map(d => {
    const isExcl = Boolean(d.excludedReason);
    const secKey = secByDef.get(d.id) || null;
    const outcome = isExcl ? 'excluded' : (secKey ? 'mapped' : 'unmapped');
    const coverage = oneHopDefs.has(d.id) ? 'covered' : procDefs.has(d.id) ? 'nearby' : 'uncovered';
    return {
      id: d.id,
      surface: d.canonSurface,
      reachedLines: d.lines || 0,
      outcome,
      section: outcome === 'mapped' ? secKey : null,
      coverage,
      excludedReason: d.excludedReason || null,
      ...(!isExcl && d.internalExecution ? { internalExecution: true } : {}),
      ...(!isExcl && d.visibility ? { visibility: d.visibility } : {}),
      ...(!isExcl && d.featureFlag ? { featureFlag: d.featureFlag } : {}),
      ...(isExcl && d.excludedCode ? { excludedCode: d.excludedCode } : {}),
      ...(isExcl && d.excludedDetail ? { excludedDetail: d.excludedDetail } : {}),
    };
  });

  const surfaceOrder = [...new Set(spec.surfaces.map(s => CANON_SURFACE[s] || s.toLowerCase()))];
  const reachSurfaces = [];
  let totalWorthSyms = 0, totalWorthLines = 0, totalOneHopSyms = 0, totalProcSyms = 0, totalOneHopLines = 0, totalProcLines = 0, totalPinnedLines = 0, totalExclLines = excludedFileEntries.reduce((n, f) => n + f.lines, 0);

  for (const surf of surfaceOrder) {
    const sDefs = allDefs.filter(d => d.canonSurface === surf);
    if (sDefs.length === 0) continue;
    const worth = sDefs.filter(d => !d.excludedReason);
    const excl = sDefs.filter(d => d.excludedReason);
    const exclByReason = { migration: 0, 'type-only': 0, internal: 0 };
    for (const e of excl) {
      exclByReason[e.excludedReason] = (exclByReason[e.excludedReason] || 0) + 1;
      totalExclLines += e.lines || 0;
    }
    const worthLines = worth.reduce((n, d) => n + (d.lines || 0), 0);
    const oneHopList = worth.filter(d => oneHopDefs.has(d.id));
    const procList = worth.filter(d => procDefs.has(d.id) || oneHopDefs.has(d.id));
    const withFactList = worth.filter(d => defsWithAnyFact.has(d.id));
    const mappedCount = worth.filter(d => secByDef.has(d.id)).length;
    const oneHopLines = oneHopList.reduce((n, d) => n + (d.lines || 0), 0);
    const procLines = procList.reduce((n, d) => n + (d.lines || 0), 0);
    const pinnedLines = withFactList.reduce((n, d) => n + (d.lines || 0), 0);

    totalWorthSyms += worth.length;
    totalWorthLines += worthLines;
    totalOneHopSyms += oneHopList.length;
    totalProcSyms += procList.length;
    totalOneHopLines += oneHopLines;
    totalProcLines += procLines;
    totalPinnedLines += pinnedLines;

    reachSurfaces.push({
      surface: surf,
      units: {
        total: worth.length,
        mapped: mappedCount,
        unmapped: worth.length - mappedCount,
        unconnected: 0,
        covered: oneHopList.length,
        nearby: Math.max(0, procList.length - oneHopList.length),
        withFactAbout: withFactList.length,
        excluded: excl.length,
        excludedByReason: exclByReason,
      },
      lines: {
        reached: worthLines,
        covered: procLines,
        documented: oneHopLines,
        pinned: Math.min(pinnedLines, worthLines),
      },
    });
  }

  const reachFiles = [...fileTotals.values()]
    .filter(ft => ft.worthIndexingLines > 0)
    .map(ft => {
      const coveredLines = ft.defs
        .filter(d => !d.excludedReason && oneHopDefs.has(d.id))
        .reduce((n, d) => n + (d.lines || 0), 0);
      return {
        repo: ft.repo,
        path: ft.path,
        surfaces: [...ft.surfaces],
        worthIndexingLines: ft.worthIndexingLines,
        coveredLines,
      };
    });

  const totalPieces = pageResults.reduce((n, p) => n + p.pieces.length, 0);
  const reachJson = {
    tool: slug,
    pins: commits,
    basis: 'docsmap',
    factBasis: 'facts',
    totals: {
      inScopeLines: totalWorthLines + totalExclLines,
      worthIndexingLines: totalWorthLines,
      underTheHoodLines: totalExclLines,
      unreachedSinkLines: 0,
    },
    units: reachUnits,
    excludedFiles: excludedFileEntries,
    facts: reachFacts,
    files: reachFiles,
    surfaces: reachSurfaces,
    reachedFromNoSurface: { lines: 0, topFiles: [] },
    coverage: {
      byUnit: {
        covered: totalProcSyms,
        nearby: Math.max(0, totalProcSyms - totalOneHopSyms),
        total: totalWorthSyms,
        pct: totalWorthSyms ? Math.round((100 * totalProcSyms) / totalWorthSyms) : 0,
        withFactAbout: worthDefs.filter(d => defsWithAnyFact.has(d.id)).length,
      },
      byLines: {
        covered: totalProcLines,
        total: totalWorthLines,
        pct: totalWorthLines ? Math.round((100 * totalProcLines) / totalWorthLines) : 0,
      },
      byFactLines: {
        documented: totalOneHopLines,
        pinned: Math.min(totalPinnedLines, totalWorthLines),
        total: totalWorthLines,
        pctOfCode: totalWorthLines ? Math.round((100 * totalOneHopLines) / totalWorthLines) : 0,
        pctOfPinned: totalPinnedLines ? Math.round((100 * totalOneHopLines) / Math.min(totalPinnedLines, totalWorthLines)) : 0,
      },
    },
    docs: {
      pieces: totalPieces,
      bound: (stateTotals.fresh || 0) + (stateTotals.contradicted || 0) + (stateTotals.stale || 0),
      fresh: stateTotals.fresh || 0,
      stale: stateTotals.stale || 0,
      contradicted: stateTotals.contradicted || 0,
      unbound: (stateTotals.unbound || 0) + (stateTotals['prose-backed'] || 0),
      structural: stateTotals.structural || 0,
      unverified: stateTotals.unverified || 0,
    },
  };
  writeFileSync(join(dataDir, `${slug}.reach.json`), JSON.stringify(reachJson, null, 2));

  // Build docsmap.json
  const findings = [];
  let claimSeq = 0;
  const cleanPages = pageResults.map(pr => {
    const groupsMap = new Map();
    const pieces = pr.pieces.map(pc => {
      const refIds = [...new Set((pc.factIndices || []).map(i => refIdByFactId.get(allFacts[i]?.id)).filter(Boolean))];
      const secKeys = pc.sectionKeys || [];
      const secCodes = secKeys.map(k => codeBySecKey.get(k)).filter(Boolean);
      const claimCodes = [];
      if (pc.state !== 'structural') {
        claimSeq++;
        claimCodes.push(`${spec.code}-ALL-C-${padLeafNum('C', claimSeq)}`);
      }

      let grpId = null;
      const firstSec = secKeys[0];
      if (firstSec && ['fresh', 'contradicted', 'stale'].includes(pc.state)) {
        if (!groupsMap.has(firstSec)) {
          groupsMap.set(firstSec, {
            id: `g-${groupsMap.size + 1}`,
            level: 'procedure',
            target: `${codeBySecKey.get(firstSec) || firstSec} · ${sectionByKey.get(firstSec)?.title || firstSec}`,
            from: pc.id,
            to: pc.id,
            parent: null,
          });
        }
        const g = groupsMap.get(firstSec);
        g.to = pc.id;
        grpId = g.id;
      }

      if (pc.state === 'contradicted') {
        findings.push({
          page: pr.pageUrl,
          piece: pc.id,
          kind: 'contradiction',
          why: `[${claimCodes.join(', ')}] ${pc.why}`,
          facts: refIds,
          quote: pc.codeQuote || null,
        });
      } else if (pc.state === 'stale' || pc.partialCaveat) {
        findings.push({
          page: pr.pageUrl,
          piece: pc.id,
          kind: 'needs-review',
          why: `[${claimCodes.join(', ')}] ${pc.why}`,
          facts: refIds,
          quote: pc.codeQuote || null,
        });
      } else if (pc.state === 'unbound') {
        findings.push({
          page: pr.pageUrl,
          piece: pc.id,
          kind: 'ia-gap',
          why: `[${claimCodes.join(', ')}] ${pc.why || 'Checkable statement with no matching code-pinned fact.'}`,
          facts: [],
          quote: null,
        });
      }
      for (const href of pc.brokenLinks || []) {
        if (isValidPosthogDocRoute(href)) continue;
        findings.push({
          page: pr.pageUrl,
          piece: pc.id,
          kind: 'contradiction',
          why: `Dead internal link on master: ${href} (404 — no MDX page under contents/docs)`,
          facts: [],
          quote: null,
        });
      }

      const cleanState = pc.state === 'prose-backed' ? 'unbound' : pc.state;
      return {
        id: pc.id,
        claimCodes,
        sections: secCodes,
        kind: pc.kind,
        lines: pc.lines,
        text: pc.text,
        state: cleanState,
        outcome: pc.partialCaveat ? 'partial-caveat' : pc.state,
        verdict: pc.state === 'contradicted' ? 'contradicts' : null,
        facts: refIds,
        quote: pc.codeQuote || null,
        why: pc.why || '',
        group: grpId,
      };
    });

    return {
      page: pr.pageUrl,
      source: pr.sourcePath,
      live: true,
      groups: [...groupsMap.values()],
      pieces,
    };
  });

  writeFileSync(join(dataDir, `${slug}.docsmap.json`), JSON.stringify({
    tool: slug,
    pins: commits,
    totals: stateTotals,
    pages: cleanPages,
    findings,
  }, null, 2));

  closeAndCleanupFactsDb(factsDb, productSqlitePath, { removeFiles: false });

  // 8. Synthesize verified 1-surface PR-* procedures + P-* prereqs (permanent step — never emit procedures: [])
  const procReport = await synthesizeProceduresForProduct(slug, { outRoot: outDir });

  const checkable = reachJson.docs.fresh + reachJson.docs.stale + reachJson.docs.contradicted + reachJson.docs.unbound;
  const accPct = checkable ? Math.round((100 * reachJson.docs.fresh) / checkable) : 0;
  console.log(`\n[${slug}] DONE!`);
  console.log(`  Unit coverage: ${reachJson.coverage.byUnit.pct}% (${reachJson.coverage.byUnit.covered}/${reachJson.coverage.byUnit.total})`);
  console.log(`  Line coverage (1-hop): ${reachJson.coverage.byFactLines.pctOfCode}% (${reachJson.coverage.byFactLines.documented}/${reachJson.coverage.byFactLines.total})`);
  console.log(`  Docs accuracy: ${accPct}% (${reachJson.docs.fresh}/${checkable} fresh, ${reachJson.docs.contradicted} contra, ${reachJson.docs.stale} stale, ${reachJson.docs.unverified} unverified excluded)`);
  console.log(`  Open findings: ${findings.length} (${findings.filter(f => f.kind === 'contradiction').length} contradictions, ${cleanPages.length} live pages)`);
  console.log(`  Procedures: ${procReport.totalProcedures} PR-* (${procReport.totalSteps} steps, ${procReport.totalPrereqCodes} P-*, UC PRs=[${procReport.minPrPerUc}..${procReport.maxPrPerUc}])`);
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const argIdx = process.argv.indexOf('--product');
  const target = argIdx >= 0 ? process.argv[argIdx + 1] : 'all';
  const targets = target === 'all' ? ['mcp-analytics', 'business-knowledge'] : [target];

  Promise.all(targets.map(runProduct)).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
