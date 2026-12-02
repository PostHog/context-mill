#!/usr/bin/env node
// Standalone CJS bundler (`dist/facts-cli/facts.cjs`) for Temporal worker & sandbox injection.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotImplementedError } from './contracts.mjs';

/**
 * Bundle `cli.mjs`, `models/*`, `tools/*`, `js-yaml`, and `gray-matter` into
 * a single zero-npm-dependency executable `dist/facts-cli/facts.cjs`.
 *
 * @param {{ outPath?: string, write?: boolean }} [_options]
 * @returns {Promise<{ outPath: string, bytes: number, sha256: string, content: string }>}
 */
export async function buildFactsBundle(_options = {}) {
  throw new NotImplementedError('buildFactsBundle');
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  buildFactsBundle().catch(err => {
    process.stderr.write(`${err?.message || String(err)}\n`);
    process.exitCode = 1;
  });
}
