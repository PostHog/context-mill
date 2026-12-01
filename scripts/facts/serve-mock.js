import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildCleanRun, describeRun } from './clean-run.js';
import { createLiveDocsProxy } from './live-docs-proxy.js';

// Serves the sharded Docs Coverage site the way HostHog does: static files with real content types,
// 404 for missing app files and shards, and gzip when the browser asks for it.
// Pass --build-from=<docmapRoot> to emit the sharded site into MOCK_ROOT with writeStaticSite first.
const ROOT_DIR = path.resolve(process.env.MOCK_ROOT || path.resolve(import.meta.dirname, '../../facts/out/mock'));
const CACHE_DIR = path.resolve(process.env.LIVE_DOCS_CACHE || path.join(ROOT_DIR, '.live-docs-cache'));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8788);

const CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
    '.yml': 'text/plain; charset=utf-8',
    '.yaml': 'text/plain; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
};
const COMPRESSIBLE = new Set(['.html', '.json', '.css', '.js', '.md', '.svg']);
const HASHED_ASSET = /^\/app\.[0-9a-f]+\.(js|css)$/;
// Paths the site itself owns. A miss here is a real 404, never a posthog.com proxy fallthrough.
const SITE_OWNED = /^\/(data\/|app\.|index\.html$|favicon)/;

const buildArg = process.argv.find(a => a.startsWith('--build-from='));
if (buildArg) {
    const docmapRoot = path.resolve(buildArg.slice('--build-from='.length));
    const result = buildCleanRun({ docmapRoot, outDir: ROOT_DIR, sharded: true });
    console.log(describeRun(result, docmapRoot).join('\n'));
    console.log(`Wrote ${result.site.files.length} sharded files to ${ROOT_DIR} | problems=${result.problems.length}`);
}

const proxy = createLiveDocsProxy({ cacheDir: CACHE_DIR });

function tryLocalFile(reqPath) {
    let rel;
    try {
        rel = path.posix.normalize(decodeURIComponent(reqPath)).replace(/^\/+/, '');
    } catch {
        return null;
    }
    if (!rel) return path.join(ROOT_DIR, 'index.html');
    const candidate = path.resolve(ROOT_DIR, rel);
    if (candidate !== ROOT_DIR && !candidate.startsWith(ROOT_DIR + path.sep)) return null;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    return null;
}

function cacheControl(reqPath, ext) {
    if (HASHED_ASSET.test(reqPath)) return 'public, max-age=31536000, immutable';
    if (ext === '.json' || ext === '.html') return 'no-cache';
    return 'no-store';
}

const server = http.createServer(async (req, res) => {
    try {
        const reqPath = (req.url || '/').split('?')[0];

        if (reqPath === '/__facts/health') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({ ok: true, liveDocsProxy: true }));
        }

        // Site files (index.html, app.<hash>.{js,css}, data/**) come from ROOT_DIR.
        // Everything else (including /docs/*, /static/*, /page-data/*, and / inside an iframe) proxies live posthog.com same-origin.
        const isIframeRoot = reqPath === '/' && req.headers['sec-fetch-dest'] === 'iframe';
        const localFile = isIframeRoot ? null : tryLocalFile(reqPath);
        if (localFile) {
            const ext = path.extname(localFile).toLowerCase();
            const headers = {
                'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
                'Cache-Control': cacheControl(reqPath, ext),
                'X-Content-Type-Options': 'nosniff',
            };
            if (ext === '.md') headers['Content-Disposition'] = 'inline';
            const gzip = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
            if (gzip) {
                headers['Content-Encoding'] = 'gzip';
                headers.Vary = 'Accept-Encoding';
            }
            res.writeHead(200, headers);
            const stream = fs.createReadStream(localFile);
            return gzip ? stream.pipe(zlib.createGzip({ level: 6 })).pipe(res) : stream.pipe(res);
        }
        if (SITE_OWNED.test(reqPath)) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end('Not found');
        }

        await proxy.handle(req, res);
    } catch (err) {
        console.error(err);
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
    }
});

server.listen(PORT, HOST, () => {
    console.log(`Serving PostHog Derived Knowledge (Docs Coverage) + live docs proxy at http://${HOST}:${PORT}/ from ${ROOT_DIR}`);
});
