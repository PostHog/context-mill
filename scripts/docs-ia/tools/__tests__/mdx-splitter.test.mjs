import { describe, expect, it } from 'vitest';
import { reconcileHumanMdxDrift, splitMdxFile } from '../mdx-splitter.mjs';

describe('tools/mdx-splitter (JSX wrapper safety and 3-tier human MDX drift reconciliation)', () => {
  it('preserves fenced code blocks inside <Steps> and <MultiLanguage> without fence inversion', () => {
    const mdx = [
      '---',
      'title: Capture LLM calls',
      '---',
      '',
      '## Setup',
      '',
      '<Steps>',
      '<Step title="Install the SDK">',
      '',
      'Install `@posthog/ai` in your Node service before wrapping your OpenAI client.',
      '',
      '```bash',
      'pnpm add @posthog/ai posthog-node',
      '```',
      '',
      '</Step>',
      '<Step title="Send a generation">',
      '',
      'Every wrapped call automatically emits `$ai_generation` with `$ai_trace_id`.',
      '',
      '```ts',
      'const openai = new OpenAI({ posthog });',
      '```',
      '',
      '</Step>',
      '</Steps>',
    ].join('\n');

    const pieces = splitMdxFile('contents/docs/ai-observability/start-here.mdx', mdx);
    const codePieces = pieces.filter(p => p.kind === 'code');
    expect(codePieces.length).toBe(2);
    expect(codePieces[0].text).toContain('pnpm add @posthog/ai posthog-node');
    expect(codePieces[1].text).toContain('const openai = new OpenAI({ posthog });');

    const paragraphs = pieces.filter(p => p.kind === 'paragraph');
    expect(paragraphs.length).toBe(2);
    expect(paragraphs[0].mappable).toBe(true);
    expect(paragraphs[1].plainText).toContain('$ai_generation');
  });

  it('marks only the human-edited paragraph unverified_human while keeping untouched neighbors fresh', () => {
    const pagePath = 'contents/docs/ai-engineering/observability.mdx';
    const beforeMdx = [
      '---',
      'title: AI observability',
      '---',
      '',
      'AI events support payloads up to 5 MB by default on PostHog Cloud.',
      '',
      'Groups AI generations under `$ai_trace_id` and optional `$ai_session_id` properties.',
      '',
      'Trace Retention keeps event properties queryable in HogQL for 30 days.',
    ].join('\n');

    const initialPieces = splitMdxFile(pagePath, beforeMdx).filter(p => p.mappable);
    expect(initialPieces.length).toBe(3);

    const prevClaims = initialPieces.map((p, idx) => ({
      claimCode: `CLM-ai-obs-00${idx + 1}`,
      pieceId: p.pieceId,
      pagePath,
      headingPath: p.headingPath,
      text: p.text,
      plainText: p.plainText,
      startLine: p.startLine,
      endLine: p.endLine,
      state: 'fresh',
      factCodes: [`AIO-API-F-00000${idx + 1}`],
    }));

    // Human inserts an intro heading and edits ONLY paragraph B (`$ai_session_id` wording)
    const afterMdx = [
      '---',
      'title: AI observability',
      '---',
      '',
      '## Overview',
      '',
      'AI events support payloads up to 5 MB by default on PostHog Cloud.',
      '',
      'Groups AI generations under `$ai_trace_id` and optional `$ai_session_id` for multi-turn chats.',
      '',
      'Trace Retention keeps event properties queryable in HogQL for 30 days.',
    ].join('\n');

    const nextPieces = splitMdxFile(pagePath, afterMdx);
    const rec = reconcileHumanMdxDrift({
      prevClaims,
      nextPieces,
      docsCommit: '7bc901e2',
    });

    expect(rec.exactSamePage).toBe(2);
    expect(rec.humanEdited).toBe(1);
    const byCode = new Map(rec.reconciledClaims.map(c => [c.claimCode, c]));
    expect(byCode.get('CLM-ai-obs-001').state).toBe('fresh');
    expect(byCode.get('CLM-ai-obs-001').startLine).toBe(7);
    expect(byCode.get('CLM-ai-obs-002').state).toBe('unverified_human');
    expect(byCode.get('CLM-ai-obs-003').state).toBe('fresh');
    expect(byCode.get('CLM-ai-obs-003').startLine).toBe(11);
  });
});
