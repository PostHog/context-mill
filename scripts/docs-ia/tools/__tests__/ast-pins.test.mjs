import { describe, expect, it } from 'vitest';
import { refreshDetachedPin } from '../../models/pin.mjs';
import { classifyFileExclusion, indexSourceFile } from '../ast-pins.mjs';

describe('tools/ast-pins (zero-dep AST slicing, exclusions, and detached pin refresh)', () => {
  it('slices Rust pub const, TS typed const, and Python constants/functions deterministically', async () => {
    const rustSrc = [
      'use std::usize;',
      '',
      'pub const AI_MAX_BYTES: usize = 12_000_000;',
      '',
      'pub fn validate_ai_event(payload_len: usize) -> bool {',
      '    payload_len <= AI_MAX_BYTES',
      '}',
    ].join('\n');

    const rustDefs = await indexSourceFile({
      repo: 'posthog',
      commit: '332cb4ac',
      path: 'rust/capture/src/ai_limits.rs',
      text: rustSrc,
    });
    const bySym = new Map(rustDefs.map(d => [d.symbol, d]));
    expect(bySym.has('AI_MAX_BYTES')).toBe(true);
    expect(bySym.get('AI_MAX_BYTES').sliceText).toContain('pub const AI_MAX_BYTES: usize = 12_000_000;');
    expect(bySym.has('validate_ai_event')).toBe(true);

    const tsSrc = [
      'export const DEFAULT_FLUSH_AT: number = 20;',
      'export function createAiWrapper(client: unknown) {',
      '  return client;',
      '}',
    ].join('\n');
    const tsDefs = await indexSourceFile({
      repo: 'posthog-js',
      commit: '0996f038',
      path: 'packages/ai/src/index.ts',
      text: tsSrc,
    });
    expect(tsDefs.map(d => d.symbol)).toEqual(['DEFAULT_FLUSH_AT', 'createAiWrapper']);

    const pySrc = [
      'AI_DEFAULT_TIMEOUT_SECONDS: int = 30',
      '',
      'def resolve_otel_link(span_id: str) -> str | None:',
      '    if not span_id:',
      '        return None',
      '    return f"/traces/{span_id}"',
    ].join('\n');
    const pyDefs = await indexSourceFile({
      repo: 'posthog',
      commit: '49df2b61',
      path: 'products/ai_observability/backend/traces/otel_link.py',
      text: pySrc,
    });
    expect(pyDefs.map(d => d.symbol)).toEqual(['AI_DEFAULT_TIMEOUT_SECONDS', 'resolve_otel_link']);
  });

  it('classifies same-MD5 shift vs recheck vs stale vs gone across edits', async () => {
    const v1 = [
      'pub fn validate_ai_event(payload_len: usize) -> bool {',
      '    let allowed = payload_len <= 5_000_000;',
      '    allowed',
      '}',
    ].join('\n');
    const [d1] = await indexSourceFile({
      repo: 'posthog',
      commit: '1111aaaa',
      path: 'rust/capture/src/ai.rs',
      text: v1,
    });
    const basePin = { ...d1.pin, quote: 'let allowed = payload_len <= 5_000_000;' };

    // Shifted down by imports only -> same MD5 -> fresh + bumped
    const v2 = `use tracing::info;\n\n${v1}`;
    const [d2] = await indexSourceFile({
      repo: 'posthog',
      commit: '2222bbbb',
      path: 'rust/capture/src/ai.rs',
      text: v2,
    });
    const sameRef = refreshDetachedPin({
      pin: basePin,
      headCommit: '2222bbbb',
      getSliceText: () => d2.sliceText,
    });
    expect(sameRef.state).toBe('fresh');
    expect(sameRef.bumped).toBe(true);
    expect(sameRef.pin.commit).toBe('2222bbbb');

    // Body changed while verbatim quote survives -> recheck
    const v3 = [
      'pub fn validate_ai_event(payload_len: usize) -> bool {',
      '    let allowed = payload_len <= 5_000_000;',
      '    metrics::counter!("ai_events_checked").increment(1);',
      '    allowed',
      '}',
    ].join('\n');
    const [d3] = await indexSourceFile({
      repo: 'posthog',
      commit: '3333cccc',
      path: 'rust/capture/src/ai.rs',
      text: v3,
    });
    expect(
      refreshDetachedPin({ pin: basePin, headCommit: '3333cccc', getSliceText: () => d3.sliceText }).state
    ).toBe('recheck');

    // Quote changed -> stale
    const v4 = v3.replace('5_000_000', '12_000_000');
    const [d4] = await indexSourceFile({
      repo: 'posthog',
      commit: '4444dddd',
      path: 'rust/capture/src/ai.rs',
      text: v4,
    });
    expect(
      refreshDetachedPin({ pin: basePin, headCommit: '4444dddd', getSliceText: () => d4.sliceText }).state
    ).toBe('stale');

    // Symbol deleted -> gone
    expect(
      refreshDetachedPin({ pin: basePin, headCommit: '5555eeee', getSliceText: () => null }).state
    ).toBe('gone');
  });

  it('excludes test/migration/plumbing files while keeping behavior-affecting backend modules', () => {
    expect(classifyFileExclusion('posthog', 'products/ai_observability/backend/tests/test_api.py').excluded).toBe(true);
    expect(classifyFileExclusion('posthog', 'products/ai_observability/backend/migrations/0004_idx.py').excluded).toBe(true);
    expect(classifyFileExclusion('posthog', 'products/ai_observability/backend/metrics.py').excluded).toBe(true);
    expect(classifyFileExclusion('posthog', 'products/ai_observability/product.yaml').excluded).toBe(true);

    // Behavior-affecting backend modules are NOT excluded
    expect(classifyFileExclusion('posthog', 'products/ai_observability/backend/services/normalizer.py').excluded).toBe(false);
    expect(classifyFileExclusion('posthog', 'products/ai_observability/backend/facade/today_highlights.py').excluded).toBe(false);
    expect(classifyFileExclusion('posthog', 'posthog/temporal/ai_observability/evaluation_event_io.py').excluded).toBe(false);
  });
});
