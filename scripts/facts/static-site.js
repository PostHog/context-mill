import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { renderAppParts, SURFACE_CODE_ALIAS } from './render-mock-html.js';

/**
 * Sharded static site for Docs Coverage.
 *
 * The single-file build inlines every tool into one HTML document, so the first paint waits on the whole payload.
 * This emitter writes a small cacheable shell plus lazy JSON shards instead:
 *
 *   index.html                         shell markup and loading skeleton
 *   app.<hash>.css / app.<hash>.js     content-hashed, safe to cache forever
 *   data/manifest.json                 leaderboard, tool catalog, code prefix map, shard URLs
 *   data/tools/<slug>/summary.json     tool header, By surface, Live docs page list, use-case previews
 *   data/tools/<slug>/graph.json       chapters, sections, procedures, and each distinct fact once
 *   data/tools/<slug>/pages/<id>.json  one live page's pieces, bindings, findings, and the facts they bind to
 */

const PER_REF_KEYS = new Set(['id', 'docs', 'docsPieces']);
const PAGE_HEAVY_KEYS = ['docPieces', 'bindings', 'findings', 'groups'];
const MANIFEST_DROP_KEYS = new Set(['toolsBySlug', 'toolFacts', 'surveysStats', 'coverage', 'clean']);
const UC_PREVIEW_FACTS = 6;
const UC_PREVIEW_CLAIM_CHARS = 200;
const SHARD_FORMAT_VERSION = 1;

const omit = (obj, keys) => {
    const drop = new Set(keys);
    return Object.fromEntries(Object.entries(obj || {}).filter(([k]) => !drop.has(k)));
};
const shortHash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 10);

/** Stable, readable shard id per live page path, unique within one tool. */
export function pageShardIds(pages) {
    const ids = new Map();
    const used = new Set();
    for (const page of pages) {
        let base = String(page).replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'page';
        if (base.length > 100) base = `${base.slice(0, 90)}-${shortHash(page).slice(0, 8)}`;
        let id = base;
        for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
        used.add(id);
        ids.set(page, id);
    }
    return ids;
}

function procSurfaceCode(pr) {
    if (!pr) return '';
    if (pr.surface_code) return String(pr.surface_code).trim().toUpperCase();
    const raw = String(pr.surface || '').trim();
    if (!raw) return '';
    return SURFACE_CODE_ALIAS[raw.toLowerCase()] || raw.toUpperCase();
}

/** Same index the browser builds per tool, so build-time fact resolution matches runtime resolution. */
function buildToolIndex(slug, toolFacts) {
    const sections = [];
    const sectionByKey = {};
    const sectionByCode = {};
    const factById = {};
    const factByCode = {};
    for (const ch of toolFacts?.chapters || []) {
        for (const sec of ch.sections || []) {
            const item = { ...sec, chapterCode: ch.code, chapterTitle: ch.title };
            sections.push(item);
            sectionByKey[item.key] = item;
            sectionByCode[item.code] = item;
            for (const r of sec.refs || []) {
                const enriched = { ...r, toolSlug: slug, sectionKey: item.key, sectionCode: item.code, sectionTitle: item.title, chapterTitle: ch.title };
                if (r.id) factById[r.id] = enriched;
                if (r.code) factByCode[r.code] = enriched;
            }
        }
    }
    return { sections, sectionByKey, sectionByCode, factById, factByCode };
}

/** Port of the browser's getUseCaseDetails, trimmed to what a use-case card shows before graph.json loads. */
export function useCasePreview(uc, idx) {
    const pathKeys = (uc.path && uc.path.length ? uc.path : [uc.home]).filter(Boolean);
    const pathSet = {};
    const sections = [];
    for (const k of pathKeys) {
        const sec = idx.sectionByKey[k] || idx.sectionByCode[k];
        if (sec && !pathSet[sec.key]) {
            pathSet[sec.key] = true;
            sections.push(sec);
        }
    }
    const procs = [];
    const seenProc = {};
    const facts = [];
    const seenFact = {};
    const procSurfaceSet = {};
    const factSurfaceSet = {};
    const pushFact = (r, sec) => {
        if (!r) return;
        const fk = r.code || r.id;
        if (!fk || seenFact[fk]) return;
        seenFact[fk] = true;
        if (r.surface) factSurfaceSet[String(r.surface).trim().toUpperCase()] = true;
        facts.push({ ...r, factKey: fk, sectionCode: sec?.code || r.sectionCode || '' });
    };
    for (const sec of sections) {
        for (const pr of sec.procedures || []) {
            if (!pr || !pr.code || seenProc[pr.code]) continue;
            seenProc[pr.code] = true;
            const sc = procSurfaceCode(pr);
            if (sc) procSurfaceSet[sc] = true;
            procs.push({ ...pr, surface_code: sc || pr.surface_code });
            for (const fc of pr.facts || []) pushFact(idx.factByCode[fc] || idx.factById[fc], sec);
            for (const st of pr.steps || []) for (const fc of st.facts || []) pushFact(idx.factByCode[fc] || idx.factById[fc], sec);
        }
        for (const r of sec.refs || []) pushFact(r, sec);
    }
    const procFactSet = {};
    for (const pr of procs) {
        for (const fc of pr.facts || []) procFactSet[fc] = true;
        for (const st of pr.steps || []) for (const fc of st.facts || []) procFactSet[fc] = true;
    }
    facts.sort((a, b) => {
        const ap = procFactSet[a.code || a.id] ? 1 : 0;
        const bp = procFactSet[b.code || b.id] ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return (b.docs === 'covered' ? 1 : 0) - (a.docs === 'covered' ? 1 : 0);
    });
    const procSurfaces = Object.keys(procSurfaceSet);
    const surfaces = [...procSurfaces, ...Object.keys(factSurfaceSet).filter(s => !procSurfaceSet[s])];
    const clip = s => (s && s.length > UC_PREVIEW_CLAIM_CHARS ? `${s.slice(0, UC_PREVIEW_CLAIM_CHARS - 1)}…` : s);
    return {
        sections: sections.map(s => ({ key: s.key, code: s.code, title: s.title })),
        procedures: procs.map(p => ({ code: p.code, surface: p.surface, surface_code: p.surface_code, goal: p.goal })),
        facts: facts.slice(0, UC_PREVIEW_FACTS).map(f => ({
            factKey: f.factKey, code: f.code, id: f.id, surface: f.surface, docs: f.docs, claim: clip(f.claim || f.symbol || f.path || ''),
        })),
        factCount: facts.length,
        procSurfaces,
        surfaces,
    };
}

/** graph.json keeps each distinct fact once; a section ref becomes { f: <fact index>, id, docs, docsPieces }. */
export function encodeGraph(slug, toolFacts) {
    const facts = [];
    const seen = new Map();
    const chapters = (toolFacts?.chapters || []).map(ch => ({
        ...ch,
        sections: (ch.sections || []).map(sec => ({
            ...sec,
            refs: (sec.refs || []).map(r => {
                const core = {};
                const extra = {};
                for (const [k, v] of Object.entries(r)) (PER_REF_KEYS.has(k) ? extra : core)[k] = v;
                const key = JSON.stringify(core);
                let i = seen.get(key);
                if (i === undefined) {
                    i = facts.length;
                    facts.push(core);
                    seen.set(key, i);
                }
                return { f: i, ...extra };
            }),
        })),
    }));
    return { slug, facts, chapters, use_cases: toolFacts?.use_cases || [] };
}

/** Inverse of encodeGraph, mirrored by decodeGraphChapters in the browser. */
export function decodeGraph(graph) {
    return (graph.chapters || []).map(ch => ({
        ...ch,
        sections: (ch.sections || []).map(sec => ({
            ...sec,
            refs: (sec.refs || []).map(({ f, ...extra }) => ({ ...graph.facts[f], ...extra })),
        })),
    }));
}

/** Split a clean-run payload into the manifest and per-tool shards. Pure, no file writes. */
export function buildShards(payload) {
    const bundles = payload.toolsBySlug || {};
    const slugs = Object.keys(bundles);
    const indexes = {};
    const globalById = {};
    const globalByCode = {};
    for (const slug of slugs) {
        const idx = buildToolIndex(slug, bundles[slug].toolFacts);
        indexes[slug] = idx;
        for (const [id, f] of Object.entries(idx.factById)) if (!globalById[id]) globalById[id] = f;
        Object.assign(globalByCode, idx.factByCode);
    }

    const tools = {};
    const manifestTools = {};
    const codePrefixToSlug = {};
    for (const slug of slugs) {
        const b = bundles[slug];
        const tf = b.toolFacts || {};
        const idx = indexes[slug];
        const code = tf.tool?.code || b.clean?.toolCode;
        if (code) codePrefixToSlug[String(code).toUpperCase()] = slug;
        const pages = b.clean?.docsPages || [];
        const ids = pageShardIds(pages.map(p => p.page));
        const base = `data/tools/${slug}/`;

        const summary = {
            slug,
            toolFacts: { tool: tf.tool, repos: tf.repos, lifecycle: tf.lifecycle },
            stats: b.stats,
            coverage: omit(b.coverage, ['files']),
            clean: b.clean
                ? {
                    ...omit(b.clean, ['docsPages']),
                    docsPages: pages.map(p => ({
                        ...omit(p, PAGE_HEAVY_KEYS),
                        id: ids.get(p.page),
                        findingsCount: (p.findings || []).length,
                        groupsCount: (p.groups || []).length,
                    })),
                }
                : null,
            sections: idx.sections.map(s => ({
                code: s.code, key: s.key, title: s.title, kind: s.kind, status: s.status,
                chapterCode: s.chapterCode, chapterTitle: s.chapterTitle, prereqs: s.prereqs, surfaces: s.surfaces,
            })),
            useCases: (tf.use_cases || []).map(uc => ({ ...uc, preview: useCasePreview(uc, idx) })),
        };

        const pageShards = {};
        for (const p of pages) {
            const facts = {};
            for (const bnd of p.bindings || []) {
                for (const fid of bnd.facts || []) {
                    if (facts[fid]) continue;
                    const f = idx.factById[fid] || idx.factByCode[fid] || globalById[fid] || globalByCode[fid];
                    if (f) facts[fid] = f;
                }
            }
            pageShards[ids.get(p.page)] = {
                slug,
                page: p.page,
                id: ids.get(p.page),
                docPieces: p.docPieces || [],
                bindings: p.bindings || [],
                findings: p.findings || [],
                groups: p.groups || [],
                facts,
            };
        }

        tools[slug] = { summary, graph: encodeGraph(slug, tf), pages: pageShards };
        manifestTools[slug] = {
            slug,
            tool: tf.tool,
            repos: tf.repos,
            pinMeta: b.clean?.pinMeta || '',
            summary: `${base}summary.json`,
            graph: `${base}graph.json`,
            pagesBase: `${base}pages/`,
            pageCount: pages.length,
        };
    }

    const manifest = {
        ...omit(payload, [...MANIFEST_DROP_KEYS]),
        // Run-level problems the leaderboard banner shows; the rest of the top-level clean block lives in summaries.
        problems: payload.clean?.problems || [],
        shards: { version: SHARD_FORMAT_VERSION },
        codePrefixToSlug,
        tools: manifestTools,
    };
    return { manifest, tools };
}

function wrapClientJs(clientJs) {
    return `/* Docs Coverage app shell. Loads data/manifest.json first, then each tool's shards on demand. */
(function () {
  function bootError(err) {
    if (typeof console !== 'undefined') console.error(err);
    var app = document.getElementById('app');
    if (app) app.innerHTML = '<div class="card" data-boot-error>Could not load Docs Coverage data: ' + String(err && err.message ? err.message : err).replace(/[&<>]/g, '') + '</div>';
  }
  fetch('data/manifest.json', { credentials: 'same-origin' }).then(function (r) {
    if (!r.ok) throw new Error('data/manifest.json returned HTTP ' + r.status);
    return r.json();
  }).then(function (DATA) {
${clientJs}
  }).catch(bootError);
})();
`;
}

function skeletonLines(widths) {
    return widths.map(w => `<div class="skel skel-line" style="width:${w}%"></div>`).join('');
}

function renderIndexHtml(parts, cssName, jsName) {
    const skeleton = '<main class="main-inner" id="app" aria-busy="true">' +
        `<div class="scene-header">${skeletonLines([28])}</div>` +
        `<div class="kpis">${[0, 1, 2, 3, 4].map(() => `<div class="kpi-card">${skeletonLines([45, 60, 80])}</div>`).join('')}</div>` +
        `<div class="card">${skeletonLines([95, 88, 92, 80, 90, 85, 70])}</div>` +
        '</main>';
    const body = parts.bodyHtml.replace('<main class="main-inner" id="app"></main>', skeleton);
    if (body === parts.bodyHtml) throw new Error('renderIndexHtml: could not find the #app mount point');
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${parts.title}</title>
<link rel="icon" href="data:,">
<link rel="preload" href="data/manifest.json" as="fetch" crossorigin="anonymous">
<link rel="stylesheet" href="${cssName}">
<script>try{var t=localStorage.getItem('ph-facts-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>
<script defer src="${jsName}"></script>
</head>
<body>${body}</body>
</html>
`;
}

/**
 * Write the sharded site into outDir. Clears only what a previous run wrote (index.html, app.*, data/).
 * Returns every written file with raw and gzip sizes so deploys can report and verify the file count.
 */
export function writeStaticSite(payload, outDir) {
    const { manifest, tools } = buildShards(payload);
    const parts = renderAppParts();
    const css = `${parts.css.trim()}\n`;
    const js = wrapClientJs(parts.clientJs);
    const cssName = `app.${shortHash(css)}.css`;
    const jsName = `app.${shortHash(js)}.js`;

    fs.mkdirSync(outDir, { recursive: true });
    for (const name of fs.readdirSync(outDir)) {
        if (name === 'index.html' || name === 'data' || name === 'skills' || /^app\.[0-9a-f]+\.(js|css)$/.test(name)) {
            fs.rmSync(path.join(outDir, name), { recursive: true, force: true });
        }
    }

    const files = [];
    const write = (rel, text) => {
        const full = path.join(outDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
        const buf = Buffer.from(text);
        files.push({ path: rel, bytes: buf.length, gzipBytes: zlib.gzipSync(buf, { level: 6 }).length });
    };
    write('index.html', renderIndexHtml(parts, cssName, jsName));
    write(cssName, css);
    write(jsName, js);
    write('data/manifest.json', JSON.stringify(manifest));
    for (const [slug, t] of Object.entries(tools)) {
        write(`data/tools/${slug}/summary.json`, JSON.stringify(t.summary));
        write(`data/tools/${slug}/graph.json`, JSON.stringify(t.graph));
        for (const [id, shard] of Object.entries(t.pages)) write(`data/tools/${slug}/pages/${id}.json`, JSON.stringify(shard));
    }
    return { outDir, files, cssName, jsName, manifest };
}
