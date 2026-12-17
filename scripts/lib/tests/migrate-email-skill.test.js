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
    'https://posthog.com/docs/workflows/transactional/attachments.md': '# Attachments\n\nEmails that you send from code can carry files.\n',
};
const REFERENCE_PATH = /references\/[A-Za-z0-9_./-]+\.md/g;
const PROVIDERS = ['resend', 'sendgrid', 'loops', 'brevo', 'mandrill', 'mailjet', 'amazon-ses', 'sparkpost', 'mailgun', 'postmark', 'smtp'];
const PROVIDER_FILES = ['sdk-reference.md', 'mapping.md', 'account.md'];
const SDKS = ['node', 'python', 'go', 'ruby', 'php', 'dotnet', 'rust', 'elixir'];
const ATTACHMENT_RULES = 'file-attachments.md';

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

const STEP_SECTION = /(?:Step (\d)|`(\d)-[a-z-]+\.md`|`(file-attachments)\.md`)(?: [a-z]+){0,2} under "([^"]+)"/g;

function unresolvedStepSections(skillDir) {
    const referencesDir = join(skillDir, 'references');
    const headingsOf = (number) => {
        const step = /^\d$/.test(number)
            ? readdirSync(referencesDir).find((name) => name.startsWith(`${number}-`) && name.endsWith('.md'))
            : `${number}.md`;
        return step ? [...readFileSync(join(referencesDir, step), 'utf8').matchAll(/^#+ (.+)$/gm)].map((match) => match[1].trim()) : [];
    };
    const missing = [];
    for (const file of markdownFiles(skillDir)) {
        for (const [, stepNumber, fileNumber, sharedFile, section] of readFileSync(file, 'utf8').matchAll(STEP_SECTION)) {
            const target = stepNumber ?? fileNumber ?? sharedFile;
            const headings = headingsOf(target);
            if (!headings.some((heading) => heading === section || heading.startsWith(`${section},`))) {
                missing.push(`${relative(skillDir, file)} → ${target}, "${section}"`);
            }
        }
    }
    return missing;
}

// Each quoted name on a line that cites the shared file must be a heading of that file,
// of the file the line is in, or of another reference file the line names.
function unresolvedSharedFileSections(skillDir) {
    const referencesDir = join(skillDir, 'references');
    const headingsIn = (path) =>
        existsSync(path) ? [...readFileSync(path, 'utf8').matchAll(/^#+ (.+)$/gm)].map((match) => match[1].trim()) : [];
    const missing = [];
    for (const file of markdownFiles(skillDir)) {
        for (const line of readFileSync(file, 'utf8').split('\n')) {
            if (!line.includes(`\`${ATTACHMENT_RULES}\``)) continue;
            const named = [...line.matchAll(/`([a-z0-9-]+\.md)`/g)].map((match) => join(referencesDir, match[1]));
            const headings = [file, ...named].flatMap(headingsIn);
            for (const [, section] of line.matchAll(/"([A-Z][^"]*)"/g)) {
                if (!headings.includes(section)) missing.push(`${relative(skillDir, file)} → "${section}"`);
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
        expect(readFileSync(join(skillDir, 'references', 'attachments.md'), 'utf8')).toBe(
            DOCS_PAGES['https://posthog.com/docs/workflows/transactional/attachments.md'],
        );
        expect(readFileSync(join(skillDir, 'references', ATTACHMENT_RULES), 'utf8')).toMatch(/^# Files on a send$/m);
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
        expect(existsSync(join(skillDir, 'references', ATTACHMENT_RULES))).toBe(true);
        expect(existsSync(join(skillDir, 'references', 'attachments.md'))).toBe(true);
        const bundledProviders = readdirSync(join(skillDir, 'references'), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
        expect(bundledProviders).toEqual([provider]);
    });

    it.each(PROVIDERS)('points each "Step N says under" reference in migrate-email-%s to a section that step has', async (provider) => {
        outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));

        const skillDir = await buildSkill(`migrate-email-${provider}`, outputDir);

        expect(unresolvedStepSections(skillDir)).toEqual([]);
        expect(unresolvedSharedFileSections(skillDir)).toEqual([]);
    });

    describe('the shared file attachment rules', () => {
        const MINIMUM_RELEASES = [
            ['node', 'posthog-node', '5.72.0'],
            ['python', 'posthog', '7.91.0'],
            ['go', 'github.com/posthog/posthog-go', 'v1.44.0'],
            ['ruby', 'posthog-ruby', '3.34.0'],
            ['php', 'posthog/posthog-php', '4.25.0'],
            ['dotnet', 'PostHog', '2.25.0'],
            ['rust', 'posthog-rs', '0.33.0'],
            ['elixir', 'posthog', '2.22.0'],
        ];

        it.each(PROVIDERS)('keeps a "Files" section in Step 3 of migrate-email-%s that sends the agent to the one shared file', async (provider) => {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill(`migrate-email-${provider}`, outputDir);
            const inventory = readFileSync(join(skillDir, 'references', '3-inventory.md'), 'utf8');
            const files = inventory.match(/^### Files\n([\s\S]*?)(?=^## )/m)?.[1] ?? '';

            expect(files).toMatch(/The rules shared by every provider are in `file-attachments\.md`: read it now, up to "How a send with files works", and check each site with files as it says under "Which sites with files move"\./);
            expect(files).not.toMatch(/blocked_file_type|unsafe_filename|40 MB/);
            for (const step of ['3-inventory.md', '7-rewrite.md', '8-verify.md', '9-report.md']) {
                expect(readFileSync(join(skillDir, 'references', step), 'utf8'), step).toContain('`file-attachments.md`');
            }
        });

        it('keeps the blocked extensions and the header rules in the shared file only', async () => {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill('migrate-email-resend', outputDir);
            const holders = markdownFiles(skillDir)
                .filter((file) => /`\.vsmacros`|has at most 255 characters/.test(readFileSync(file, 'utf8')))
                .map((file) => relative(skillDir, file));

            expect(holders).toEqual([`references/${ATTACHMENT_RULES}`]);
        });

        it('pins the first release of each of the 8 SDKs that takes files, and each rewrite file points at it', async () => {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill('migrate-email-resend', outputDir);
            const read = (name) => readFileSync(join(skillDir, 'references', name), 'utf8');
            const table = read(ATTACHMENT_RULES).match(/## SDK releases that take files\n([\s\S]*?)\n## /)?.[1] ?? '';

            expect(table.match(/^\| [^|-][^|]* \| `[^`]+` \| v?\d+\.\d+\.\d+ \|/gm)).toHaveLength(MINIMUM_RELEASES.length);
            for (const [sdk, name, version] of MINIMUM_RELEASES) {
                expect(table, sdk).toContain(`| \`${name}\` | ${version} |`);
                expect(read(`rewrite-${sdk}.md`), sdk).toMatch(/The first release that takes files is in `file-attachments\.md` under "SDK releases that take files"\./);
            }
        });
    });

    describe('a site where tracking matters and the person asked for a template in PostHog', () => {
        it('moves into the code, and stays only when it cannot be sent in the code form', async () => {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill('migrate-email-loops', outputDir);
            const inventory = readFileSync(join(skillDir, 'references', '3-inventory.md'), 'utf8').replace(/\s+/g, ' ');

            expect(inventory).toMatch(/Their ask alone never keeps a site on the provider: each such site moves or stays only as the list below says\./);
            expect(inventory).toMatch(/- A site with opens off moves into the code, where `tracking` turns `opens` off, as Step 7 says\. It stays only when its email can't be sent in the code form, such as when its content fails that check, and the reason is then `opens off needs a code send`\./);
            expect(inventory).toMatch(/`in the code, not a template in PostHog: <opens off\|click tracking set at run time> needs a code send`/);
            expect(inventory).toMatch(/stays, and the reason is `open tracking set at run time`/);
            expect(inventory).toMatch(/stays, and the reason is `its clicks feed a webhook handler`/);
            expect(readFileSync(join(skillDir, 'references', ATTACHMENT_RULES), 'utf8').replace(/\s+/g, ' ')).toMatch(
                /A site that Step 3 already moves into the code for its tracking, under "Opens the provider didn't track", moves into the code: the person's ask doesn't keep it\./,
            );
        });
    });

    describe('the packaged Resend batch, scheduled-send, and key retention rules', () => {
        async function packaged(provider = 'resend') {
            outputDir = mkdtempSync(join(tmpdir(), 'migrate-skill-'));
            const skillDir = await buildSkill(`migrate-email-${provider}`, outputDir);
            const read = (...parts) => readFileSync(join(skillDir, 'references', ...parts), 'utf8').replace(/\s+/g, ' ');
            return {
                read,
                mapping: read(provider, 'mapping.md'),
                rewrite: read('7-rewrite.md'),
                report: read('9-report.md'),
                files: read(ATTACHMENT_RULES),
            };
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
            ['a batch whose sequential single sends can exceed a platform or job time limit', /`single sends can exceed the handler's time limit`/],
            ['a keyed batch rebuilt differently on retry', /`rebuilds a keyed batch differently on retry`/],
            ['a batch key that breaks Fields idempotencyKey rules or leaves no room for the prefix', /follows every rule of `idempotencyKey` in "Fields"[^.]*with a 239-character limit instead of 255/],
            ['another key, unverified project prefix, or non-unique batch keys across source accounts', /exclusivity of the `resend-batch-` prefix across every service in the destination PostHog project cannot be established, or when uniqueness of the original batch keys across all services and source Resend accounts sharing that PostHog project cannot be established, the reason is `another key can take a batch email's key`/],
            ['a batch where any entry sets or can carry attachments', /any entry sets or can carry `attachments`, the whole batch stays on Resend with the reason `batch entries cannot carry attachments`/],
            ['a batch where any entry sets or can carry scheduledAt', /any entry sets or can carry `scheduledAt`, the whole batch stays with the reason `batch entries cannot be scheduled`/],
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
            const limitMatch = mapping.match(/with a (\d+)-character limit instead of 255/);
            const maxBatchKeyLen = Number(limitMatch?.[1]);

            expect(example?.[1]).toBe(`resend-batch-3-${example?.[2]}`);
            expect(`resend-batch-99-${'k'.repeat(maxBatchKeyLen)}`.length).toBe(255);
        });

        it('describes 7 days from first request as the safe replay window without guaranteeing a send after it', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/for a scheduled email, 7 days from its scheduled time/);
            expect(mapping).toMatch(/not guaranteed to send again/);
            expect(mapping).not.toMatch(/PostHog keeps it for 24 hours as Resend does/);
        });

        it('treats a 2xx answer without a message ID as an unknown outcome, never a refused send or entry', async () => {
            const { mapping, rewrite } = await packaged();

            expect(rewrite).toMatch(/or an error with a status code from 200 to 299, nobody knows whether PostHog took the send/);
            expect(rewrite).toMatch(/Keep the email and its idempotency key unchanged for a send again, and never treat it as refused/);
            expect(mapping).toMatch(/or an error whose status code is from 200 to 299[^.]*may still go out/);
            expect(mapping).toMatch(/Never take the refused-entry path for it, and never send it under another key/);
        });

        it('sends each email of a batch PostHog refused with batch_unavailable or content_too_large safely', async () => {
            const { mapping } = await packaged();

            expect(mapping).toMatch(/shared content \(or template data\) stays within 256 KiB and the whole batch request within 5 MiB/);
            expect(mapping).toMatch(/fails as a whole with the code `batch_unavailable`[^.]*PostHog sent none of its emails: send each of them on its own, with its own idempotency key/);
            expect(mapping).toMatch(/fails as a whole with the code `content_too_large`[^.]*every recipient result is `failed`, PostHog sent none of its emails/);
        });

        it('validates the 1 to 100 entry limit before sending and preserves ordered batch outcome handling, compact IDs, suppression, and Elixir batch errors', async () => {
            const { mapping, rewrite, read } = await packaged();

            expect(mapping).toMatch(/Before grouping entries or making any send, check the original batch length and preserve Resend's rejection when the list has fewer than 1 or more than 100 entries/);
            expect(mapping).toMatch(/Record the original validation mode before removing the batch validation option, `batchValidation` in Node\.js or the `x-batch-validation` header/);
            expect(mapping).toMatch(/Build any returned Resend ID list \(such as `data\.data` in Node\.js\) as a compact array containing only the `queued` entries' message IDs, in their original relative order, with no empty slots for `failed` or `unconfirmed` entries/);
            expect(mapping).toMatch(/Preserve each entry's original 0-based index separately for `permissive` `errors` and for any internal result mapping/);
            expect(mapping).toMatch(/1\. \*\*Whole-batch fallbacks \(nothing sent\)\.\*\*[\s\S]*2\. \*\*Unknown outcomes\.\*\*[\s\S]*3\. \*\*Suppressed recipients\.\*\*[\s\S]*4\. \*\*Confirmed refusals \(`strict` and `permissive`\)\.\*\*/);
            const confirmedRefusals = mapping.match(/4\. \*\*Confirmed refusals \(`strict` and `permissive`\)\.\*\*([\s\S]*?)- \*\*Message IDs and entry indices\.\*\*/)?.[1] ?? '';
            expect(confirmedRefusals).toMatch(/Request-level refusals \(both modes\)/);
            expect(confirmedRefusals).toMatch(/through the old code's refused-batch handler/);
            expect(confirmedRefusals).toMatch(/For a `permissive` batch|for a `permissive` batch/);
            expect(confirmedRefusals).toMatch(/preserve partial success and the successful return value/);
            expect(confirmedRefusals).not.toContain('`service_unavailable`');
            expect(mapping).toMatch(/batch SDK does not retry an `unconfirmed` recipient inside an HTTP 200 batch response/);
            expect(rewrite).toMatch(/keep bounded retries for `unconfirmed` recipient results inside a PostHog batch answer \(with unchanged content and the same per-entry keys, or keep an unkeyed batch that retries on the provider, as `mapping\.md` says\)/);
            expect(mapping).toMatch(/A suppressed recipient fails its email with the code `recipient_suppressed`, in a single send and in a PostHog batch's `failed` result alike\. Handle it per email/);
            expect(rewrite).toMatch(/When it lacks a batch, the batch's entries go as one send each, as `mapping\.md` says/);
            expect(read('rewrite-elixir.md')).toMatch(/`\{:ok, %PostHog\.Emails\.BatchResult\{\}\}`/);
            expect(read('rewrite-elixir.md')).toMatch(/`\{:error, %PostHog\.Emails\.BatchError\{\}\}`/);
            expect(read('rewrite-elixir.md')).toMatch(/exhausted network retries \(whose `results` entries are `unconfirmed`, not `failed`\)/);
            expect(mapping).toMatch(/For `PostHog\.Emails\.batch\/2`, match `\{:ok, %PostHog\.Emails\.BatchResult\{\}\}` and `\{:error, %PostHog\.Emails\.BatchError\{results: \.\.\.\}\}` \(inspecting its `results` for fallbacks and `unconfirmed` recipients\) alongside `\{:error, %PostHog\.Emails\.Error\{\}\}` for local preparation failures; individual recipient failures inside `results` carry `%PostHog\.Emails\.Error\{\}` values\./);
        });

        it.each(SDKS)('has Step 7 check that the installed %s SDK takes a scheduled time and a batch', async (sdk) => {
            const { read, rewrite } = await packaged();

            expect(rewrite).toMatch(/a site with a send time: the send takes a scheduled time;/);
            expect(rewrite).toMatch(/entries of a provider batch that `mapping\.md` sends as one PostHog batch: the client takes a batch\./);
            expect(read(`rewrite-${sdk}.md`)).toMatch(/- Scheduled time: [^\n]*- Batch: [^\n]*Both come with newer releases, as `7-rewrite\.md` says under "Set up the SDK": check the installed package for them, and read their exact arguments and answer there\./);
        });

        it('bounds html and text at 5 MiB UTF-8 and forbids tabs or non-ASCII in MIME content types', async () => {
            const { files } = await packaged();

            expect(files).toMatch(
                /- the email can be larger than PostHog takes: each of `html` and `text` must stay at most 5 MiB in UTF-8,/
            );
            expect(files).toMatch(
                /using only printable ASCII characters anywhere in the value \(including inside quoted parameter values: never a tab, line break, other control character, or non-ASCII character\)/
            );
        });

        it('checks attachment_upload_failed before any status branch, in every SDK', async () => {
            const { read, rewrite, files } = await packaged();

            expect(files).toMatch(
                /- In a site that sends files, check the code `attachment_upload_failed` before any branch on a status code, in every SDK: its status code is the file storage's/
            );
            expect(rewrite).toMatch(
                /- In a site that sends files, handle the upload's errors as `file-attachments\.md` says under "Errors", before any branch on a status code or an error name\./
            );
            for (const sdk of SDKS) {
                expect(read(`rewrite-${sdk}.md`)).toMatch(/Handle them as `file-attachments\.md` says under "Errors"/);
            }
        });

        it('puts every moved site with files back through Step 8, and treats Cloud delivery_unavailable as passing', async () => {
            const { read, files } = await packaged();
            const verify = read('8-verify.md');

            expect(files).toMatch(
                /With `field_not_accepted`, with status `404` and the name `not_found` because the PostHog it sends to has no upload route, or with `delivery_unavailable` from a self-hosted PostHog whose file storage is not set up, PostHog doesn't take files from this project yet\. Put back each moved site that sends files, as Step 8 says under "Put a site back"/
            );
            expect(files).toMatch(/With `delivery_unavailable` from PostHog Cloud, the storage had a passing outage, not missing file support: record a failed check/);
            expect(verify).toMatch(/When a send with files fails, put back the sites `file-attachments\.md` names under "Check the files", as "Put a site back" below says\./);
        });

        it('states that every PostHog Cloud project takes files, and gates only self-hosted ones', async () => {
            const { files } = await packaged();

            expect(files).toMatch(/Files are open to every project on PostHog Cloud\. A self-hosted PostHog can open them to some projects only, and refuses a send with files from any other with `field_not_accepted`\./);
        });

        it('writes a files-not-checked note only off PostHog Cloud, and always the storage egress note', async () => {
            const { files } = await packaged();
            const check = files.match(/## Check the files(.*)## Upload allowance/)?.[1] ?? '';

            expect(check).toMatch(/On PostHog Cloud, write no `files not checked` note: every Cloud project takes files\./);
            expect(check).toMatch(/On a self-hosted PostHog, or when you can't tell, write under the sites table, for each site that sends files and still moves, `before cutover: files not checked: send one email from it;/);
            expect(check).toMatch(/Whatever the check showed, a check from this machine says nothing about another network\. For each deployment that runs a moved site with files, write `before cutover: send one email with a new file from <deployment>;/);
        });

        it('names the bundled attachments page as the source for files on a send', async () => {
            const { read } = await packaged();
            const description = read('..', 'SKILL.md');

            expect(description).toMatch(/`attachments\.md` covers files on a send and their error codes\./);
        });

        it('records what Step 7 changes and puts a site back from that list, site by site and then language by language', async () => {
            const { read, rewrite } = await packaged();
            const verify = read('8-verify.md');
            const putBack = verify.match(/## Put a site back(.*)## Write down/)?.[1] ?? '';

            expect(rewrite).toMatch(/## Record what you change/);
            expect(rewrite).toMatch(/One line for each language that has a site that moves: `changes <language>: <SDK> <installed at <version>\|upgraded from <old version> to <new version>\|already at <version>>`/);
            expect(rewrite).toMatch(/One line for each site that moves: `changes <site>: <each source file you edit for it, with each change in it>`/);
            expect(rewrite).toMatch(/Name each change by the function, call, or import it touches, and mark it `\(shared\)` when another moving site in the file uses it too\./);
            expect(rewrite).toMatch(/Write a site's line in the same edit of the plan right after you rewrite that site, before you rewrite the next one/);
            expect(rewrite).toMatch(/never a value: no recipient address, distinct ID, or key/);
            expect(verify).toMatch(/Add each test file you change for a site to the site's `changes` line in the plan, with the provider mock or interception the test had/);
            expect(putBack).toMatch(/For each site you put back, even when other moved sites in its language remain:/);
            expect(putBack).toMatch(/In each test file its line names, restore the tests of this site only to the assertions they had before/);
            expect(putBack).toMatch(/such as `jest\.mock\('resend'\)`, a `mock\.patch` of `resend\.Emails\.send`, or an interception of the provider's HTTP requests/);
            expect(putBack).toMatch(/Leave the tests of each other moved site in the file, and the setup they share, as they are\./);
            expect(putBack).toMatch(/In a file that the `changes` line of a moved site that stays moved also names, revert only the changes this site's line names there, and keep each change that line marks `\(shared\)` while a site that stays moved still uses it/);
            expect(verify).toMatch(/Note each file you fix outside the moved sites for the report, and add it to the `changes` line of the site whose rewrite caused it/);
            expect(putBack).toMatch(/Delete each `before cutover:` note of the site, its other notes under the sites table that describe the move, and its `changes` line\./);
            expect(putBack).toMatch(/When no moved site is left in a language, also undo everything that language's `changes` line names/);
            expect(putBack).toMatch(/each env variable name it added to the env example file that no moved site in another language still reads\./);
            expect(putBack).toMatch(/Revert each change its `changes` line names: the send's rewrite in each source file, each file fixed for it, and each added module\./);
            expect(putBack).not.toMatch(/each module added only for it/);
            expect(putBack).toMatch(/Keep each module this site's line names that a site that stays moved still uses, such as an email brought into the code that both sites send\./);
            expect(putBack).toMatch(/Add each change and module you keep to the `changes` line of a site that stays moved and uses it, marked `\(shared\)`, so that site's put back or its language's undo still finds it\./);
            expect(putBack).toMatch(/Then run the build and the tests once, and record their results for the code as it now is\./);
            expect(read('9-report.md')).toMatch(/except a note that starts with `before cutover:` or `changes`/);
        });

        it('undoes a site in Step 7 with the same guards as Step 8, without reading Step 8 early', async () => {
            const { rewrite } = await packaged();
            const undo = rewrite.match(/When a site turns out to need something `mapping\.md` keeps on the provider,[^\n]*/)?.[0] ?? '';

            expect(undo).toMatch(/In a file that another moving site's `changes` line also names, undo only the changes this site's line names there, and keep each change marked `\(shared\)` while a moving site still uses it\./);
            expect(undo).toMatch(/When no moving site is left in its language, also undo everything that language's `changes` line names: the SDK's install or upgrade, with each change its rewrite file's "Install" made, the code fixed for the upgrade, the email client's module, and each env variable name it added to the env example file that no moving site in another language still reads\. Delete each `before cutover:` note that line names, and the line\./);
            expect(undo).toMatch(/Keep each module this site's line names that a moving site still uses, such as an email brought into the code that both sites send\./);
            expect(undo).toMatch(/Add each change and module you keep to the `changes` line of a moving site that uses it, marked `\(shared\)`, so that site's undo still finds it\./);
            expect(undo).not.toMatch(/Step 8/);
        });

        it('sizes the upload allowance by the upload URLs PostHog issues, retries included', async () => {
            const { report, files } = await packaged();

            expect(report).toMatch(/When a site that moves sends files, add what `file-attachments\.md` says under "Upload allowance"\./);
            expect(files).toMatch(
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
