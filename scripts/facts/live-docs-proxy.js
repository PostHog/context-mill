// Self-contained caching same-origin proxy for https://posthog.com inside context-mill.
// Zero dependency on the posthog.com repository: forwards GET/HEAD only, drops analytics
// and frame-blocking headers, and injects a tiny window.parent shim on theme-init.js so
// posthog.com renders its full visitor layout inside an iframe alongside our bindings panel.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const UPSTREAM = 'https://posthog.com';

const BLOCKED_PATHS = ['/scripts/posthog-init.js', '/scripts/posthog-bootstrap.js'];
const BLOCKED_PREFIXES = ['/ingest/', '/ingest'];
const isAnalyticsHost = h => /(^|\.)posthog\.com$/.test(h) && h !== 'posthog.com' && h !== 'www.posthog.com';
export const isBlockedPath = p => BLOCKED_PATHS.includes(p) || BLOCKED_PREFIXES.some(x => p === x || p.startsWith(x));

const SHIM_PATH = '/scripts/theme-init.js';
export const SHIM = "\n;/* context-mill live-docs proxy */try{Object.defineProperty(window,'parent',{get:function(){return window},configurable:true})}catch(e){}\n";

const DROP_HEADERS = new Set([
    'content-security-policy',
    'content-security-policy-report-only',
    'x-frame-options',
    'reporting-endpoints',
    'report-to',
    'nel',
    'strict-transport-security',
    'set-cookie',
    'content-encoding',
    'content-length',
    'transfer-encoding',
    'connection',
    'keep-alive',
    'etag',
    'last-modified',
    'age',
    'cache-control',
    'alt-svc',
    'server',
    'x-vercel-id',
    'x-vercel-cache',
]);

const hostOf = v => String(v ?? '').replace(/:\d+$/, '').toLowerCase();

export function ownCsp(upstream) {
    const dirs = new Map();
    for (const part of String(upstream ?? '').split(';')) {
        const [name, ...vals] = part.trim().split(/\s+/);
        if (name) dirs.set(name.toLowerCase(), vals);
    }
    const keep = vals => vals.filter(v => !/posthog\.com/.test(v));
    const connect = keep(dirs.get('connect-src') ?? ["'self'"]);
    const script = keep(dirs.get('script-src') ?? ["'self'"]);
    return [`connect-src ${connect.join(' ')}`, `script-src ${[...script, "'unsafe-inline'", "'unsafe-eval'"].join(' ')}`].join('; ');
}

export function createLiveDocsProxy({ upstream = UPSTREAM, cacheDir, offline = false, log = () => {} } = {}) {
    const upstreamOrigin = new URL(upstream).origin;
    const key = p => createHash('sha256').update(p).digest('hex');

    async function readCache(k) {
        if (!cacheDir) return null;
        try {
            const meta = JSON.parse(await readFile(path.join(cacheDir, `${k}.json`), 'utf8'));
            const body = await readFile(path.join(cacheDir, `${k}.body`));
            return { meta, body };
        } catch {
            return null;
        }
    }

    async function fetchUpstream(pathAndQuery, req) {
        const target = new URL(pathAndQuery, upstream);
        if (target.origin !== upstreamOrigin) throw new Error('cross-origin request blocked');
        const url = target.toString();
        log(`GET ${url}`);
        const headers = {
            'user-agent': req.headers['user-agent'] ?? 'context-mill-live-docs',
            accept: req.headers.accept ?? '*/*',
        };
        if (req.headers['accept-language']) headers['accept-language'] = req.headers['accept-language'];
        const res = await fetch(url, { headers, redirect: 'manual' });
        const body = Buffer.from(await res.arrayBuffer());
        const out = {};
        for (const [k, v] of res.headers) if (!DROP_HEADERS.has(k)) out[k] = v;
        if (out.location) out.location = out.location.replace(/^https?:\/\/(www\.)?posthog\.com/, '');
        const meta = {
            status: res.status,
            headers: out,
            upstreamCsp: res.headers.get('content-security-policy-report-only') ?? res.headers.get('content-security-policy'),
        };
        return { meta, body };
    }

    async function get(pq, req = { headers: {} }) {
        const k = key(pq);
        let hit = await readCache(k);
        if (hit) return hit;
        if (offline) throw Object.assign(new Error('not in the cache'), { offline: true });
        hit = await fetchUpstream(pq, req);
        if (cacheDir && hit.meta.status < 500) {
            await mkdir(cacheDir, { recursive: true });
            await writeFile(path.join(cacheDir, `${k}.body`), hit.body);
            await writeFile(path.join(cacheDir, `${k}.json`), JSON.stringify(hit.meta));
        }
        return hit;
    }

    async function handle(req, res) {
        const send = (status, headers = {}, body = Buffer.alloc(0)) => {
            res.writeHead(status, { ...headers, ...(status === 204 ? {} : { 'content-length': body.length }) });
            res.end(req.method === 'HEAD' ? undefined : body);
        };
        const rawUrl = String(req.url || '/');
        const u = new URL(rawUrl.startsWith('/') && !rawUrl.startsWith('//') ? rawUrl : '/', 'http://local');
        if (isAnalyticsHost(hostOf(req.headers.host)) || isBlockedPath(u.pathname)) return send(204, { 'cache-control': 'no-store' });
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            req.resume();
            return send(204, { 'cache-control': 'no-store' });
        }
        const pq = u.pathname + u.search;
        let hit;
        try {
            hit = await get(pq, req);
        } catch (e) {
            if (e.offline) return send(504, { 'content-type': 'text/plain' }, Buffer.from('live-docs proxy: page not in cache\n'));
            return send(502, { 'content-type': 'text/plain' }, Buffer.from('live-docs proxy: upstream fetch failed\n'));
        }
        const headers = { ...hit.meta.headers, 'cache-control': 'no-store' };
        if (/text\/html/.test(headers['content-type'] ?? '')) headers['content-security-policy'] = ownCsp(hit.meta.upstreamCsp);
        send(
            hit.meta.status,
            headers,
            u.pathname === SHIM_PATH && hit.meta.status === 200 ? Buffer.concat([hit.body, Buffer.from(SHIM)]) : hit.body,
        );
    }

    return { handle, get };
}
