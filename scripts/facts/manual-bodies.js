import fs from 'node:fs';
import path from 'node:path';

export const DOCS_MANUAL_SURVEYS_DIR = process.env.DOCS_MANUAL_SURVEYS_DIR || '';

/**
 * Clean bound section Markdown so standalone raw skills hold real rules, bounds, tables,
 * and code samples without internal `{#SV-*}` fragments or `/docs/surveys/...` links.
 */
export function cleanManualSectionBody(rawBody) {
    const lines = String(rawBody || '').split('\n');
    const out = [];
    let fence = null;

    for (const line of lines) {
        const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
        if (fenceMatch) {
            const mark = fenceMatch[1][0];
            if (!fence) fence = mark;
            else if (fence === mark) fence = null;
            out.push(line);
            continue;
        }
        if (fence) {
            out.push(line);
            continue;
        }

        let cleaned = line
            .replace(/\{#SV-[0-9.]+\}/g, '')
            .replace(/\[([^\]]+)\]\(\/docs\/surveys[^)]*\)/g, '$1')
            .replace(/\[([^\]]+)\]\(\/docs\/([^)]+)\)/g, '[$1](https://posthog.com/docs/$2)')
            // Any other root-relative site link becomes absolute, so the skill works away from posthog.com.
            .replace(/(\]\()\/(?!\/)/g, '$1https://posthog.com/')
            .replace(/(\]:\s+)\/(?!\/)/g, '$1https://posthog.com/')
            .replace(/((?:href|src)=["'])\/(?!\/)/g, '$1https://posthog.com/');

        // Replace typography dashes and semicolons only outside inline code spans and entities.
        const parts = cleaned.split(/(`[^`]*`)/g);
        cleaned = parts
            .map((part, i) => {
                if (i % 2 === 1) return part;
                return part
                    .replace(/\u2014|\u2013/g, ', ')
                    .replace(/(?<!&[a-zA-Z0-9#]+);\s+/g, '. ')
                    .replace(/\s+,/g, ',');
            })
            .join('');

        out.push(cleaned);
    }

    return out.join('\n').trim();
}

/**
 * Load all 167 verified bound-prose section bodies from docs-manual/pages/surveys/*.mdx.
 */
export function loadSurveysManualSectionBodies() {
    const bodies = new Map();
    if (!DOCS_MANUAL_SURVEYS_DIR || !fs.existsSync(DOCS_MANUAL_SURVEYS_DIR)) return bodies;

    const files = fs
        .readdirSync(DOCS_MANUAL_SURVEYS_DIR)
        .filter(f => f.endsWith('.mdx'))
        .sort();

    for (const file of files) {
        const raw = fs.readFileSync(path.join(DOCS_MANUAL_SURVEYS_DIR, file), 'utf8');
        const lines = raw.split('\n');
        let fence = null;
        let currentCode = null;
        let currentTitle = null;
        let buf = [];

        const flush = () => {
            if (!currentCode) return;
            bodies.set(currentCode, {
                code: currentCode,
                title: currentTitle,
                file,
                body: cleanManualSectionBody(buf.join('\n')),
            });
            currentCode = null;
            currentTitle = null;
            buf = [];
        };

        for (const line of lines) {
            const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
            if (fenceMatch) {
                const mark = fenceMatch[1][0];
                if (!fence) fence = mark;
                else if (fence === mark) fence = null;
            }
            if (!fence) {
                const h2 = /^##\s+(.+?)\s*\{#(SV-\d+\.\d+)\}\s*$/.exec(line);
                if (h2) {
                    flush();
                    currentTitle = h2[1].trim();
                    currentCode = h2[2];
                    continue;
                }
                if (/^##\s+/.test(line)) {
                    flush();
                    continue;
                }
            }
            if (currentCode) buf.push(line);
        }
        flush();
    }

    return bodies;
}
