import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFactsBundle } from '../build-bundle.mjs';
import { checkFactsBundle } from '../check-facts-bundle.mjs';
import { BUNDLE_PATH, REPO_ROOT } from './helpers/fixture.mjs';

describe('Standalone Temporal worker / sandbox injection bundle (dist/facts-cli/facts.cjs)', () => {
  it('builds dist/facts-cli/facts.cjs with #!/usr/bin/env -S node --no-warnings and runs outside repo with NODE_PATH="" and zero node_modules', async () => {
    const built = await buildFactsBundle({ outPath: BUNDLE_PATH, write: true });
    expect(existsSync(BUNDLE_PATH)).toBe(true);
    expect(built.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((statSync(BUNDLE_PATH).mode & 0o111) !== 0).toBe(true);

    const content = readFileSync(BUNDLE_PATH, 'utf8');
    expect(content.startsWith('#!/usr/bin/env -S node --no-warnings\n')).toBe(true);

    // Copy ONLY facts.cjs into an isolated temp directory outside the repo (no node_modules)
    const isolatedDir = mkdtempSync(join(tmpdir(), 'facts-standalone-exec-'));
    try {
      const isolatedBundle = join(isolatedDir, 'facts.cjs');
      copyFileSync(BUNDLE_PATH, isolatedBundle);

      const helpRun = spawnSync(process.execPath, ['--no-warnings', isolatedBundle, '--help'], {
        cwd: isolatedDir,
        env: {
          PATH: process.env.PATH,
          HOME: isolatedDir,
          TMPDIR: isolatedDir,
          NODE_PATH: '',
        },
        encoding: 'utf8',
      });
      expect(helpRun.status).toBe(0);
      expect(helpRun.stderr).toBe('');
      expect(helpRun.stdout).toContain('facts --product <slug>');

      const checkRun = spawnSync(
        process.execPath,
        ['--no-warnings', isolatedBundle, '--product', 'ai-observability', '--json', 'check'],
        {
          cwd: isolatedDir,
          env: {
            PATH: process.env.PATH,
            HOME: isolatedDir,
            TMPDIR: isolatedDir,
            NODE_PATH: '',
            FACTS_REPO_DIR: REPO_ROOT,
          },
          encoding: 'utf8',
        }
      );
      expect(checkRun.status).toBe(0);
      expect(checkRun.stderr).toBe('');
      const parsed = JSON.parse(checkRun.stdout);
      expect(parsed.action).toBe('noop');

      // Verify drift check passes on fresh build and fails if bundle is tampered
      const driftOk = await checkFactsBundle({ bundlePath: isolatedBundle });
      expect(driftOk.ok).toBe(true);

      writeFileSync(isolatedBundle, `${content}\n// tampered\n`, 'utf8');
      const driftFail = await checkFactsBundle({ bundlePath: isolatedBundle });
      expect(driftFail.ok).toBe(false);
    } finally {
      rmSync(isolatedDir, { recursive: true, force: true });
    }
  });
});
