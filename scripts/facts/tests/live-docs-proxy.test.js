import { describe, it, expect } from 'vitest';
import { createLiveDocsProxy, isBlockedPath, ownCsp, SHIM } from '../live-docs-proxy.js';

describe('live-docs-proxy', () => {
    it('blocks posthog analytics scripts and ingest endpoints', () => {
        expect(isBlockedPath('/scripts/posthog-init.js')).toBe(true);
        expect(isBlockedPath('/scripts/posthog-bootstrap.js')).toBe(true);
        expect(isBlockedPath('/ingest/e/')).toBe(true);
        expect(isBlockedPath('/docs/surveys/creating-surveys')).toBe(false);
    });

    it('rewrites upstream CSP to drop posthog.com hosts and allow same-origin iframe scripts', () => {
        const csp = ownCsp("connect-src 'self' https://us.i.posthog.com https://api.example.com; script-src 'self' https://posthog.com");
        expect(csp).not.toContain('posthog.com');
        expect(csp).toContain("connect-src 'self' https://api.example.com");
        expect(csp).toContain("'unsafe-inline'");
    });

    it('returns 204 for blocked paths and non-GET methods without hitting upstream', async () => {
        const proxy = createLiveDocsProxy({ offline: true });
        const mkRes = () => {
            const out = { status: null, headers: null, body: null };
            return {
                out,
                writeHead(s, h) { out.status = s; out.headers = h; },
                end(b) { out.body = b; },
            };
        };

        const r1 = mkRes();
        await proxy.handle({ method: 'GET', url: '/ingest/e/', headers: { host: '127.0.0.1:8789' } }, r1);
        expect(r1.out.status).toBe(204);

        const r2 = mkRes();
        await proxy.handle({ method: 'POST', url: '/docs/surveys', headers: { host: '127.0.0.1:8789' }, resume() {} }, r2);
        expect(r2.out.status).toBe(204);

        const r3 = mkRes();
        await proxy.handle({ method: 'GET', url: '/docs/surveys', headers: { host: '127.0.0.1:8789' } }, r3);
        expect(r3.out.status).toBe(504);
        expect(SHIM).toContain("Object.defineProperty(window,'parent'");
    });
});
