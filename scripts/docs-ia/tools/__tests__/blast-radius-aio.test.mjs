import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { computeProductImpact } from '../blast-radius.mjs';
import {
  closeAndCleanupFactsDb,
  materializeProductFactsDb,
  readFactsFromFile,
  searchFactsDb,
  upsertFactInDb,
} from '../facts-sqlite.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');
const FACTS_DIR = join(REPO_ROOT, 'facts');

describe('tools/facts-sqlite & blast-radius over seeded ai-observability register', () => {
  it('materializes ephemeral FTS5 SQLite DB from JSONL shards + 8 seams and filters by surface and state', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aio-sqlite-test-'));
    const dbPath = join(tmp, 'kw-facts-ai-observability.sqlite');
    let db = null;
    try {
      const built = materializeProductFactsDb({
        factsDir: FACTS_DIR,
        product: 'ai-observability',
        dbPath,
        reset: true,
      });
      db = built.db;
      expect(built.counts['ai-observability']).toBe(11826);
      expect(built.total).toBe(11826 + 7611);
      expect(built.elapsedMs).toBeLessThan(2500);

      // Re-opening with reset: false and unchanged files reuses cached FTS5 index
      closeAndCleanupFactsDb(db, dbPath, { removeFiles: false });
      const cached = materializeProductFactsDb({
        factsDir: FACTS_DIR,
        product: 'ai-observability',
        dbPath,
        reset: false,
      });
      db = cached.db;
      expect(cached.reused).toBe(true);

      const hits = searchFactsDb(db, 'AI_MAX_EVENT_BYTES_DEFAULT', {
        product: 'ai-observability',
        surfaces: ['API'],
        states: ['fresh'],
        limit: 5,
      });
      expect(hits.some(r => r.fact_code === 'AIO-API-F-004283')).toBe(true);

      // Updating a fact's state to stale filters it cleanly under states=['stale'] vs ['fresh']
      const target = hits.find(r => r.fact_code === 'AIO-API-F-004283');
      upsertFactInDb(db, 'ai-observability', {
        code: 'AIO-API-F-004283',
        leafKey: target.leaf_key,
        def: target.def_id,
        repo: target.repo,
        path: target.path,
        symbol: target.symbol,
        surface: target.surface,
        claim: target.claim,
        quote: target.quote,
        state: 'stale',
      });

      const staleHits = searchFactsDb(db, 'AI_MAX_EVENT_BYTES_DEFAULT', {
        product: 'ai-observability',
        states: ['stale'],
        limit: 5,
      });
      expect(staleHits.map(r => r.fact_code)).toContain('AIO-API-F-004283');

      const freshOnly = searchFactsDb(db, 'AI_MAX_EVENT_BYTES_DEFAULT', {
        product: 'ai-observability',
        states: ['fresh'],
        limit: 5,
      });
      expect(freshOnly.map(r => r.fact_code)).not.toContain('AIO-API-F-004283');
    } finally {
      closeAndCleanupFactsDb(db, dbPath, { removeFiles: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('computes affected docsmap pages and cross-product seam impacts for AIO codes', () => {
    const codes = yaml.load(readFileSync(join(FACTS_DIR, 'ai-observability/codes.yml'), 'utf8'));
    const docsmap = JSON.parse(readFileSync(join(FACTS_DIR, 'ai-observability/docsmap.json'), 'utf8'));
    const apiFacts = readFactsFromFile(join(FACTS_DIR, 'ai-observability/facts/api.jsonl'), 'ai-observability');
    const seamsByProduct = {
      tracing: JSON.parse(readFileSync(join(FACTS_DIR, 'seams/tracing/facts.json'), 'utf8')),
      surveys: JSON.parse(readFileSync(join(FACTS_DIR, 'seams/surveys/facts.json'), 'utf8')),
    };

    const impact = computeProductImpact({
      codes: ['AIO-API-F-004283'],
      facts: apiFacts,
      docsmap,
      register: codes,
      seamsByProduct,
    });
    expect(impact.pages.map(p => p.page)).toContain('contents/docs/ai-observability/large-events.mdx');

    // Verify a page with crossFacts surfaces the linked adjacent seam fact in impact.seams
    const pageWithTracingCross = docsmap.pages.find(pg =>
      (pg.pieces || []).some(
        pc =>
          (pc.facts || []).length > 0 &&
          (pc.crossFacts || []).some(cf => cf.startsWith('TRACING-') || cf.startsWith('SV-'))
      )
    );
    expect(pageWithTracingCross).toBeTruthy();
    const pieceWithCross = pageWithTracingCross.pieces.find(
      pc =>
        (pc.facts || []).length > 0 &&
        (pc.crossFacts || []).some(cf => cf.startsWith('TRACING-') || cf.startsWith('SV-'))
    );
    const crossImpact = computeProductImpact({
      codes: [pieceWithCross.facts[0]],
      facts: apiFacts,
      docsmap,
      register: codes,
      seamsByProduct,
    });
    expect(crossImpact.pages.some(p => p.page === pageWithTracingCross.source)).toBe(true);
    expect(crossImpact.seams.length).toBeGreaterThan(0);
    expect(crossImpact.seams[0]).toEqual(
      expect.objectContaining({
        product: expect.any(String),
        code: expect.any(String),
        summary: expect.any(String),
      })
    );
  });
});
