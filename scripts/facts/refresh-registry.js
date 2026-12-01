// Usage: node scripts/facts/refresh-registry.js [path/to/public-tools.yml]
import path from 'node:path';
import { refreshRegistryFromPublicList } from './registry.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const src = process.argv[2] || process.env.FACTS_PUBLIC_TOOLS_PATH || '';
if (!src) {
    console.log('No public-tools.yml path given (pass arg or set FACTS_PUBLIC_TOOLS_PATH); registries.yml left unchanged');
    process.exit(0);
}
const done = refreshRegistryFromPublicList(REPO_ROOT, src);
console.log(done ? `registries.yml refreshed from ${src}` : `${src} not found; registries.yml left unchanged`);
