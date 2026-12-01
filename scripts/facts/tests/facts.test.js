import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
import path from 'node:path';
import {
    deriveSurface,
    validateRegistries,
    validateToolFacts,
    isMarketingPin,
    refusedPinReason,
} from '../validate.js';
import { sliceMdxSections, readHeadingSection } from '../mdx-sections.js';
import {
    extractInlineMentions,
    resolveSectionMentions,
} from '../mdx-mentions.js';
import { compileSkill } from '../compile-skill.js';
import { mergePublicTools } from '../registry.js';
import {
    PUBLIC_SURFACES_HELP,
    readReachReport,
    reachMetrics,
    normalizeSurfaceCode,
    computeSurfaceCoverage,
    computeFactCoverage,
    enrichBySurfaceRows,
    formatSurfaceCategoryBreakdown,
    formatSurfaceCoverageTooltip,
    rankTools,
    buildLeaderboard,
} from '../coverage-metrics.js';
import { requireSurfaces, sectionSurfaces, coverageRowsFromReach } from '../surfaces.js';

const BASE_REGISTRIES = {
    tools: [{ slug: 'surveys', code: 'SV', name: 'Surveys' }],
    surfaces: [
        'sdk:web',
        'sdk:node',
        'sdk:python',
        'sdk:react-native',
        'sdk:ios',
        'sdk:android',
        'sdk:flutter',
        'sdk:go',
        'sdk:rust',
        'sdk:kmp',
        'api',
        'mcp',
        'ui',
    ],
    tags: [
        'identity',
        'person-profiles',
        'cohorts',
        'feature-flags',
        'events',
        'webhooks',
        'localization',
        'ai',
        'privacy',
    ],
};

const BASE_REPOS = {
    posthog: { repo: 'PostHog/posthog', commit: 'd9a8c7184e837b57d94362a585cab11ffa66a951' },
    'posthog-js': { repo: 'PostHog/posthog-js', commit: '109d60bb133930a6f9c54a3205fc4aab8a19ec0f' },
    'posthog-flutter': { repo: 'PostHog/posthog-flutter', commit: 'd788d2cd6ee4eb3e57dad6adf7e8e856817efb4a' },
    'sdk-specs': { repo: 'PostHog/sdk-specs', commit: '96adaa788a27c765a2d54f3e4374ae5e94c204f0' },
};

function makeValidDoc() {
    return {
        version: 5,
        tool: {
            code: 'SV',
            slug: 'surveys',
            name: 'Surveys',
            docs_path: '/docs/surveys',
        },
        repos: BASE_REPOS,
        lifecycle: ['Install the SDK', 'Show the survey'],
        decisions: [
            {
                code: 'SV-D-01',
                title: 'Keep cross-SDK rules in one section',
                reason: 'Shared payload contract lives once with surface tags per SDK.',
            },
        ],
        chapters: [
            {
                code: 'SV-0',
                key: 'ch-prerequisites',
                title: 'Prerequisites',
                status: 'stable',
                prereqs: [],
                intro: 'Set up the project and SDK.',
                sections: [
                    {
                        code: 'SV-0.1',
                        key: 'install-sdk',
                        title: 'Install an SDK',
                        kind: 'action',
                        status: 'stable',
                        prereqs: [],
                        tags: [],
                        surfaces: ['sdk:flutter', 'sdk:web'],
                        summary: 'Initialize PostHog with surveys enabled.',
                        refs: [
                            {
                                repo: 'posthog-js',
                                path: 'packages/types/src/posthog-config.ts',
                                symbol: 'PostHogConfig.disable_surveys',
                                lines: [1710, 1710],
                                at: '355096c0e482',
                            },
                            {
                                repo: 'posthog-flutter',
                                path: 'posthog_flutter/lib/src/posthog_config.dart',
                                symbol: 'PostHogConfig.surveys',
                                lines: [285, 285],
                                at: 'abcdef123456',
                            },
                        ],
                    },
                ],
            },
            {
                code: 'SV-1',
                key: 'ch-targeting',
                title: 'Targeting',
                status: 'stable',
                prereqs: ['install-sdk'],
                intro: 'Target surveys to pages and people.',
                sections: [
                    {
                        code: 'SV-1.1',
                        key: 'people-targeting',
                        title: 'Target selected people',
                        kind: 'setting',
                        status: 'stable',
                        prereqs: ['install-sdk'],
                        tags: ['identity', 'cohorts'],
                        surfaces: ['api', 'sdk:web'],
                        summary: 'Filter survey eligibility with person properties and cohorts.',
                        refs: [
                            {
                                repo: 'posthog',
                                path: 'products/surveys/backend/api/survey.py',
                                symbol: 'SurveySerializerCreateUpdateOnly.validate',
                                lines: [100, 110],
                                at: '123456abcdef',
                            },
                            {
                                repo: 'posthog-js',
                                path: 'packages/browser/src/posthog-core.ts',
                                symbol: 'PostHog.identify',
                                lines: [400, 420],
                                at: 'fedcba654321',
                            },
                        ],
                    },
                ],
            },
        ],
        use_cases: [
            {
                code: 'UC-1',
                key: 'uc-target-people',
                goal: 'Show a survey only to identified users',
                home: 'people-targeting',
                path: ['install-sdk', 'people-targeting'],
            },
        ],
        coverage: [
            {
                id: 'sdk:posthog-flutter:surveys',
                surface: 'sdk:flutter',
                section: 'install-sdk',
            },
            {
                id: 'api:internalDesktop',
                surface: 'api',
                excluded: 'internal',
                note: 'Internal desktop endpoint outside public surveys.',
            },
        ],
    };
}

describe('deriveSurface', () => {
    it('maps every repo and unit kind deterministically', () => {
        expect(deriveSurface({ repo: 'posthog-ios', path: 'PostHog/Surveys/X.swift' })).toBe('sdk:ios');
        expect(deriveSurface({ repo: 'posthog-android', path: 'posthog-android/X.kt' })).toBe('sdk:android');
        expect(deriveSurface({ repo: 'posthog-flutter', path: 'posthog_flutter/lib/x.dart' })).toBe('sdk:flutter');
        expect(deriveSurface({ repo: 'posthog-python', path: 'posthog/client.py' })).toBe('sdk:python');
        expect(deriveSurface({ repo: 'posthog-js', path: 'packages/react-native/src/x.ts' })).toBe('sdk:react-native');
        expect(deriveSurface({ repo: 'posthog-js', path: 'packages/react-native-plugin/src/x.ts' })).toBe('sdk:react-native');
        expect(deriveSurface({ repo: 'posthog-js', path: 'packages/node/src/x.ts' })).toBe('sdk:node');
        expect(deriveSurface({ repo: 'posthog-js', path: 'packages/browser-common/src/x.ts' })).toBe('sdk:web');
        expect(deriveSurface({ repo: 'posthog', path: 'services/mcp/tools/surveys.ts', kind: 'mcp' })).toBe('mcp');
        expect(deriveSurface({ repo: 'posthog', path: 'frontend/src/scenes/surveys/SurveyEdit.tsx', kind: 'ui' })).toBe('ui');
        expect(deriveSurface({ repo: 'posthog', path: 'products/surveys/backend/api/survey.py', kind: 'api' })).toBe('api');
        expect(deriveSurface({ repo: 'posthog', path: 'x', kind: 'field' })).toBe('api');
        expect(deriveSurface({ repo: 'posthog-js', path: 'packages/browser/x.ts', kind: 'event' })).toBe('sdk:web');
    });

    it('never returns service, worker or spec, and never reads a surface from a posthog path', () => {
        expect(() => deriveSurface({ repo: 'posthog', path: 'nodejs/src/ingestion/enrich.ts' })).toThrow(/Cannot derive surface/);
        expect(() => deriveSurface({ repo: 'posthog', path: 'rust/hypercache-server/src/api/surveys.rs' })).toThrow(/Cannot derive surface/);
        expect(() => deriveSurface({ repo: 'posthog', path: 'posthog/tasks/x.py' })).toThrow(/Cannot derive surface/);
        expect(() => deriveSurface({ repo: 'posthog', path: 'frontend/src/a.tsx' })).toThrow(/Cannot derive surface/);
        expect(() => deriveSurface({ repo: 'sdk-specs', path: 'openspec/surveys.yml', kind: 'spec' })).toThrow(/Cannot derive surface/);
        expect(() => deriveSurface({ repo: 'posthog', path: 'x', kind: 'service' })).toThrow(/Cannot derive surface/);
        expect(() => deriveSurface({ repo: 'posthog', path: 'x', kind: 'worker' })).toThrow(/Cannot derive surface/);
    });
});

describe('validateRegistries', () => {
    it('accepts disjoint registries and rejects overlapping tags', () => {
        expect(() => validateRegistries(BASE_REGISTRIES)).not.toThrow();

        expect(() =>
            validateRegistries({ ...BASE_REGISTRIES, tags: ['surveys'] }),
        ).toThrow(/overlap/i);

        expect(() =>
            validateRegistries({ ...BASE_REGISTRIES, tags: ['sv'] }),
        ).toThrow(/overlap/i);

        expect(() =>
            validateRegistries({ ...BASE_REGISTRIES, tags: ['flutter'] }),
        ).toThrow(/overlap/i);

        expect(() =>
            validateRegistries({ ...BASE_REGISTRIES, tags: ['api'] }),
        ).toThrow(/overlap/i);

        expect(() =>
            validateRegistries({ ...BASE_REGISTRIES, tags: ['Bad_Tag'] }),
        ).toThrow(/kebab-case/i);
    });

    it('rejects the old products key with a rename message', () => {
        const { tools, ...rest } = BASE_REGISTRIES;
        expect(() => validateRegistries({ ...rest, products: tools })).toThrow(/"products" was renamed to "tools"/);
    });
});

describe('validateToolFacts', () => {
    it('passes on a clean 3-axis tool doc', () => {
        expect(validateToolFacts(makeValidDoc(), BASE_REGISTRIES)).toEqual({
            ok: true,
            errors: [],
        });
    });

    it('rejects all 8 cut legacy fields anywhere in the document', () => {
        for (const field of [
            'surface_kind',
            'surface_kinds',
            'client',
            'clients',
            'applies',
            'cross_tool',
            'names',
            'friction',
        ]) {
            const doc = makeValidDoc();
            if (['surface_kind', 'client'].includes(field)) {
                doc.chapters[0].sections[0].refs[0][field] = 'legacy';
            } else if (['surface_kinds', 'clients', 'applies', 'names'].includes(field)) {
                doc.chapters[0].sections[0][field] = [];
            } else {
                doc[field] = [];
            }
            const res = validateToolFacts(doc, BASE_REGISTRIES);
            expect(res.ok).toBe(false);
            expect(res.errors.some(e => e.includes(field))).toBe(true);
        }
    });

    it('rejects circular docs pins on section refs', () => {
        for (const badRef of [
            { repo: 'posthog-com', path: 'contents/docs/surveys/index.mdx', claim_type: 'marketing', quote: 'x' },
            { repo: 'posthog-com', path: 'contents/tutorials/survey-nps.md', claim_type: 'marketing', quote: 'x' },
            { repo: 'posthog', path: 'docs/onboarding/surveys/flutter.tsx', symbol: 'x', lines: [1, 1], at: 'abcdef123456' },
            { repo: 'posthog', path: 'contents/docs/surveys/setup.mdx', symbol: 'x', lines: [1, 1], at: 'abcdef123456' },
        ]) {
            const doc = makeValidDoc();
            doc.chapters[0].sections[0].refs.push(badRef);
            const res = validateToolFacts(doc, BASE_REGISTRIES);
            expect(res.ok).toBe(false);
            expect(res.errors.some(e => e.includes('Refused pin'))).toBe(true);
        }
    });

    it('allows marketing pins on posthog-com outside docs and tutorials', () => {
        const marketing = {
            kind: 'product',
            repo: 'posthog-com',
            path: 'src/hooks/productData/surveys.tsx',
            line: 186,
            claim_type: 'marketing',
            quote: 'Collect testimonials and qualitative signal',
        };
        expect(refusedPinReason(marketing)).toBe(null);
        expect(isMarketingPin(marketing)).toBe(true);
        expect(isMarketingPin({ repo: 'posthog', path: 'a.py', claim_type: 'marketing' })).toBe(false);

        const doc = makeValidDoc();
        doc.use_cases[0].evidence = [marketing];
        doc.repos['posthog-com'] = { repo: 'PostHog/posthog.com', commit: 'df6dfd15f13f31223ba3e00e1a267ffcf026d047' };
        expect(validateToolFacts(doc, BASE_REGISTRIES)).toEqual({ ok: true, errors: [] });
    });

    it('requires marketing pins to be labeled, quoted, symbol-free, and only on posthog-com', () => {
        const base = { repo: 'posthog-com', path: 'src/pages/surveys.tsx' };
        const cases = [
            [{ ...base, quote: 'x' }, 'must carry claim_type "marketing"'],
            [{ ...base, claim_type: 'marketing' }, 'needs a quote'],
            [{ ...base, claim_type: 'marketing', quote: 'x', symbol: 'fn' }, 'has no symbol'],
            [{ repo: 'posthog', path: 'a.py', claim_type: 'marketing', quote: 'x' }, 'valid only on a posthog-com pin'],
        ];
        for (const [ev, msg] of cases) {
            const doc = makeValidDoc();
            doc.use_cases[0].evidence = [ev];
            const res = validateToolFacts(doc, BASE_REGISTRIES);
            expect(res.ok).toBe(false);
            expect(res.errors.some(e => e.includes(msg))).toBe(true);
        }
    });

    it('rejects the old product key names with a rename hint', () => {
        const doc = makeValidDoc();
        doc.product = doc.tool;
        doc.chapters[0].sections[0].external_prereqs = [{ product: 'persons', need: 'x' }];
        const res = validateToolFacts(doc, BASE_REGISTRIES);
        expect(res.ok).toBe(false);
        expect(res.errors.some(e => e.includes('Renamed key "product"') && e.includes('use "tool"'))).toBe(true);
        expect(res.errors.filter(e => e.includes('Renamed key "product"')).length).toBe(2);

        const oldExclusion = makeValidDoc();
        oldExclusion.coverage[1].excluded = 'other-product';
        expect(validateToolFacts(oldExclusion, BASE_REGISTRIES).ok).toBe(false);

        const oldVersion = makeValidDoc();
        oldVersion.version = 4;
        expect(validateToolFacts(oldVersion, BASE_REGISTRIES).errors.some(e => e.includes('Expected version 5'))).toBe(true);
    });

    it('rejects unknown tags, cyclic prereqs, and bad coverage rows', () => {
        const badTag = makeValidDoc();
        badTag.chapters[1].sections[0].tags.push('not-a-tag');
        expect(validateToolFacts(badTag, BASE_REGISTRIES).ok).toBe(false);

        const cycle = makeValidDoc();
        cycle.chapters[0].sections[0].prereqs = ['people-targeting'];
        expect(validateToolFacts(cycle, BASE_REGISTRIES).ok).toBe(false);

        const shortNote = makeValidDoc();
        shortNote.coverage[1].note = 'too short';
        expect(validateToolFacts(shortNote, BASE_REGISTRIES).ok).toBe(false);

        const uncoveredDoc = makeValidDoc();
        uncoveredDoc.coverage.push({ id: 'api:newEndpoint', surface: 'api', uncovered: true });
        expect(validateToolFacts(uncoveredDoc, BASE_REGISTRIES).ok).toBe(true);
    });
});

describe('sliceMdxSections & readHeadingSection', () => {
    const sampleMdx = [
        '---',
        'title: Surveys',
        '---',
        '',
        '# Surveys',
        '',
        'Intro text.',
        '',
        '## Setup',
        '',
        '```ts',
        '# Not a heading inside fence',
        '## Also fenced',
        '```',
        '',
        '~~~md',
        '## Tilde fenced',
        '~~~',
        '',
        'Line with inline ```# not a fence``` code.',
        '',
        '### Substep',
        'Do X.',
        '',
        '## Targeting',
        'Use `PostHogConfig.surveys`.',
    ].join('\n');

    it('ignores frontmatter and fenced headings and slices until next <= heading', () => {
        const sections = sliceMdxSections(sampleMdx);
        expect(sections.map(s => [s.level, s.title, s.startLine, s.endLine])).toEqual([
            [1, 'Surveys', 5, 26],
            [2, 'Setup', 9, 23],
            [3, 'Substep', 22, 23],
            [2, 'Targeting', 25, 26],
        ]);
    });

    it('detects moved headings via normalized fallback', () => {
        const hit = readHeadingSection(sampleMdx, 'Targeting', 12);
        expect(hit.found).toBe(true);
        expect(hit.moved).toBe(true);
        expect(hit.startLine).toBe(25);
        expect(hit.text).toContain('PostHogConfig.surveys');
    });
});

describe('extractInlineMentions & resolveSectionMentions', () => {
    const symbolIndex = [
        {
            repo: 'posthog-flutter',
            path: 'posthog_flutter/lib/src/posthog_config.dart',
            symbol: 'PostHogConfig.surveys',
            sectionCode: 'SV-0.1',
        },
        {
            repo: 'posthog-js',
            path: 'packages/browser/src/posthog-core.ts',
            symbol: 'PostHog.identify',
            sectionCode: 'SV-1.1',
        },
        {
            repo: 'posthog-js',
            path: 'packages/core/src/config.ts',
            symbol: 'config',
            sectionCode: 'SV-0.1',
        },
        {
            repo: 'posthog-ios',
            path: 'PostHog/Surveys/PostHogSurveyIntegration.swift',
            symbol: 'sharedHelper',
            sectionCode: 'SV-1.1',
        },
        {
            repo: 'posthog-android',
            path: 'posthog-android/src/main/java/com/posthog/android/surveys/Helper.kt',
            symbol: 'sharedHelper',
            sectionCode: 'SV-1.1',
        },
    ];

    it('resolves qualified mentions, gates prose words by section owner, and refuses ambiguous ties', () => {
        const sections = [
            {
                title: 'Flutter setup',
                text: 'Set `PostHogConfig.surveys` and `config`.',
            },
            {
                title: 'Prose only',
                text: 'Check `config` and `sharedHelper` here.',
            },
            {
                title: 'Exact path cite',
                text: 'See `packages/browser/src/posthog-core.ts::PostHog::identify`.',
            },
        ];

        const rawFirst = extractInlineMentions(sections[0].text);
        expect(rawFirst.map(m => m.raw)).toEqual(['PostHogConfig.surveys', 'config']);

        const resolved = resolveSectionMentions(sections, symbolIndex);
        expect(resolved[0].matched.map(m => [m.mention, m.symbol, m.matchKind])).toEqual([
            ['PostHogConfig.surveys', 'PostHogConfig.surveys', 'qualified'],
        ]);
        expect(resolved[0].unbound).toContain('config');
        expect(resolved[1].matched).toEqual([]);
        expect(resolved[1].unbound).toEqual(['config', 'sharedHelper']);
        expect(resolved[2].matched.map(m => [m.symbol, m.matchKind])).toEqual([
            ['PostHog.identify', 'exact-path'],
        ]);
    });
});

describe('compileSkill', () => {
    const commandments = {
        commandments: {
            all: ['Always guard missing config cleanly.'],
            'sdk-install': ['Install with the package manager.'],
            flutter: ['Verify minSdk is 23 on Android.'],
        },
    };

    it('compiles a topological prerequisite closure filtered by tag and surface', () => {
        const doc = makeValidDoc();
        const skill = compileSkill({
            toolFacts: doc,
            commandments,
            id: 'surveys-identity',
            title: 'Surveys identity targeting',
            description: 'Target surveys using identified PostHog users.',
            selector: { tags: ['identity'], surface: 'sdk:web' },
        });
        expect(skill.sectionCodes).toEqual(['SV-0.1', 'SV-1.1']);
        expect(skill.markdown).toContain('name: surveys-identity');
        expect(skill.markdown).toContain('[SV-0.1]');
        expect(skill.markdown).toContain('[SV-1.1]');
        expect(skill.markdown).toContain('PostHog.identify');
        expect(skill.markdown).not.toContain('PostHogConfig.surveys');
        expect(skill.markdown).toContain('Always guard missing config cleanly.');
        expect(skill.markdown).not.toMatch(/[—–;]/);
    });

    it('pulls flutter commandments when surface is sdk:flutter', () => {
        const doc = makeValidDoc();
        const skill = compileSkill({
            toolFacts: doc,
            commandments: {
                commandments: {
                    ...commandments.commandments,
                    all: [{ 'A rule prefix': 'and its detail' }, ...commandments.commandments.all],
                },
            },
            id: 'surveys-flutter',
            title: 'Surveys for Flutter',
            description: 'Install and initialize PostHog Surveys in Flutter.',
            selector: { useCases: ['uc-target-people'], surface: 'sdk:flutter' },
        });
        expect(skill.markdown).toContain('Verify minSdk is 23 on Android.');
        expect(skill.markdown).toContain('PostHogConfig.surveys');
        expect(skill.markdown).not.toContain('[object Object]');
    });

    it('compiles Kestra-shaped bound-text skills when sections carry verified manual prose', () => {
        const doc = makeValidDoc();
        doc.chapters[0].sections[0].body = [
            'Shared install note.',
            '',
            '### posthog-js (web)',
            'Initialize web SDK with your project token.',
            '',
            '### posthog-flutter',
            'Ensure minSdkVersion is at least 23 on Android.',
        ].join('\n');
        doc.chapters[1].sections[0].surfaces = ['api', 'sdk:flutter', 'sdk:web'];
        doc.chapters[1].sections[0].body = 'Evaluates targeting flags after `identify()`. Must keep user id stable.';

        const skill = compileSkill({
            toolFacts: doc,
            commandments,
            id: 'uc-target-people',
            title: 'Show a survey only to identified users',
            description: 'Target surveys to identified people in Flutter apps.',
            selector: { useCases: ['uc-target-people'], surface: 'sdk:flutter' },
        });
        expect(skill.markdown).toContain('## When to use');
        expect(skill.markdown).toContain('## Workflow');
        expect(skill.markdown).toContain('Ensure minSdkVersion is at least 23 on Android.');
        expect(skill.markdown).toContain('Evaluates targeting flags after `identify()`. Must keep user id stable.');
        expect(skill.markdown).not.toContain('Initialize web SDK with your project token.');
        expect(skill.markdown).not.toMatch(/https:\/\/github\.com\/PostHog\/[^)\s]+\/blob\//);
        expect(skill.markdown).not.toContain('[SV-');
    });
});

describe('mergePublicTools', () => {
    it('copies the public list, keeps assigned codes, records the site commit', () => {
        const pub = {
            site: { repo: 'PostHog/posthog.com', commit: 'abc' },
            tools: [
                { slug: 'surveys', name: 'Surveys', docs_path: '/docs/surveys', status: 'unknown' },
                { slug: 'logs', name: 'Logs', docs_path: null, status: 'beta' },
            ],
        };
        const out = mergePublicTools(BASE_REGISTRIES, pub);
        expect(out.tools).toEqual([
            { slug: 'surveys', name: 'Surveys', code: 'SV', docs_path: '/docs/surveys', status: 'unknown' },
            { slug: 'logs', name: 'Logs', docs_path: null, status: 'beta' },
        ]);
        expect(out.tools_source.site_commit).toBe('abc');
        expect(() => validateRegistries(out)).not.toThrow();
        expect(() => mergePublicTools(BASE_REGISTRIES, { tools: [] })).toThrow(/not in the public tool list/);
    });
});

describe('coverage metrics', () => {
    it('ranks by Docs accuracy primary, then Public surfaces, then Unit coverage, with no-data tools last', () => {
        const m = pct => ({ covered: pct, total: 100, pct });
        const mk = (name, acc, surf, unit, hasData = true) => ({
            name,
            slug: name,
            hasData,
            accuracy: acc === null ? null : { pct: acc },
            surfaceCoverage: surf === null ? null : m(surf),
            docsCoverageByUnit: unit === null ? null : m(unit),
        });
        const ranked = rankTools([
            mk('nodata', null, null, null, false),
            mk('unmapped', null, null, null, true),
            mk('acc-low', 67, 100, 80),
            mk('acc-high', 89, 100, 60),
            mk('acc-tie-surf-low', 82, 75, 84),
            mk('acc-tie-surf-high-unit-low', 82, 100, 59),
            mk('acc-tie-surf-high-unit-high', 82, 100, 81),
        ]);
        expect(ranked.map(r => r.name)).toEqual([
            'acc-high',
            'acc-tie-surf-high-unit-high',
            'acc-tie-surf-high-unit-low',
            'acc-tie-surf-low',
            'acc-low',
            'unmapped',
            'nodata',
        ]);
    });

    it('normalizes surface codes deterministically across SDK and app surfaces', () => {
        expect(normalizeSurfaceCode('ui')).toBe('UI');
        expect(normalizeSurfaceCode('sdk:web')).toBe('WEB');
        expect(normalizeSurfaceCode('sdk:typescript')).toBe('TS');
        expect(normalizeSurfaceCode('sdk:node')).toBe('NODE');
        expect(normalizeSurfaceCode('sdk:python')).toBe('PY');
        expect(normalizeSurfaceCode('sdk:go')).toBe('GO');
        expect(normalizeSurfaceCode('sdk:rust')).toBe('RS');
        expect(normalizeSurfaceCode('sdk:ruby')).toBe('RB');
        expect(normalizeSurfaceCode('sdk:php')).toBe('PHP');
        expect(normalizeSurfaceCode('sdk:dotnet')).toBe('CS');
        expect(normalizeSurfaceCode('sdk:react-native')).toBe('RN');
        expect(normalizeSurfaceCode('sdk:ios')).toBe('IOS');
        expect(normalizeSurfaceCode('sdk:android')).toBe('AND');
        expect(normalizeSurfaceCode('sdk:flutter')).toBe('FLT');
        expect(normalizeSurfaceCode('sql')).toBe('SQL');
        expect(normalizeSurfaceCode('ALL')).toBeNull();
    });

    it('computes Public surfaces over invocable/navigable entry points (API endpoints, MCP tools, SDK methods, top-level UI scenes/settings) and excludes internal UI helpers', () => {
        const chapters = [
            {
                key: 'ch-1',
                sections: [
                    {
                        key: 'sec-a',
                        refs: [
                            { code: 'TR-UI-F-0001', surface: 'UI', repo: 'posthog', path: 'products/tracing/frontend/TracesScene.tsx', symbol: 'TracesScene', claim: 'Opens TracesScene' },
                            { code: 'TR-UI-F-0002', surface: 'UI', repo: 'posthog', path: 'products/tracing/frontend/tracesAlertFormLogic.ts', symbol: 'tracesAlertFormLogic', claim: 'Validates alert form' },
                            { code: 'TR-API-F-0001', surface: 'API', repo: 'posthog', path: 'products/tracing/backend/views.py', symbol: 'SpansViewSet.query', claim: 'POST /api/projects/{project_id}/spans/query/ runs query' },
                            { code: 'TR-API-F-0002', surface: 'API', repo: 'posthog', path: 'products/tracing/backend/views.py', symbol: 'SpansViewSet.error_counts', claim: 'Returns error counts' },
                            { code: 'TR-MCP-F-0001', surface: 'MCP', repo: 'posthog', path: 'products/tracing/mcp/tools.yaml', symbol: 'tools.apm-spans-count', claim: 'Counts spans' },
                            { code: 'TR-GO-F-0001', surface: 'GO', repo: 'posthog-go', path: 'otel/client.go', symbol: 'Client.StartSpan', claim: 'Starts Go span' },
                            { code: 'TR-RB-F-0001', surface: 'RB', repo: 'posthog-ruby', path: 'lib/posthog/otel.rb', symbol: 'PostHog.Rails.TracingHeaders.extract_header', claim: 'Extracts Ruby header' },
                        ],
                    },
                ],
            },
        ];
        const reach = {
            pins: { 'posthog-ruby': 'deadbeef' },
            surfaces: [{ surface: 'ui' }, { surface: 'api' }, { surface: 'mcp' }, { surface: 'sdk:go' }],
            units: [
                // Duplicate generated TS MCP tool must deduplicate cleanly with YAML `apm-spans-count`
                { id: 'posthog:services/mcp/src/tools/generated/tracing.ts#apmSpansCount', surface: 'mcp', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:services/mcp/src/tools/generated/tracing.ts#ApmSpansCountSchema', surface: 'mcp', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/tracing/mcp/tools.yaml#apm-attribute-breakdown', surface: 'mcp', outcome: 'mapped', coverage: 'uncovered' },
                // Top-level settings page counts under UI
                { id: 'posthog:products/tracing/frontend/settings/TracingRetentionSettings.tsx#TracingRetentionSettings', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                // Internal DRF hooks & internal UI sub-components (*Modal, *Panel, *Picker, *Drawer, *Form, *Tabs, *Editor) must NOT count
                { id: 'posthog:products/tracing/backend/views.py#SpansViewSet.safely_get_queryset', surface: 'api', outcome: 'mapped', coverage: 'covered' },
                { id: 'posthog:products/tracing/frontend/TracesScene.tsx#TracesBadgeIcon', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/tracing/frontend/DebugInfoPanel.tsx#DebugInfoPanel', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:frontend/src/scenes/surveys/BaseLanguagePicker.tsx#BaseLanguagePicker', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/logs/frontend/AddColumnForm.tsx#AddColumnForm', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/ai_observability/frontend/AddKeyModal.tsx#AddKeyModal', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/mcp_analytics/frontend/ActivityDrawer.tsx#ActivityDrawer', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/tracing/frontend/TracesAlertsTab.tsx#TracesAlertsTab', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:products/tracing/frontend/TracingSqlEditor.tsx#TracingSqlEditor', surface: 'ui', outcome: 'mapped', coverage: 'uncovered' },
            ],
            facts: [
                { id: 'sec-a#1', deweyCode: 'TR-UI-F-0001', repo: 'posthog', path: 'products/tracing/frontend/TracesScene.tsx', symbol: 'TracesScene', surfaces: ['ui'] },
                { id: 'sec-a#2', deweyCode: 'TR-UI-F-0002', repo: 'posthog', path: 'products/tracing/frontend/tracesAlertFormLogic.ts', symbol: 'tracesAlertFormLogic', surfaces: ['ui'] },
                { id: 'sec-a#3', deweyCode: 'TR-API-F-0001', repo: 'posthog', path: 'products/tracing/backend/views.py', symbol: 'SpansViewSet.query', surfaces: ['api'] },
                { id: 'sec-a#4', deweyCode: 'TR-API-F-0002', repo: 'posthog', path: 'products/tracing/backend/views.py', symbol: 'SpansViewSet.error_counts', surfaces: ['api'] },
                { id: 'sec-a#5', deweyCode: 'TR-MCP-F-0001', repo: 'posthog', path: 'products/tracing/mcp/tools.yaml', symbol: 'tools.apm-spans-count', surfaces: ['mcp'] },
                { id: 'sec-a#6', deweyCode: 'TR-GO-F-0001', repo: 'posthog-go', path: 'otel/client.go', symbol: 'Client.StartSpan', surfaces: ['sdk:go'] },
            ],
        };
        const docsmapPages = [
            {
                page: '/docs/tracing',
                live: true,
                pieces: [
                    { id: 'p1', state: 'fresh', facts: ['sec-a#1', 'sec-a#5'] },
                    { id: 'p2', state: 'stale', facts: ['sec-a#6'] },
                    { id: 'p3', state: 'contradicted', facts: ['sec-a#3'] },
                    { id: 'p4', state: 'unbound', facts: [] },
                ],
            },
        ];
        const sc = computeSurfaceCoverage({ reach, chapters, docsmapPages, docsMapped: true });
        expect(sc).toEqual({
            covered: 3,
            total: 8,
            pct: 38,
            byCategory: {
                API: { covered: 0, total: 2 },
                MCP: { covered: 1, total: 2 },
                UI: { covered: 1, total: 2 },
                SDK: { covered: 1, total: 2 },
            },
            uncoveredSample: [
                'POST /api/projects/{project_id}/spans/query/',
                'apm-attribute-breakdown',
                'TracingRetentionSettings',
                'PostHog.Rails.TracingHeaders.extract_header',
                'SpansViewSet.error_counts',
            ],
            coveredSurfaces: ['apm-spans-count', 'TracesScene', 'Client.StartSpan'],
            uncoveredSurfaces: [
                'POST /api/projects/{project_id}/spans/query/',
                'SpansViewSet.error_counts',
                'apm-attribute-breakdown',
                'TracingRetentionSettings',
                'PostHog.Rails.TracingHeaders.extract_header',
            ],
        });
        expect(formatSurfaceCategoryBreakdown({ API: { covered: 8, total: 19 }, MCP: { covered: 11, total: 12 }, UI: { covered: 2, total: 3 }, SDK: { covered: 0, total: 0 } })).toBe(
            'API 8/19 · MCP 11/12 · UI 2/3'
        );
        expect(formatSurfaceCoverageTooltip(sc)).toBe(
            `${PUBLIC_SURFACES_HELP} · API 0/2 · MCP 1/2 · UI 1/2 · SDK 1/2 · Uncovered (5): POST /api/projects/{project_id}/spans/query/, apm-attribute-breakdown, TracingRetentionSettings, PostHog.Rails.TracingHeaders.extract_header, SpansViewSet.error_counts`
        );

        const enriched = enrichBySurfaceRows(
            [
                { surface: 'ui', units: { total: 10, covered: 2, nearby: 4 } },
                { surface: 'api', units: { total: 8, covered: 1, nearby: 3 } },
                { surface: 'mcp', units: { total: 4, covered: 1, nearby: 1 } },
                { surface: 'sdk:go', units: { total: 3, covered: 2, nearby: 1 } },
                { surface: 'sdk:ruby', units: { total: 2, covered: 0, nearby: 0 } },
            ],
            { reach, chapters, docsmapPages, docsMapped: true }
        );
        expect(enriched.map(r => ({
            surface: r.surface,
            pub: `${r.publicSurfaces.covered}/${r.publicSurfaces.total}`,
            unit: `${r.unitCoverage.covered}/${r.unitCoverage.total} (${r.unitCoverage.pct}%)`,
            allCovered: r.uncoveredExamples.allCovered,
            examples: r.uncoveredExamples.items,
        }))).toEqual([
            { surface: 'ui', pub: '1/2', unit: '6/10 (60%)', allCovered: false, examples: ['TracingRetentionSettings'] },
            { surface: 'api', pub: '0/2', unit: '4/8 (50%)', allCovered: false, examples: ['POST /api/projects/{project_id}/spans/query/', 'SpansViewSet.error_counts'] },
            { surface: 'mcp', pub: '1/2', unit: '2/4 (50%)', allCovered: false, examples: ['apm-attribute-breakdown'] },
            { surface: 'sdk:go', pub: '1/1', unit: '3/3 (100%)', allCovered: true, examples: [] },
            { surface: 'sdk:ruby', pub: '0/1', unit: '0/2 (0%)', allCovered: false, examples: ['PostHog.Rails.TracingHeaders.extract_header'] },
        ]);
    });

    it('keeps indexed internal execution files (services, consumers, tasks, facades, async-functions, models, internal CdpApi RPCs) out of Public surfaces while counting public webhooks and backing Fact coverage', () => {
        const chapters = [
            {
                key: 'ch-wf',
                sections: [
                    {
                        key: 'sec-webhooks',
                        refs: [
                            {
                                id: 'sec-webhooks#1',
                                code: 'WF-API-F-0001',
                                surface: 'API',
                                repo: 'posthog',
                                path: 'nodejs/src/cdp/cdp-api.ts',
                                symbol: 'CdpApi.handleWebhook',
                                claim: 'POST /public/webhooks/:webhook_id returns 201 {"status":"queued"} when queued asynchronously',
                            },
                            {
                                id: 'sec-webhooks#2',
                                code: 'WF-API-F-0002',
                                surface: 'API',
                                repo: 'posthog',
                                path: 'nodejs/src/cdp/consumers/cdp-source-webhooks.consumer.ts',
                                symbol: 'CdpSourceWebhooksConsumer.getIdempotencyKey',
                                internal_execution: true,
                                claim: 'Webhook triggers deduplicate retries via Idempotency-Key header up to 255 characters',
                            },
                            {
                                id: 'sec-webhooks#3',
                                code: 'WF-API-F-0003',
                                surface: 'API',
                                repo: 'posthog',
                                path: 'nodejs/src/cdp/services/hogflows/hogflow-executor.service.ts',
                                symbol: 'HogFlowExecutorService.execute',
                                internal_execution: true,
                                claim: 'In-flight runs evaluate the latest published workflow step and call POST /api/projects/:team_id/workflow_steps/resume internally',
                            },
                            {
                                id: 'sec-webhooks#4',
                                code: 'WF-API-F-0004',
                                surface: 'API',
                                repo: 'posthog',
                                path: 'products/workflows/backend/presentation/views/hog_flow.py',
                                symbol: 'HogFlowViewSet.create',
                                claim: 'POST /api/projects/{project_id}/hog_flows/ creates a workflow',
                            },
                        ],
                    },
                ],
            },
        ];
        const reach = {
            surfaces: [{ surface: 'api' }, { surface: 'sdk:android' }],
            units: [
                { id: 'posthog:nodejs/src/cdp/cdp-api.ts#CdpApi.handleWebhook', surface: 'api', outcome: 'mapped', coverage: 'covered' },
                { id: 'posthog:nodejs/src/cdp/cdp-api.ts#CdpApi.postWorkflowStepResume', surface: 'api', outcome: 'mapped', coverage: 'uncovered', internalExecution: true },
                { id: 'posthog:nodejs/src/cdp/cdp-api.ts#CdpApi.postHogflowInvocation', surface: 'api', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:nodejs/src/cdp/consumers/cdp-source-webhooks.consumer.ts#CdpSourceWebhooksConsumer.getIdempotencyKey', surface: 'api', outcome: 'mapped', coverage: 'covered', internalExecution: true },
                { id: 'posthog:nodejs/src/cdp/services/hogflows/hogflow-executor.service.ts#HogFlowExecutorService.execute', surface: 'api', outcome: 'mapped', coverage: 'covered', internalExecution: true },
                { id: 'posthog:products/workflows/backend/services/email_sending_tier.py#EmailSendingTierView', surface: 'api', outcome: 'mapped', coverage: 'uncovered', internalExecution: true },
                { id: 'posthog:products/workflows/backend/presentation/views/hog_flow.py#HogFlowViewSet.create', surface: 'api', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog-android:posthog-android/src/main/java/com/posthog/android/PostHogAndroid.kt#PostHogAndroid.capturePushNotificationOpened', surface: 'sdk:android', outcome: 'mapped', coverage: 'covered' },
                { id: 'posthog-android:posthog/src/main/java/com/posthog/internal/PostHogPushSubscriptionManager.kt#PostHogPushSubscriptionManager.onReset', surface: 'sdk:android', outcome: 'mapped', coverage: 'covered', internalExecution: true },
            ],
            facts: [
                { id: 'sec-webhooks#1', deweyCode: 'WF-API-F-0001', repo: 'posthog', path: 'nodejs/src/cdp/cdp-api.ts', symbol: 'CdpApi.handleWebhook', surfaces: ['api'] },
                { id: 'sec-webhooks#2', deweyCode: 'WF-API-F-0002', repo: 'posthog', path: 'nodejs/src/cdp/consumers/cdp-source-webhooks.consumer.ts', symbol: 'CdpSourceWebhooksConsumer.getIdempotencyKey', surfaces: ['api'], internalExecution: true },
                { id: 'sec-webhooks#3', deweyCode: 'WF-API-F-0003', repo: 'posthog', path: 'nodejs/src/cdp/services/hogflows/hogflow-executor.service.ts', symbol: 'HogFlowExecutorService.execute', surfaces: ['api'], internalExecution: true },
                { id: 'sec-webhooks#4', deweyCode: 'WF-API-F-0004', repo: 'posthog', path: 'products/workflows/backend/presentation/views/hog_flow.py', symbol: 'HogFlowViewSet.create', surfaces: ['api'] },
            ],
        };
        const docsmapPages = [
            {
                page: '/docs/workflows/workflow-builder',
                live: true,
                pieces: [
                    { id: 'p1', state: 'fresh', facts: ['sec-webhooks#1', 'sec-webhooks#2', 'sec-webhooks#3'] },
                ],
            },
        ];
        const sc = computeSurfaceCoverage({ reach, chapters, docsmapPages, docsMapped: true });
        expect(sc).toEqual({
            covered: 2,
            total: 3,
            pct: 67,
            byCategory: {
                API: { covered: 1, total: 2 },
                MCP: { covered: 0, total: 0 },
                UI: { covered: 0, total: 0 },
                SDK: { covered: 1, total: 1 },
            },
            uncoveredSample: ['POST /api/projects/{project_id}/hog_flows/'],
            coveredSurfaces: ['POST /public/webhooks/:webhook_id', 'PostHogAndroid.capturePushNotificationOpened'],
            uncoveredSurfaces: ['POST /api/projects/{project_id}/hog_flows/'],
        });

        // Outward-behavior facts from internal execution files still count in Fact coverage (3 of 4 covered)
        const fc = computeFactCoverage({ reach, chapters, docsmapPages, docsMapped: true });
        expect(fc).toEqual({ covered: 3, cited: 3, decisionCovered: 0, total: 4, pct: 75 });
    });

    it('computes Fact coverage over unique F facts, deduplicating shared section refs and crediting editorial D decisions', () => {
        const codesDoc = {
            leaves: {
                'SV-UI-F-0001': 'f:ui:1',
                'SV-API-F-0002': 'f:api:2',
                'SV-WEB-F-0003': 'f:web:3',
                'SV-IOS-F-0004': 'f:ios:4',
                'SV-FLT-F-0005': 'f:flt:5',
                'SV-UI-P-01': 'p:ui:1',
                'SV-ALL-C-0001': 'c:all:1',
                'SV-API-D-01': 'd:api:1',
            },
            retired: {
                'SV-FLT-F-0005': 'retired-fact',
            },
        };
        const chapters = [
            {
                key: 'ch-1',
                sections: [
                    {
                        key: 'sec-1',
                        refs: [
                            { code: 'SV-UI-F-0001', surface: 'UI', claim: 'Shared UI fact' },
                            { code: 'SV-API-F-0002', surface: 'API', claim: 'API fact' },
                        ],
                    },
                    {
                        key: 'sec-2',
                        refs: [
                            // Duplicate Dewey code across sections must not inflate total or cited count
                            { code: 'SV-UI-F-0001', surface: 'UI', claim: 'Shared UI fact' },
                            { code: 'SV-WEB-F-0003', surface: 'WEB', claim: 'Web fact' },
                        ],
                    },
                ],
            },
        ];
        const docsmapPages = [
            {
                page: '/docs/surveys',
                live: true,
                pieces: [
                    { id: 'p1', state: 'fresh', facts: ['sec-1#1', 'sec-2#1'] },
                    { id: 'p2', state: 'contradicted', facts: ['sec-2#2'] },
                ],
            },
        ];
        const decisions = [
            { code: 'SV-API-D-01', title: 'Cover API fact via editorial decision', facts: ['SV-API-F-0002'] },
        ];
        // 4 live non-retired F facts (0001..0004); 0001 cited by fresh doc claim, 0002 covered by D decision, 0003 contradicted only, 0004 uncited.
        const fc = computeFactCoverage({ codesDoc, chapters, docsmapPages, decisions, docsMapped: true });
        expect(fc).toEqual({
            covered: 2,
            cited: 2,
            total: 4,
            pct: 50,
            decisionCovered: 1,
        });
    });

    it('builds one leaderboard row per registered tool; tools without metrics carry no numbers', () => {
        const rows = buildLeaderboard(
            [
                { slug: 'a', name: 'A', code: 'AA' },
                { slug: 'b', name: 'B' },
            ],
            { a: { docsCoverageByUnit: null, accuracy: { pct: 40 } } },
        );
        expect(rows.map(r => r.slug)).toEqual(['a', 'b']);
        expect(rows[1]).toEqual({ slug: 'b', name: 'B', code: null, docs_path: null, status: null, hasData: false });
    });
});

describe('reach report', () => {
    const goodReach = () => ({
        tool: 'demo',
        pins: {},
        basis: 'refs',
        totals: { inScopeLines: 1000, worthIndexingLines: 600, underTheHoodLines: 350, unreachedSinkLines: 50 },
        units: [
            { id: 'a', outcome: 'mapped' },
            { id: 'b', outcome: 'mapped' },
            { id: 'c', outcome: 'excluded' },
            { id: 'd', outcome: 'unconnected' },
            { id: 'e', outcome: 'unmapped' },
            { id: 'f', outcome: 'something-else' },
        ],
        coverage: { byUnit: { covered: 2, total: 5, pct: 40 }, byLines: { covered: 150, total: 600, pct: 25 } },
    });
    const withRoot = (reach, fn) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-'));
        try {
            if (reach !== undefined) {
                fs.mkdirSync(path.join(root, 'data'));
                fs.writeFileSync(path.join(root, 'data/demo.reach.json'), typeof reach === 'string' ? reach : JSON.stringify(reach));
            }
            return fn(root);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    };

    it('returns null when the file is missing', () => {
        expect(withRoot(undefined, root => readReachReport('demo', root))).toBeNull();
    });

    it('returns the parsed file when it is well formed, including a null coverage', () => {
        expect(withRoot(goodReach(), root => readReachReport('demo', root)).basis).toBe('refs');
        const noBindings = { ...goodReach(), coverage: null };
        expect(withRoot(noBindings, root => readReachReport('demo', root)).coverage).toBeNull();
    });

    it('names the missing field when the file lacks one', () => {
        const noTotal = goodReach();
        delete noTotal.totals.underTheHoodLines;
        expect(() => withRoot(noTotal, root => readReachReport('demo', root))).toThrow(/totals\.underTheHoodLines/);
        const noBasis = goodReach();
        delete noBasis.basis;
        expect(() => withRoot(noBasis, root => readReachReport('demo', root))).toThrow(/"basis"/);
        const noUnits = goodReach();
        delete noUnits.units;
        expect(() => withRoot(noUnits, root => readReachReport('demo', root))).toThrow(/"units"/);
        const noByLines = goodReach();
        delete noByLines.coverage.byLines;
        expect(() => withRoot(noByLines, root => readReachReport('demo', root))).toThrow(/coverage\.byLines/);
        const noCoverageKey = goodReach();
        delete noCoverageKey.coverage;
        expect(() => withRoot(noCoverageKey, root => readReachReport('demo', root))).toThrow(/"coverage"/);
    });

    it('rejects malformed JSON with a clear error', () => {
        expect(() => withRoot('{nope', root => readReachReport('demo', root))).toThrow(/not valid JSON/);
    });

    it('maps a reach report into the four coverage fields', () => {
        expect(reachMetrics(goodReach())).toEqual({
            docsCoverageByUnit: { covered: 2, total: 5, pct: 40 },
            docsCoverageByLines: { covered: 150, total: 600, pct: 25 },
            codeWorthIndexing: { lines: 600, inScopeLines: 1000, underTheHoodLines: 350, unreachedSinkLines: 50, basis: 'refs' },
            unitOutcomes: { mapped: 2, excluded: 1, unconnected: 1, unmapped: 2 },
            reachDetail: {
                weaklyReachedLines: null,
                boundaryRoots: null,
                bindings: null,
                byLinesBreakdown: null,
                byUnitBySymbol: null,
                byUnitByEdge: null,
            },
        });
    });

    it('carries the optional reach fields when present', () => {
        const r = goodReach();
        r.totals.weaklyReachedLines = 40;
        r.totals.boundaryRoots = 7;
        r.bindings = { total: 10, resolved: 8, onFact: 3, withoutFact: 5, unresolved: 2 };
        r.coverage.byLines.breakdown = { direct: 100, shared: 50 };
        r.coverage.byUnit.bySymbol = 1;
        r.coverage.byUnit.byEdge = 1;
        expect(withRoot(r, root => readReachReport('demo', root))).toBeTruthy();
        expect(reachMetrics(r).reachDetail).toEqual({
            weaklyReachedLines: 40,
            boundaryRoots: 7,
            bindings: { total: 10, resolved: 8, onFact: 3, withoutFact: 5, unresolved: 2 },
            byLinesBreakdown: { direct: 100, shared: 50 },
            byUnitBySymbol: 1,
            byUnitByEdge: 1,
        });
    });

    it('maps a missing reach report to nulls, and keeps the totals when coverage is null', () => {
        expect(reachMetrics(null)).toEqual({
            docsCoverageByUnit: null,
            docsCoverageByLines: null,
            codeWorthIndexing: null,
            unitOutcomes: null,
            reachDetail: null,
        });
        const partial = reachMetrics({ ...goodReach(), coverage: null });
        expect(partial.docsCoverageByUnit).toBeNull();
        expect(partial.docsCoverageByLines).toBeNull();
        expect(partial.codeWorthIndexing.lines).toBe(600);
    });
});

describe('surfaces come from the reach report', () => {
    const SURFACE_LIST = ['sdk:web', 'sdk:node', 'sdk:python', 'sdk:react-native', 'sdk:ios', 'sdk:android', 'sdk:flutter', 'sdk:go', 'sdk:rust', 'sdk:kmp', 'api', 'mcp', 'ui'];
    const withSurfaces = () => ({
        units: [
            { id: 'sdk:a', kind: 'sdk', surface: 'sdk:web', outcome: 'mapped', section: 's1' },
            { id: 'api:b', kind: 'api', surface: 'api', outcome: 'mapped', section: 's1' },
            { id: 'ui:c', kind: 'ui', surface: 'ui', outcome: 'unmapped', section: null },
            { id: 'sdk:d', kind: 'sdk', surface: 'sdk:ios', outcome: 'excluded', section: null },
            { id: 'spec:old', kind: 'spec', outcome: 'mapped', section: 's1' },
        ],
        facts: [{ section: 's2', repo: 'posthog', path: 'a.py', symbol: 'f', surfaces: ['mcp', 'api'] }],
        files: [{ repo: 'posthog', path: 'a.py', surfaces: [] }],
        surfaces: [{ surface: 'api', units: { total: 1, mapped: 1, unmapped: 0, unconnected: 0, covered: 0, excluded: 0 }, lines: { reached: 5, covered: 1 } }],
        reachedFromNoSurface: { lines: 3, topFiles: [] },
    });

    it('registry lists only the sdk flavors, api, mcp and ui', () => {
        const registries = yaml.load(fs.readFileSync(path.join(import.meta.dirname, '../../../facts/registries.yml'), 'utf8'));
        expect(registries.surfaces).toEqual(SURFACE_LIST);
        for (const bad of ['service', 'worker', 'spec']) {
            expect(() => validateRegistries({ ...BASE_REGISTRIES, surfaces: [...BASE_REGISTRIES.surfaces, bad] })).toThrow(/not a surface/);
        }
    });

    it('accepts a report with surface fields', () => {
        expect(() => requireSurfaces(withSurfaces())).not.toThrow();
    });

    it('fails with one clear message naming the missing field', () => {
        const noSurfaces = withSurfaces();
        delete noSurfaces.surfaces;
        expect(() => requireSurfaces(noSurfaces, 'surveys.reach.json')).toThrow(/surveys\.reach\.json is missing required field "surfaces"/);
        const noUnitSurface = withSurfaces();
        delete noUnitSurface.units[0].surface;
        expect(() => requireSurfaces(noUnitSurface)).toThrow(/units\[0\]\.surface/);
        const noFactSurfaces = withSurfaces();
        delete noFactSurfaces.facts[0].surfaces;
        expect(() => requireSurfaces(noFactSurfaces)).toThrow(/facts\[0\]\.surfaces/);
        const noRemainder = withSurfaces();
        delete noRemainder.reachedFromNoSurface;
        expect(() => requireSurfaces(noRemainder)).toThrow(/reachedFromNoSurface/);
        expect(() => requireSurfaces(null)).toThrow(/not found/);
    });

    it('with FACTS_DOCMAP_ROOT set the build runs in clean-run mode: a root without a reach report exits 0, a missing root exits 1', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nosurf-'));
        try {
            const run = dir =>
                spawnSync('node', [path.join(import.meta.dirname, '../build-surveys-mock.js')], {
                    env: { ...process.env, FACTS_DOCMAP_ROOT: dir, FACTS_CLEAN_OUT_DIR: path.join(root, 'out') },
                    encoding: 'utf8',
                });
            const res = run(root);
            expect(res.status).toBe(0);
            expect(res.stdout).toMatch(/missing: data\/surveys\.reach\.json/);
            expect(run(path.join(root, 'nope')).status).toBe(1);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('unit rows are the report units with their surface, spec units dropped', () => {
        const rows = coverageRowsFromReach(withSurfaces(), [{ id: 'sdk:d', excluded: 'internal', note: 'Internal only, not shown to users.' }]);
        expect(rows.map(r => r.id)).toEqual(['sdk:a', 'api:b', 'ui:c', 'sdk:d']);
        expect(rows.map(r => r.surface)).toEqual(['sdk:web', 'api', 'ui', 'sdk:ios']);
        expect(rows[0]).toMatchObject({ section: 's1' });
        expect(rows[2]).toMatchObject({ uncovered: true });
        expect(rows[3]).toMatchObject({ excluded: 'internal' });
    });

    it('a section surfaces are the mapped unit surfaces plus the surfaces of the facts its refs match', () => {
        const chapters = [
            {
                sections: [
                    { key: 's1', refs: [{ repo: 'posthog', path: 'none.py', symbol: 'x' }] },
                    { key: 's2', refs: [{ repo: 'posthog', path: 'a.py', symbol: 'f' }, { repo: 'posthog', path: 'a.py', symbol: 'other' }] },
                ],
            },
        ];
        const res = sectionSurfaces(chapters, withSurfaces());
        expect([...res.bySection.get('s1')].sort()).toEqual(['api', 'sdk:web']);
        expect([...res.bySection.get('s2')].sort()).toEqual(['api', 'mcp']);
        expect(res.refs).toBe(3);
        expect(res.withoutFact).toBe(2);
    });
});

describe('PR #23040 triage surface visibility, confirmed_action dedup, Elixir SDK, and flag-gated separation', () => {
    it('excludes private/internal SDK helpers, Go MarshalJSON, iOS swizzling, and RN native plugin hooks while counting Elixir SDK and deduplicating confirmed_action MCP tools', () => {
        const reach = {
            basis: 'docsmap',
            units: [
                // Public TS vs private TS helper
                { id: 'posthog-js:packages/node/src/emails/emails.ts#EmailSender.send', surface: 'sdk:typescript', outcome: 'mapped', coverage: 'covered', visibility: 'public' },
                { id: 'posthog-js:packages/node/src/emails/emails.ts#EmailSender.setPreferencesUntracked', surface: 'sdk:typescript', outcome: 'mapped', coverage: 'uncovered', visibility: 'private' },
                // Public C# interface vs internal C# helper
                { id: 'posthog-dotnet:src/PostHog/Emails/IPostHogEmails.cs#IPostHogEmails.SendAsync', surface: 'sdk:dotnet', outcome: 'mapped', coverage: 'covered', visibility: 'public' },
                { id: 'posthog-dotnet:src/PostHog/Emails/EmailSender.cs#EmailSender.IsVisibleAscii', surface: 'sdk:dotnet', outcome: 'mapped', coverage: 'uncovered', visibility: 'internal' },
                // Go public Send vs MarshalJSON stdlib interface method
                { id: 'posthog-go:emails.go#EmailsClient.Send', surface: 'sdk:go', outcome: 'mapped', coverage: 'covered', visibility: 'public' },
                { id: 'posthog-go:emails.go#EmailTracking.MarshalJSON', surface: 'sdk:go', outcome: 'mapped', coverage: 'uncovered', visibility: 'public' },
                // iOS public vs swizzled method
                { id: 'posthog-ios:PostHog/PostHogSDK.swift#PostHogSDK.capturePushNotificationOpened', surface: 'sdk:ios', outcome: 'mapped', coverage: 'covered', visibility: 'public' },
                { id: 'posthog-ios:PostHog/PushNotifications/Swizzle.swift#NSObject.ph_swizzled_application', surface: 'sdk:ios', outcome: 'mapped', coverage: 'uncovered' },
                // RN native plugin module excluded from publicSurfaces
                { id: 'posthog-js:packages/react-native-plugin/android/src/main/java/com/posthogreactnativeplugin/PosthogReactNativePluginModule.kt#PosthogReactNativePluginModule.setup', surface: 'sdk:react-native', outcome: 'mapped', coverage: 'uncovered' },
                // Elixir 3-part module method (`sdk:elixir` -> `EX`)
                { id: 'posthog-elixir:lib/posthog/emails.ex#PostHog.Emails.send', surface: 'sdk:elixir', outcome: 'mapped', coverage: 'covered', visibility: 'public' },
                { id: 'posthog-elixir:lib/posthog/emails.ex#PostHog.Emails.do_request', surface: 'sdk:elixir', outcome: 'mapped', coverage: 'uncovered', visibility: 'private' },
                // MCP confirmed_action: unexpanded + canonical -prepare / -execute
                { id: 'posthog:products/workflows/mcp/tools.yaml#workflows-send-email-template', surface: 'mcp', outcome: 'mapped', coverage: 'uncovered' },
                { id: 'posthog:services/mcp/src/tools/generated/workflows.ts#workflowsSendEmailTemplatePrepare', surface: 'mcp', outcome: 'mapped', coverage: 'covered' },
                { id: 'posthog:services/mcp/src/tools/generated/workflows.ts#workflowsSendEmailTemplateExecute', surface: 'mcp', outcome: 'mapped', coverage: 'uncovered' },
            ],
            facts: [],
        };

        expect(normalizeSurfaceCode('sdk:elixir')).toBe('EX');
        const sc = computeSurfaceCoverage({ reach, chapters: [], docsMapped: true });
        expect(sc.coveredSurfaces.sort()).toEqual([
            'EmailSender.send',
            'EmailsClient.Send',
            'IPostHogEmails.SendAsync',
            'PostHog.Emails.send',
            'PostHogSDK.capturePushNotificationOpened',
            'workflows-send-email-template-prepare',
        ]);
        expect(sc.uncoveredSurfaces).toEqual(['workflows-send-email-template-execute']);
    });

    it('separates feature-flagged surfaces from GA Public surfaces denominators while keeping flagGated inspectable', () => {
        const reach = {
            basis: 'docsmap',
            units: [
                { id: 'posthog:products/workflows/backend/presentation/views/hog_flow.py#HogFlowViewSet.list', surface: 'api', outcome: 'mapped', coverage: 'covered' },
                { id: 'posthog:products/workflows/backend/presentation/views/hog_flow.py#HogFlowViewSet.create', surface: 'api', outcome: 'mapped', coverage: 'uncovered' },
                {
                    id: 'posthog:products/messaging/backend/presentation/views/workflow_email_log.py#WorkflowEmailLogViewSet.activity',
                    surface: 'api',
                    outcome: 'mapped',
                    coverage: 'uncovered',
                    featureFlag: 'workflows-email-activity',
                },
                {
                    id: 'posthog:products/messaging/mcp/tools.yaml#suppressions-bulk-add',
                    surface: 'mcp',
                    outcome: 'mapped',
                    coverage: 'uncovered',
                    featureFlag: 'workflows-bulk-suppressions-mcp',
                },
                {
                    id: 'posthog:products/workflows/mcp/tools.yaml#workflows-list',
                    surface: 'mcp',
                    outcome: 'mapped',
                    coverage: 'covered',
                },
            ],
            facts: [],
        };

        const sc = computeSurfaceCoverage({ reach, chapters: [], docsMapped: true });
        // GA denominator: 2 covered (`HogFlowViewSet.list`, `workflows-list`) / 3 total (+ `HogFlowViewSet.create`) = 67%
        expect(sc.covered).toBe(2);
        expect(sc.total).toBe(3);
        expect(sc.pct).toBe(67);
        expect(sc.uncoveredSurfaces).toEqual(['HogFlowViewSet.create']);
        expect(sc.flagGated).toEqual({
            covered: 0,
            total: 2,
            pct: 0,
            surfaces: [
                {
                    label: 'WorkflowEmailLogViewSet.activity',
                    category: 'API',
                    surface: 'API',
                    featureFlag: 'workflows-email-activity',
                    covered: false,
                },
                {
                    label: 'suppressions-bulk-add',
                    category: 'MCP',
                    surface: 'MCP',
                    featureFlag: 'workflows-bulk-suppressions-mcp',
                    covered: false,
                },
            ],
        });

        const bySurf = enrichBySurfaceRows(
            [
                { surface: 'api', units: { total: 3, covered: 1, nearby: 0 } },
                { surface: 'mcp', units: { total: 2, covered: 1, nearby: 0 } },
            ],
            { reach, chapters: [], docsMapped: true }
        );
        expect(bySurf[0].publicSurfaces).toEqual({ covered: 1, total: 2, pct: 50 });
        expect(bySurf[0].uncoveredExamples.items).toEqual(['HogFlowViewSet.create']);
        expect(bySurf[0].flagGatedSurfaces).toEqual({
            covered: 0,
            total: 1,
            items: [{ label: 'WorkflowEmailLogViewSet.activity', featureFlag: 'workflows-email-activity', covered: false }],
        });
        expect(bySurf[1].publicSurfaces).toEqual({ covered: 1, total: 1, pct: 100 });
        expect(bySurf[1].flagGatedSurfaces.items[0]).toMatchObject({
            label: 'suppressions-bulk-add',
            featureFlag: 'workflows-bulk-suppressions-mcp',
        });
    });
});
