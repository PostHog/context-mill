import { describe, it, expect } from 'vitest';
import { cleanManualSectionBody } from '../manual-bodies.js';

describe('site links in skills', () => {
    it('rewrites root-relative links outside fences only', () => {
        const out = cleanManualSectionBody(
            ['See [tutorial](/tutorials/surveys) and ![img](/images/a.png) and <a href="/docs/x">x</a>.', '```md', '[keep](/inside/fence)', '```', '[ok](https://posthog.com/a) [dbl](//cdn.x/a)'].join('\n'),
        );
        expect(out).toContain('](https://posthog.com/tutorials/surveys)');
        expect(out).toContain('](https://posthog.com/images/a.png)');
        expect(out).toContain('href="https://posthog.com/docs/x"');
        expect(out).toContain('[keep](/inside/fence)');
        expect(out).toContain('](//cdn.x/a)');
    });
});
