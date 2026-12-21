/**
 * Skill Generator
 *
 * Generates Agent Skills packages by combining:
 * - Example code (processed into markdown)
 * - Documentation (fetched from URLs)
 * - Commandments (based on tags)
 */

/**
 * Optional `cli:` block in a skill's `config.yaml` — declares whether and how
 * the skill appears in the wizard CLI. Parsed by `parseCliBlock`, propagated by
 * `expandSkillGroups`, emitted into `dist/skills/cli-manifest.json` (the wizard
 * snapshots that manifest to derive its skill-backed command surface).
 *
 * Full schema, the YAML→command mapping, the flat-vs-family convention, and the
 * naming rules live in CONTRIBUTING.md § "How skills get into the wizard CLI".
 *
 * @typedef {Object} CliRoleBlock
 * @property {'command' | 'skill' | 'internal'} role
 *   How the skill appears: a typed `command`, a `skill` reachable via
 *   `wizard skill <id>`, or `internal` (hidden). Skills with no `cli:` block
 *   default to `skill` and are not emitted into `cli-manifest.json`.
 * @property {string} [command]
 *   The user-typed word that registers this skill (e.g. `'feature-flags'` in
 *   `wizard audit feature-flags`). Required when `role` is `'command'`;
 *   defaults to the variant id when omitted, except the magic `id: all`
 *   variant, which requires an explicit `command`. Use the full PostHog
 *   product name, not a shorthand.
 * @property {string} [parentCommand]
 *   The command this skill nests under (e.g. `'audit'`). Omit for flat commands.
 * @property {boolean} [default]
 *   When true, this leaf is pre-highlighted in the family's interactive picker
 *   (`wizard <family>` → Enter runs it). The picker still opens (discovery +
 *   consent); this just makes the obvious choice one keystroke. At most one
 *   leaf per family should be marked.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import yaml from 'js-yaml';
import matter from 'gray-matter';
import { processExample, loadSkipPatterns, mergeSkipPatterns, defaultPlugins } from './example-processor.js';
import { CLI_ROLES, validateCommandName } from './cli-block-validation.js';

/**
 * Load YAML config file
 */
function loadYaml(configPath) {
    const content = fs.readFileSync(configPath, 'utf8');
    return yaml.load(content);
}

// A line that is exactly `{{> name}}` is replaced at build time with the body
// of `<configDir>/shared/name.md` (frontmatter stripped), so shared prose like
// the MCP tool-calling grammar lives in one canonical file and every skill that
// includes it stays in sync.
const PARTIAL_DIRECTIVE = /^([ \t]*)\{\{>\s*([a-z0-9-]+)\s*\}\}[ \t]*$/gm;

function expandPartials(body, configDir) {
    return body.replace(PARTIAL_DIRECTIVE, (_match, indent, name) => {
        const partialPath = path.join(configDir, 'shared', `${name}.md`);
        if (!fs.existsSync(partialPath)) {
            throw new Error(`Partial include {{> ${name}}} references missing file ${partialPath}`);
        }
        return matter(fs.readFileSync(partialPath, 'utf8')).content.trim()
            .split('\n')
            .map(line => (line ? indent + line : line))
            .join('\n');
    });
}

/**
 * Validate and normalize a raw `cli:` block from a skill `config.yaml`.
 * Returns `null` when the block is absent, throws on malformed input.
 *
 * Naming-convention checks (kebab-case, length 2–20, no reserved words,
 * no internal-flag collisions) run on every `command` and `parentCommand`
 * value before the resolved block is returned.
 *
 * `context` is a human-readable label used in error messages (e.g.
 * `'Skill group "audit-events"'` or
 * `'Skill group "migrate", variant "statsig"'`).
 *
 * @param {unknown} raw
 * @param {string} context
 * @returns {{ role: 'command' | 'skill' | 'internal', command?: string, parentCommand?: string, default?: boolean } | null}
 */
function parseCliBlock(raw, context) {
    if (raw == null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`${context}: cli block must be an object`);
    }
    const { role, command, parentCommand, default: isDefault, ...rest } = raw;
    const unknownKeys = Object.keys(rest);
    if (unknownKeys.length > 0) {
        throw new Error(`${context}: cli block has unknown keys: ${unknownKeys.join(', ')}`);
    }
    if (!role) {
        throw new Error(`${context}: cli.role is required`);
    }
    if (!CLI_ROLES.includes(role)) {
        throw new Error(`${context}: cli.role must be one of ${CLI_ROLES.join(', ')} (got "${role}")`);
    }
    const result = { role };
    if (command != null) {
        if (typeof command !== 'string' || command.length === 0) {
            throw new Error(`${context}: cli.command must be a non-empty string when set`);
        }
        validateCommandName(command, 'command', context);
        result.command = command;
    }
    if (parentCommand != null) {
        if (typeof parentCommand !== 'string' || parentCommand.length === 0) {
            throw new Error(`${context}: cli.parentCommand must be a non-empty string when set`);
        }
        validateCommandName(parentCommand, 'parentCommand', context);
        result.parentCommand = parentCommand;
    }
    if (isDefault != null) {
        if (typeof isDefault !== 'boolean') {
            throw new Error(`${context}: cli.default must be a boolean when set`);
        }
        if (isDefault) result.default = true;
    }
    return result;
}

const SKILL_AUDIENCES = ['customer', 'internal'];

// Consumers that hand skills to a customer's agent (the PostHog MCP server, the `hog` CLI)
// read these two fields from the SKILL.md frontmatter. They serve only `customer` skills, and
// a skill with a `feature_flag` only to callers that have the flag.
/**
 * @param {{ audience?: unknown, feature_flag?: unknown }} group
 * @param {string} context
 * @returns {{ audience: 'customer' | 'internal', featureFlag?: string } | null}
 */
function parseAudience(group, context) {
    const { audience, feature_flag: featureFlag } = group;
    if (audience == null) {
        if (featureFlag != null) {
            throw new Error(`${context}: feature_flag needs an audience`);
        }
        return null;
    }
    if (!SKILL_AUDIENCES.includes(audience)) {
        throw new Error(`${context}: audience must be one of ${SKILL_AUDIENCES.join(', ')} (got "${audience}")`);
    }
    if (featureFlag == null) return { audience };
    if (typeof featureFlag !== 'string' || featureFlag.length === 0) {
        throw new Error(`${context}: feature_flag must be a non-empty string when set`);
    }
    if (audience !== 'customer') {
        throw new Error(`${context}: only a customer skill can have a feature_flag`);
    }
    return { audience, featureFlag };
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GROUP_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;

/**
 * Validate a group's `aliases:` list: the keys the group had before a rename, such as
 * `mcp-analytics` or `integration/session-replay`.
 * Returns [] when the group sets none, throws on malformed input.
 *
 * @param {unknown} raw
 * @param {string} key the group's composite key
 * @returns {string[]}
 */
function parseAliases(raw, key) {
    if (raw == null) return [];
    const context = `Skill group "${key}"`;
    if (!Array.isArray(raw) || raw.length === 0) {
        throw new Error(`${context}: aliases must be a non-empty list of former group keys`);
    }
    for (const alias of raw) {
        if (typeof alias !== 'string' || !GROUP_KEY.test(alias)) {
            throw new Error(`${context}: alias "${alias}" must be a group key: kebab-case names joined by "/"`);
        }
    }
    if (new Set(raw).size !== raw.length) {
        throw new Error(`${context}: aliases lists a name twice`);
    }
    return raw;
}

/**
 * The id each variant of a group had under each former key, built the way the
 * skill id is: the key with `/` as `-`, then `-<variant>` for a variant other than `all`.
 *
 * @param {string[]} groupAliases
 * @param {{ id: string }} variant
 * @returns {{ id: string, group: string }[]}
 */
function variantAliases(groupAliases, variant) {
    return groupAliases.map(alias => {
        const dashed = alias.replace(/\//g, '-');
        return { id: variant.id === 'all' ? dashed : `${dashed}-${variant.id}`, group: alias };
    });
}

/**
 * The name a consumer serves a skill under. The PostHog MCP server and `hog` serve
 * an omnibus skill without its `omnibus-` prefix.
 */
const servedName = skill => (skill._group.startsWith('omnibus/') ? skill.id.replace(/^omnibus-/, '') : skill.id);

/**
 * Fail the build when an alias could resolve to two skills: it takes the name of
 * a skill (as built or as served), of a group, or of another alias.
 */
function validateAliases(skills) {
    const names = new Map();
    for (const skill of skills) {
        names.set(skill.id, `skill "${skill.id}"`);
        names.set(servedName(skill), `skill "${skill.id}"`);
    }
    const groups = new Set(skills.flatMap(skill => [skill._group, skill._group.replace(/\//g, '-')]));
    for (const skill of skills) {
        for (const alias of skill._aliases) {
            if (groups.has(alias.group)) {
                throw new Error(`Skill "${skill.id}": alias group "${alias.group}" is the name of a skill group`);
            }
            const taken = names.get(alias.id);
            if (taken) {
                throw new Error(`Skill "${skill.id}": alias "${alias.id}" is already the name of ${taken}`);
            }
            names.set(alias.id, `an alias of skill "${skill.id}"`);
        }
    }
}

/**
 * Merge a group-level cli block with a variant-level override and fill in
 * the implicit command name for the `command` role. Returns `null` when
 * neither level declared a block.
 *
 * For `role: 'command'`, the command name falls back to the variant's
 * short id (e.g. parentCommand `migrate` + variant `statsig` →
 * `wizard migrate statsig`). The `id: 'all'` variant is special — its
 * skill id collapses to the group key, so the command name has to be
 * set explicitly at the group level.
 *
 * @param {ReturnType<typeof parseCliBlock>} groupCli
 * @param {ReturnType<typeof parseCliBlock>} variantCli
 * @param {{ id: string }} variant
 * @param {string} groupKey
 */
function resolveVariantCli(groupCli, variantCli, variant, groupKey) {
    if (!groupCli && !variantCli) return null;
    const merged = { ...(groupCli ?? {}), ...(variantCli ?? {}) };
    if (merged.role === 'command' && !merged.command) {
        if (variant.id === 'all') {
            throw new Error(
                `Skill group "${groupKey}", variant "all": cli.command is required at the group level when role is command and the variant id is "all"`,
            );
        }
        merged.command = variant.id;
        // The fallback value bypassed parseCliBlock's checks, so validate it
        // here too — a variant id like "help" or "CamelCase" must not slip
        // through into the manifest just because it wasn't typed as a command.
        validateCommandName(
            merged.command,
            'command',
            `Skill group "${groupKey}", variant "${variant.id}"`,
        );
    }
    return merged;
}

/**
 * Load skills configuration by recursively scanning the skills/ directory.
 * A directory containing config.yaml with a `variants` array is a skill group.
 * The composite key is the relative path from skills/ to that directory.
 * Each config is self-contained — no inheritance between parent and child.
 */
function loadSkillsConfig(configDir) {
    const skillsDir = path.join(configDir, 'skills');
    const config = {};

    function scan(dir, keyParts) {
        const configFile = path.join(dir, 'config.yaml');
        if (fs.existsSync(configFile)) {
            const localConfig = loadYaml(configFile);
            // A config that kept one of these would list no variants of its own and build nothing.
            for (const key of ['variants_from', 'packaging']) {
                if (localConfig?.[key] !== undefined) {
                    throw new Error(`${configFile}: ${key} is no longer read; list the skill's variants under variants`);
                }
            }
            if (localConfig?.variants) {
                config[keyParts.join('/')] = localConfig;
            }
        }

        // Always descend into subdirectories
        const children = fs.readdirSync(dir, { withFileTypes: true })
            .filter(e => e.isDirectory());
        for (const child of children) {
            scan(path.join(dir, child.name), [...keyParts, child.name]);
        }
    }

    const topLevel = fs.readdirSync(skillsDir, { withFileTypes: true })
        .filter(e => e.isDirectory());
    for (const entry of topLevel) {
        scan(path.join(skillsDir, entry.name), [entry.name]);
    }

    return config;
}

/**
 * Load commandments configuration
 */
function loadCommandments(configDir) {
    return loadYaml(path.join(configDir, 'commandments.yaml'));
}

/**
 * Load a skill description template from the directory identified by composite key.
 */
/** The file a group's template is read from. `templateFile` is relative to the group's folder, and may point into another group's. */
function skillTemplatePath(configDir, compositeKey, templateFile) {
    return path.join(configDir, 'skills', ...compositeKey.split('/'), templateFile);
}

function loadSkillTemplate(configDir, compositeKey, templateFile) {
    const filePath = skillTemplatePath(configDir, compositeKey, templateFile);
    if (!fs.existsSync(filePath)) {
        throw new Error(`Template "${templateFile}" not found for key "${compositeKey}"`);
    }
    return fs.readFileSync(filePath, 'utf8');
}

/**
 * Normalize example_paths to an array.
 * Accepts undefined, a string, or an array of strings.
 */
function normalizeExamplePaths(value) {
    if (!value) return [];
    return Array.isArray(value) ? value : [value];
}

/** A match key is a trait name as the wizard spells it, such as `framework` or `frameworkVariant`. */
const TRAIT_NAME = /^[a-z][A-Za-z0-9]*$/;

/** The match key for the framework a variant serves, when present. */
const FRAMEWORK_KEY = 'framework';

/** A variant's `match` with `framework` first when present, the order its tags and `variant.json` are written in. */
function orderedMatch(match) {
    if (!(FRAMEWORK_KEY in match)) return { ...match };
    const { [FRAMEWORK_KEY]: framework, ...rest } = match;
    return { [FRAMEWORK_KEY]: framework, ...rest };
}

/**
 * Return the list of match values for `{supported_versions}` / `{supported_versions_note}`.
 * Requires a single match key with at least one non-empty string value so unrelated keys
 * (such as `framework` + `frameworkVariant`) or empty matches fail loudly.
 */
function supportedVersionsValues(match, where = 'Skill') {
    const entries = Object.entries(match || {});
    if (entries.length === 0) {
        throw new Error(`${where} uses {supported_versions} but match has no values`);
    }
    if (entries.length > 1) {
        throw new Error(
            `${where} uses {supported_versions} but match mixes multiple keys (${entries.map(([k]) => k).join(', ')})`,
        );
    }
    // A value is `<package>@<major>`; one major can list several package names.
    const values = [...new Set([entries[0][1]].flat()
        .filter(v => typeof v === 'string' && v.length > 0)
        .map(v => v.slice(v.lastIndexOf('@') + 1)))];
    if (values.length === 0) {
        throw new Error(`${where} uses {supported_versions} but match has no values`);
    }
    return values;
}

/** The versions a variant's `match` serves, as the skill text says them: "0.x", "major 1", or "majors 3, 4, 5, 6, 7". */
function supportedVersionsText(match, where) {
    const values = supportedVersionsValues(match, where);
    if (values.length === 1) {
        return values[0] === '0' ? '0.x' : `major ${values[0]}`;
    }
    return `majors ${values.join(', ')}`;
}

/**
 * The reference-scope sentence paired with `{supported_versions}` in non-default SDK skills.
 * Adapts singular/plural phrasing and notes minor-version differences (and Cargo `0.y` semantics for Rust).
 */
function supportedVersionsNote(skill, where) {
    const values = supportedVersionsValues(skill.match, where);
    const isRust = Object.values(skill.match || {}).flat().some(v => String(v).startsWith('posthog-rs@'));
    const displayName = skill._frameworkReferences ? FRAMEWORK_NAME : skill.display_name;
    if (skill.reference_version) {
        const installedScope = values.length > 1
            ? `one of majors ${values.join(', ')}`
            : values[0] === '0'
                ? '`0.x`'
                : `major ${values[0]}`;
        return `No archived **${displayName}** reference page exists on posthog.com, so the bundled reference targets **${skill.reference_version}** while the project already uses ${installedScope}. Rely on \`references/*/api-notes.md\` and \`references/*/migration.md\` for ${installedScope} rules, and never copy ${skill.reference_version}-only syntax.`;
    }
    if (values.length > 1) {
        return `The bundled reference is written for the newest of them, **${displayName}**; the project already has one of these majors installed (older minors within a major can also differ).`;
    }
    if (values[0] === '0') {
        const cargoNote = isRust
            ? ', and Cargo treats each `0.y` minor as breaking'
            : '';
        return `The bundled reference covers the latest **${displayName}** release, and the project already uses \`0.x\` (older \`0.x\` minors can still differ from the reference${cargoNote}).`;
    }
    return `The bundled reference covers the latest **${displayName}** release, and the project already has major ${values[0]} installed (older \`${values[0]}.x\` minors can still differ from the reference).`;
}

/** The file at a pack's root that lists what a variant table row built: its match keys, its rules and each product's pages. */
const VARIANT_FILE = 'variant.json';

/**
 * What a skill with `framework_references` leaves for its consumer to fill from a framework's pack:
 * the framework's name inline, and one line each where the pack's pages and its rules file are listed.
 */
const FRAMEWORK_NAME = '{framework_name}';
const FRAMEWORK_DOCS = '{framework_docs}';
const FRAMEWORK_RULES = '{framework_rules}';

/** How SKILL.md lists one file of `references/`. A consumer that completes a skill writes its lines the same way. */
const referenceLine = (filename, description) => `- \`references/${filename}\` - ${description}`;

/** The rules file a skill ships, as SKILL.md and a pack's `variant.json` list it. */
const RULES_REFERENCE = { filename: 'COMMANDMENTS.md', description: 'Framework-specific rules the integration must follow' };

/** The product whose pages are a variant's own `docs_urls`. A variant table cannot declare it again. */
const INTEGRATION_PRODUCT = 'integration';

/** A page is a URL, or `{ url, title }` to override the title the build reads from the page. */
const isDocEntry = entry =>
    typeof entry === 'string' || (entry && typeof entry === 'object' && typeof entry.url === 'string');

/**
 * Validate a variant table: a group that declares `products`. Each variant lists
 * every product's pages under `docs`, or names the product under `gaps`.
 * `match` is checked on every group, since any variant may declare it. It is
 * the one place a variant says which projects it serves.
 */
function validateVariantTable(key, group) {
    const products = group.products;
    if (products !== undefined) {
        const valid = Array.isArray(products) && products.every(p => typeof p === 'string' && KEBAB.test(p));
        if (!valid) {
            throw new Error(`Skill group "${key}": products must be a list of kebab-case names`);
        }
        if (products.includes(INTEGRATION_PRODUCT)) {
            throw new Error(`Skill group "${key}": "${INTEGRATION_PRODUCT}" is every variant's docs_urls, not a product to list`);
        }
        if (new Set(products).size !== products.length) {
            throw new Error(`Skill group "${key}": products lists a name twice`);
        }
    }
    const groupUsesFramework = (group.variants || []).some(
        v => v.match && typeof v.match === 'object' && v.match[FRAMEWORK_KEY] !== undefined,
    );
    const claimedNonFrameworkMatches = new Map();
    const frameworkDefaults = new Map();
    const defaultVariants = [];
    for (const variant of group.variants || []) {
        const where = `Skill group "${key}", variant "${variant.id}"`;
        if (variant.default !== undefined && typeof variant.default !== 'boolean') {
            throw new Error(`${where}: default must be a boolean`);
        }
        if (
            variant.reference_version !== undefined &&
            (typeof variant.reference_version !== 'string' || variant.reference_version.trim().length === 0)
        ) {
            throw new Error(`${where}: reference_version must be a non-empty string`);
        }
        if (variant.default === true) {
            defaultVariants.push(variant);
        }
        if (variant.framework !== undefined) {
            throw new Error(`${where}: name the framework under match, as match: { framework: ${variant.framework} }`);
        }
        if (variant.match !== undefined) {
            const entries = variant.match && typeof variant.match === 'object' && !Array.isArray(variant.match)
                ? Object.entries(variant.match)
                : null;
            // A tag splits at its first `:`, so a value may hold one, as a Maven `group:artifact` does.
            const validValue = v => typeof v === 'string' && v.length > 0;
            if (!entries || entries.length === 0 || entries.some(([k, v]) => !TRAIT_NAME.test(k) || !(Array.isArray(v) ? v.length > 0 && v.every(validValue) : validValue(v)))) {
                throw new Error(`${where}: match must map trait names, such as frameworkVariant, to non-empty strings or non-empty lists of strings`);
            }
            for (const [k, v] of entries) {
                if (Array.isArray(v) && new Set(v).size !== v.length) {
                    throw new Error(`${where}: match.${k} lists duplicate values`);
                }
            }
            const needsFramework = products !== undefined || groupUsesFramework || variant.match.frameworkVariant !== undefined;
            if (needsFramework && variant.match[FRAMEWORK_KEY] === undefined) {
                throw new Error(`${where}: match must name the framework, as match: { framework: … }`);
            }
            if (!groupUsesFramework) {
                for (const [k, v] of entries) {
                    for (const value of Array.isArray(v) ? v : [v]) {
                        const claim = `${k}:${value}`;
                        const existingOwner = claimedNonFrameworkMatches.get(claim);
                        if (existingOwner !== undefined) {
                            throw new Error(`${where}: match ${claim} is already claimed by variant "${existingOwner}"`);
                        }
                        claimedNonFrameworkMatches.set(claim, variant.id);
                    }
                }
            }
        }
        if (groupUsesFramework && variant.default === true) {
            const rawFramework = variant.match?.[FRAMEWORK_KEY];
            if (rawFramework === undefined) {
                throw new Error(`${where}: default: true in a framework group requires match.framework`);
            }
            for (const fw of Array.isArray(rawFramework) ? rawFramework : [rawFramework]) {
                const existingDefault = frameworkDefaults.get(fw);
                if (existingDefault !== undefined) {
                    throw new Error(`${where}: framework "${fw}" already marks variant "${existingDefault}" as default`);
                }
                frameworkDefaults.set(fw, variant.id);
            }
        }
        if (products === undefined) {
            if (variant.docs !== undefined || variant.gaps !== undefined) {
                throw new Error(`${where}: docs and gaps need the group to declare products`);
            }
            continue;
        }
        const docs = variant.docs ?? {};
        const gaps = variant.gaps ?? [];
        if (typeof docs !== 'object' || Array.isArray(docs) || !Array.isArray(gaps)) {
            throw new Error(`${where}: docs must map products to pages, and gaps must be a list`);
        }
        const unknown = [...Object.keys(docs), ...gaps].filter(p => !products.includes(p));
        if (unknown.length > 0) {
            throw new Error(`${where}: ${unknown.join(', ')} is not in the group's products`);
        }
        for (const product of products) {
            const pages = docs[product];
            const listed = Array.isArray(pages) && pages.length > 0 && pages.every(isDocEntry);
            if (pages !== undefined && !listed) {
                throw new Error(`${where}: docs.${product} must be a non-empty list of pages`);
            }
            if (listed === gaps.includes(product)) {
                throw new Error(
                    listed
                        ? `${where}: ${product} has pages and is also named under gaps`
                        : `${where}: no ${product} pages. List them under docs, or name ${product} under gaps`,
                );
            }
        }
    }
    if (!groupUsesFramework && defaultVariants.length > 1) {
        throw new Error(`Skill group "${key}": at most one variant may set default: true`);
    }
    // Same fallback as expandSkillGroups: a group under sdk/ is an sdk group even without `category: sdk`.
    const category = group.category || key.split('/')[0];
    if (category === 'sdk') {
        if (defaultVariants.length !== 1) {
            throw new Error(`Skill group "${key}": sdk groups must mark exactly one variant with default: true`);
        }
        let sharedMatchKey = null;
        for (const variant of group.variants || []) {
            const keys = variant.match ? Object.keys(variant.match) : [];
            if (keys.length !== 1 || keys[0] === FRAMEWORK_KEY) {
                throw new Error(
                    `Skill group "${key}", variant "${variant.id}": sdk variants must declare one shared non-framework match key`,
                );
            }
            sharedMatchKey ??= keys[0];
            if (keys[0] !== sharedMatchKey) {
                throw new Error(
                    `Skill group "${key}", variant "${variant.id}": sdk variants must declare one shared non-framework match key`,
                );
            }
        }
    }
}

/**
 * Validate `framework_references`. A group with it is one skill, written once for every framework:
 * it names the product whose pages a consumer adds from the framework's pack.
 */
function validateFrameworkReferences(config) {
    const products = new Set([INTEGRATION_PRODUCT]);
    for (const group of Object.values(config)) {
        for (const product of Array.isArray(group.products) ? group.products : []) products.add(product);
    }
    for (const [key, group] of Object.entries(config)) {
        if (group.framework_references === undefined) continue;
        const where = `Skill group "${key}"`;
        const single = group.variants?.length === 1 && group.variants[0].id === 'all';
        if (!single) {
            throw new Error(`${where}: framework_references needs exactly one variant, with id "all"`);
        }
        if (!products.has(group.framework_references)) {
            throw new Error(`${where}: framework_references "${group.framework_references}" is no product of a variant table`);
        }
        if ((group.variants[0].docs_urls || []).length > 0) {
            throw new Error(`${where}: a skill with framework_references ships its own pages as shared_docs`);
        }
    }
}

/**
 * Expand grouped skill config into a flat array of skill objects.
 * Each top-level key (except shared_docs) is a skill group with
 * base properties and a variants array.
 */
function expandSkillGroups(config, configDir) {
    const skills = [];
    validateFrameworkReferences(config);

    for (const [key, group] of Object.entries(config)) {
        if (key === 'shared_docs') continue;
        if (!group.variants) continue;
        validateVariantTable(key, group);

        const baseTemplate = group.template ? loadSkillTemplate(configDir, key, group.template) : null;
        const baseTags = group.tags || [];
        const baseDescription = group.description || null;
        const baseSharedDocs = group.shared_docs || [];
        const baseExamplePaths = normalizeExamplePaths(group.example_paths);
        const baseCli = parseCliBlock(group.cli, `Skill group "${key}"`);
        const audience = parseAudience(group, `Skill group "${key}"`);
        const groupAliases = parseAliases(group.aliases, key);
        // The consumers skip an omnibus skill that names no audience, so a new one would never be served.
        if (key.startsWith('omnibus/') && !audience) {
            throw new Error(`Skill group "${key}": an omnibus skill must set audience (${SKILL_AUDIENCES.join(' or ')})`);
        }

        // Category is the first segment of the composite key, or an explicit override
        const category = group.category || key.split('/')[0];

        // Topic is the sub-path after the first segment (null for flat keys)
        const parts = key.split('/');
        const topic = parts.length > 1 ? parts.slice(1).join('/') : null;

        // Composite key with slashes replaced by dashes, for use in IDs and filenames
        const compositeKeyDashed = key.replace(/\//g, '-');

        for (const variation of group.variants) {
            // Deduped: a variant that repeats a group-level tag would otherwise
            // collect that tag's commandments twice.
            const mergedTags = [...new Set([...baseTags, ...(variation.tags || [])])];
            let description = variation.description;
            if (!description && baseDescription) {
                // A skill written once for every framework names the framework its consumer fills in.
                description = baseDescription.replace(
                    /{display_name}/g,
                    group.framework_references ? FRAMEWORK_NAME : variation.display_name,
                );
            }

            // Support per-variation template override
            const template = variation.template
                ? loadSkillTemplate(configDir, key, variation.template)
                : baseTemplate;

            // Support per-variation shared_docs (merged with base)
            const sharedDocs = [...baseSharedDocs, ...(variation.shared_docs || [])];

            // Skill ID: {compositeKey-dashed}-{shortId}, dropping the "-all" suffix
            const skillId = variation.id === 'all'
                ? compositeKeyDashed
                : `${compositeKeyDashed}-${variation.id}`;

            if (variation.aliases !== undefined) {
                throw new Error(`Skill group "${key}", variant "${variation.id}": set aliases on the group, which names each variant's alias`);
            }

            const variantCli = parseCliBlock(
                variation.cli,
                `Skill group "${key}", variant "${variation.id}"`,
            );
            const cli = resolveVariantCli(baseCli, variantCli, variation, key);

            skills.push({
                ...variation,
                ...(variation.match ? { match: orderedMatch(variation.match) } : {}),
                id: skillId,
                _shortId: variation.id,
                _category: category,
                _topic: topic,
                tags: mergedTags,
                description,
                _template: template,
                _sharedDocs: sharedDocs,
                _examplePaths: [...baseExamplePaths, ...normalizeExamplePaths(variation.example_paths)],
                _references: group.references || null,
                _products: group.products || null,
                _frameworkReferences: group.framework_references || null,
                _templatePath: skillTemplatePath(configDir, key, variation.template || group.template || ''),
                _group: key,
                _cli: cli,
                _audience: audience,
                _aliases: variantAliases(groupAliases, variation),
            });
        }
    }

    skills.forEach(validateDocFilenames);
    validateAliases(skills);
    return skills;
}

/**
 * Derive a filename from the last `parts` parts of a URL's path
 * e.g., https://posthog.com/docs/libraries/next-js.md → next-js.md, or libraries-next-js.md from two parts
 */
function urlToFilename(url, parts = 1) {
    try {
        const parsed = new URL(url);
        const pathParts = parsed.pathname.split('/').filter(Boolean);
        let filename = pathParts.slice(-parts).join('-') || 'doc';

        // Ensure .md extension
        if (!filename.endsWith('.md')) {
            filename += '.md';
        }

        return filename;
    } catch (e) {
        return 'doc.md';
    }
}

const docUrl = docEntry => (typeof docEntry === 'string' ? docEntry : docEntry.url);
const chosenFilename = docEntry => (typeof docEntry === 'object' && docEntry.filename) || null;

/**
 * The file name of each page written to one folder, in the pages' order.
 * A page whose entry names a `filename` takes it: a plain `.md` name other than
 * `COMMANDMENTS.md`. Any other page takes the last part of its URL. When two such
 * pages share it, each takes its parent part too: `installation/python.md` and
 * `libraries/python.md` become `installation-python.md` and `libraries-python.md`.
 * Throws when two pages still share a name, since the second would replace the first.
 */
function docFilenames(docEntries, where) {
    const urls = docEntries.map(docUrl);
    const chosen = docEntries.map(chosenFilename);
    chosen.forEach((name, i) => {
        if (name !== null && (!/^[^/\\]+\.md$/.test(name) || name === RULES_REFERENCE.filename)) {
            throw new Error(`${where}: ${urls[i]} names filename "${name}"; it must be a plain .md name other than ${RULES_REFERENCE.filename}`);
        }
    });
    const short = urls.map(url => urlToFilename(url));
    const derived = short.filter((_, i) => chosen[i] === null);
    const names = urls.map((url, i) => {
        if (chosen[i] !== null) return chosen[i];
        return derived.filter(name => name === short[i]).length > 1 ? urlToFilename(url, 2) : short[i];
    });
    const written = new Map();
    names.forEach((name, i) => {
        if (written.has(name)) {
            throw new Error(`${where}: ${written.get(name)} and ${urls[i]} would both be written as ${name}`);
        }
        written.set(name, urls[i]);
    });
    return names;
}

/** Throws when two pages of a skill would be written under one name, before any page is fetched. */
function validateDocFilenames(skill) {
    docFilenames([...(skill.docs_urls || []), ...(skill._sharedDocs || [])], `Skill "${skill.id}"`);
    for (const product of skill._products || []) {
        docFilenames(skill.docs?.[product] ?? [], `Skill "${skill.id}", ${product} pages`);
    }
}

/**
 * Convert a string to sentence case, preserving proper nouns
 */
function toSentenceCase(str) {
    if (!str) return str;

    // Proper nouns to preserve
    const properNouns = [
        'PostHog', 'Next.js', 'React', 'JavaScript', 'TypeScript',
        'Node.js', 'API', 'SDK', 'SSR', 'SPA', 'URL', 'HTML', 'CSS',
    ];

    // Lowercase everything first
    let result = str.toLowerCase();

    // Capitalize first letter
    result = result.charAt(0).toUpperCase() + result.slice(1);

    // Restore proper nouns
    for (const noun of properNouns) {
        const regex = new RegExp(noun, 'gi');
        result = result.replace(regex, noun);
    }

    return result;
}

/**
 * Extract title from markdown content (first # heading)
 */
function extractTitle(content) {
    const match = content.match(/^#\s+(.+)$/m);
    return match ? toSentenceCase(match[1].trim()) : null;
}

/**
 * Infer a description from URL path
 * e.g., /docs/libraries/next-js → "PostHog integration documentation for Next.js"
 */
function inferDescription(url) {
    try {
        const parsed = new URL(url);
        const pathParts = parsed.pathname.split('/').filter(Boolean);

        // Remove .md extension from last part
        const lastPart = pathParts[pathParts.length - 1]?.replace('.md', '') || '';

        // Convert kebab-case to readable
        const readable = lastPart.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

        if (pathParts.includes('libraries') || pathParts.includes('docs')) {
            return `PostHog documentation for ${readable}`;
        }

        return `PostHog documentation: ${readable}`;
    } catch (e) {
        return 'PostHog documentation';
    }
}

// On-disk doc cache. posthog.com serves the .md docs slowly and drops
// connections under the build's ~50-fetch burst, which used to kill the
// whole build (and the dev server with it) on a single transient failure.
// Entries live for DOCS_CACHE_TTL_MS (default 24h, 0 disables); an expired
// entry is still kept as a stale fallback when every retry fails.
const DOC_CACHE_DIR = path.join(import.meta.dirname, '..', '..', '.docs-cache');
const DOC_CACHE_TTL_MS = process.env.DOCS_CACHE_TTL_MS !== undefined
    ? Number(process.env.DOCS_CACHE_TTL_MS)
    : 24 * 60 * 60 * 1000;
const FETCH_RETRIES = 3;
const FETCH_BACKOFF_MS = [1_000, 4_000];

function docCachePath(url) {
    const key = crypto.createHash('sha256').update(url).digest('hex');
    return path.join(DOC_CACHE_DIR, `${key}.json`);
}

function readDocCache(url) {
    if (DOC_CACHE_TTL_MS <= 0) return null;
    try {
        const entry = JSON.parse(fs.readFileSync(docCachePath(url), 'utf8'));
        if (entry?.url !== url || typeof entry?.content !== 'string') return null;
        return { ...entry, fresh: Date.now() - entry.fetchedAt < DOC_CACHE_TTL_MS };
    } catch {
        return null;
    }
}

function writeDocCache(url, { content, title }) {
    if (DOC_CACHE_TTL_MS <= 0) return;
    try {
        fs.mkdirSync(DOC_CACHE_DIR, { recursive: true });
        fs.writeFileSync(docCachePath(url), JSON.stringify({ url, title, content, fetchedAt: Date.now() }));
    } catch {
        // Cache writes are best-effort; the fetch result is still returned.
    }
}

/**
 * posthog.com prepends an "AI agents" signpost blockquote to every `.md` page for agents that land on
 * one page of the site. A skill bundles dozens of those pages, so the signpost repeats in every reference
 * and tells the agent to install hog. Drop that leading blockquote and the blank lines after it.
 */
function stripAgentSignpost(content) {
    if (!content.startsWith('> AI agents:')) return content;
    const lines = content.split('\n');
    let start = 0;
    while (start < lines.length && lines[start].startsWith('>')) start++;
    while (start < lines.length && lines[start].trim() === '') start++;
    return lines.slice(start).join('\n');
}

async function fetchDocOnce(url) {
    const response = await fetch(url);
    if (!response.ok) {
        const error = new Error(`Failed to fetch ${url}: HTTP ${response.status} ${response.statusText}`);
        // Deterministic client errors (404 etc.) won't change on retry.
        error.retryable = response.status === 429 || response.status >= 500;
        throw error;
    }
    const content = stripAgentSignpost(await response.text());
    const title = extractTitle(content) || inferDescription(url);
    return { content, title };
}

/**
 * Extract the top `## Checklist` section from a migration guide markdown document.
 * Drops leading intro text so the non-default SKILL.md receives only the checklist items.
 * Returns null when the heading or bullet items are absent so callers fall back cleanly.
 */
function extractMigrationChecklist(markdown) {
    const match = markdown.match(/^## Checklist[ \t]*\r?\n([\s\S]*?)(?=\r?\n##\s|(?![\s\S]))/m);
    if (!match) return null;
    const lines = match[1]
        .split(/\r?\n/)
        .map(line => line.trimEnd())
        .filter(line => /^\*\*[^*]+\*\*$|^-\s+/.test(line.trim()));
    return lines.some(line => /^\s*-\s+/.test(line)) ? lines.join('\n') : null;
}

/**
 * Fetch markdown content from a URL, with an on-disk cache and retries.
 * Returns both content and inferred metadata. Logs `Fetching doc:` only
 * on a real network fetch — cache hits are silent.
 */
async function fetchDoc(url) {
    const cached = readDocCache(url);
    if (cached?.fresh) {
        return { content: stripAgentSignpost(cached.content), title: cached.title };
    }

    console.log(`  Fetching doc: ${url}`);
    let lastError;
    for (let attempt = 1; attempt <= FETCH_RETRIES; attempt++) {
        try {
            const result = await fetchDocOnce(url);
            writeDocCache(url, result);
            return result;
        } catch (error) {
            lastError = error;
            // Network-level failures (undici "fetch failed") have no
            // `retryable` flag — treat them as retryable.
            if (error.retryable === false || attempt === FETCH_RETRIES) break;
            const delay = FETCH_BACKOFF_MS[attempt - 1] ?? FETCH_BACKOFF_MS.at(-1);
            console.log(`    retrying in ${delay / 1000}s (${error.message ?? error})`);
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }

    if (cached) {
        const ageMinutes = Math.round((Date.now() - cached.fetchedAt) / 60_000);
        console.warn(`    WARN: using stale cached copy (${ageMinutes}m old) after fetch failure: ${url}`);
        return { content: stripAgentSignpost(cached.content), title: cached.title };
    }
    throw lastError;
}

/**
 * Collect commandments for a set of tags
 */
function collectCommandments(tags, commandmentsConfig) {
    const commandments = commandmentsConfig.commandments || {};
    // `all` is language-agnostic and ships with every skill, whatever its tags.
    const rules = [...(commandments.all || [])];

    // Deduped: variants inherit group-level tags and may re-declare them, which
    // would otherwise collect that tag's rules twice.
    for (const tag of new Set(tags)) {
        if (tag !== 'all' && commandments[tag]) {
            rules.push(...commandments[tag]);
        }
    }

    return rules;
}

/**
 * Coerce a commandment rule to a string.
 * YAML parses unquoted "key: value" lines as objects — rejoin them.
 */
function ruleToString(rule) {
    if (typeof rule === 'string') return rule;
    if (typeof rule === 'object' && rule !== null) {
        return Object.entries(rule).map(([k, v]) => `${k}: ${v}`).join(', ');
    }
    return String(rule);
}

/**
 * Format commandments as markdown bullet list
 */
function formatCommandments(rules) {
    if (rules.length === 0) {
        return '_No specific framework guidelines._';
    }
    return rules.map(rule => `- ${ruleToString(rule)}`).join('\n');
}

/**
 * Format workflow steps as a numbered list for the {workflow} template placeholder.
 * Workflow steps are local references with `next_step:` frontmatter present (set or null),
 * ordered by filename. The first step gets a "← Start here" marker.
 */
function formatWorkflowSteps(steps) {
    if (steps.length === 0) {
        return '_No workflow defined._';
    }
    return steps.map((step, i) => {
        let line = `${i + 1}. \`references/${step.filename}\``;
        if (step.title) {
            line += ` - ${step.title}`;
        }
        if (i === 0) {
            line += ' ← **Start here**';
        }
        return line;
    }).join('\n');
}

/**
 * Generate SKILL.md frontmatter
 */
function generateFrontmatter(skill, version) {
    const frontmatter = {
        name: skill.id,
        description: skill.description,
        metadata: {
            author: 'PostHog',
            version: version,
            ...(skill._audience ? { audience: skill._audience.audience } : {}),
            ...(skill._audience?.featureFlag ? { feature_flag: skill._audience.featureFlag } : {}),
            // The Agent Skills spec makes metadata values strings, so the names are joined with commas.
            ...(skill._aliases?.length ? { aliases: skill._aliases.map(alias => alias.id).join(', ') } : {}),
        },
    };

    return '---\n' + yaml.dump(frontmatter) + '---\n\n';
}

function markdownReferenceNames(dir, prefix) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
        .map(entry => path.posix.join(prefix, entry.name))
        .sort((a, b) => a.localeCompare(b));
}

/**
 * Generate a complete skill package
 *
 * @param {Object} options
 * @param {Object} options.skill - Skill configuration from skills.yaml
 * @param {string} options.version - Build version
 * @param {string} options.repoRoot - Repository root path
 * @param {string} options.configDir - Config directory path
 * @param {string} options.outputDir - Output directory for skills
 * @param {Object} options.skipPatterns - Skip patterns config
 * @param {Object} options.commandmentsConfig - Commandments config
 * @param {string} options.skillTemplate - Skill description template
 * @param {Array} options.sharedDocs - Shared docs URLs
 */
async function generateSkill({
    skill,
    version,
    repoRoot,
    configDir,
    outputDir,
    skipPatterns,
    commandmentsConfig,
    skillTemplate,
    sharedDocs,
    fetchDocFn = fetchDoc,
}) {
    const skillDir = path.join(outputDir, skill.id);
    const referencesDir = path.join(skillDir, 'references');

    // Create directories
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(referencesDir, { recursive: true });

    // Track reference files for the SKILL.md listing
    const references = [];
    const localPages = [];

    // Track workflow step files (local references with `next_step:` frontmatter)
    // for the {workflow} template placeholder. Ordered by filename.
    const workflowSteps = [];

    // Process example projects
    if (skill._examplePaths && skill._examplePaths.length > 0) {
        const isSingle = skill._examplePaths.length === 1;
        for (const examplePath of skill._examplePaths) {
            const dirName = path.basename(examplePath);
            console.log(`  Processing example: ${examplePath}`);

            const exampleMarkdown = processExample({
                examplePath,
                displayName: isSingle ? skill.display_name : dirName,
                id: skill.id,
                repoRoot,
                skipPatterns: mergeSkipPatterns(skipPatterns.global, skipPatterns.examples[skipPatternsKey(skill, examplePath)]),
                plugins: defaultPlugins,
            });

            const filename = isSingle ? 'EXAMPLE.md' : `EXAMPLE-${dirName}.md`;
            fs.writeFileSync(
                path.join(referencesDir, filename),
                exampleMarkdown,
                'utf8'
            );

            references.push({
                filename,
                description: `${isSingle ? skill.display_name : dirName} example project code`,
            });
        }
    }

    // Copy local markdown references from a source references/ directory, if present.
    // Group config injects a shared `preamble`; per-file `next_step` frontmatter drives continuation links.
    const sourceReferencesDir = path.join(configDir, 'skills', ...skill._group.split('/'), 'references');
    if (fs.existsSync(sourceReferencesDir)) {
        const localReferences = [
            ...markdownReferenceNames(sourceReferencesDir, ''),
            ...markdownReferenceNames(path.join(sourceReferencesDir, skill._shortId), skill._shortId),
        ];

        const refsConfig = skill._references || {};

        for (const reference of localReferences) {
            const sourcePath = path.join(sourceReferencesDir, reference);
            const parsed = matter(fs.readFileSync(sourcePath, 'utf8'));
            const nextFile = parsed.data.next_step;
            const isWorkflowStep = 'next_step' in parsed.data;
            let body = expandPartials(parsed.content, configDir).replace(/^\n+/, '').replace(/\s+$/, '');
            const headingMatch = body.match(/^#\s+(.+)$/m);
            const displayTitle = parsed.data.title || headingMatch?.[1] || reference;
            const displayDescription = parsed.data.description || headingMatch?.[1] || reference;

            if (nextFile) {
                if (refsConfig.preamble && headingMatch) {
                    const headingEnd = body.indexOf(headingMatch[0]) + headingMatch[0].length;
                    body = body.slice(0, headingEnd) + '\n\n' + refsConfig.preamble + body.slice(headingEnd);
                }
                body += `\n\n---\n\n**Upon completion, continue with:** [${nextFile}](${nextFile})`;
            }

            // Re-emit frontmatter without our internal `next_step` key so the
            // emitted file matches the original llm-prompts shape (title + description only).
            const emittedFrontmatter = { ...parsed.data };
            delete emittedFrontmatter.next_step;
            const fileContent = Object.keys(emittedFrontmatter).length
                ? `---\n${yaml.dump(emittedFrontmatter, { lineWidth: -1 })}---\n\n${body}`
                : body;

            const targetPath = path.join(referencesDir, reference);
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, fileContent, 'utf8');

            references.push({
                filename: reference,
                description: displayDescription,
            });
            localPages.push({
                filename: reference,
                content: body,
            });

            if (isWorkflowStep) {
                workflowSteps.push({
                    filename: reference,
                    title: displayTitle,
                });
            }
        }
    }

    // Writes the pages of one folder: `references/`, or `subfolder` under it. Each doc entry is a URL
    // or `{ url, title }`. fetchDoc logs `Fetching doc:` only on a real network fetch — cache hits are silent.
    async function writeDocs(docEntries, where, subfolder = '') {
        const names = docFilenames(docEntries, where);
        docEntries.forEach((docEntry, i) => {
            const filename = path.posix.join(subfolder, names[i]);
            if (chosenFilename(docEntry) !== null && references.some(ref => ref.filename === filename)) {
                throw new Error(`${where}: ${docUrl(docEntry)} names filename "${names[i]}", which another reference already uses`);
            }
        });
        const written = [];
        for (const [i, docEntry] of docEntries.entries()) {
            const result = await fetchDocFn(docUrl(docEntry));
            const dir = path.join(referencesDir, subfolder);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, names[i]), result.content, 'utf8');
            written.push({
                filename: path.posix.join(subfolder, names[i]),
                description: (typeof docEntry === 'object' && docEntry.title) || result.title,
                content: result.content,
            });
        }
        return written;
    }

    // A skill written once for every framework lists the framework's pages where a variant's own would go.
    if (skill._frameworkReferences) {
        references.push({ placeholder: FRAMEWORK_DOCS });
    }

    // The variant's own pages come first and are kept for the variant table's `integration` product.
    const variantDocUrls = skill.docs_urls || [];
    const pages = await writeDocs([...variantDocUrls, ...sharedDocs], `Skill "${skill.id}"`);
    references.push(...pages);
    const variantDocs = pages.slice(0, variantDocUrls.length);

    // Collect commandments for this skill's tags.
    const rules = collectCommandments(skill.tags || [], commandmentsConfig);
    const commandmentsText = formatCommandments(rules);

    // Also emit them as a reference file. The orchestrator installs this skill
    // as the framework reference and points its task agents at individual
    // files, so the rules must exist outside the SKILL.md body.
    // A skill written once for every framework takes its rules from the framework's pack.
    if (skill._frameworkReferences) {
        references.push({ placeholder: FRAMEWORK_RULES });
    } else if (rules.length > 0) {
        fs.writeFileSync(
            path.join(referencesDir, RULES_REFERENCE.filename),
            `# Framework rules\n\nFollow these when integrating PostHog into this framework.\n\n${commandmentsText}\n`,
            'utf8',
        );
        references.push({ ...RULES_REFERENCE });
    }

    // A variant table row also ships each product's pages and a `variant.json` that lists them.
    // Neither joins `references`, so SKILL.md reads as it did before the row had products.
    if (skill._products) {
        const products = {
            [INTEGRATION_PRODUCT]: variantDocs.map(ref => ({
                file: `references/${ref.filename}`,
                description: ref.description,
            })),
        };
        for (const product of skill._products) {
            const written = await writeDocs(skill.docs?.[product] ?? [], `Skill "${skill.id}", ${product} pages`, product);
            products[product] = written.map(ref => ({ file: `references/${ref.filename}`, description: ref.description }));
        }
        const variant = {
            id: skill._shortId,
            displayName: skill.display_name,
            match: skill.match ?? {},
            rules: rules.length > 0
                ? { file: `references/${RULES_REFERENCE.filename}`, description: RULES_REFERENCE.description }
                : null,
            products,
        };
        fs.writeFileSync(path.join(skillDir, VARIANT_FILE), JSON.stringify(variant, null, 2) + '\n', 'utf8');
    }

    // Build references list for SKILL.md
    const referencesText = references
        .map(ref => ref.placeholder ?? referenceLine(ref.filename, ref.description))
        .join('\n');

    // Format workflow steps for skills that use the {workflow} placeholder
    const workflowText = formatWorkflowSteps(workflowSteps);

    let migrationChecklistText = '';
    if (skillTemplate.includes('{migration_checklist}')) {
        const variantLocalMigration = skill._shortId
            ? localPages.find(page => page.filename === path.posix.join(skill._shortId, 'migration.md'))
            : null;
        const migrationPage =
            pages.find(page => page.filename === 'migration.md')
            || variantLocalMigration
            || localPages.find(page => page.filename === 'migration.md');
        if (!migrationPage) {
            console.warn(`  [WARN] Skill "${skill.id}": no migration.md found; omitting migration checklist`);
            migrationChecklistText = '_No migration guide bundled for this version; rely on the installed package and reference files below._';
        } else {
            const checklist = extractMigrationChecklist(migrationPage.content);
            if (checklist) {
                migrationChecklistText = checklist;
            } else {
                console.warn(`  [WARN] Skill "${skill.id}": migration checklist not found in ${migrationPage.filename}; linking references/${migrationPage.filename}`);
                migrationChecklistText = `_See \`references/${migrationPage.filename}\` for the breaking-change checklist._`;
            }
        }
    }

    // Build SKILL.md content
    let skillContent = generateFrontmatter(skill, version);

    // Apply template substitutions in a single pass via a replacer callback so `$&` / `` $` `` in
    // fetched docs or nested `{placeholder}` text cannot corrupt or re-expand the template.
    const usesSupportedVersions =
        skillTemplate.includes('{supported_versions}') || skillTemplate.includes('{supported_versions_note}');
    const displayName = skill._frameworkReferences ? FRAMEWORK_NAME : skill.display_name;
    const replacements = {
        display_name: displayName,
        reference_version: skill.reference_version || displayName,
        supported_versions: usesSupportedVersions
            ? supportedVersionsText(skill.match, `Skill "${skill.id}"`)
            : '',
        supported_versions_note: usesSupportedVersions
            ? supportedVersionsNote(skill, `Skill "${skill.id}"`)
            : '',
        references: referencesText,
        commandments: commandmentsText,
        workflow: workflowText,
        migration_checklist: migrationChecklistText,
    };
    let body = skillTemplate.replace(
        /\{(display_name|reference_version|supported_versions|supported_versions_note|references|commandments|workflow|migration_checklist)\}/g,
        (_, key) => replacements[key],
    );
    body = expandPartials(body, configDir);

    skillContent += body;

    // Write SKILL.md
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillContent, 'utf8');

    return skillDir;
}

/**
 * Convert an expanded skill into the manifest-builder shape.
 */
function serializeSkill(s) {
    const result = {
        id: s.id,
        shortId: s._shortId,
        displayName: s.display_name,
        type: s.type || 'skill',
        group: s._group,
        name: s.description,
        description: s.description,
        tags: s.tags || [],
    };
    if (s.default) {
        result.default = true;
    }
    if (s.match) {
        result.match = s.match;
    }
    if (s._frameworkReferences) {
        result.frameworkReferences = s._frameworkReferences;
    }
    if (s._cli) {
        result.cli = s._cli;
    }
    if (s._aliases?.length) {
        result.aliases = s._aliases;
    }
    return result;
}

/**
 * The `examples:` key in skip-patterns.yaml that applies to one example of a
 * skill: the skill id when the skill has a single example, otherwise the
 * example's directory name.
 */
function skipPatternsKey(skill, examplePath) {
    return skill._examplePaths.length === 1 ? skill.id : path.basename(examplePath);
}

/**
 * Throw when an `examples:` key in skip-patterns.yaml applies to no example.
 * The lookup returns undefined for an unknown key, so without this check a
 * renamed skill or example directory silently drops its skip patterns.
 */
function assertSkipPatternKeysMatch(skills, examplePatterns = {}) {
    const keys = new Set();
    for (const skill of skills) {
        for (const examplePath of skill._examplePaths || []) {
            keys.add(skipPatternsKey(skill, examplePath));
        }
    }
    const unmatched = Object.keys(examplePatterns).filter(key => !keys.has(key));
    if (unmatched.length > 0) {
        throw new Error(
            `skip-patterns.yaml: examples key(s) ${unmatched.join(', ')} apply to no example. ` +
            'Use the skill id for a skill with one example, or the example directory name for a skill with several.'
        );
    }
}

/**
 * Load and expand skills config. Cheap; no I/O beyond reading YAML.
 */
function loadAndExpandSkills({ configDir }) {
    const skillsConfig = loadSkillsConfig(configDir);
    const commandmentsConfig = loadCommandments(configDir);
    const skipPatterns = loadSkipPatterns(path.join(configDir, 'skip-patterns.yaml'));
    const skills = expandSkillGroups(skillsConfig, configDir);
    assertSkipPatternKeysMatch(skills, skipPatterns.examples);
    return { skills, commandmentsConfig, skipPatterns };
}

/**
 * Run the inner generation loop for an arbitrary set of expanded skills.
 */
async function runGenerate({
    skills,
    version,
    repoRoot,
    configDir,
    outputDir,
    skipPatterns,
    commandmentsConfig,
}) {
    fs.mkdirSync(outputDir, { recursive: true });

    for (const skill of skills) {
        console.log(`\nGenerating skill: ${skill.id}`);

        await generateSkill({
            skill,
            version,
            repoRoot,
            configDir,
            outputDir,
            skipPatterns,
            commandmentsConfig,
            skillTemplate: skill._template,
            sharedDocs: skill._sharedDocs || [],
        });

        console.log(`  ✓ ${skill.id}`);
    }
}

/**
 * Partial generation entry point: only regenerate skills whose IDs are in `ids`.
 * Still returns the full expanded skill list (`allSkills`) so callers can rebuild
 * a current manifest even if no skills are rebuilt this pass.
 */
async function generateSkillsByIds({
    ids,
    repoRoot,
    configDir,
    outputDir,
    version,
}) {
    const { skills, commandmentsConfig, skipPatterns } = loadAndExpandSkills({ configDir });
    const idSet = new Set(ids);
    const filtered = skills.filter(s => idSet.has(s.id));

    if (filtered.length === 0) {
        return { allSkills: skills.map(serializeSkill), rebuiltSkills: [] };
    }

    await runGenerate({
        skills: filtered,
        version,
        repoRoot,
        configDir,
        outputDir,
        skipPatterns,
        commandmentsConfig,
    });

    return {
        allSkills: skills.map(serializeSkill),
        rebuiltSkills: filtered.map(serializeSkill),
    };
}

/**
 * Generate all skills from configuration
 *
 * @param {Object} options
 * @param {string} options.repoRoot - Repository root path
 * @param {string} options.configDir - Config directory path (context)
 * @param {string} options.outputDir - Output directory for generated skills
 * @param {string} options.version - Build version
 */
async function generateAllSkills({
    repoRoot,
    configDir,
    outputDir,
    version,
}) {
    console.log('Loading configuration...');

    const { skills, commandmentsConfig, skipPatterns } = loadAndExpandSkills({ configDir });

    console.log(`\nGenerating ${skills.length} skills...`);

    await runGenerate({
        skills,
        version,
        repoRoot,
        configDir,
        outputDir,
        skipPatterns,
        commandmentsConfig,
    });

    console.log(`\n✓ Generated ${skills.length} skills to ${outputDir}`);

    return skills.map(serializeSkill);
}

export {
    VARIANT_FILE,
    FRAMEWORK_NAME,
    FRAMEWORK_DOCS,
    FRAMEWORK_RULES,
    referenceLine,
    loadSkillsConfig,
    loadCommandments,
    loadSkillTemplate,
    expandSkillGroups,
    collectCommandments,
    generateSkill,
    generateAllSkills,
    loadAndExpandSkills,
    assertSkipPatternKeysMatch,
    runGenerate,
    generateSkillsByIds,
    serializeSkill,
    fetchDoc,
    stripAgentSignpost,
    extractMigrationChecklist,
    parseCliBlock,
    parseAudience,
    resolveVariantCli,
    expandPartials,
};
