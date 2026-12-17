import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
    process.env.DOCS_CACHE_TTL_MS = '0';
});

import { stripAgentSignpost, fetchDoc } from '../skill-generator.js';

const SIGNPOST = [
    "> AI agents: this is one page from PostHog's docs. Full index of every page: https://posthog.com/llms.txt",
    '> If this page is wrong or out of date, report it with the `agent-feedback` tool.',
    '> To add PostHog to an app, run `curl -fsSL https://posthog.com/install.sh | sh`, then `hog setup`.',
    '> PostHog skills, step-by-step guides for agents, are in hog too.',
].join('\n');

const BODY = '# React\n\n> **Note:** keep this blockquote.\n\nInstall posthog-js.\n';

describe('stripAgentSignpost', () => {
    it('drops the leading signpost blockquote and the blank lines after it', () => {
        expect(stripAgentSignpost(`${SIGNPOST}\n\n${BODY}`)).toBe(BODY);
    });

    it('leaves pages without the signpost unchanged', () => {
        expect(stripAgentSignpost(BODY)).toBe(BODY);
    });

    it('leaves a page that opens with some other blockquote unchanged', () => {
        const page = '> Beta: this feature is in beta.\n\n# Title\n';
        expect(stripAgentSignpost(page)).toBe(page);
    });
});

describe('fetchDoc', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('returns the page without the signpost', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(`${SIGNPOST}\n\n${BODY}`)));
        const { content, title } = await fetchDoc('https://posthog.com/docs/libraries/react-signpost-test.md');
        expect(content).toBe(BODY);
        expect(title).toBe('React');
    });
});
