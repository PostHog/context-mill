import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { join, relative } from 'path';
import { tmpdir } from 'os';
import { generateCliEntries } from '../build-phases.js';

const CONFIG_DIR = join(process.cwd(), 'context');
const DOCS_PAGES = {
    'https://posthog.com/docs/workflows/transactional-emails.md': '# Transactional emails\n\nSend one email to one person.\n',
    'https://posthog.com/docs/workflows/transactional-emails/api.md': '# Send transactional emails with the API\n',
};
const REFERENCE_PATH = /references\/[A-Za-z0-9_./-]+\.md/g;
const PROVIDERS = ['resend', 'sendgrid'];
const PROVIDER_FILES = ['sdk-reference.md', 'mapping.md', 'account.md'];
const SDKS = ['node', 'python', 'go', 'ruby', 'php', 'dotnet', 'rust', 'elixir'];

async function loadSkills() {
    vi.resetModules();
    vi.stubEnv('DOCS_CACHE_TTL_MS', '0');
    vi.stubGlobal('fetch', async (url) => {
        if (!(url in DOCS_PAGES)) return new Response('not found', { status: 404, statusText: 'Not Found' });
        return new Response(DOCS_PAGES[url], { status: 200 });
    });
    const generator = await import('../skill-generator.js');
    const skills = generator.expandSkillGroups(generator.loadSkillsConfig(CONFIG_DIR), CONFIG_DIR);
    return { generator, skills };
}

async function buildSkill(skillId, outputDir) {
    const { generator, skills } = await loadSkills();
    const skill = skills.find((candidate) => candidate.id === skillId);
    expect(skill).toBeDefined();

    await generator.generateSkill({
        skill,
        version: 'test',
        repoRoot: process.cwd(),
        configDir: CONFIG_DIR,
        outputDir,
        skipPatterns: { global: [], examples: {} },
        commandmentsConfig: { commandments: {} },
        skillTemplate: skill._template,
        sharedDocs: skill._sharedDocs,
    });
    return join(outputDir, skillId);
}

function markdownFiles(dir) {
    return readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => join(entry.parentPath ?? entry.path, entry.name));
}

const STEP_SECTION = /(?:Step (\d)|`(\d)-[a-z-]+\.md`)(?: says| does)? under "([^"]+)"/g;

function unresolvedStepSections(skillDir) {
    const referencesDir = join(skillDir, 'references');
    const headingsOf = (number) => {
        const step = readdirSync(referencesDir).find((name) => name.startsWith(`${number}-`) && name.endsWith('.md'));
        return step ? [...readFileSync(join(referencesDir, step), 'utf8').matchAll(/^#+ (.+)$/gm)].map((match) => match[1].trim()) : [];
    };
    const missing = [];
    for (const file of markdownFiles(skillDir)) {
        for (const [, stepNumber, fileNumber, section] of readFileSync(file, 'utf8').matchAll(STEP_SECTION)) {
            const headings = headingsOf(stepNumber ?? fileNumber);
            if (!headings.some((heading) => heading === section || heading.startsWith(`${section},`))) {
                missing.push(`${relative(skillDir, file)} → Step ${stepNumber ?? fileNumber}, "${section}"`);
            }
        }
    }
    return missing;
}

function unresolvedReferences(skillDir) {
    const missing = [];
    for (const file of markdownFiles(skillDir)) {
        for (const reference of readFileSync(file, 'utf8').match(REFERENCE_PATH) ?? []) {
            if (!existsSync(join(skillDir, reference))) missing.push(`${relative(skillDir, file)} → ${reference}`);
        }
    }
    return missing;
}

describe('migrate-email skill', () => {
    let outputDir;

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        if (outputDir) rmSync(outputDir, { recursive: true, force: true });
    });

    it('builds migrate-email-resend as a bundle whose every reference path resolves', async () => {
        outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));

        const skillDir = await buildSkill('migrate-email-resend', outputDir);

        expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toMatch(/^---\nname: migrate-email-resend\n/);
        expect(unresolvedReferences(skillDir)).toEqual([]);
    });

    it('bundles the transactional email docs and the Resend files', async () => {
        outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));

        const skillDir = await buildSkill('migrate-email-resend', outputDir);

        expect(readFileSync(join(skillDir, 'references', 'transactional-emails.md'), 'utf8')).toBe(
            DOCS_PAGES['https://posthog.com/docs/workflows/transactional-emails.md'],
        );
        expect(readFileSync(join(skillDir, 'references', 'api.md'), 'utf8')).toBe(
            DOCS_PAGES['https://posthog.com/docs/workflows/transactional-emails/api.md'],
        );
        expect(existsSync(join(skillDir, 'references', 'resend', 'sdk-reference.md'))).toBe(true);
        expect(existsSync(join(skillDir, 'references', 'template-to-code.md'))).toBe(true);
        expect(markdownFiles(skillDir).map((file) => readFileSync(file, 'utf8')).join('\n')).not.toMatch(/\{\{>|\{display_name\}|\{references\}/);
    });

    it('chains the steps from detection through rewrite and verify to the report', async () => {
        outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));

        const skillDir = await buildSkill('migrate-email-resend', outputDir);
        const visited = [];
        for (let step = '1-detect.md'; step && visited.length < 20; ) {
            visited.push(step);
            const text = readFileSync(join(skillDir, 'references', step), 'utf8');
            step = text.match(/\*\*Upon completion, continue with:\*\* \[[^\]]+\]\(([^)]+)\)/)?.[1];
        }

        expect(visited).toEqual([
            '1-detect.md',
            '2-preflight.md',
            '3-inventory.md',
            '4-sender.md',
            '5-suppressions.md',
            '6-key.md',
            '7-rewrite.md',
            '8-verify.md',
            '9-report.md',
        ]);
    });

    describe('the key check in step 6', () => {
        const keyStep = readFileSync(join(CONFIG_DIR, 'skills', 'migrate-email', 'references', '6-key.md'), 'utf8');
        const command = keyStep.match(/```bash\n(grep .+)\n```/)?.[1];
        let envDir;

        afterEach(() => {
            if (envDir) rmSync(envDir, { recursive: true, force: true });
            envDir = undefined;
        });

        function check(envFile) {
            envDir = mkdtempSync(join(tmpdir(), 'migrate-key-'));
            writeFileSync(join(envDir, '.env'), envFile);
            return spawnSync('bash', ['-c', command], { cwd: envDir, encoding: 'utf8' });
        }

        it.each([
            ['a plain key', 'POSTHOG_PROJECT_SECRET_API_KEY=phs_abc\n', '1'],
            ['an exported, spaced and double-quoted key', '  export POSTHOG_PROJECT_SECRET_API_KEY = "phs_abc"\n', '1'],
            ['a single-quoted key', "POSTHOG_PROJECT_SECRET_API_KEY='phs_abc'\n", '1'],
            ['a key after an empty line for it', 'POSTHOG_PROJECT_SECRET_API_KEY=\nPOSTHOG_PROJECT_SECRET_API_KEY=phs_abc\n', '1'],
            ['no line for the key', 'RESEND_API_KEY=re_abc\n', '0'],
            ['an empty key', 'POSTHOG_PROJECT_SECRET_API_KEY=\n', '0'],
            ['an empty quoted key', 'POSTHOG_PROJECT_SECRET_API_KEY=""\n', '0'],
            ['a commented-out line', '# POSTHOG_PROJECT_SECRET_API_KEY=phs_abc\n', '0'],
            ['a value that is only a comment', 'POSTHOG_PROJECT_SECRET_API_KEY= #phs_abc\n', '0'],
            ['a key overridden by a later empty line', 'POSTHOG_PROJECT_SECRET_API_KEY=phs_abc\nPOSTHOG_PROJECT_SECRET_API_KEY=\n', '0'],
            ['another variable ending in the name', 'OTHER_POSTHOG_PROJECT_SECRET_API_KEY=phs_abc\n', '0'],
            ['a placeholder in angle brackets', 'POSTHOG_PROJECT_SECRET_API_KEY=<phs_your_key>\n', '0'],
            ['a value with another prefix', 'POSTHOG_PROJECT_SECRET_API_KEY=xphs_abc\n', '0'],
            ['a value that starts with =', 'POSTHOG_PROJECT_SECRET_API_KEY==phs_abc\n', '0'],
        ])('finds the key in %s only when it is set, and never prints it', (_name, envFile, count) => {
            expect(command).toBeDefined();
            const result = check(envFile);

            expect(result.stdout.trim()).toBe(count);
            expect(result.stdout).not.toContain('phs_');
            expect(result.stderr).toBe('');
        });
    });

    it.each(PROVIDERS)('builds migrate-email-%s with its provider files, the rewrite files, and no other provider', async (provider) => {
        outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));

        const skillDir = await buildSkill(`migrate-email-${provider}`, outputDir);

        expect(unresolvedReferences(skillDir)).toEqual([]);
        for (const file of PROVIDER_FILES) {
            expect(existsSync(join(skillDir, 'references', provider, file))).toBe(true);
        }
        for (const sdk of SDKS) {
            expect(existsSync(join(skillDir, 'references', `rewrite-${sdk}.md`))).toBe(true);
        }
        expect(existsSync(join(skillDir, 'references', 'template-to-code.md'))).toBe(true);
        const bundledProviders = readdirSync(join(skillDir, 'references'), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
        expect(bundledProviders).toEqual([provider]);
    });

    it.each(PROVIDERS)('points each "Step N says under" reference in migrate-email-%s to a section that step has', async (provider) => {
        outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));

        const skillDir = await buildSkill(`migrate-email-${provider}`, outputDir);

        expect(unresolvedStepSections(skillDir)).toEqual([]);
    });

    describe('the packaged Resend batch and scheduled-send rules', () => {
        let built;

        async function packaged() {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill('migrate-email-resend', outputDir);
            const read = (...parts) => readFileSync(join(skillDir, 'references', ...parts), 'utf8').replace(/\s+/g, ' ');
            return { mapping: read('resend', 'mapping.md'), rewrite: read('7-rewrite.md'), report: read('9-report.md') };
        }

        it.each([
            ['an unkeyed batch whose code can send any entry again', /no idempotency key and the code can send it, or any of its entries, again[^.]*, the reason is `sends a failed batch again without an idempotency key`/],
            ['a keyed replay outside 7 days or with a changed email', /safe replay window holds for the unchanged email within 7 days of the first request/],
            ['a key sent again after Resend forgets it', /PostHog keeps it for at least 7 days from the first request[^|]*the reason is `sends the same key again after 24 hours`/],
            ['a batch with one deadline', /`has one deadline for the whole batch`/],
            ['a keyed batch rebuilt differently on retry', /`rebuilds a keyed batch differently on retry`/],
            ['a scheduled site on an SDK without a send time', /`<SDK> doesn't take a send time yet`/],
            ['a batch key that leaves no room for the prefix', /idempotency key that can be longer than 239 characters keeps the batch/],
            ['another key or unverified project namespace for the prefix', /exclusivity of the `resend-batch-` prefix across every service in the destination PostHog project cannot be established, the reason is `another key can take a batch email's key`/],
        ])('keeps %s on Resend', async (_name, rule) => {
            built = await packaged();

            expect(built.mapping).toMatch(rule);
        });

        it('derives each batch email key under a prefix that fits within PostHog key limits for position 99', async () => {
            built = await packaged();
            const example = built.mapping.match(/such as `(resend-batch-\d+-[!-~]+?)` for the fourth entry of `([!-~]+?)`/);
            const limitMatch = built.mapping.match(/idempotency key that can be longer than (\d+) characters keeps the batch/);
            const maxBatchKeyLen = Number(limitMatch?.[1]);

            expect(example?.[1]).toBe(`resend-batch-3-${example?.[2]}`);
            expect(built.mapping).not.toMatch(/batch's key followed by `-` and the entry's position/);
            expect(`resend-batch-99-${'k'.repeat(maxBatchKeyLen)}`.length).toBe(255);
            expect(`resend-batch-99-${'k'.repeat(maxBatchKeyLen + 1)}`.length).toBe(256);
        });

        it('describes 7 days from first request as the safe replay window without guaranteeing resend after 7 days', async () => {
            built = await packaged();

            expect(built.mapping).toMatch(/for a scheduled email, 7 days from its scheduled time/);
            expect(built.mapping).toMatch(/not guaranteed to send again/);
            expect(built.mapping).not.toMatch(/and a send after 7 days goes out again/);
        });

        it('treats a 2xx answer without a message ID as an unknown outcome, never a refused entry', async () => {
            built = await packaged();

            expect(built.rewrite).toMatch(/or an error with a status code from 200 to 299, nobody knows whether PostHog took the send/);
            expect(built.mapping).toMatch(/or an error whose status code is from 200 to 299[^.]*may still go out/);
            expect(built.mapping).toMatch(/Never take the refused-entry path for it, and never send it under another key/);
        });

        it('sends each email of a batch PostHog refused with batch_unavailable on its own', async () => {
            built = await packaged();

            expect(built.mapping).toMatch(/fails as a whole with the code `batch_unavailable`[^.]*PostHog sent none of its emails: send each of them on its own, with its own idempotency key/);
        });

        it('has the person delete a temporary full-access key before cutover, and holds only the sending key for held emails', async () => {
            built = await packaged();
            const before = built.report.match(/## Before cutover(.*)## After cutover/)?.[1] ?? '';
            const after = built.report.match(/## After cutover(.*)## Summary/)?.[1] ?? '';

            expect(before).toMatch(/full-access provider key the plan says the run created and the person has not deleted: they delete it at the provider now/);
            expect(after).toMatch(/Before they remove the app's sending key, they check[^.]*\. This wait is for the sending key only/);
            expect(after).not.toMatch(/full-access/);
        });
    });

    it('publishes each provider and Statsig as wizard migrate subcommands in the menu the Wizard reads', async () => {
        const { generator, skills } = await loadSkills();
        const entries = generateCliEntries({ allSkills: skills.map(generator.serializeSkill) });
        const entryOf = (skillId) => entries.find((entry) => entry.skillId === skillId);

        for (const provider of PROVIDERS) {
            expect(entryOf(`migrate-email-${provider}`), provider).toMatchObject({ role: 'command', parentCommand: 'migrate', command: provider });
        }
        expect(entryOf('migrate-statsig')).toMatchObject({ role: 'command', parentCommand: 'migrate', command: 'statsig' });
    });
});
