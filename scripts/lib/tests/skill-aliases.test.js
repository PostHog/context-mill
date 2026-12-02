import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import matter from 'gray-matter';

import { expandSkillGroups, generateSkill, serializeSkill } from '../skill-generator.js';
import { reconcileOrphans, writeAliasSkills, writeManifestAndMenu } from '../build-phases.js';

const URI_SCHEMA = `
manifest_version: "1.0"
scheme: posthog://
patterns:
  skill: skills/{group}/{id}
  doc: docs/{id}
`;

const group = (extra = {}) => ({
    type: 'skill',
    description: 'Instrument an example.',
    variants: [{ id: 'all', display_name: 'any project' }, { id: 'python', display_name: 'a Python project' }],
    ...extra,
});

let dir;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-aliases-'));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('skill aliases', () => {
    it('gives every variant its former id, in the former group', () => {
        const skills = expandSkillGroups({ 'instrument-example': group({ aliases: ['example'] }) }, dir);

        expect(skills.map(skill => [skill.id, skill._aliases])).toEqual([
            ['instrument-example', [{ id: 'example', group: 'example' }]],
            ['instrument-example-python', [{ id: 'example-python', group: 'example' }]],
        ]);
    });

    it.each([
        ['a name that is not kebab-case', { 'instrument-example': group({ aliases: ['Example'] }) }, /kebab-case/],
        ['an empty list', { 'instrument-example': group({ aliases: [] }) }, /non-empty list/],
        [
            "another skill's id",
            { example: group({ aliases: ['other-python'], variants: [{ id: 'all' }] }), other: group() },
            /alias "other-python" is already the name of skill "other-python"/,
        ],
        [
            'the name of a group',
            { 'instrument-example': group({ aliases: ['other'] }), other: group() },
            /alias group "other" is the name of a skill group/,
        ],
        [
            'the name an omnibus skill is served under',
            {
                example: group({ aliases: ['instrument-logs'] }),
                'omnibus/instrument-logs': group({ audience: 'customer' }),
            },
            /alias "instrument-logs" is already the name of skill "omnibus-instrument-logs"/,
        ],
        [
            "another skill's alias",
            { first: group({ aliases: ['example'] }), second: group({ aliases: ['example'] }) },
            /alias "example" is already the name of an alias of skill "first"/,
        ],
        [
            'aliases set on a variant',
            { example: group({ variants: [{ id: 'all', display_name: 'any project', aliases: ['old'] }] }) },
            /set aliases on the group/,
        ],
    ])('fails the build on %s', (_name, config, message) => {
        expect(() => expandSkillGroups(config, dir)).toThrow(message);
    });

    it('lists the aliases in SKILL.md, and gives each alias a copy that names itself', async () => {
        fs.mkdirSync(path.join(dir, 'skills', 'instrument-example', 'references'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'skills', 'instrument-example', 'description.md'), '# Example\n\nSteps.\n');
        const [skill] = expandSkillGroups(
            { 'instrument-example': group({ template: 'description.md', aliases: ['example', 'older-example'] }) },
            dir,
        );
        const outputDir = path.join(dir, 'out');
        await generateSkill({
            skill,
            version: 'test',
            repoRoot: dir,
            configDir: dir,
            outputDir,
            skipPatterns: { global: [], examples: {} },
            commandmentsConfig: { commandments: {} },
            skillTemplate: skill._template,
            sharedDocs: [],
        });

        const written = writeAliasSkills({ skills: [serializeSkill(skill)], skillsDir: outputDir });

        const real = matter(fs.readFileSync(path.join(outputDir, 'instrument-example', 'SKILL.md'), 'utf8'));
        const alias = matter(fs.readFileSync(path.join(outputDir, 'example', 'SKILL.md'), 'utf8'));
        expect(written).toEqual(['example', 'older-example']);
        expect(real.data).toMatchObject({ name: 'instrument-example', metadata: { aliases: 'example, older-example' } });
        expect(alias.data).toEqual({ ...real.data, name: 'example', metadata: { author: 'PostHog', version: 'test' } });
        expect(alias.content).toBe(real.content);
    });
});

describe('aliases in the manifest and on the menu', () => {
    const skill = {
        id: 'instrument-example',
        shortId: 'all',
        name: 'Instrument an example.',
        displayName: 'any project',
        group: 'instrument-example',
        description: 'Instrument an example.',
        tags: ['example'],
        cli: { role: 'command', command: 'example' },
        aliases: [{ id: 'example', group: 'example' }],
    };
    const distDir = () => path.join(dir, 'dist');
    const read = name => JSON.parse(fs.readFileSync(path.join(distDir(), 'skills', name), 'utf8'));

    beforeEach(() => {
        fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'config', 'uri-schema.yaml'), URI_SCHEMA);
        writeManifestAndMenu({
            allSkills: [skill],
            docContents: {},
            distDir: distDir(),
            configDir: path.join(dir, 'config'),
            version: '1.2.3',
        });
    });

    it('lists the skill once in the manifest, naming its aliases', () => {
        expect(read('manifest.json').resources.map(({ id, aliases }) => ({ id, aliases }))).toEqual([
            { id: 'instrument-example', aliases: ['example'] },
        ]);
    });

    // A released wizard installs a skill by its menu id and loads a category by name.
    it('lists the alias on the menu under its former category, pointing at its own zip', () => {
        const { categories, cliEntries } = read('skill-menu.json');

        expect(Object.fromEntries(Object.entries(categories).map(([key, entries]) => [key, entries.map(e => e.id)]))).toEqual({
            'instrument-example': ['instrument-example'],
            example: ['example'],
        });
        expect(categories.example[0]).toEqual({
            id: 'example',
            name: 'Instrument an example.',
            downloadUrl: 'https://github.com/PostHog/context-mill/releases/download/v1.2.3/example.zip',
            title: 'any project',
            description: 'Instrument an example.',
            tags: ['example'],
        });
        expect(cliEntries.map(entry => entry.skillId)).toEqual(['instrument-example']);
    });

    it('keeps the alias zips when it removes orphans', () => {
        for (const id of ['instrument-example', 'example', 'removed']) {
            fs.writeFileSync(path.join(distDir(), 'skills', `${id}.zip`), '');
        }

        expect(reconcileOrphans({ allSkills: [skill], distDir: distDir() })).toEqual(['removed.zip']);
    });
});
