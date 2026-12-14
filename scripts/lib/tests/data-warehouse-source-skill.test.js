/**
 * Both warehouse skills have a runtime contract with the wizard's
 * `connect_sources` tool (PostHog/wizard#1680), which replaced the agent-written
 * connect step, so the contract is pinned here.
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

const RETIRED_CONNECT_STEP = /wizard_ask|data-warehouse-source-connect-link|data-warehouse-stored-credentials-list|new-source\?kind=/;

describe.each([
    ['data-warehouse-source', DESCRIPTION],
    ['integration warehouse step', STEP_SKILL],
])('%s connect contract', (_skillName, skillText) => {
    it('connects every source through one connect_sources call and writes no link', () => {
        expect(skillText).toMatch(/One `connect_sources` call for every source/);
        expect(skillText).toMatch(/Write no URL/);
        expect(skillText).not.toMatch(RETIRED_CONNECT_STEP);
    });
});

describe('data-warehouse-source reporting contract', () => {
    it('requires a created-count line so a no-op run cannot read as a success', () => {
        expect(DESCRIPTION).toMatch(/Created N of M detected sources in PostHog/);
        expect(DESCRIPTION).toMatch(/An opened page is a handoff, not a created source/);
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
    it('keeps every credential out of the agent and its tool arguments', () => {
        expect(STEP_SKILL).toMatch(/No secret passes through you/);
        expect(STEP_SKILL).not.toMatch(/`external-data-sources-create`/);
    });

    it('requires a connected-count line and a matching complete_task status', () => {
        expect(STEP_SKILL).toMatch(/Connected N of M detected sources/);
        expect(STEP_SKILL).toMatch(/An opened page is a handoff, not a\s+connection/);
        for (const status of ['`done`', '`not needed`', '`failed`']) {
            expect(STEP_SKILL).toContain(status);
        }
        expect(STEP_SKILL).toMatch(/you connected at least one source/);
    });
});
