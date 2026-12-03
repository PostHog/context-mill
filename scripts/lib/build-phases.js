/**
 * Build phases — shared helpers consumed by both the full builder
 * (`scripts/build.js`) and the partial dev rebuild path (`scripts/dev-server.js`).
 *
 * Everything that writes to `dist/` lives here, so the two callers can't drift.
 */

import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import matter from 'gray-matter';
import archiver from 'archiver';
import { generateSkillsByIds } from './skill-generator.js';
import { REPO_URL } from './constants.js';

/**
 * Load uri-schema.yaml.
 */
function loadUriSchema(configDir) {
    const content = fs.readFileSync(path.join(configDir, 'uri-schema.yaml'), 'utf8');
    return yaml.load(content);
}

/**
 * Load docs.yaml. Returns the `.docs` array, or [] if the file is absent.
 */
function loadDocsConfig(configDir) {
    const docsPath = path.join(configDir, 'docs.yaml');
    if (!fs.existsSync(docsPath)) return [];
    const loaded = yaml.load(fs.readFileSync(docsPath, 'utf8'));
    return loaded?.docs || [];
}

/**
 * Recover inlined doc text from a previous manifest.json. Used as a doc cache
 * so partial rebuilds don't refetch from posthog.com.
 *
 * Returns a map { docId → text } for every resource whose mimeType is
 * text/markdown and that has a `resource.text` field. Returns {} on missing
 * manifest.
 */
function loadDocContentsFromManifest(manifestPath) {
    if (!fs.existsSync(manifestPath)) return {};
    try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const result = {};
        for (const r of manifest.resources || []) {
            if (r.resource?.mimeType === 'text/markdown' && typeof r.resource?.text === 'string') {
                result[r.id] = r.resource.text;
            }
        }
        return result;
    } catch {
        return {};
    }
}

/**
 * ZIP a skill directory into a Buffer (level-9 deflate).
 */
async function zipSkillToBuffer(skillDir) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        const archive = archiver('zip', { zlib: { level: 9 } });

        archive.on('data', chunk => chunks.push(chunk));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);

        archive.directory(skillDir, false);
        archive.finalize();
    });
}

/**
 * Write a copy of each aliased skill's generated folder under each of its alias
 * names, so a client that installs an alias by id, such as a released wizard that
 * pins a skill's former name, gets the folder it always got. The copy's SKILL.md
 * names the alias, since a skill's name matches its folder, and lists no aliases.
 */
function writeAliasSkills({ skills, skillsDir }) {
    for (const skill of skills) {
        const source = path.join(skillsDir, skill.id);
        for (const alias of skill.aliases ?? []) {
            const target = path.join(skillsDir, alias.id);
            fs.rmSync(target, { recursive: true, force: true });
            fs.cpSync(source, target, { recursive: true });

            const skillFile = path.join(target, 'SKILL.md');
            // gray-matter caches what it parses by text, so the parsed frontmatter is copied, never changed.
            const { data, content } = matter(fs.readFileSync(skillFile, 'utf8'));
            const { aliases, ...metadata } = data.metadata ?? {};
            const frontmatter = { ...data, name: alias.id, ...(data.metadata ? { metadata } : {}) };
            fs.writeFileSync(skillFile, '---\n' + yaml.dump(frontmatter) + '---\n' + content);
        }
    }
}

/** The id of every zip the skills publish: each skill's own, then each alias's. */
const bundleIds = skills => [
    ...skills.map(skill => skill.id),
    ...skills.flatMap(skill => (skill.aliases ?? []).map(alias => alias.id)),
];

/**
 * Stream a bundled archive (manifest.json plus the per-skill ZIP buffers) to disk.
 * Used only by full builds.
 */
async function createBundledArchive(outputPath, manifest, skillZips) {
    return new Promise((resolve, reject) => {
        const output = fs.createWriteStream(outputPath);
        const archive = archiver('zip', { zlib: { level: 9 } });

        output.on('close', () => resolve(archive.pointer()));
        archive.on('error', reject);

        archive.pipe(output);

        archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
        for (const [filename, buffer] of Object.entries(skillZips)) {
            archive.append(buffer, { name: filename });
        }

        archive.finalize();
    });
}

/** Where this build's release assets live: `SKILLS_BASE_URL` wins, then the pinned version, else latest. */
function resolveBaseDownloadUrl(version) {
    return process.env.SKILLS_BASE_URL
        || (version && version !== 'dev'
            ? `${REPO_URL}/releases/download/v${version}`
            : `${REPO_URL}/releases/latest/download`);
}

/**
 * Build the manifest object. Pure — no I/O beyond reading env vars.
 *
 * `resources` is the merged list of skills + doc entries (already in the
 * manifest-builder shape: { id, name, description, tags, type, group, shortId }).
 * Doc entries are detected by `type === 'doc'` and a matching `docContents[id]` —
 * those get inlined under `resource.text`; everything else becomes a skill
 * resource with a download URL.
 */
function generateManifest({ resources, uriSchema, version, docContents = {} }) {
    const scheme = uriSchema.scheme;
    const skillPattern = uriSchema.patterns.skill;
    const docPattern = uriSchema.patterns.doc;

    const baseDownloadUrl = resolveBaseDownloadUrl(version);

    return {
        version: uriSchema.manifest_version,
        buildVersion: version,
        buildTimestamp: new Date().toISOString(),
        resources: resources.map(skill => {
            const isGuide = skill.type === 'doc' && docContents[skill.id];
            const uri = isGuide
                ? `${scheme}${docPattern.replace('{id}', skill.id)}`
                : `${scheme}${skillPattern.replace('{group}', skill.group).replace('{id}', skill.shortId)}`;
            const base = {
                // The MCP resource name is a short, human-readable label (per the
                // MCP spec) — use the display name, not the description sentence.
                // Clients that mint a tool per resource derive the tool name from
                // this; a sentence here overflows the 128-char tool-name limit and
                // 400s the whole request. Docs carry their short name in `name`.
                id: skill.id,
                name: skill.displayName ?? skill.name,
                description: skill.description,
                tags: skill.tags,
                uri,
            };

            if (isGuide) {
                return {
                    ...base,
                    resource: {
                        mimeType: 'text/markdown',
                        description: skill.description,
                        text: docContents[skill.id],
                    },
                };
            }

            return zipResource(base, skill.id, skill.description, baseDownloadUrl);
        }).concat(
            // A consumer that knows `aliasOf` resolves an alias to its skill and never lists it. One that
            // doesn't, such as a released `hog`, still finds the former id, its URI and its zip.
            resources.flatMap(skill =>
                (skill.aliases ?? []).map(alias => {
                    const uri = `${scheme}${skillPattern.replace('{group}', alias.group).replace('{id}', skill.shortId)}`;
                    const base = {
                        id: alias.id,
                        name: skill.displayName ?? skill.name,
                        description: skill.description,
                        tags: skill.tags,
                        uri,
                        aliasOf: skill.id,
                    };
                    return zipResource(base, alias.id, skill.description, baseDownloadUrl);
                }),
            ),
        ),
    };
}

function zipResource(base, id, description, baseDownloadUrl) {
    const downloadUrl = `${baseDownloadUrl}/${id}.zip`;
    return {
        ...base,
        file: `${id}.zip`,
        downloadUrl,
        resource: { mimeType: 'text/plain', description, text: downloadUrl },
    };
}

/**
 * Menu tags: the skill's own tags plus its match keys as `key:value` (one tag per value when a key lists several), its group and `default`.
 * A match key is prefixed, because a content tag such as `python` describes a skill, not what it serves.
 * Added here only, so the tags commandments are selected by stay untouched.
 */
function menuTags(tags, { match, group, isDefault }) {
    return [
        ...new Set(
            [
                ...(tags || []),
                ...Object.entries(match || {}).flatMap(([key, value]) => [value].flat().map(v => `${key}:${v}`)),
                group,
                isDefault ? 'default' : null,
            ].filter(Boolean),
        ),
    ];
}

/** The title, description and tags a menu entry publishes, matching manifest.json's name/description. */
function menuMetadata(skill, group) {
    return {
        title: skill.displayName ?? skill.name,
        description: skill.description,
        tags: menuTags(skill.tags, { match: skill.match, group, isDefault: skill.default }),
    };
}

/**
 * Compose the manifest + skill-menu and write both to dist/skills/.
 * Returns the manifest object so callers (notably full builds) can pass it
 * into createBundledArchive without re-parsing JSON.
 */
function writeManifestAndMenu({ allSkills, docContents, distDir, configDir, version }) {
    const skillsDir = path.join(distDir, 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });

    const uriSchema = loadUriSchema(configDir);
    const docEntries = loadDocsConfig(configDir);

    const docResources = docEntries.map(d => ({
        id: d.id,
        type: 'doc',
        name: d.display_name,
        description: d.description,
        tags: d.tags || [],
    }));
    const allResources = [...allSkills, ...docResources];

    const manifest = generateManifest({ resources: allResources, uriSchema, version, docContents });

    fs.writeFileSync(path.join(skillsDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

    const baseDownloadUrl = resolveBaseDownloadUrl(version);
    const menuEntry = (skill, id, group, aliasOf) => ({
        id,
        // Tells a menu consumer that this entry is a former name of `aliasOf`, so it can hide it and count installs once.
        ...(aliasOf ? { aliasOf } : {}),
        name: skill.name,
        downloadUrl: `${baseDownloadUrl}/${id}.zip`,
        // A skill written once for every framework says which pack pages complete it.
        ...(skill.frameworkReferences ? { frameworkReferences: skill.frameworkReferences } : {}),
        ...menuMetadata(skill, group),
    });

    const skillsByCategory = {};
    for (const skill of allSkills) {
        (skillsByCategory[skill.group] ??= []).push(menuEntry(skill, skill.id, skill.group.replace(/\//g, '-')));
    }

    // The wizard resolves a menu id exactly, and loads a category by name, so each alias gets an entry of
    // its own under the category the skill had before its rename. It installs the alias's own zip.
    for (const skill of allSkills) {
        for (const alias of skill.aliases ?? []) {
            (skillsByCategory[alias.group] ??= []).push(menuEntry(skill, alias.id, alias.group.replace(/\//g, '-'), skill.id));
        }
    }

    // The CLI entries are the lookup table the wizard's runtime resolver uses
    // (parentCommand + command -> skillId). They live inside skill-menu.json
    // so the wizard can reach them through the existing fetchSkillMenu path.
    const cliEntries = generateCliEntries({ allSkills });

    const skillMenu = {
        version: manifest.version,
        buildVersion: manifest.buildVersion,
        categories: skillsByCategory,
        cliEntries,
    };
    fs.writeFileSync(path.join(skillsDir, 'skill-menu.json'), JSON.stringify(skillMenu, null, 2));

    return manifest;
}

/**
 * Build the CLI entries array from the expanded skill list. Used by
 * `writeManifestAndMenu` (which embeds the result in `skill-menu.json`
 * under `cliEntries`) and exercised directly by tests. Throws on an
 * invalid `default:` arrangement (see `validateDefault`) so the
 * build fails before bad data reaches the wizard.
 *
 * Only skills with a `cli` block participate. Untagged skills implicitly
 * have the `skill` role (already reachable via `skill-menu.json` and
 * `manifest.json`) and are not emitted here.
 *
 * Entry shape:
 *   { skillId, role, command?, parentCommand?, default?, displayName, description }
 *
 * Entries are sorted by role (command first, then skill, then internal),
 * then by `parentCommand`/`command` so diffs in `skill-menu.json` stay
 * reviewable.
 */
function generateCliEntries({ allSkills }) {
    const roleOrder = { command: 0, skill: 1, internal: 2 };
    const entries = allSkills
        .filter(s => s.cli)
        .map(s => {
            const entry = {
                skillId: s.id,
                role: s.cli.role,
            };
            if (s.cli.parentCommand) entry.parentCommand = s.cli.parentCommand;
            if (s.cli.command) entry.command = s.cli.command;
            if (s.cli.default) entry.default = true;
            entry.displayName = s.displayName;
            entry.description = s.description;
            return entry;
        })
        .sort((a, b) => {
            const roleDiff = roleOrder[a.role] - roleOrder[b.role];
            if (roleDiff !== 0) return roleDiff;
            const parentDiff = (a.parentCommand || '').localeCompare(b.parentCommand || '');
            if (parentDiff !== 0) return parentDiff;
            return (a.command || '').localeCompare(b.command || '');
        });
    validateDefault(entries);
    return entries;
}

/**
 * Enforce the `default:` rules: at most one default leaf per family
 * (grouped by `parentCommand`), and no `default` without a `parentCommand`
 * (nothing to highlight). Checked here because a family spans multiple skill
 * directories. Throws naming the offending `skillId`s.
 */
function validateDefault(entries) {
    const defaultByParent = new Map();
    for (const entry of entries) {
        if (!entry.default) continue;
        if (!entry.parentCommand) {
            throw new Error(
                `cli.default is only valid on a leaf inside a family (a command with a parentCommand); "${entry.skillId}" sets default but has no parentCommand`,
            );
        }
        const siblings = defaultByParent.get(entry.parentCommand) || [];
        siblings.push(entry.skillId);
        defaultByParent.set(entry.parentCommand, siblings);
    }
    for (const [parentCommand, skillIds] of defaultByParent) {
        if (skillIds.length > 1) {
            throw new Error(
                `Family "${parentCommand}" has more than one cli.default leaf (${skillIds.join(', ')}); at most one is allowed`,
            );
        }
    }
}

/**
 * Delete `dist/skills/<id>.zip` files whose IDs are no longer in `allSkills`.
 * Returns the array of removed filenames.
 */
function reconcileOrphans({ allSkills, distDir, log = () => {} }) {
    const skillsDir = path.join(distDir, 'skills');
    if (!fs.existsSync(skillsDir)) return [];

    const validIds = new Set(bundleIds(allSkills));
    const removed = [];

    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.zip')) continue;
        const id = entry.name.slice(0, -4);
        if (validIds.has(id)) continue;
        const fullPath = path.join(skillsDir, entry.name);
        fs.rmSync(fullPath);
        removed.push(entry.name);
        log(`🗑  Removed orphan: ${entry.name}`);
    }

    return removed;
}

/**
 * Partial rebuild — the dev server's main entry point.
 *
 * Generates only the skills listed in `ids` into a temp dir, ZIPs each into
 * `dist/skills/`, then rewrites the manifest and skill-menu using the full
 * skill list (so manifest stays current even when only some skills changed)
 * and removes any orphan `dist/skills/<id>.zip` files no longer in the list.
 *
 * `docContents` is passed in by the caller — partial rebuilds never touch the
 * network; they carry the doc cache forward from the prior manifest.
 */
async function partialRebuild({
    ids,
    repoRoot,
    configDir,
    distDir,
    version,
    docContents,
    log = console.log,
}) {
    const skillsDir = path.join(distDir, 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });

    const tempDir = path.join(distDir, '.skills-partial-temp');
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.mkdirSync(tempDir, { recursive: true });

    try {
        const { allSkills, rebuiltSkills } = await generateSkillsByIds({
            ids,
            repoRoot,
            configDir,
            outputDir: tempDir,
            version,
        });

        writeAliasSkills({ skills: rebuiltSkills, skillsDir: tempDir });
        for (const id of bundleIds(rebuiltSkills)) {
            const skillTempDir = path.join(tempDir, id);
            const buffer = await zipSkillToBuffer(skillTempDir);
            const filename = `${id}.zip`;
            fs.writeFileSync(path.join(skillsDir, filename), buffer);
            log(`  ✓ ${filename} (${(buffer.length / 1024).toFixed(1)} KB)`);
        }
        writeManifestAndMenu({ allSkills, docContents, distDir, configDir, version });
        reconcileOrphans({ allSkills, distDir, log });

        return { allSkills, rebuiltSkills };
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

export {
    loadUriSchema,
    loadDocsConfig,
    loadDocContentsFromManifest,
    zipSkillToBuffer,
    createBundledArchive,
    generateManifest,
    generateCliEntries,
    bundleIds,
    writeAliasSkills,
    writeManifestAndMenu,
    reconcileOrphans,
    partialRebuild,
};
