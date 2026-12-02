#!/usr/bin/env node
// Addendum 7: `facts` CLI entrypoint.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotImplementedError } from './contracts.mjs';

/**
 * Execute the `facts` CLI with explicit streams and environment (0 LLM calls).
 *
 * @param {string[]} _argv
 * @param {{
 *   env?: Record<string, string|undefined>,
 *   stdin?: string,
 *   stdout?: { write: (chunk: string) => void },
 *   stderr?: { write: (chunk: string) => void },
 *   cwd?: string
 * }} [_io]
 * @returns {Promise<number>} Exit code (`0` ok, `1` validation/state error, `2` invalid flags)
 */
export async function runFactsCli(_argv = [], _io = {}) {
  throw new NotImplementedError('runFactsCli');
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  runFactsCli(process.argv.slice(2)).then(
    code => {
      process.exitCode = code;
    },
    err => {
      process.stderr.write(`${err?.message || String(err)}\n`);
      process.exitCode = err?.exitCode || 1;
    }
  );
}
