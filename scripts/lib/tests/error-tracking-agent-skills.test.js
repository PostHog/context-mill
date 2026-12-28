import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { basename, join, resolve } from 'path';

import { expandSkillGroups, loadSkillsConfig } from '../skill-generator.js';

const CONFIG_DIR = join(process.cwd(), 'context');

// The skills a coding agent gets through the MCP server and hog: one omnibus skill per wizard skill family.
const FAMILIES = ['error-tracking-upload-source-maps', 'error-tracking-link-releases'];

function expand() {
    return expandSkillGroups(loadSkillsConfig(CONFIG_DIR), CONFIG_DIR);
}

describe.each(FAMILIES)('the customer copy of %s', (family) => {
    const skills = expand();
    const wizardVariants = skills.filter((skill) => skill._group === family);
    const served = skills.filter((skill) => skill._group === `omnibus/${family}`);

    it('is one customer skill, served under the family name', () => {
        expect(served).toHaveLength(1);
        expect(served[0]).toMatchObject({ id: `omnibus-${family}`, _shortId: 'all', _audience: { audience: 'customer' } });
    });

    it('follows the steps of the skill the wizard installs', () => {
        expect(wizardVariants.length).toBeGreaterThan(0);
        for (const variant of wizardVariants) {
            expect(resolve(served[0]._templatePath)).toBe(resolve(variant._templatePath));
            expect(served[0]._sharedDocs).toEqual(variant._sharedDocs);
        }
    });

    it('carries the page of every platform the wizard supports, and no other', () => {
        const wizardPages = new Set(wizardVariants.flatMap((variant) => variant.docs_urls));
        expect(new Set(served[0].docs_urls)).toEqual(wizardPages);
    });
});

describe('pick-your-platform.md', () => {
    it('names the page of every upload platform', () => {
        const served = expand().find((skill) => skill.id === 'omnibus-error-tracking-upload-source-maps');
        const page = readFileSync(
            join(CONFIG_DIR, 'skills/omnibus/error-tracking-upload-source-maps/references/pick-your-platform.md'),
            'utf8',
        );
        // The Nuxt install page comes with the Nuxt upload page, which the rules name.
        const platformPages = served.docs_urls
            .filter((url) => !url.includes('/installation/'))
            .map((url) => basename(new URL(url).pathname));

        for (const name of platformPages) {
            expect(page).toContain(`\`${name}\``);
        }
    });
});
