/**
 * The data-warehouse-source skill has a runtime contract with the wizard's
 * `wizard_ask` tool. The wizard counts its batching guard per `subject`, so a
 * run that walks 5-8 detected sources is only safe while this skill tells the
 * agent to tag every call. Telemetry showed the earlier text costing most of
 * the wizard's warehouse connections, so the contract is pinned here.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { expandSkillGroups, generateSkill, loadSkillsConfig } from '../skill-generator.js';

const CONFIG_DIR = join(process.cwd(), 'context');
const DESCRIPTION = readFileSync(
    join(CONFIG_DIR, 'skills', 'data-warehouse-source', 'description.md'),
    'utf8',
);

const REFERENCES_DIR = join(CONFIG_DIR, 'skills', 'data-warehouse-source', 'references');
const CATALOG_HINTS = readFileSync(join(REFERENCES_DIR, 'catalog-hints.md'), 'utf8');
const ORM_RECIPES = ['django', 'rails', 'prisma', 'sqlalchemy', 'typeorm', 'drizzle', 'sequelize'];

/** The skill the install flow's seeded `warehouse` task loads. */
const STEP_SKILL = readFileSync(
    join(CONFIG_DIR, 'skills', 'integration', 'warehouse', 'description.md'),
    'utf8',
);

describe('data-warehouse-source skill config', () => {
    it('expands to the single setup variant the wizard program loads', () => {
        const config = loadSkillsConfig(CONFIG_DIR);
        const skills = expandSkillGroups(config, CONFIG_DIR).filter(
            (s) => s._group === 'data-warehouse-source',
        );

        expect(skills.map((s) => s.id)).toEqual(['data-warehouse-source-setup']);
    });
});

describe('data-warehouse-source credential batching contract', () => {
    it('tells the agent to tag every wizard_ask call with a subject', () => {
        expect(DESCRIPTION).toMatch(/optional `subject` tag/);
        expect(DESCRIPTION).toMatch(/One `mcp__wizard-tools__wizard_ask` call per source/);
        expect(DESCRIPTION).toMatch(/set `subject` to the source kind/i);
    });

    it('states that the batching guard counts per subject, not per run', () => {
        expect(DESCRIPTION).toMatch(/counts its batching guard per subject/);
        expect(DESCRIPTION).toMatch(/never interrupted/);
    });

    it('forbids packing two sources into one 8-question call', () => {
        expect(DESCRIPTION).toMatch(/Never put two different sources in one call/);
    });

    it('frames the one-time nudge as retryable, not as a stop signal', () => {
        // Agents read the old nudge as a refusal and fell back to browser links.
        expect(DESCRIPTION).toMatch(/not a refusal and not a reason to stop/);
    });

    it('keeps the cancel/timeout refund promise the runtime honours', () => {
        expect(DESCRIPTION).toMatch(
            /cancelled or timed-out `wizard_ask` does \*\*not\*\* count against the per-run cap/,
        );
    });

    it('tells the agent to keep going after a single cancellation', () => {
        // One declined source used to end credential collection for the rest.
        expect(DESCRIPTION).toMatch(/A cancellation applies to that source only/);
        expect(DESCRIPTION).toMatch(/Do not stop the run/);
    });
});

describe('data-warehouse-source reporting contract', () => {
    it('requires a created-count line so a no-op run cannot read as a success', () => {
        expect(DESCRIPTION).toMatch(/Created N of M detected sources in PostHog/);
        expect(DESCRIPTION).toMatch(/A deep link is a handoff, not a created source/);
        expect(DESCRIPTION).toMatch(/Do not describe the run as complete, successful, or set up/);
    });

    it('maps each outcome onto a complete_task status the tool accepts', () => {
        for (const status of ['`done`', '`not needed`', '`failed`']) {
            expect(DESCRIPTION).toContain(status);
        }
        expect(DESCRIPTION).toMatch(/you created at least one source in PostHog/);
        expect(DESCRIPTION).toMatch(/you created no source, and a retry cannot change that/);
    });

    it('invents no status vocabulary beyond the two wizard abort cases', () => {
        const aborts = [...DESCRIPTION.matchAll(/\[ABORT\] ([^\n`.]+)/g)].map((m) => m[1].trim());
        expect([...new Set(aborts)].sort()).toEqual([
            'No data source detected',
            'Source creation failed',
        ]);
    });
});

describe('integration warehouse step skill', () => {
    it('tells the seeded install task to ask once per source, tagged with a subject', () => {
        expect(STEP_SKILL).toMatch(/One `wizard_ask` call per source, tagged with `subject`/);
        expect(STEP_SKILL).toMatch(/counts its batching guard per subject/);
        expect(STEP_SKILL).toMatch(/never interrupted/);
    });

    it('no longer asks the agent to pack several sources into one call', () => {
        // The old text told the agent to dodge the run-wide nudge by packing
        // sources together. Five sources need 15-25 fields, so that advice was
        // impossible and the agent fell back to browser links instead.
        expect(STEP_SKILL).not.toMatch(/pack\s+several sources into one call/);
        expect(STEP_SKILL).not.toMatch(/don't make one call per source/);
        expect(STEP_SKILL).toMatch(/Never put two different sources in one call/);
    });

    it('scopes a cancellation to one source instead of ending the round', () => {
        expect(STEP_SKILL).toMatch(/A decline answers one source, not the run/);
        expect(STEP_SKILL).toMatch(/Stop asking only after two cancellations/);
    });

    it('keeps every credential out of the agent and its tool arguments', () => {
        // The gateway operator prompt forbids secrets in tool arguments, so an
        // agent that collects typed credentials reports itself blocked.
        expect(STEP_SKILL).toMatch(/No secret passes through you/);
        expect(STEP_SKILL).toMatch(/`data-warehouse-source-connect-link`/);
        expect(STEP_SKILL).toMatch(/`data-warehouse-stored-credentials-list`/);
        expect(STEP_SKILL).toMatch(/payload: \{ "credential_id": "<id>" \}/);
        expect(STEP_SKILL).not.toMatch(/plain `text` answers/);
        expect(STEP_SKILL).not.toMatch(/`external-data-sources-create`/);
    });

    it('requires a connected-count line and a matching complete_task status', () => {
        expect(STEP_SKILL).toMatch(/Connected N of M detected sources/);
        expect(STEP_SKILL).toMatch(/A deep link is a handoff, not a\s+connection/);
        for (const status of ['`done`', '`not needed`', '`failed`']) {
            expect(STEP_SKILL).toContain(status);
        }
        expect(STEP_SKILL).toMatch(/you connected at least one source/);
    });
});

/**
 * The catalog hints step sends descriptions to a PostHog tool whose shape is fixed,
 * and reads a prompt section that the wizard writes. Both are contracts with other
 * repos, so they are pinned here.
 */
describe('data-warehouse-source catalog hints step', () => {
    let outputDir;

    afterEach(() => {
        if (outputDir) rmSync(outputDir, { recursive: true, force: true });
        outputDir = undefined;
    });

    it('bundles the catalog hints reference and a recipe for each ORM, and every reference path resolves', async () => {
        const config = loadSkillsConfig(CONFIG_DIR);
        const skill = expandSkillGroups(config, CONFIG_DIR).find((s) => s.id === 'data-warehouse-source-setup');
        outputDir = mkdtempSync(join(tmpdir(), 'warehouse-skill-'));
        await generateSkill({
            skill,
            version: 'test',
            repoRoot: process.cwd(),
            configDir: CONFIG_DIR,
            outputDir,
            skipPatterns: { global: [], examples: {} },
            commandmentsConfig: { commandments: {} },
            skillTemplate: skill._template,
            sharedDocs: skill._sharedDocs,
            fetchDocFn: async () => ({ content: '# Source docs\n', title: 'Source docs' }),
        });
        const skillDir = join(outputDir, skill.id);
        const files = ['SKILL.md', ...readdirSync(join(skillDir, 'references')).map((name) => join('references', name))];
        const missing = files.flatMap((file) =>
            (readFileSync(join(skillDir, file), 'utf8').match(/references\/[A-Za-z0-9_./-]+\.md/g) ?? [])
                .filter((reference) => !existsSync(join(skillDir, reference)))
                .map((reference) => `${file} -> ${reference}`),
        );

        expect(missing).toEqual([]);
        const skillMd = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
        for (const name of ['catalog-hints', ...ORM_RECIPES.map((orm) => `catalog-hints-${orm}`)]) {
            expect(skillMd).toContain(`references/${name}.md`);
        }
    });

    it('keeps every example description inside the tool contract', () => {
        const keys = ['column_name', 'description', 'table_name'];
        const examples = ['catalog-hints', ...ORM_RECIPES.map((orm) => `catalog-hints-${orm}`)].flatMap((name) =>
            [...readFileSync(join(REFERENCES_DIR, `${name}.md`), 'utf8').matchAll(/```json\n(.*?)```/gs)]
                .flatMap(([, block]) => [JSON.parse(block)].flat())
                .map((example) => ({ name, example })),
        );

        expect(examples.length).toBeGreaterThan(ORM_RECIPES.length);
        for (const { name, example } of examples) {
            expect(Object.keys(example).sort(), name).toEqual(keys);
            expect(example.description.length, name).toBeLessThanOrEqual(500);
        }
    });

    it('reads the catalog hints section the wizard writes into the prompt', () => {
        expect(CATALOG_HINTS).toContain(
            '## Catalog hints\nORM and SQL signals:\n- Django\n- Prisma\n- SQL: db/structure.sql',
        );
        expect(CATALOG_HINTS).toContain('No ORM models or SQL files found. Skip the catalog hints step.');
        // The setup agent asks the user before login, and sends this line when the answer is no.
        expect(CATALOG_HINTS).toContain('The user did not choose this step. Skip the catalog hints step.');
        expect(CATALOG_HINTS).toMatch(/skip it, unless the user asked you for descriptions or joins from the code/);
    });

    it('treats a missing tool as a skip that never changes the task status', () => {
        for (const text of [DESCRIPTION, CATALOG_HINTS]) {
            expect(text).toContain('Code descriptions are not available for this project yet.');
        }
        expect(CATALOG_HINTS).toMatch(/Do not ask the user to reauthorize/);
        expect(DESCRIPTION).toMatch(/The catalog hints step never changes the status/);
        // A live-query source never syncs, so its descriptions would be stored and never shown.
        expect(CATALOG_HINTS).toMatch(/Skip a `direct` source, because it never syncs/);
    });

    it('looks for the relations that the database does not enforce', () => {
        // Without these steps, an agent that found the Stripe ids stopped before the ids inside the app's own database.
        expect(CATALOG_HINTS).toMatch(/Look for all three, also when the project has one schema file/);
        expect(CATALOG_HINTS).toMatch(/Remove each column that has a foreign key in the database/);
        expect(CATALOG_HINTS).toMatch(/A column name alone is not sufficient/);
    });

    it('resends a refused batch once at most and reports only what the tool saved', () => {
        expect(CATALOG_HINTS).toMatch(/Send the corrected call one more time\. Never send it a third time\./);
        expect(CATALOG_HINTS).toMatch(/Report only what the tool saved/);
        expect(CATALOG_HINTS).toMatch(/Describe at most 50 tables for each source/);
        expect(CATALOG_HINTS).toMatch(/Do not read the models yourself\. Subagents find, read, and describe the model of every table/);
        expect(CATALOG_HINTS).toMatch(/Write down the result before you read any model/);
        for (const text of [DESCRIPTION, CATALOG_HINTS]) {
            expect(text).toMatch(/checked \d+ synced tables, found a model for \d+, and described \d+/);
        }
    });

    it('reads the models in subagent batches with a self-contained prompt', () => {
        // An agent that reads the models itself stops after a few tables, or reads only the signal files from the prompt.
        expect(CATALOG_HINTS).toMatch(/Reading only the files in your prompt does not finish the step/);
        for (const text of [DESCRIPTION, CATALOG_HINTS]) {
            expect(text).toMatch(/batches of about 10 tables/);
        }
        expect(CATALOG_HINTS).toMatch(/one `dispatch_agent` call for each batch, all in one message/);
        expect(CATALOG_HINTS).toMatch(/When you have no subagent tool, do the batches yourself/);
        expect(CATALOG_HINTS).toMatch(/Do the "Each batch has these steps" list of its step 5/);
        expect(CATALOG_HINTS).toMatch(/Do not change `exactly one` to `at most one`/);
    });

    it('sends the joins that the code states with the join candidates tool', () => {
        expect(CATALOG_HINTS).toMatch(/`data-catalog-join-candidates-create`/);
        for (const origin of ['identify', 'vendor_id', 'orm']) {
            expect(CATALOG_HINTS).toContain(`**\`${origin}\`**`);
        }
        // A column name alone does not show that the column holds the vendor ID.
        expect(CATALOG_HINTS).toMatch(/A column name such as `stripe_customer_id` alone is not sufficient/);
        expect(CATALOG_HINTS).toMatch(/Other sources in this project/);
        // Stripe is often connected before the app database, so a run that lists only its own sources misses the join.
        expect(CATALOG_HINTS).toMatch(/also a source that existed before this run\. Call `external-data-sources-list`/);
        // With 289 items from the subagents, the main agent sent one item for each table, so subagents send their own.
        expect(CATALOG_HINTS).toMatch(/Use `call_posthog_tool` with the tool `external-data-sources-catalog-hints-create`/);
        expect(CATALOG_HINTS).toMatch(/Source id: <the source id from external-data-sources-list>/);
        expect(CATALOG_HINTS).toMatch(/Do not choose a subset/);
    });

    it('starts from a source that the connect page or the create call made', () => {
        // The wizard connects sources on the PostHog connect page, so no create response holds the source or its tables.
        expect(CATALOG_HINTS).toMatch(/Either `connect_sources` marks it connected, or `external-data-sources-create` returned success for it/);
        expect(CATALOG_HINTS).toMatch(/Call `external-data-sources-retrieve` with that `id`\. Its `schemas` rows are the only list of valid tables/);
        expect(CATALOG_HINTS).toMatch(/Keep only the rows with `should_sync: true`/);
        expect(CATALOG_HINTS).toMatch(/Call `external-data-schemas-retrieve` with the row's `id`/);
        expect(CATALOG_HINTS).not.toMatch(/external-data-sources-db-schema|create response|external-data-schemas-list/);
    });
});
