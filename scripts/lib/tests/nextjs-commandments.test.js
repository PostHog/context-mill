import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import yaml from 'js-yaml';

import { collectCommandments, expandSkillGroups, loadSkillsConfig } from '../skill-generator.js';

const CONFIG_DIR = join(process.cwd(), 'context');
const commandmentsConfig = yaml.load(readFileSync(join(CONFIG_DIR, 'commandments.yaml'), 'utf8'));
const skills = expandSkillGroups(loadSkillsConfig(CONFIG_DIR), CONFIG_DIR);

const EXPECTED_CORE_NEXTJS_SKILL_IDS = [
    'integration-nextjs-app-router',
    'integration-nextjs-pages-router',
    'feature-flags-nextjs',
    'error-tracking-nextjs',
    'error-tracking-upload-source-maps-nextjs',
    'logs-nextjs',
    'tracing-nextjs',
];

const nextjsSkills = skills.filter((s) => s.tags.includes('nextjs'));

function getSkill(skillId) {
    const skill = skills.find((s) => s.id === skillId);
    expect(skill, `Expected skill "${skillId}" to exist`).toBeDefined();
    return skill;
}

function getRulesForSkill(skill) {
    return collectCommandments(skill.tags, commandmentsConfig);
}

function assertMatchedRules(rules, pattern, assertions, label) {
    const matched = rules.filter((rule) => pattern.test(rule));
    expect(matched.length, `Expected at least one rule matching ${label}`).toBeGreaterThan(0);
    for (const rule of matched) {
        assertions(rule);
    }
}

describe('Next.js commandments consistency', () => {
    it('discovers all expected core Next.js skills', () => {
        const discoveredIds = nextjsSkills.map((s) => s.id);
        for (const expectedId of EXPECTED_CORE_NEXTJS_SKILL_IDS) {
            expect(discoveredIds).toContain(expectedId);
        }
    });

    it.each(nextjsSkills.map((s) => [s.id, s]))(
        '%s collects only string rules and includes @posthog/next guidance',
        (skillId, skill) => {
            const rules = getRulesForSkill(skill);
            expect(rules.length).toBeGreaterThan(0);

            for (const rule of rules) {
                expect(typeof rule, `Rule in ${skillId} must parse as a YAML string`).toBe('string');
            }

            const joined = rules.join('\n');
            expect(joined).toContain('@posthog/next');
            expect(joined).toContain('^1.2.0');
            expect(joined).toContain('<PostHogProvider>');
            expect(joined).toContain('<ClientPostHogProvider');
            expect(joined).toContain('<PostHogErrorBoundary>');
            expect(joined).toContain('captureGlobalError');
            expect(joined).toContain('getClientPostHog()');
            expect(joined).toContain('@posthog/next/server');
            expect(joined).toContain('getServerPostHog()');
            expect(joined).toContain('shutdownPostHog()');
            expect(joined).toContain("export { register, onRequestError } from '@posthog/next/instrumentation'");
            expect(joined).toContain('createRegister');
            expect(joined).toContain('registerPostHog()');
            expect(joined).toContain('captureRequestError');
            expect(joined).toContain('withPostHogProxy');
            expect(joined).toContain("output: 'export'");
            expect(joined).toContain('traces.beforeSpanSend');
            expect(joined).toContain('getPostHog(req, res)');
            expect(joined).toContain('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN');
        },
    );

    it.each(nextjsSkills.map((s) => [s.id, s]))(
        '%s qualifies every applicable standalone React, web, Node, and feature-flag rule against @posthog/next',
        (_, skill) => {
            const rules = getRulesForSkill(skill);

            if (skill.tags.includes('react')) {
                assertMatchedRules(
                    rules,
                    /useFeatureFlagEnabled\(\)|useFeatureFlagPayload\(\)/,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('useFeatureFlag()');
                    },
                    'react feature-flag hooks',
                );
            }

            if (skill.tags.includes('javascript_web')) {
                assertMatchedRules(
                    rules,
                    /posthog-js`?\s+is the JavaScript SDK package name/i,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toMatch(/unified framework package/i);
                        expect(rule).toContain('@posthog/next');
                    },
                    'javascript_web package name',
                );

                assertMatchedRules(
                    rules,
                    /posthog\.init\(\)`?\s+MUST be called/i,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('<PostHogProvider>');
                    },
                    'javascript_web posthog.init() ordering',
                );

                assertMatchedRules(
                    rules,
                    /^`?posthog-js`?\s+is browser-only/i,
                    (rule) => {
                        expect(rule).toMatch(/unified framework package/i);
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('createPostHog()');
                    },
                    'javascript_web browser-only warning',
                );
            }

            if (skill.tags.includes('javascript_node')) {
                assertMatchedRules(
                    rules,
                    /posthog-node`?\s+is the server-side SDK package name/i,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('createPostHog()');
                    },
                    'javascript_node package name',
                );

                assertMatchedRules(
                    rules,
                    /enableExceptionAutocapture:\s*true/,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('register');
                        expect(rule).toContain('onRequestError');
                    },
                    'javascript_node enableExceptionAutocapture',
                );

                assertMatchedRules(
                    rules,
                    /await flush\(\).*await shutdown\(\)/,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('captureImmediate');
                        expect(rule).toContain('waitUntil');
                    },
                    'javascript_node async batching flush/shutdown',
                );

                assertMatchedRules(
                    rules,
                    /per-request handler as short-lived/,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('posthog.shutdown()');
                        expect(rule).toContain('@posthog/next');
                        expect(rule).toContain('captureImmediate');
                        expect(rule).toContain('identifyImmediate');
                        expect(rule).toContain('waitUntil');
                    },
                    'javascript_node short-lived handler shutdown',
                );
            }

            if (skill.tags.includes('nextjs-feature-flags')) {
                assertMatchedRules(
                    rules,
                    /useFeatureFlag\('flag-key'\)/,
                    (rule) => {
                        expect(rule).toContain('@posthog/next');
                    },
                    'nextjs-feature-flags useFeatureFlag hook',
                );

                assertMatchedRules(
                    rules,
                    /short-lived Route Handlers or Server Actions/,
                    (rule) => {
                        expect(rule).toMatch(/standalone/i);
                        expect(rule).toContain('without `@posthog/next`');
                        expect(rule).toContain('await posthog.shutdown()');
                    },
                    'nextjs-feature-flags standalone posthog-node fallback',
                );
            }
        },
    );

    it.each(nextjsSkills.map((s) => [s.id, s]))(
        '%s defers missing-token handling to framework SDKs with built-in env resolution',
        (_, skill) => {
            const rules = getRulesForSkill(skill);
            const missingConfigRule = rules.find((r) => r.includes('A missing PostHog configuration must never break the app'));
            expect(missingConfigRule).toBeDefined();
            expect(missingConfigRule).toContain('@posthog/next');
            expect(missingConfigRule).toContain('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN');
        },
    );

    it('keeps standalone React and Node skills on their own rules without pulling nextjs-tag rules', () => {
        const nextjsOnlyRules = [
            ...commandmentsConfig.commandments.nextjs,
            ...commandmentsConfig.commandments['nextjs-feature-flags'],
        ];

        const reactViteSkill = getSkill('integration-react-vite');
        const reactViteRules = getRulesForSkill(reactViteSkill);
        expect(reactViteRules.some((r) => /useFeatureFlagEnabled\(\)/.test(r))).toBe(true);
        expect(reactViteRules.some((r) => /posthog-js`?\s+is the JavaScript SDK package name/i.test(r))).toBe(true);
        expect(reactViteRules.some((r) => /posthog\.init\(\)`?\s+MUST be called/i.test(r))).toBe(true);
        for (const nextjsRule of nextjsOnlyRules) {
            expect(reactViteRules).not.toContain(nextjsRule);
        }

        const nodeSkill = getSkill('integration-javascript_node');
        const nodeRules = getRulesForSkill(nodeSkill);
        expect(nodeRules.some((r) => /posthog-node`?\s+is the server-side SDK package name/i.test(r))).toBe(true);
        expect(nodeRules.some((r) => /enableExceptionAutocapture:\s*true/.test(r))).toBe(true);
        expect(nodeRules.some((r) => /await flush\(\).*await shutdown\(\)/.test(r))).toBe(true);
        expect(nodeRules.some((r) => /per-request handler as short-lived/.test(r))).toBe(true);
        for (const nextjsRule of nextjsOnlyRules) {
            expect(nodeRules).not.toContain(nextjsRule);
        }
    });

    it('keeps Next.js integration and feature-flag variants on next-js.md without standalone React/Node feature-flag docs', () => {
        const appRouter = getSkill('integration-nextjs-app-router');
        const pagesRouter = getSkill('integration-nextjs-pages-router');
        const ffNextjs = getSkill('feature-flags-nextjs');

        expect(appRouter.docs['feature-flags']).toEqual(['https://posthog.com/docs/libraries/next-js.md']);
        expect(pagesRouter.docs['feature-flags']).toEqual(['https://posthog.com/docs/libraries/next-js.md']);
        expect(ffNextjs.docs_urls).toEqual(['https://posthog.com/docs/libraries/next-js.md']);
    });
});
