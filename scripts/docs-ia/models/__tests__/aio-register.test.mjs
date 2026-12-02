import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  CHECKABLE_CLAIM_STATES,
  CLAIM_STATES,
  CLAIM_TRANSITIONS,
  FACT_STATES,
  FACT_TRANSITIONS,
  nextClaimState,
  nextFactState,
} from '../claim.mjs';
import { validateToolCompleteness } from '../completeness.mjs';
import { validateFact } from '../fact.mjs';
import { createDetachedPin, refreshDetachedPin } from '../pin.mjs';
import {
  mintFactCode,
  namespaceHighWater,
  parseLeafCode,
  retireFactCode,
  verifyCodesMonotonicity,
} from '../register.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');
const FACTS_DIR = join(REPO_ROOT, 'facts');
const AIO_DIR = join(FACTS_DIR, 'ai-observability');
const SEAMS_DIR = join(FACTS_DIR, 'seams');

const EXPECTED_SEAMS = [
  'error-tracking',
  'platform-core',
  'posthog-ai',
  'self-driving',
  'session-replay',
  'signals',
  'surveys',
  'tracing',
];

describe('seeded ai-observability register', () => {
  const repos = yaml.load(readFileSync(join(FACTS_DIR, 'repos.yml'), 'utf8'));
  const registries = yaml.load(readFileSync(join(FACTS_DIR, 'registries.yml'), 'utf8'));
  const product = yaml.load(readFileSync(join(FACTS_DIR, 'products/ai-observability.yml'), 'utf8'));
  const tool = yaml.load(readFileSync(join(AIO_DIR, 'tool.yml'), 'utf8'));
  const codes = yaml.load(readFileSync(join(AIO_DIR, 'codes.yml'), 'utf8'));
  const docsmap = JSON.parse(readFileSync(join(AIO_DIR, 'docsmap.json'), 'utf8'));
  const reach = JSON.parse(readFileSync(join(AIO_DIR, 'reach.json'), 'utf8'));

  it('defines repos.yml, registries.yml, and ai-observability product prefixes and seams', () => {
    expect(Object.keys(repos)).toEqual(
      expect.arrayContaining(['posthog', 'posthog-com', 'posthog-js', 'posthog-python', 'posthog-go', 'posthog-dotnet'])
    );
    expect(registries.surfaces).toEqual(expect.arrayContaining(['UI', 'API', 'MCP', 'TS', 'PY', 'GO', 'CS']));
    expect(registries.fact_states).toEqual([
      'proposed',
      'fresh',
      'recheck',
      'stale',
      'gone',
      'updating',
      'retired',
    ]);
    expect(registries.claim_states).toEqual(expect.arrayContaining([...CHECKABLE_CLAIM_STATES]));
    expect(product.code).toBe('AIO');
    expect(product.repo_prefixes.posthog).toEqual(
      expect.arrayContaining([
        'products/ai_observability/',
        'products/llm_analytics/',
        'rust/capture/src/ai_event_',
        'nodejs/src/ingestion/pipelines/ai/',
      ])
    );
    expect(product.repo_prefixes['posthog-js']).toContain('packages/ai/');
    expect(product.repo_prefixes['posthog-python']).toContain('posthog/ai/');
    expect([...product.required_seams].sort()).toEqual(EXPECTED_SEAMS);
  });

  it('contains 11,826 sorted UTF-8 facts across surface JSONL shards matching codes.yml', () => {
    const shardDir = join(AIO_DIR, 'facts');
    const shardFiles = readdirSync(shardDir).filter(f => f.endsWith('.jsonl')).sort();
    expect(shardFiles.length).toBeGreaterThanOrEqual(7);

    const seenCodes = new Set();
    let total = 0;
    for (const sf of shardFiles) {
      const lines = readFileSync(join(shardDir, sf), 'utf8').trim().split('\n').filter(Boolean);
      let prevCode = '';
      for (const line of lines) {
        const row = JSON.parse(line);
        expect(row.code).toBeTruthy();
        expect(row.code > prevCode).toBe(true);
        prevCode = row.code;
        expect(seenCodes.has(row.code)).toBe(false);
        seenCodes.add(row.code);
        expect(codes.leaves[row.code]).toBeTruthy();
        expect(row.claim).toBeTruthy();
        expect(row.quote).toBeTruthy();
        total++;
      }
    }
    expect(total).toBe(11826);
    expect(seenCodes.has('AIO-API-F-004283')).toBe(true);
    expect(reach.tool).toBe('ai-observability');
  });

  it('has monotonic codes.yml and enforces mint/retire invariants without recycling', () => {
    expect(Object.keys(codes.live).length).toBe(29);
    expect(Object.keys(codes.leaves).length).toBe(11997);
    expect(Array.isArray(codes.retired)).toBe(true);
    expect(Array.isArray(codes.retiredLeaves)).toBe(true);
    expect(verifyCodesMonotonicity(codes, codes, { productCode: 'AIO' }).ok).toBe(true);

    // Clone and verify monotonic mint + retirement + recycle refusal
    const working = structuredClone(codes);
    const apiBefore = namespaceHighWater(working, 'AIO', 'API', 'F');
    const minted = mintFactCode(working, {
      productCode: 'AIO',
      surface: 'API',
      kind: 'F',
      key: 'f3:api:posthog:products/ai_observability/backend/test.py#fn:fact:000000000001',
      title: 'Test monotonic mint',
      quote: 'def fn():',
    });
    expect(parseLeafCode(minted.code).num).toBe(apiBefore + 1);
    expect(verifyCodesMonotonicity(codes, working, { productCode: 'AIO' }).ok).toBe(true);

    const retired = retireFactCode(working, {
      code: 'AIO-API-F-000001',
      replacedBy: minted.code,
      reason: 'Superseded by shared helper',
      commit: '1234567890abcdef',
    });
    expect(retired.retiredCode).toBe('AIO-API-F-000001');
    expect(verifyCodesMonotonicity(codes, working, { productCode: 'AIO' }).ok).toBe(true);

    // Silent drop fails monotonicity check
    const dropped = structuredClone(codes);
    delete dropped.leaves['AIO-API-F-000002'];
    const dropRes = verifyCodesMonotonicity(codes, dropped, { productCode: 'AIO' });
    expect(dropRes.ok).toBe(false);
    expect(dropRes.errors.some(e => e.code === 'silent_code_drop')).toBe(true);

    // Resurrected retired code fails monotonicity check
    const resurrected = structuredClone(working);
    resurrected.leaves['AIO-API-F-000001'] = 'resurrected';
    const resRes = verifyCodesMonotonicity(working, resurrected, { productCode: 'AIO' });
    expect(resRes.ok).toBe(false);
    expect(resRes.errors.some(e => e.code === 'code_resurrected')).toBe(true);
  });

  it('resolves all 93 pages, AIO fact codes, and 179 crossFacts across the 8 required seams', () => {
    const seamDirs = readdirSync(SEAMS_DIR)
      .filter(d => existsSync(join(SEAMS_DIR, d, 'facts.json')))
      .sort();
    expect(seamDirs).toEqual(EXPECTED_SEAMS);

    const seamCodeToSeam = new Map();
    let totalSeamFacts = 0;
    for (const seam of seamDirs) {
      const arr = JSON.parse(readFileSync(join(SEAMS_DIR, seam, 'facts.json'), 'utf8'));
      expect(Array.isArray(arr)).toBe(true);
      totalSeamFacts += arr.length;
      for (const f of arr) {
        const c = f.factCode || f.code;
        expect(c).toBeTruthy();
        seamCodeToSeam.set(c, seam);
      }
    }
    expect(totalSeamFacts).toBe(7611);

    expect(docsmap.pages.length).toBe(93);
    let pieceCount = 0;
    let crossFactCount = 0;
    let pagesWithCross = 0;
    const referencedSeams = new Set();

    for (const pg of docsmap.pages) {
      let hasCross = false;
      for (const piece of pg.pieces || []) {
        pieceCount++;
        for (const fc of piece.facts || []) {
          expect(codes.leaves[fc]).toBeTruthy();
        }
        for (const cf of piece.crossFacts || []) {
          const seam = seamCodeToSeam.get(cf);
          expect(seam).toBeTruthy();
          referencedSeams.add(seam);
          crossFactCount++;
          hasCross = true;
        }
      }
      if (hasCross) pagesWithCross++;
    }

    expect(pieceCount).toBe(4117);
    expect(crossFactCount).toBe(179);
    expect(pagesWithCross).toBe(31);
    expect([...referencedSeams].sort()).toEqual(EXPECTED_SEAMS);
  });

  it('passes validateToolCompleteness with 0 errors and commits zero sqlite binaries', () => {
    const chapters = tool.chapters.map(chKey =>
      yaml.load(readFileSync(join(AIO_DIR, 'chapters', `${chKey}.yml`), 'utf8'))
    );
    expect(chapters.length).toBe(6);

    const result = validateToolCompleteness({
      slug: 'ai-observability',
      chapters,
      useCases: tool.use_cases,
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.stats.procedures).toBe(131);
    expect(result.stats.useCases).toBe(8);

    const walk = dir => {
      const out = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else out.push(full);
      }
      return out;
    };
    const sqliteFiles = walk(FACTS_DIR).filter(p => p.endsWith('.sqlite') || p.endsWith('.db'));
    expect(sqliteFiles).toEqual([]);
  });

  it('enforces Addendum 07 Fact and Claim lifecycle state machines and pin/quote laws', () => {
    expect(Object.keys(FACT_TRANSITIONS)).toEqual([...FACT_STATES]);
    expect(Object.keys(CLAIM_TRANSITIONS)).toEqual([...CLAIM_STATES]);

    // Legal Fact transitions
    expect(nextFactState('proposed', 'settle_merged')).toBe('fresh');
    expect(nextFactState('proposed', 'settle_closed')).toBe('retired');
    expect(nextFactState('fresh', 'check_fresh')).toBe('fresh');
    expect(nextFactState('fresh', 'check_recheck')).toBe('recheck');
    expect(nextFactState('fresh', 'check_stale')).toBe('stale');
    expect(nextFactState('fresh', 'check_gone')).toBe('gone');
    expect(nextFactState('gone', 'check_relocated')).toBe('fresh');
    expect(nextFactState('recheck', 'edit')).toBe('updating');
    expect(nextFactState('recheck', 'judge_clear')).toBe('fresh');
    expect(nextFactState('stale', 'edit')).toBe('updating');
    expect(() => nextFactState('stale', 'judge_clear')).toThrow(/Illegal fact transition/);
    expect(nextFactState('updating', 'settle_merged')).toBe('fresh');
    expect(nextFactState('updating', 'settle_closed')).toBe('stale');
    for (const s of FACT_STATES.filter(x => x !== 'retired')) {
      expect(nextFactState(s, 'retire')).toBe('retired');
    }

    // Rejected Fact transitions
    expect(() => nextFactState('fresh', 'edit')).toThrow(/Illegal fact transition/);
    expect(() => nextFactState('proposed', 'edit')).toThrow(/Illegal fact transition/);
    expect(() => nextFactState('updating', 'edit')).toThrow(/Illegal fact transition/);
    expect(() => nextFactState('gone', 'edit')).toThrow(/Illegal fact transition/);
    expect(() => nextFactState('retired', 'retire')).toThrow(/Illegal fact transition/);
    expect(() => nextFactState('retired', 'settle_merged')).toThrow(/Illegal fact transition/);

    // Legal Claim transitions
    expect(nextClaimState('unbound', 'bind_prose')).toBe('prose-backed');
    expect(nextClaimState('unbound', 'bind_codes_fresh')).toBe('fresh');
    expect(nextClaimState('unbound', 'bind_codes_pending')).toBe('unbound');
    expect(nextClaimState('unbound', 'settle_merged')).toBe('fresh');
    expect(nextClaimState('prose-backed', 'bind_codes_fresh')).toBe('fresh');
    expect(nextClaimState('fresh', 'fact_drifted')).toBe('stale');
    expect(nextClaimState('fresh', 'human_edit')).toBe('unverified_human');
    expect(nextClaimState('stale', 'judge_clear')).toBe('fresh');
    expect(nextClaimState('stale', 'judge_contradicted')).toBe('contradicted');
    expect(nextClaimState('fresh', 'judge_contradicted')).toBe('contradicted');
    expect(nextClaimState('stale', 'fact_retired')).toBe('unbound');
    expect(nextClaimState('unverified_human', 'groom_clear')).toBe('fresh');
    expect(nextClaimState('unverified_human', 'groom_contradicted')).toBe('contradicted');
    expect(nextClaimState('contradicted', 'settle_merged')).toBe('fresh');
    expect(nextClaimState('contradicted', 'settle_closed_to_stale')).toBe('stale');

    // Rejected Claim transitions
    expect(() => nextClaimState('unverified_human', 'judge_clear')).toThrow(/Illegal claim transition/);
    expect(() => nextClaimState('stale', 'groom_clear')).toThrow(/Illegal claim transition/);
    expect(() => nextClaimState('contradicted', 'judge_clear')).toThrow(/Illegal claim transition/);
    expect(() => nextClaimState('contradicted', 'groom_clear')).toThrow(/Illegal claim transition/);
    expect(() => nextClaimState('unbound', 'judge_clear')).toThrow(/Illegal claim transition/);
    expect(() => nextClaimState('structural', 'judge_contradicted')).toThrow(/Illegal claim transition/);
    expect(() => nextClaimState('unverified', 'groom_clear')).toThrow(/Illegal claim transition/);

    // Detached pin & verbatim quote checks
    const pin = createDetachedPin({
      commit: 'aaaa1111',
      text: 'pub const AI_MAX_BYTES: usize = 5_000_000;',
      quote: 'pub const AI_MAX_BYTES: usize = 5_000_000;',
    });
    expect(
      refreshDetachedPin({
        pin,
        headCommit: 'bbbb2222',
        getSliceText: () => 'pub const AI_MAX_BYTES: usize = 12_000_000;',
      }).state
    ).toBe('stale');
    expect(
      validateFact(
        {
          type: 'limit',
          path: 'contents/docs/ai-observability/index.mdx',
          claim: 'Circular docs reference should fail validation.',
          quote: 'pub const AI_MAX_BYTES: usize = 12_000_000;',
        },
        'pub const AI_MAX_BYTES: usize = 12_000_000;'
      )
    ).toMatch(/circular/);
  });
});
