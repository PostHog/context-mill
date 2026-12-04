import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

import { expandSkillGroups, loadSkillsConfig } from '../skill-generator.js';

const CONFIG_DIR = join(process.cwd(), 'context');
const DOCS = 'https://posthog.com/docs/mcp-analytics';
const LANGUAGES = ['TypeScript', 'JavaScript', 'Python', 'Go', 'Ruby', 'Rust'];
const INSTALL_PAGES = ['typescript', 'python', 'go', 'ruby', 'rust'];
const REDIRECTED = ['custom-servers.md', 'installation.md'];
const REPORT_FILE = 'posthog-mcp-analytics-report.md';

const urlOf = (entry) => (typeof entry === 'string' ? entry : entry.url);

describe('mcp-analytics skill family', () => {
    const config = loadSkillsConfig(CONFIG_DIR);
    const variants = expandSkillGroups(config, CONFIG_DIR).filter((s) => s._group === 'instrument-mcp-analytics');
    const urlsOf = (id) => variants.find((s) => s.id === id).docs_urls.map(urlOf);

    // Released wizards install `mcp-analytics` by id, and the integration run loads the `mcp-analytics`
    // menu category to pick a variant, so each variant keeps its former id as an alias in that category.
    it('keeps the command skill and the per-language variants, each under its former name too', () => {
        expect(variants.map((s) => [s.id, s._aliases]).sort()).toEqual([
            ['instrument-mcp-analytics', [{ id: 'mcp-analytics', group: 'mcp-analytics' }]],
            ['instrument-mcp-analytics-python', [{ id: 'mcp-analytics-python', group: 'mcp-analytics' }]],
        ]);
    });

    // Every variant shares one template, which routes to every language's installation page.
    it.each(variants.map((s) => [s.id]))('%s bundles every installation page', (id) => {
        expect(urlsOf(id)).toEqual(
            expect.arrayContaining(INSTALL_PAGES.map((language) => `${DOCS}/installation/${language}.md`)),
        );
    });

    it.each(variants.flatMap((s) => REDIRECTED.map((page) => [s.id, page])))('%s links no redirected page %s', (id, page) => {
        expect(urlsOf(id)).not.toContain(`${DOCS}/${page}`);
    });

    // The generator names each reference after the last URL path segment, so
    // `installation/python.md` and `libraries/python.md` would overwrite each other.
    it.each(variants.map((s) => [s.id]))('%s bundles every doc under a distinct filename', (id) => {
        const filenames = urlsOf(id).map((url) => url.split('/').pop());
        expect(new Set(filenames).size).toBe(filenames.length);
    });

    it.each(LANGUAGES)('the command skill description names %s', (language) => {
        const command = variants.find((s) => s.id === 'instrument-mcp-analytics');
        expect(command.description).toContain(language);
        expect(command.display_name).toContain(language);
    });
});

describe('mcp-analytics instructions', () => {
    const [skill] = expandSkillGroups(loadSkillsConfig(CONFIG_DIR), CONFIG_DIR).filter(
        (s) => s.id === 'instrument-mcp-analytics',
    );
    const text = skill._template;
    const steps = text.split(/^### (?=STEP \d)/m).slice(1);
    const abortSection = text.slice(text.indexOf('### Abort cases'), text.indexOf('## Instructions'));
    const bundled = [...skill.docs_urls, ...skill._sharedDocs].map((entry) => urlOf(entry).split('/').pop());

    it('has seven steps', () => {
        expect(steps.map((step) => step.slice(0, 6))).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `STEP ${n}`));
    });

    // A language part opens with a `#### Go` heading or a bold `**Go` lead.
    it.each(steps.flatMap((step) => ['Go', 'Ruby', 'Rust'].map((language) => [step.slice(0, 6), language, step])))(
        '%s has a %s part',
        (_step, language, step) => {
            expect(step).toMatch(new RegExp(`^(#### ${language}$|\\s*(- )?\\*\\*${language}\\b)`, 'm'));
        },
    );

    it('lists every [ABORT] reason the steps emit in the abort cases', () => {
        const emitted = [...text.matchAll(/`\[ABORT\] ([^`<]+)`/g)].map(([, reason]) => reason);
        const listed = [...abortSection.matchAll(/^- `\[ABORT\] ([^`]+)`/gm)].map(([, reason]) => reason);
        expect(emitted.length).toBeGreaterThan(0);
        expect(listed).toEqual(expect.arrayContaining(emitted));
    });

    it('points only at reference files the skill bundles', () => {
        const named = [...text.matchAll(/`([\w./-]+\.md)`/g)].map(([, file]) => file).filter((f) => f !== REPORT_FILE);
        expect(named.length).toBeGreaterThan(0);
        expect(bundled).toEqual(expect.arrayContaining(named));
    });

    // The wizard's bash fence (wizard src/agent/bash-fence.ts) denies these, so the agent can't run them.
    it.each([
        ['a version constraint, read as a redirect', /`[^`\n]*\b(add|install)\b[^`\n]*[<>][^`\n]*`/],
        ['chained commands', /`[^`\n]*&&[^`\n]*`/],
        ['pytest', /`(python -m )?pytest/],
        ['ruby itself', /`ruby -/],
        ['bundle exec beyond lint tools', /`bundle exec (ruby|rspec|rake)/],
        ['rustc', /`rustc/],
        ['cargo test', /`cargo test/],
        ['bare gofmt', /`gofmt/],
        ['uv add with an @ version', /`uv add [^`]*@/],
    ])('never tells the agent to run %s', (_command, pattern) => {
        expect(text).not.toMatch(pattern);
    });

    it('never has go build write a binary into the project', () => {
        expect(text).not.toMatch(/`go build (?!-o \/dev\/null )/);
    });

    it.each(REDIRECTED)('never names the redirected page %s', (page) => {
        expect(text).not.toContain(page);
    });

    it.each(LANGUAGES)('the unsupported-language abort lists %s as supported', (language) => {
        const line = abortSection.split('\n').find((l) => l.startsWith('- `[ABORT] unsupported language for mcp analytics`'));
        expect(line, 'abort cases list `[ABORT] unsupported language for mcp analytics`').toBeDefined();
        expect(line).toContain(language);
    });

    it('names no supported language as an unsupported example', () => {
        const examples = text.match(/written in anything else \(([^)]*)\)/)?.[1];
        expect(examples, 'guardrail lists examples as "written in anything else (...)"').toBeDefined();
        for (const language of LANGUAGES) expect(examples).not.toMatch(new RegExp(`\\b${language}\\b`));
    });

    // Each SDK's minimum version, read wherever the package name is followed by a version.
    it.each([
        ['@posthog/mcp', /@posthog\/mcp[^\d\n]{0,12}(\d+\.\d+\.\d+)/g, '0.18.0'],
        ['posthog (Python)', /(?<![\w/@-])posthog(?![\w/-])[^\d\n]{0,12}(\d+\.\d+\.\d+)/g, '7.62.0'],
        ['posthogmcpsdk', /posthogmcpsdk[^\d\n]{0,12}(\d+\.\d+\.\d+)/g, '1.34.0'],
        ['posthog-ruby', /posthog-ruby[^\d\n]{0,12}(\d+\.\d+\.\d+)/g, '3.38.0'],
        ['posthog (Rust)', /`posthog` crate[^\d\n]{0,12}(\d+\.\d+\.\d+)/g, '1.0.0'],
        ['posthog-rs', /posthog-rs[^\d\n]{0,12}(\d+\.\d+\.\d+)/g, '1.0.0'],
    ])('states one floor for %s', (_sdk, pattern, floor) => {
        expect([...new Set([...text.matchAll(pattern)].map(([, version]) => version))]).toEqual([floor]);
    });

    it('TypeScript Path C delivers conversation handles', () => {
        const start = text.indexOf('**Path C — custom dispatcher:**');
        const pathC = text.slice(start, text.indexOf('**Path D', start));
        expect(pathC).toContain('posthog.prepareToolResult(result, prepared)');
        expect(pathC).not.toMatch(/[Cc]onversation[- ]id[^.]*(isn't|not) available/);
    });

    it.each([
        ['the Ruby stderr notice stays on', "Never silence the gem's stderr output"],
        ['Ruby reads the token without raising', 'ENV["POSTHOG_PROJECT_TOKEN"]'],
        ['Python P2 prepares each call', 'posthog.prepare_tool_call(name, arguments)'],
        ['Python P2 delivers the conversation handle', 'posthog.prepare_tool_result(result, prepared)'],
        ['Go offers the intent fallback', 'WithIntentFallback'],
        ['Go offers the opt-in missing-capability tool', 'WithMissingCapabilityTool'],
        ['Go reports unknown tools', '`$mcp_unknown_tool`'],
        ['Go reports input_required rounds', '`$mcp_input_required`'],
        ['Go tidies go.mod', '`go mod tidy`'],
        // A bare package name keeps an already-declared version, so these raise one below the floor.
        ['TypeScript upgrades an existing @posthog/mcp', 'The `@` version also raises an already-declared older version'],
        ['TypeScript takes versions from the install doc', 'keeping the `@` version it puts on each name'],
        ['Python raises a declared posthog pin', 'raise that declaration to `posthog>=7.62.0`'],
        ['Rust reports an rmcp bump from cargo add', 'say in the report that `cargo add` raised `rmcp`'],
        ['Rust reads the token without exiting', 'std::env::var("POSTHOG_PROJECT_TOKEN").unwrap_or_default()'],
        ['Rust drains events on shutdown', 'posthog.shutdown().await'],
        ['Ruby 3.4+ gets the gems posthog-ruby requires but does not declare', 'bundle add logger base64'],
    ])('%s', (_claim, needle) => {
        expect(text).toContain(needle);
    });
});

// MCP Analytics is GA and every SDK is supported, so nothing the wizard agent reads may say otherwise.
describe('mcp-analytics GA wording', () => {
    const anySdkStatus = [/\bbeta\b/i, /\bexperimental\b/i, /not officially supported/i];
    // The report skill is shared with other products, so it bans only the MCP SDK wording.
    const files = {
        'skills/instrument-mcp-analytics/description.md': anySdkStatus,
        'skills/instrument-mcp-analytics/config.yaml': anySdkStatus,
        'skills/integration/report/description.md': [/SDK is\s+experimental/i, /not\s+officially\s+supported/i],
    };

    it.each(Object.entries(files).flatMap(([file, labels]) => labels.map((label) => [file, label])))(
        '%s never calls an SDK %s',
        (file, label) => {
            expect(readFileSync(join(CONFIG_DIR, file), 'utf8')).not.toMatch(label);
        },
    );
});
