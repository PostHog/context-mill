// Environment-driven repository and output directory resolution for the live coverage pipeline.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONTEXT_MILL_ROOT = resolve(HERE, '../../../..');

const REPO_SPECS = [
  { key: 'posthog', env: 'POSTHOG_REPO_DIR', branch: 'master' },
  { key: 'posthog-com', env: 'POSTHOG_COM_REPO_DIR', branch: 'master' },
  { key: 'posthog-js', env: 'POSTHOG_JS_REPO_DIR', branch: 'main' },
  { key: 'posthog-python', env: 'POSTHOG_PYTHON_REPO_DIR', branch: 'main' },
  { key: 'posthog-rs', env: 'POSTHOG_RS_REPO_DIR', branch: 'main' },
  { key: 'posthog-go', env: 'POSTHOG_GO_REPO_DIR', branch: 'main' },
  { key: 'posthog-ruby', env: 'POSTHOG_RUBY_REPO_DIR', branch: 'main' },
  { key: 'posthog-php', env: 'POSTHOG_PHP_REPO_DIR', branch: 'main' },
  { key: 'posthog-dotnet', env: 'POSTHOG_DOTNET_REPO_DIR', branch: 'main' },
  { key: 'posthog-java', env: 'POSTHOG_JAVA_REPO_DIR', branch: 'main' },
  { key: 'posthog-elixir', env: 'POSTHOG_ELIXIR_REPO_DIR', branch: 'master' },
  { key: 'posthog-ios', env: 'POSTHOG_IOS_REPO_DIR', branch: 'main' },
  { key: 'posthog-android', env: 'POSTHOG_ANDROID_REPO_DIR', branch: 'main' },
  { key: 'posthog-flutter', env: 'POSTHOG_FLUTTER_REPO_DIR', branch: 'main' },
];

export function resolveReposRoot(env = process.env) {
  return resolve(env.DOCS_IA_REPOS_ROOT || join(CONTEXT_MILL_ROOT, '.repos'));
}

export function resolveOutDir(env = process.env) {
  return resolve(env.DOCS_IA_OUT_DIR || join(CONTEXT_MILL_ROOT, 'out', 'docs-ia-live-coverage'));
}

export function resolveRepoDirs(env = process.env) {
  const reposRoot = resolveReposRoot(env);
  const dirs = {};
  for (const { key, env: envKey } of REPO_SPECS) {
    dirs[key] = resolve(env[envKey] || join(reposRoot, key));
  }
  return dirs;
}

export function resolveLocalRepos(env = process.env) {
  const dirs = resolveRepoDirs(env);
  const out = {};
  for (const { key, branch } of REPO_SPECS) {
    out[key] = { dir: dirs[key], branch };
  }
  return out;
}

export function resolveTreeSitterSearchPaths(env = process.env) {
  const raw = env.DOCS_IA_TREESITTER_NODE_MODULES;
  const paths = [];
  if (raw) {
    for (const entry of String(raw).split(':').filter(Boolean)) {
      paths.push(resolve(entry));
    }
  }
  paths.push(join(CONTEXT_MILL_ROOT, 'node_modules'));
  return paths;
}
