import { deriveSdkFlavor } from './validate.js';

const SURFACE_COMMANDMENT_TAGS = {
    'sdk:web': ['sdk-install', 'javascript', 'javascript_web'],
    'sdk:node': ['sdk-install', 'javascript', 'javascript_node'],
    'sdk:python': ['sdk-install', 'python'],
    'sdk:react-native': ['sdk-install', 'react-native'],
    'sdk:ios': ['sdk-install', 'ios', 'swift'],
    'sdk:android': ['sdk-install', 'android'],
    'sdk:flutter': ['sdk-install', 'flutter'],
    'sdk:go': ['sdk-install', 'go'],
    'sdk:rust': ['sdk-install', 'rust'],
    'sdk:kmp': ['sdk-install', 'kmp'],
};

const SDK_SUBSECTION_PATTERNS = [
    ['sdk:web', /^posthog-js(?:\s|\(|$)|^web\b/i],
    ['sdk:react-native', /^(?:posthog-)?react[\s-]+native\b/i],
    ['sdk:ios', /^(?:posthog-)?ios\b/i],
    ['sdk:android', /^(?:posthog-)?android\b/i],
    ['sdk:flutter', /^(?:posthog[_-])?flutter\b/i],
];

function sanitizeProse(text) {
    return String(text || '')
        .replace(/\u2014|\u2013/g, ', ')
        .replace(/;\s*/g, '. ')
        .replace(/\s+,/g, ',')
        .replace(/\s+/g, ' ')
        .trim();
}

function ruleToText(rule) {
    if (typeof rule === 'string') return rule;
    if (rule && typeof rule === 'object') {
        return Object.entries(rule)
            .map(([k, v]) => `${k}, ${v}`)
            .join('. ');
    }
    return String(rule ?? '');
}

function resolveCommandments(surface, tags, commandmentsDoc) {
    const map = commandmentsDoc?.commandments || {};
    const wanted = new Set(['all']);
    for (const t of SURFACE_COMMANDMENT_TAGS[surface] || []) wanted.add(t);
    for (const t of tags || []) wanted.add(t);

    const out = [];
    const seen = new Set();
    for (const key of wanted) {
        for (const rule of map[key] || []) {
            const text = sanitizeProse(ruleToText(rule));
            if (text && !seen.has(text)) {
                seen.add(text);
                out.push({ tag: key, text });
            }
        }
    }
    return out;
}

function detectSdkSurface(headingTitle) {
    for (const [surf, re] of SDK_SUBSECTION_PATTERNS) {
        if (re.test(headingTitle.trim())) return surf;
    }
    return null;
}

/**
 * Filter bound section prose by surface when an SDK surface is targeted, and condense
 * the giant SDK-install matrix inside non-install skills so Kestra-style skills stay focused.
 */
function sliceBodyForSurface(body, surface, { condenseInstall = false } = {}) {
    const lines = String(body || '').split('\n');
    const chunks = [];
    let current = { heading: null, lines: [] };
    let fence = null;

    for (const line of lines) {
        const fm = /^\s*(`{3,}|~{3,})/.exec(line);
        if (fm) {
            const mark = fm[1][0];
            if (!fence) fence = mark;
            else if (fence === mark) fence = null;
        }
        if (!fence) {
            const h3 = /^###\s+(.+?)\s*$/.exec(line);
            if (h3) {
                chunks.push(current);
                current = { heading: h3[1].trim(), lines: [] };
                continue;
            }
        }
        current.lines.push(line);
    }
    chunks.push(current);

    const targetIsSdk = Boolean(surface && surface.startsWith('sdk:'));
    const kept = [];

    for (const ch of chunks) {
        if (!ch.heading) {
            const text = ch.lines.join('\n').trim();
            if (text) kept.push(text);
            continue;
        }

        const sdkSurf = detectSdkSurface(ch.heading);
        if (targetIsSdk && sdkSurf && sdkSurf !== surface) continue;
        if (condenseInstall && !targetIsSdk && sdkSurf) continue;

        const blockBody = ch.lines.join('\n').trim();
        // Demote inner H3/H4 headings by one level so section headings sit cleanly at H3.
        const adjustedBody = blockBody.replace(/^(#{3,4})\s+/gm, (_, hashes) => `${hashes}# `);
        kept.push(`#### ${ch.heading}${adjustedBody ? `\n\n${adjustedBody}` : ''}`);
    }

    return kept.join('\n\n').trim();
}

/**
 * Compile a deterministic Agent-Skills SKILL.md slice from Tool Facts,
 * walking topological prerequisites and filtering by use cases, tags, and surface.
 */
export function compileSkill({
    toolFacts,
    commandments,
    id,
    title,
    description,
    selector = {},
}) {
    const sectionByKey = new Map();
    const orderIndex = new Map();
    let idx = 0;

    for (const ch of toolFacts.chapters || []) {
        for (const sec of ch.sections || []) {
            sectionByKey.set(sec.key, { ...sec, chapterCode: ch.code, chapterTitle: ch.title });
            orderIndex.set(sec.key, idx++);
        }
    }

    const seedKeys = new Set();
    const ucSeedKeys = new Set();
    const matchedUseCases = [];
    const wantedUcs = new Set(selector.useCases || []);
    const wantedTags = new Set(selector.tags || []);
    const wantedSections = new Set(selector.sections || []);

    if (wantedUcs.size) {
        for (const uc of toolFacts.use_cases || []) {
            if (wantedUcs.has(uc.key) || wantedUcs.has(uc.code)) {
                matchedUseCases.push(uc);
                for (const key of uc.path || []) {
                    seedKeys.add(key);
                    ucSeedKeys.add(key);
                }
            }
        }
    }

    for (const key of wantedSections) {
        if (sectionByKey.has(key)) seedKeys.add(key);
    }

    if (wantedTags.size) {
        for (const sec of sectionByKey.values()) {
            if ((sec.tags || []).some(t => wantedTags.has(t))) {
                seedKeys.add(sec.key);
            }
        }
    }

    if (!wantedUcs.size && !wantedTags.size && !wantedSections.size) {
        for (const key of sectionByKey.keys()) seedKeys.add(key);
    }

    const surface = selector.surface || null;
    const filteredSeeds = [...seedKeys].filter(key => {
        if (!surface) return true;
        const sec = sectionByKey.get(key);
        if (!sec) return false;
        if ((sec.surfaces || []).includes(surface) || (sec.prereqs || []).length === 0) return true;
        const hasSdkSurface = (sec.surfaces || []).some(s => s.startsWith('sdk:'));
        return ucSeedKeys.has(key) && !hasSdkSurface;
    });

    // Preserve use-case step order when compiling a single use-case workflow, else canonical graph order.
    const ucPathOrder =
        matchedUseCases.length === 1 && !wantedSections.size ? matchedUseCases[0].path || [] : null;
    const seedsSorted = [...new Set(filteredSeeds)].sort((a, b) => {
        if (ucPathOrder) {
            const ia = ucPathOrder.indexOf(a);
            const ib = ucPathOrder.indexOf(b);
            if (ia >= 0 && ib >= 0) return ia - ib;
        }
        return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0);
    });

    const ordered = [];
    const visited = new Set();
    const visiting = new Set();
    const visit = key => {
        if (visited.has(key) || visiting.has(key)) return;
        const sec = sectionByKey.get(key);
        if (!sec) return;
        visiting.add(key);
        for (const dep of sec.prereqs || []) visit(dep);
        visiting.delete(key);
        visited.add(key);
        ordered.push(sec);
    };

    for (const key of seedsSorted) visit(key);

    const prereqKeys = new Set();
    for (const sec of ordered) {
        for (const dep of sec.prereqs || []) prereqKeys.add(dep);
    }

    const prereqSections = ordered.filter(s => prereqKeys.has(s.key) && !filteredSeeds.includes(s.key));
    const coreSections = ordered.filter(s => !prereqSections.includes(s));

    const appliedCommandments = resolveCommandments(surface, selector.tags, commandments);
    const hasBoundProse = ordered.some(s => typeof s.body === 'string' && s.body.trim().length > 0);

    // Kestra-shaped bound-text compilation whenever real manual prose is present.
    if (hasBoundProse) {
        const isSingleInstallProcedure =
            coreSections.length === 1 && coreSections[0].key === 'install-sdk' && prereqSections.length === 0;
        const lines = [
            '---',
            `name: ${id}`,
            `description: ${sanitizeProse(description)}`,
            '---',
            '',
            `# ${sanitizeProse(title)}`,
            '',
            sanitizeProse(description),
            '',
            '## When to use',
            '',
        ];

        if (matchedUseCases.length) {
            for (const uc of matchedUseCases) {
                lines.push(`- ${sanitizeProse(uc.goal)}`);
            }
        } else if (wantedTags.size) {
            lines.push(`- Working on ${[...wantedTags].join(', ')} behavior, limits, or properties in ${toolFacts.tool.name}.`);
        } else if (coreSections.length === 1) {
            lines.push(`- Performing: ${sanitizeProse(coreSections[0].title)}.`);
        } else {
            lines.push(`- Building, configuring, or debugging ${toolFacts.tool.name} across PostHog surfaces.`);
        }

        if (toolFacts.lifecycle?.length && selector.includeLifecycle) {
            lines.push('', '## Tool lifecycle', '', toolFacts.lifecycle.join(' -> '));
        }

        const formatBoundSection = (sec, headingPrefix = '') => {
            const text = sliceBodyForSurface(sec.body || sec.summary, surface, {
                condenseInstall: sec.key === 'install-sdk' && !isSingleInstallProcedure,
            });
            lines.push(`### ${headingPrefix}${sanitizeProse(sec.title)}`, '', text || sanitizeProse(sec.summary), '');
        };

        if (prereqSections.length) {
            lines.push('', '## Prerequisites', '');
            for (const sec of prereqSections) formatBoundSection(sec);
        }

        const mainHeading = selector.mainHeading || (matchedUseCases.length || coreSections.length === 1 ? 'Workflow' : 'Rules and bounds');
        lines.push('', `## ${mainHeading}`, '');

        // Keep step order when compiling a use-case workflow.
        const coreOrdered =
            matchedUseCases.length === 1
                ? (matchedUseCases[0].path || [])
                      .map(k => coreSections.find(s => s.key === k))
                      .filter(Boolean)
                      .concat(coreSections.filter(s => !(matchedUseCases[0].path || []).includes(s.key)))
                : coreSections;

        coreOrdered.forEach((sec, i) => {
            const stepPrefix = matchedUseCases.length === 1 ? `Step ${i + 1}: ` : '';
            formatBoundSection(sec, stepPrefix);
        });

        if (appliedCommandments.length) {
            lines.push('## Guardrails', '');
            for (const c of appliedCommandments) {
                lines.push(`- ${c.text}`);
            }
            lines.push('');
        }

        return {
            id,
            sectionCodes: ordered.map(s => s.code),
            prerequisiteCodes: prereqSections.map(s => s.code),
            surface,
            tags: selector.tags || [],
            commandments: appliedCommandments,
            markdown: `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`,
        };
    }

    // Minimal fixture fallback for unit tests without section body text.
    const lines = [
        '---',
        `name: ${id}`,
        `description: ${sanitizeProse(description)}`,
        '---',
        '',
        `# ${title}`,
        '',
        `Compiled deterministically from [${toolFacts.tool.code}] ${toolFacts.tool.name} facts.`,
    ];

    const scopeParts = [];
    if (selector.useCases?.length) scopeParts.push(`use cases: ${selector.useCases.join(', ')}`);
    if (selector.tags?.length) scopeParts.push(`tags: ${selector.tags.join(', ')}`);
    if (surface) scopeParts.push(`surface: ${surface}`);
    if (scopeParts.length) lines.push('', `Selector: ${scopeParts.join(' | ')}.`);

    const renderSection = sec => {
        const refs = (sec.refs || []).filter(r => {
            if (!surface) return true;
            return deriveSdkFlavor(r) === surface;
        });
        const refsToShow = refs.length ? refs : (sec.refs || []).slice(0, 3);
        const tagText = (sec.tags || []).length ? ` Tags: ${(sec.tags || []).join(', ')}.` : '';
        lines.push(`- **[${sec.code}] ${sanitizeProse(sec.title)}.** ${sanitizeProse(sec.summary)}${tagText}`);
        for (const ref of refsToShow.slice(0, 4)) {
            const loc = ref.lines ? `L${ref.lines[0]}` : 'pinned';
            const sym = ref.symbol ? ` (${ref.symbol})` : '';
            lines.push(`  - Source: \`${ref.repo}:${ref.path}\`${sym} at \`${loc}\``);
        }
    };

    if (prereqSections.length) {
        lines.push('', '## Prerequisites', '');
        prereqSections.forEach(renderSection);
    }

    lines.push('', '## Implementation facts', '');
    coreSections.forEach(renderSection);

    if (appliedCommandments.length) {
        lines.push('', '## Guardrails', '');
        for (const c of appliedCommandments) {
            lines.push(`- **${c.tag}.** ${c.text}`);
        }
    }

    lines.push('');

    return {
        id,
        sectionCodes: ordered.map(s => s.code),
        prerequisiteCodes: prereqSections.map(s => s.code),
        surface,
        tags: selector.tags || [],
        commandments: appliedCommandments,
        markdown: lines.join('\n'),
    };
}
