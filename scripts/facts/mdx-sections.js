// Adapted from Graphify-Labs/graphify sections.py (Apache-2.0).

const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const ATX_HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
const ATX_CLOSING_RE = /(?:^|[ \t]+)#+[ \t]*$/;

function fenceOpen(line) {
    const m = FENCE_RE.exec(line);
    if (!m) return null;
    const ch = m[1][0];
    if (ch === '`' && m[2].includes('`')) return null;
    return { ch, len: m[1].length };
}

function fenceCloses(line, fence) {
    const trimmed = line.trim();
    const closeRe = new RegExp(`^${fence.ch}{${fence.len},}\\s*$`);
    return closeRe.test(trimmed);
}

function splitFrontmatter(lines) {
    if (!lines.length || lines[0].trim() !== '---') return 0;
    for (let i = 1; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (trimmed === '---' || trimmed === '...') return i + 1;
    }
    return 0;
}

export function normalizeHeading(title) {
    return String(title || '')
        .replace(/[`*_[\]]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/**
 * Slice an MDX or Markdown file into heading-scoped sections without storing end lines.
 */
export function sliceMdxSections(rawText) {
    const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
    const bodyStart = splitFrontmatter(lines);
    const headings = [];
    let fence = null;

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (fence) {
            if (fenceCloses(line, fence)) fence = null;
            continue;
        }
        const opened = fenceOpen(line);
        if (opened) {
            fence = opened;
            continue;
        }
        if (i < bodyStart) continue;

        const m = ATX_HEADING_RE.exec(line);
        if (!m) continue;
        const title = m[2].trim().replace(ATX_CLOSING_RE, '').trim();
        if (!title) continue;
        headings.push({
            startLine: i + 1,
            level: m[1].length,
            title,
        });
    }

    return headings.map((h, idx) => {
        let endLine = lines.length;
        for (let j = idx + 1; j < headings.length; j += 1) {
            if (headings[j].level <= h.level) {
                endLine = headings[j].startLine - 1;
                break;
            }
        }
        while (endLine > h.startLine && !lines[endLine - 1].trim()) {
            endLine -= 1;
        }
        return {
            level: h.level,
            title: h.title,
            startLine: h.startLine,
            endLine,
            text: lines.slice(h.startLine - 1, endLine).join('\n'),
        };
    });
}

/**
 * Locate one Markdown heading section dynamically and flag whether its line moved.
 */
export function readHeadingSection(rawText, headingTitle, recordedLine = 0) {
    const sections = sliceMdxSections(rawText);
    const target = normalizeHeading(headingTitle);
    const matches = sections.filter(
        s => s.title === headingTitle || normalizeHeading(s.title) === target,
    );
    const exact = matches.find(s => s.startLine === recordedLine);
    const hit = exact || (matches.length === 1 ? matches[0] : null);
    if (!hit) return { found: false, moved: false };
    return {
        found: true,
        moved: recordedLine > 0 && hit.startLine !== recordedLine,
        ...hit,
    };
}
