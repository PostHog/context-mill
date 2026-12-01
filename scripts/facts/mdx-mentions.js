// Adapted from Graphify-Labs/graphify markdown_resolution.py (Apache-2.0).

const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const CODE_SPAN_RE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
const PATH_SYMBOL_RE = /^([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)::([A-Za-z_$][\w$]*(?:::[A-Za-z_$][\w$]*)*)(?:\(\))?$/;
const QUALIFIED_RE = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(?:\(\))?$/;
const BARE_IDENT_RE = /^([A-Za-z_$][\w$]*)(?:\(\))?$/;

const STOPWORDS = new Set([
    'true', 'false', 'null', 'undefined', 'none', 'string', 'number', 'boolean',
    'object', 'array', 'json', 'yaml', 'http', 'https', 'get', 'post', 'put',
    'delete', 'patch', 'id', 'name', 'value', 'key', 'data',
]);

function stripFences(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const kept = [];
    let fence = null;
    for (const line of lines) {
        if (fence) {
            const closeRe = new RegExp(`^${fence.ch}{${fence.len},}\\s*$`);
            if (closeRe.test(line.trim())) fence = null;
            continue;
        }
        const m = FENCE_RE.exec(line);
        if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
            fence = { ch: m[1][0], len: m[1].length };
            continue;
        }
        kept.push(line);
    }
    return kept.join('\n');
}

function isProseLikeBare(name) {
    return !name.includes('_') && !/[A-Z]/.test(name);
}

function stemName(filePath) {
    const base = String(filePath || '').split('/').pop() || '';
    return base.replace(/\.[^.]+$/, '');
}

/**
 * Extract inline code-span symbol mentions outside fenced blocks.
 */
export function extractInlineMentions(sectionText) {
    const prose = stripFences(sectionText);
    const seen = new Set();
    const mentions = [];

    for (const match of prose.matchAll(CODE_SPAN_RE)) {
        const raw = match[2].trim();
        if (!raw || raw.includes('\n') || /^https?:\/\//i.test(raw)) continue;
        if (seen.has(raw)) continue;

        const pathHit = PATH_SYMBOL_RE.exec(raw);
        if (pathHit) {
            seen.add(raw);
            mentions.push({
                raw,
                kind: 'path-symbol',
                filePath: pathHit[1],
                chain: pathHit[2].split('::'),
                name: pathHit[2].split('::').at(-1),
            });
            continue;
        }

        const qualHit = QUALIFIED_RE.exec(raw);
        if (qualHit) {
            const chain = qualHit[1].split('.');
            const tail = chain.at(-1);
            if (!STOPWORDS.has(tail.toLowerCase())) {
                seen.add(raw);
                mentions.push({
                    raw,
                    kind: 'qualified',
                    chain,
                    name: tail,
                });
            }
            continue;
        }

        const bareHit = BARE_IDENT_RE.exec(raw);
        if (bareHit) {
            const name = bareHit[1];
            if (!STOPWORDS.has(name.toLowerCase()) && name.length >= 3) {
                seen.add(raw);
                mentions.push({
                    raw,
                    kind: 'bare',
                    chain: [name],
                    name,
                });
            }
        }
    }

    return mentions;
}

function symbolTail(symbol) {
    const parts = String(symbol || '').split('.');
    return parts.at(-1);
}

function candidateMatchesQualified(entry, chain) {
    const targetName = chain.at(-1);
    const entryParts = String(entry.symbol || '').split('.');
    if (entryParts.at(-1) !== targetName) return false;
    const ownerLabels = new Set([
        ...entryParts.slice(0, -1),
        stemName(entry.path),
        ...String(entry.path || '').split('/'),
    ]);
    return chain.slice(0, -1).every(q => ownerLabels.has(q));
}

function filePathMatches(entryPath, citedPath) {
    const normEntry = String(entryPath || '').replace(/\\/g, '/');
    const normCited = String(citedPath || '').replace(/\\/g, '/').replace(/^(\.\.?\/)+/, '');
    return normEntry === normCited || normEntry.endsWith(`/${normCited}`);
}

function uniqueSectionCandidate(candidates) {
    if (!candidates.length) return null;
    if (candidates.length === 1) return { entry: candidates[0], sameSection: false };
    const repoSections = new Set(
        candidates.map(c => (c.repo && c.sectionCode ? `${c.repo}|${c.sectionCode}` : '')).filter(Boolean),
    );
    if (repoSections.size !== 1) return null;
    const preferred =
        candidates.find(c => String(c.path || '').includes('packages/types/'))
        || candidates.find(c => String(c.path || '').includes('packages/browser/'))
        || candidates[0];
    return { entry: preferred, sameSection: true };
}

/**
 * Resolve inline mentions per MDX section against an AST symbol index.
 * Ambiguous cross-section names and unsupported prose-like lowercase tokens stay unbound.
 */
export function resolveSectionMentions(sections, symbolIndex) {
    const byName = new Map();
    for (const entry of symbolIndex || []) {
        if (!entry?.symbol) continue;
        for (const key of new Set([entry.symbol, symbolTail(entry.symbol)])) {
            if (!byName.has(key)) byName.set(key, []);
            byName.get(key).push(entry);
        }
    }

    return (sections || []).map(sec => {
        const mentions = extractInlineMentions(sec.text);

        // Build per-section evidence of cited owners and files from explicit mentions
        // or strong non-prose mentions so bare lowercase symbols need corroboration.
        const sectionOwners = new Set();
        const sectionFiles = new Set();
        for (const m of mentions) {
            if (m.kind === 'path-symbol') sectionFiles.add(m.filePath);
            if (m.kind === 'qualified') m.chain.forEach(c => sectionOwners.add(c));
            if (m.kind === 'bare' && !isProseLikeBare(m.name)) {
                const picked = uniqueSectionCandidate(byName.get(m.name) || []);
                if (picked) {
                    sectionFiles.add(picked.entry.path);
                    sectionOwners.add(String(picked.entry.symbol).split('.')[0]);
                }
            }
        }

        const matched = [];
        const unbound = [];

        for (const m of mentions) {
            let hit = null;
            let matchKind = null;

            if (m.kind === 'path-symbol') {
                const fileCandidates = (symbolIndex || []).filter(entry =>
                    filePathMatches(entry.path, m.filePath)
                    && (entry.symbol === m.chain.join('.') || symbolTail(entry.symbol) === m.name),
                );
                if (fileCandidates.length === 1) {
                    hit = fileCandidates[0];
                    matchKind = 'exact-path';
                }
            } else if (m.kind === 'qualified') {
                const qualCandidates = (byName.get(m.name) || []).filter(entry =>
                    candidateMatchesQualified(entry, m.chain),
                );
                const picked = uniqueSectionCandidate(qualCandidates);
                if (picked) {
                    hit = picked.entry;
                    matchKind = picked.sameSection ? 'qualified-section' : 'qualified';
                }
            } else {
                const picked = uniqueSectionCandidate(byName.get(m.name) || []);
                if (picked) {
                    const candidate = picked.entry;
                    if (isProseLikeBare(m.name)) {
                        const owner = String(candidate.symbol).split('.')[0];
                        const hasCorroboration =
                            sectionOwners.has(owner)
                            || [...sectionFiles].some(f => filePathMatches(candidate.path, f));
                        if (hasCorroboration) {
                            hit = candidate;
                            matchKind = 'corroborated';
                        }
                    } else {
                        hit = candidate;
                        matchKind = picked.sameSection ? 'section-unique' : 'unique-ident';
                    }
                }
            }

            if (hit) {
                matched.push({
                    mention: m.raw,
                    repo: hit.repo,
                    path: hit.path,
                    symbol: hit.symbol,
                    sectionCode: hit.sectionCode,
                    matchKind,
                });
            } else {
                unbound.push(m.raw);
            }
        }

        return {
            title: sec.title,
            startLine: sec.startLine,
            endLine: sec.endLine,
            matched,
            unbound,
        };
    });
}
