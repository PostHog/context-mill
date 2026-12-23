import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { expandPartials } from '../skill-generator.js';

const CONFIG_DIR = join(process.cwd(), 'context');
const SKILLS_DIR = join(CONFIG_DIR, 'skills');

const dispatchSteps = readdirSync(SKILLS_DIR)
    .filter((skill) => skill === 'audit' || skill.startsWith('audit-'))
    .flatMap((skill) =>
        readdirSync(join(SKILLS_DIR, skill, 'references')).map((file) => join(skill, 'references', file)),
    )
    .map((path) => [path, expandPartials(readFileSync(join(SKILLS_DIR, path), 'utf8'), CONFIG_DIR)])
    .filter(([, step]) => step.includes('You are an audit subagent.'));

describe('audit steps that fan out to subagents', () => {
    it('finds the steps', () => {
        expect(dispatchSteps.length).toBeGreaterThan(0);
    });

    // The wizard's Pi runtime has no `Agent` tool and its subagents can't reach the audit ledger.
    // A step that only says "dispatch" leaves its checks unresolved there, so the inline route
    // has to come before the dispatch instruction.
    it.each(dispatchSteps)('%s gives the inline route before the dispatch instruction', (_path, step) => {
        const inline = step.search(/do every task yourself.*resolve its check with your own `audit_resolve_checks`/);
        expect(inline).toBeGreaterThan(-1);
        expect(inline).toBeLessThan(step.indexOf('Make **'));
    });
});
