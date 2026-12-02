import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { createDetachedPin } from '../../../docs-ia/models/pin.mjs';
import { runFactsCli } from '../../cli.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '../../../..');
export const CLI_PATH = join(REPO_ROOT, 'scripts/facts-cli/cli.mjs');
export const BUNDLE_PATH = join(REPO_ROOT, 'dist/facts-cli/facts.cjs');

export function makeSeededFact({
  code,
  repo = 'posthog',
  path,
  symbol,
  surface = 'API',
  summary,
  quote,
  sliceText,
  commit = '1111aaaa',
  state = 'fresh',
  flag = null,
  port = null,
  sectionKey = 'sec-core',
  lines = '1-5',
  ownLines = [1, 2, 3],
}) {
  const pin = createDetachedPin({
    commit,
    text: sliceText ?? quote,
    ownLines,
    quote,
  });
  return {
    code,
    leafKey: `f3:${surface.toLowerCase()}:${repo}:${path}#${symbol}:fact:${code}`,
    def: `${repo}:${path}#${symbol}`,
    repo,
    path,
    symbol,
    surface: surface.toUpperCase(),
    sectionKey,
    type: 'fact',
    claim: summary,
    summary,
    quote,
    state,
    flag,
    port,
    featureFlags: flag ? [flag] : [],
    lines,
    pin,
    pins: [
      {
        repo,
        path,
        symbol,
        commit: pin.commit,
        md5: pin.code_hash,
        quote,
      },
    ],
  };
}

export function createFactsTestWorkspace({
  product = 'ai-observability',
  productCode = 'AIO',
  padWidth = null,
  baseCommit = '1111aaaa',
  docsCommit = '2222bbbb',
  facts = [],
  retiredLeaves = [],
  pages = [],
  seams = {},
  sourceFiles = {},
  docFiles = {},
  extraRepoPrefixes = {},
} = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'facts-cli-ws-'));
  const factsRepoDir = join(rootDir, 'context-mill');
  const docsRepoDir = join(rootDir, 'posthog.com');
  const sourceRepoDir = join(rootDir, 'source');

  mkdirSync(join(factsRepoDir, '.git'), { recursive: true });
  mkdirSync(join(factsRepoDir, 'facts', 'products'), { recursive: true });
  mkdirSync(join(factsRepoDir, 'facts', product, 'facts'), { recursive: true });
  mkdirSync(join(factsRepoDir, 'facts', product, 'chapters'), { recursive: true });
  mkdirSync(docsRepoDir, { recursive: true });
  mkdirSync(sourceRepoDir, { recursive: true });

  const writeSourceFile = (repo, relPath, content) => {
    const full = join(sourceRepoDir, repo, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
    return full;
  };
  const deleteSourceFile = (repo, relPath) => {
    rmSync(join(sourceRepoDir, repo, relPath), { force: true });
  };
  for (const [key, content] of Object.entries(sourceFiles)) {
    const colon = key.indexOf(':');
    const repo = colon > 0 ? key.slice(0, colon) : 'posthog';
    const relPath = colon > 0 ? key.slice(colon + 1) : key;
    writeSourceFile(repo, relPath, content);
  }

  const writeDocFile = (relPath, content) => {
    const full = join(docsRepoDir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
    return full;
  };
  for (const [relPath, content] of Object.entries(docFiles)) {
    writeDocFile(relPath, content);
  }

  const reposYml = {
    posthog: { repo: 'PostHog/posthog', commit: baseCommit },
    'posthog-com': { repo: 'PostHog/posthog.com', commit: docsCommit },
    'posthog-js': { repo: 'PostHog/posthog-js', commit: '0996f038' },
    'posthog-python': { repo: 'PostHog/posthog-python', commit: 'ad033e13' },
  };
  writeFileSync(join(factsRepoDir, 'facts/repos.yml'), yaml.dump(reposYml), 'utf8');

  const registriesYml = {
    surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'CS', 'WEB', 'ALL'],
    fact_states: ['proposed', 'fresh', 'recheck', 'stale', 'gone', 'updating', 'retired'],
    claim_states: ['unbound', 'prose-backed', 'fresh', 'stale', 'unverified_human', 'contradicted', 'structural', 'unverified'],
    leaf_kinds: ['P', 'F', 'PR', 'D', 'C'],
    products: [{ slug: product, name: 'AI Observability', code: productCode, docs_path: `/docs/${product}` }],
  };
  writeFileSync(join(factsRepoDir, 'facts/registries.yml'), yaml.dump(registriesYml), 'utf8');

  const productYml = {
    slug: product,
    name: 'AI Observability',
    code: productCode,
    docs_prefix: `contents/docs/${product}`,
    docs_roots: [
      `contents/docs/${product}`,
      'contents/docs/ai-engineering',
      'contents/docs/ai-evals',
      'contents/docs/prompt-management',
    ],
    surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'CS'],
    repo_prefixes: {
      posthog: [
        'products/ai_observability/',
        'products/llm_analytics/',
        'rust/capture/src/ai',
        'nodejs/src/ingestion/pipelines/ai/',
        'posthog/temporal/ai_observability/',
        'posthog/hogql_queries/ai/',
        'services/mcp/',
        ...(extraRepoPrefixes.posthog || []),
      ],
      'posthog-js': ['packages/ai/', ...(extraRepoPrefixes['posthog-js'] || [])],
      'posthog-python': ['posthog/ai/', ...(extraRepoPrefixes['posthog-python'] || [])],
    },
    required_seams: Object.keys(seams),
    surface_rules: [
      { repo: 'posthog', pattern: '(/mcp/|tools\\.yaml$)', surface: 'MCP' },
      { repo: 'posthog', pattern: '(/frontend/|manifest\\.tsx$)', surface: 'UI' },
      { repo: 'posthog', surface: 'API' },
      { repo: 'posthog-js', surface: 'TS' },
      { repo: 'posthog-python', surface: 'PY' },
    ],
  };
  writeFileSync(join(factsRepoDir, `facts/products/${product}.yml`), yaml.dump(productYml), 'utf8');

  const leaves = {};
  const leafTitles = {};
  const bySurface = new Map();
  for (const f of facts) {
    leaves[f.code] = f.leafKey;
    leafTitles[f.code] = f.summary || f.claim;
    const surf = f.surface.toLowerCase();
    if (!bySurface.has(surf)) bySurface.set(surf, []);
    bySurface.get(surf).push(f);
  }
  for (const [surf, rows] of bySurface.entries()) {
    rows.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    writeFileSync(
      join(factsRepoDir, `facts/${product}/facts/${surf}.jsonl`),
      `${rows.map(r => JSON.stringify(r)).join('\n')}\n`,
      'utf8'
    );
  }

  const firstFactCode = facts[0]?.code || `${productCode}-API-F-000001`;
  const chapterYml = {
    key: 'ch-core',
    code: `${productCode}-0`,
    title: 'Core behavior',
    sections: [
      {
        key: 'sec-core',
        code: `${productCode}-0.1`,
        title: 'Core section',
        refs: facts.map(f => ({ code: f.code })),
        procedures: [
          {
            code: `${productCode}-API-PR-001`,
            surface: 'API',
            goal: 'Capture AI events',
            steps: [{ text: 'Send an AI event payload.', facts: [firstFactCode] }],
          },
        ],
      },
    ],
  };
  writeFileSync(join(factsRepoDir, `facts/${product}/chapters/ch-core.yml`), yaml.dump(chapterYml), 'utf8');

  const toolYml = {
    slug: product,
    code: productCode,
    chapters: ['ch-core'],
    use_cases: [{ code: 'UC-1', title: 'Capture events', path: ['sec-core'] }],
  };
  writeFileSync(join(factsRepoDir, `facts/${product}/tool.yml`), yaml.dump(toolYml), 'utf8');

  const codesYml = {
    version: 3,
    tool: productCode,
    ...(padWidth ? { padWidth } : {}),
    surfaces: ['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'CS'],
    live: {
      [`${productCode}-0`]: 'ch-core',
      [`${productCode}-0.1`]: 'sec-core',
    },
    titles: {
      [`${productCode}-0`]: 'Core behavior',
      [`${productCode}-0.1`]: 'Core section',
    },
    slugs: {},
    leaves,
    leafTitles,
    leafQuoteSigs: {},
    retired: [],
    retiredLeaves: [...retiredLeaves],
  };
  writeFileSync(join(factsRepoDir, `facts/${product}/codes.yml`), yaml.dump(codesYml), 'utf8');

  writeFileSync(
    join(factsRepoDir, `facts/${product}/reach.json`),
    `${JSON.stringify({ tool: product, pins: { posthog: baseCommit, 'posthog-com': docsCommit }, facts: {} }, null, 2)}\n`,
    'utf8'
  );

  const docsmapJson = {
    tool: product,
    codeReferencedHash: baseCommit,
    pins: {
      posthog: baseCommit,
      'posthog-com': docsCommit,
    },
    pages,
  };
  writeFileSync(
    join(factsRepoDir, `facts/${product}/docsmap.json`),
    `${JSON.stringify(docsmapJson, null, 2)}\n`,
    'utf8'
  );

  for (const [seamName, seamFacts] of Object.entries(seams)) {
    const seamDir = join(factsRepoDir, 'facts/seams', seamName);
    mkdirSync(seamDir, { recursive: true });
    writeFileSync(join(seamDir, 'facts.json'), `${JSON.stringify(seamFacts, null, 2)}\n`, 'utf8');
  }

  const baseEnv = {
    FACTS_REPO_DIR: factsRepoDir,
    DOCS_REPO_DIR: docsRepoDir,
    SOURCE_REPO_DIR: sourceRepoDir,
  };

  const writePatch = (name, diffText) => {
    const p = join(rootDir, name);
    writeFileSync(p, diffText, 'utf8');
    return p;
  };

  const cloneFactsCheckout = label => {
    const copyDir = join(rootDir, `context-mill-${label}`);
    cpSync(factsRepoDir, copyDir, { recursive: true });
    return copyDir;
  };

  const runCli = async (args, { stdin = null, env = {}, cwd = factsRepoDir } = {}) => {
    let stdout = '';
    let stderr = '';
    const mergedEnv = { ...process.env, ...baseEnv, ...env };
    for (const [k, v] of Object.entries(mergedEnv)) {
      if (v === undefined) delete mergedEnv[k];
    }
    const code = await runFactsCli(args, {
      env: mergedEnv,
      stdin: stdin === null ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin),
      stdout: { write: chunk => { stdout += String(chunk); } },
      stderr: { write: chunk => { stderr += String(chunk); } },
      cwd,
    });
    let json = null;
    if (args.includes('--json') && stdout.trim()) {
      try { json = JSON.parse(stdout); } catch {}
    }
    return { code, stdout, stderr, json };
  };

  const spawnCli = (args, { stdin = null, env = {}, cwd = factsRepoDir } = {}) => {
    const input = stdin === null ? undefined : typeof stdin === 'string' ? stdin : JSON.stringify(stdin);
    const mergedEnv = { ...process.env, ...baseEnv, ...env };
    for (const [k, v] of Object.entries(mergedEnv)) {
      if (v === undefined) delete mergedEnv[k];
    }
    const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      env: mergedEnv,
      input,
      encoding: 'utf8',
    });
    let json = null;
    if (args.includes('--json') && (res.stdout || '').trim()) {
      try { json = JSON.parse(res.stdout); } catch {}
    }
    return {
      code: res.status ?? 1,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      json,
    };
  };

  const readCodesYml = (dir = factsRepoDir) =>
    yaml.load(readFileSync(join(dir, `facts/${product}/codes.yml`), 'utf8'));
  const readDocsmap = (dir = factsRepoDir) =>
    JSON.parse(readFileSync(join(dir, `facts/${product}/docsmap.json`), 'utf8'));
  const readSurfaceFacts = (surf, dir = factsRepoDir) => {
    const p = join(dir, `facts/${product}/facts/${surf.toLowerCase()}.jsonl`);
    return readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  };

  const cleanup = () => {
    rmSync(rootDir, { recursive: true, force: true });
  };

  return {
    rootDir,
    factsRepoDir,
    docsRepoDir,
    sourceRepoDir,
    writeSourceFile,
    deleteSourceFile,
    writeDocFile,
    writePatch,
    cloneFactsCheckout,
    runCli,
    spawnCli,
    readCodesYml,
    readDocsmap,
    readSurfaceFacts,
    cleanup,
  };
}
