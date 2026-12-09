/**
 * The wizard loads these warehouse skills and refuses every tool that creates a
 * source from a tool argument, so each skill must send sources to PostHog's
 * connect page. The flow it teaches is pinned here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

import { expandSkillGroups, loadSkillsConfig } from '../skill-generator.js';

const CONFIG_DIR = join(process.cwd(), 'context');
const DESCRIPTION = readFileSync(
    join(CONFIG_DIR, 'skills', 'data-warehouse-source', 'description.md'),
    'utf8',
);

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

describe('data-warehouse-source abort contract', () => {
    it('aborts only when no source was detected, so a failed link still reaches the report', () => {
        const aborts = [...DESCRIPTION.matchAll(/\[ABORT\] ([^\n`.]+)/g)].map((m) => m[1].trim());
        expect([...new Set(aborts)]).toEqual(['No data source detected']);
    });
});

const REFUSED_TOOLS = [
    'external-data-sources-create',
    'external-data-sources-db-schema',
    'data-warehouse-source-setup',
    'external-data-sources-check-cdc-prerequisites-create',
    'external-data-sources-partial-update',
    'external-data-sources-update-webhook-inputs-create',
];

/** The wizard refuses these tools, so the skills it loads must send every source to the connect page. */
const CONNECT_PAGE_SKILLS = {
    'integration-warehouse': STEP_SKILL,
    'data-warehouse-source': DESCRIPTION,
};

describe.each(Object.entries(CONNECT_PAGE_SKILLS))('%s connect-page contract', (_name, skill) => {
    it('builds a connect link per source that creates the source on save', () => {
        expect(skill).toMatch(/`data-warehouse-source-connect-link`/);
        expect(skill).toMatch(/Append `&return_to=index` to the\s+`connect_url`/);
        expect(skill).toMatch(/`index_url`/);
    });

    it('shares every link in one wizard_ask, then checks the source list', () => {
        expect(skill).toMatch(/ONE `wizard_ask` call with `subject: "warehouse"`/);
        expect(skill).toMatch(/Call `external-data-sources-list` again/);
        expect(skill).toMatch(/A decline ends the ask/);
    });

    it('names each refused tool once and never stored credentials', () => {
        for (const tool of REFUSED_TOOLS) {
            expect(skill.split(`\`${tool}\``).length - 1, tool).toBe(1);
        }
        expect(skill).not.toMatch(/data-warehouse-stored-credentials-list|credential_id/);
    });

    it('sends every source to the connect page, with no mode split', () => {
        expect(skill).toMatch(/Every source goes to PostHog's connect page, OAuth sources included/);
        expect(skill).not.toMatch(/`in-cli`|`deep-link`|\*\*mode\*\*|Respect the mode/);
        expect(skill).not.toMatch(/every detected source is `deep-link`/);
    });

    it('requires a connected-count line and a matching complete_task status', () => {
        expect(skill).toMatch(/(Connected|Created) N of M detected sources/);
        expect(skill).toMatch(/A link is a handoff, not a\s+(connection|created source)/);
        for (const status of ['`done`', '`not needed`', '`failed`']) {
            expect(skill).toContain(status);
        }
        expect(skill).toMatch(/you (connected|created) at least one source/);
    });
});
