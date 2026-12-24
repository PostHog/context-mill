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

    // Each route ends in a saved result only on the runtimes it names. A `dispatch_agent` without `checks`
    // loses results, and its subagents have no PostHog access, so a check that queries PostHog stays with the agent.
    it.each(dispatchSteps)('%s names a route for each runtime before its first task', (_path, step) => {
        const routes = [
            /^- \*\*`dispatch_agent` with a `checks` parameter:\*\* make one call per task.*its check ids in `checks`.*Do every task that queries PostHog yourself.*If a call fails, resolve any of its checks still pending yourself\.$/m,
            /^- \*\*`Agent`, whose subagents can call `audit_resolve_checks`:\*\* make one call per task/m,
            /^- \*\*Anything else, such as a `dispatch_agent` without `checks`:\*\* do every task yourself\.$/m,
            /^To do a task yourself, follow its `prompt`, then resolve its check with your own `audit_resolve_checks` call\./m,
            /^### /m,
        ].map((route) => step.search(route));
        expect(routes).not.toContain(-1);
        expect(routes).toEqual([...routes].sort((a, b) => a - b));
    });

    // A second dispatch instruction in the step would override the route for the runtime.
    it.each(dispatchSteps)('%s leaves how to dispatch to the shared instruction', (_path, step) => {
        expect(step).not.toMatch(/`Agent` tool calls?\b/);
    });
});
