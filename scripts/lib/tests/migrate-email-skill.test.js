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
const PROVIDERS = ['resend', 'sendgrid', 'loops', 'brevo', 'mandrill', 'mailjet', 'amazon-ses', 'sparkpost', 'mailgun', 'postmark', 'smtp'];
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

const STEP_SECTION = /(?:Step (\d)|`(\d)-[a-z-]+\.md`)(?: [a-z]+){0,2} under "([^"]+)"/g;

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

    describe('the packaged Resend batch, scheduled-send, and key retention rules', () => {
        async function packaged(provider = 'resend') {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill(`migrate-email-${provider}`, outputDir);
            const read = (...parts) => readFileSync(join(skillDir, 'references', ...parts), 'utf8').replace(/\s+/g, ' ');
            return { read, mapping: read(provider, 'mapping.md'), rewrite: read('7-rewrite.md'), report: read('9-report.md') };
        }

        it.each([
            ['an SDK release without a send time', /latest release lacks it stays with the reason `<SDK> doesn't take a send time yet`/],
            ['a host that is not PostHog Cloud', /refuses a scheduled send with the code `scheduling_requires_cloud` and sends nothing\. The reason is `schedules on a host that isn't PostHog Cloud`/],
            ['a time that can be more than 7 days ahead', /refuses a later time with the code `scheduled_too_far`[^.]*\.[^`]*The reason is `can schedule more than 7 days ahead`/],
            ['a time without a UTC offset or in other natural language', /like `2026-11-20T09:00`[^.]*`tomorrow at 9am`[^.]*\. The reason is `sends at a time PostHog can't read: <value>`/],
            ['a keyed literal relative time worked out on each run', /A literal relative time next to an idempotency key stays too, and the reason is `works out its send time again on each run`[^.]*PostHog refuses with `idempotency_key_reused`/],
            ['a site whose emails the code cancels, moves, or lists', /the reason is `cancels, moves, or lists its scheduled emails`/],
            ['a key sent again after Resend forgets it', /PostHog keeps it for at least 7 days from the first request[^|]*the reason is `sends the same key again after 24 hours`/],
            ['an unkeyed batch whose code can send any entry again', /no idempotency key and the code can send it, or any of its entries, again[^.]*, the reason is `sends a failed batch again without an idempotency key`/],
            ['a keyed replay outside 7 days or with a changed email', /safe replay window holds for the unchanged email within 7 days of the first request/],
            ['a batch with one deadline', /`has one deadline for the whole batch`/],
            ['a keyed batch rebuilt differently on retry', /`rebuilds a keyed batch differently on retry`/],
            ['a batch key that leaves no room for the prefix', /idempotency key that can be longer than 239 characters keeps the batch/],
            ['another key or unverified project namespace for the prefix', /exclusivity of the `resend-batch-` prefix across every service in the destination PostHog project cannot be established, the reason is `another key can take a batch email's key`/],
            [
                'a Resend file with a content ID under any key, or HTML that uses cid: anywhere',
                /\| A content ID, under any key, such as `contentId` in Node\.js, `content_id`, or `inline_content_id` in Python \| None\. A file that sets a content ID under any key keeps the site, and so does HTML that uses `cid:` anywhere, such as `<img src="cid:logo">` or `background="cid:logo"`\. The reason is `an inline file with a content ID stays on Resend` \|/,
            ],
        ])('keeps %s on Resend', async (_name, rule) => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(rule);
        });

        it('moves a scheduledAt site with its time instead of always keeping it', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/\| `scheduledAt` \/ `scheduled_at` \| the send's scheduled time \| A rule of "Scheduled sends" keeps it \|/);
            expect(mapping).not.toMatch(/\| `scheduledAt` \/ `scheduled_at` \| none \|/);
        });

        it('works out a literal relative time once, before the send, so retries send the same time', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/`scheduledAt: 'in 1 hour'` becoming `scheduledAt: new Date\(Date\.now\(\) \+ 60 \* 60 \* 1000\)`/);
            expect(mapping).toMatch(/Work it out once, before the send, so the SDK's retries send the same time/);
        });

        it('handles schedule_not_confirmed as a send that went out, with its message ID', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/fails with the code `schedule_not_confirmed` and carries the email's message ID[^.]*\. Handle that code before the site's other error branches/);
        });

        it('keeps the Resend key until the emails Resend holds for later have gone out', async () => {
            const { mapping, report } = await packaged();
            const after = report.match(/## After cutover(.*)## Summary/)?.[1] ?? '';

            expect(mapping).toMatch(/keeps the Resend key and account active until the last email Resend holds has gone out/);
            expect(after).toMatch(/Before they remove the app's sending key, they check[^.]*holds no email for later[^.]*\. This wait is for the sending key only/);
        });

        it('derives each batch email key under a prefix that fits within PostHog key limits for position 99', async () => {
            const { mapping } = await packaged();
            const example = mapping.match(/such as `(resend-batch-\d+-[!-~]+?)` for the fourth entry of `([!-~]+?)`/);
            const limitMatch = mapping.match(/idempotency key that can be longer than (\d+) characters keeps the batch/);
            const maxBatchKeyLen = Number(limitMatch?.[1]);

            expect(example?.[1]).toBe(`resend-batch-3-${example?.[2]}`);
            expect(mapping).not.toMatch(/batch's key followed by `-` and the entry's position/);
            expect(`resend-batch-99-${'k'.repeat(maxBatchKeyLen)}`.length).toBe(255);
            expect(`resend-batch-99-${'k'.repeat(maxBatchKeyLen + 1)}`.length).toBe(256);
        });

        it('describes 7 days from first request as the safe replay window without guaranteeing a send after it', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/for a scheduled email, 7 days from its scheduled time/);
            expect(mapping).toMatch(/not guaranteed to send again/);
            expect(mapping).not.toMatch(/PostHog keeps it for 24 hours as Resend does/);
            expect(mapping).not.toMatch(/and a send after 7 days goes out again/);
        });

        it('treats a 2xx answer without a message ID as an unknown outcome, never a refused send or entry', async () => {
            const { mapping, rewrite } = await packaged();

            expect(rewrite).toMatch(/or an error with a status code from 200 to 299, nobody knows whether PostHog took the send/);
            expect(rewrite).toMatch(/Keep the email and its idempotency key unchanged for a send again, and never treat it as refused/);
            expect(mapping).toMatch(/or an error whose status code is from 200 to 299[^.]*may still go out/);
            expect(mapping).toMatch(/Never take the refused-entry path for it, and never send it under another key/);
        });

        it('sends each email of a batch PostHog refused with batch_unavailable on its own', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/fails as a whole with the code `batch_unavailable`[^.]*PostHog sent none of its emails: send each of them on its own, with its own idempotency key/);
        });

        it('routes batch entries with scheduledAt or attachments to single sends instead of a PostHog batch', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/set neither `scheduledAt` nor `attachments`/);
            expect(mapping).toMatch(/A PostHog batch takes no scheduled time and no files, so an entry with `scheduledAt` or `attachments` goes as its own send/);
        });

        it.each(SDKS)('has Step 7 check that the installed %s SDK takes a scheduled time and a batch', async (sdk) => {
            const { read, rewrite } = await packaged();

            expect(rewrite).toMatch(/a site with a send time: the send takes a scheduled time;/);
            expect(rewrite).toMatch(/entries of a provider batch that `mapping\.md` sends as one PostHog batch: the client takes a batch\./);
            expect(read(`rewrite-${sdk}.md`)).toMatch(/- Scheduled time: [^\n]*- Batch: [^\n]*Both come with newer releases, as `7-rewrite\.md` says under "Set up the SDK": check the installed package for them, and read their exact arguments and answer there\./);
        });

        it('bounds html and text at 5 MiB UTF-8 and forbids tabs or non-ASCII in MIME content types', async () => {
            const { read } = await packaged();
            const inventory = read('3-inventory.md');

            expect(inventory).toMatch(
                /- the email can be larger than PostHog takes: each of `html` and `text` must stay at most 5 MiB in UTF-8,/
            );
            expect(inventory).toMatch(
                /using only printable ASCII characters anywhere in the value \(including inside quoted parameter values: never a tab, line break, other control character, or non-ASCII character\)/
            );
        });

        it('checks attachment_upload_failed before any status branch, in every SDK', async () => {
            const { rewrite } = await packaged();

            expect(rewrite).toMatch(
                /- In a site that sends files, check the code `attachment_upload_failed` before any branch on a status code, in every SDK: its status code is the file storage's/
            );
        });

        it('puts every moved site with files back, restores test interception, and treats Cloud delivery_unavailable as passing', async () => {
            const { read } = await packaged();
            const verify = read('8-verify.md');

            expect(verify).toMatch(
                /When a send with files fails with `field_not_accepted`, with status `404` and the name `not_found` because the PostHog it sends to has no upload route, or with `delivery_unavailable` from a self-hosted PostHog whose file storage is not set up, PostHog doesn't take files from this project yet: put each moved site that sends files back as it was/
            );
            expect(verify).toMatch(
                /Also restore each put-back site's previous test assertions and provider HTTP interception \(removing the PostHog email fake added for it\), so rerunning the tests checks the old call and never sends through the real provider\./
            );
            expect(verify).toMatch(
                /A `delivery_unavailable` from PostHog Cloud is a passing storage outage, not missing file support: record it as a failed check, keep the note, and retry the check email later\./
            );
            expect(verify).toMatch(
                /a self-hosted delivery_unavailable means its files stay on <provider name> until that PostHog takes them \(on PostHog Cloud, delivery_unavailable is a passing storage outage: retry the check email later\)/
            );
        });

        it('sizes the upload allowance by the upload URLs PostHog issues, retries included', async () => {
            const { report } = await packaged();

            expect(report).toMatch(
                /The allowance counts the bytes of each upload URL PostHog issues, once for each distinct file in a request, from every send of the project\. So a file whose upload failed and is asked for again counts again/
            );
        });

        it('decodes a Base64 Resend file before an SDK that reads strings as text', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(
                /\| `content`, a Buffer, a Base64 string, or a list of byte values \| The content, as the same bytes\. A Base64 string stays a Base64 string only where the rewrite file says the SDK reads one, as in Node\.js, Python, and Ruby: decode it first everywhere else, or the file goes out as its Base64 text\./
            );
        });

        it('has the person delete a temporary full-access key before cutover, and holds only the sending key for held emails', async () => {
            const { report } = await packaged();
            const before = report.match(/## Before cutover(.*)## After cutover/)?.[1] ?? '';
            const after = report.match(/## After cutover(.*)## Summary/)?.[1] ?? '';

            expect(before).toMatch(/first in the list, a full-access provider key the plan says the run created and the person has not deleted: they delete it at the provider now/);
            expect(after).toMatch(/Before they remove the app's sending key, they check[^.]*\. This wait is for the sending key only/);
            expect(after).not.toMatch(/full-access/);
        });

        it('keeps a SendGrid sendAt site without claiming PostHog takes no send time', async () => {
            const { mapping } = await packaged('sendgrid');

            expect(mapping).toMatch(/\| `sendAt` \/ `send_at` \| none \| Always\. These files don't map it to PostHog's scheduled time yet \|/);
            expect(mapping).not.toMatch(/`send_at` \| none \| Always\. PostHog's send doesn't take it yet/);
        });

        it('keeps a Loops site whose key is sent again after Loops forgets it', async () => {
            const { mapping } = await packaged('loops');

            expect(mapping).toMatch(/A key the code can send again more than 24 hours after its first use, such as one built from a user's id alone or from a weekly digest's week, keeps the site on Loops, and the reason is `sends the same key again after 24 hours`/);
        });

        it("keeps a Loops rate-limit branch off PostHog's quota codes, as Step 7 does", async () => {
            const { mapping } = await packaged('loops');

            expect(mapping).toContain("err.statusCode === 429 && err.code !== 'quota_limited' && err.code !== 'upload_quota_exceeded'`");
            expect(mapping.match(/neither `quota_limited` nor `upload_quota_exceeded`/g)?.length).toBe(4);
            expect(mapping.match(/quota_limited/g)?.length).toBe(5);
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
