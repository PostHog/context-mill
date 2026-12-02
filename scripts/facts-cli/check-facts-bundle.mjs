#!/usr/bin/env node
// Drift & executable-mode verifier for `dist/facts-cli/facts.cjs` (mirrors `check-bundle-diff.js`).
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotImplementedError } from './contracts.mjs';

/**
 * Verify that `bundlePath` exists, has executable permissions, and matches a fresh
 * deterministic build byte-for-byte.
 *
 * @param {{ bundlePath?: string }} [_options]
 * @returns {Promise<{ ok: boolean, sha256: string, expectedSha256: string, errors: string[] }>}
 */
export async function checkFactsBundle(_options = {}) {
  throw new NotImplementedError('checkFactsBundle');
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  checkFactsBundle().then(
    res => {
      if (!res.ok) process.exitCode = 1;
    },
    err => {
      process.stderr.write(`${err?.message || String(err)}\n`);
      process.exitCode = 1;
    }
  );
}
