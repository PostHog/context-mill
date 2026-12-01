import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

/** facts/registries.yml is the single source for tools, surfaces and tags. */
export function loadRegistries(repoRoot) {
    return yaml.load(fs.readFileSync(path.join(repoRoot, 'facts/registries.yml'), 'utf8'));
}

/**
 * Pure: merge the public tool list into a registries object.
 * Keeps surfaces, tags and any `code` already assigned to a slug.
 * Throws if an assigned code belongs to a slug that is no longer public.
 */
export function mergePublicTools(registries, publicList, sourceMeta = {}) {
    const codes = new Map((registries.tools || []).filter(t => t.code).map(t => [t.slug, t.code]));
    const tools = (publicList.tools || []).map(t => {
        const entry = { slug: t.slug, name: t.name };
        if (codes.has(t.slug)) entry.code = codes.get(t.slug);
        entry.docs_path = t.docs_path;
        entry.status = t.status;
        return entry;
    });
    const slugs = new Set(tools.map(t => t.slug));
    for (const [slug] of codes) {
        if (!slugs.has(slug)) throw new Error(`Tool "${slug}" has a code but is not in the public tool list`);
    }
    return {
        tools_source: {
            file: sourceMeta.file || 'docmap/public-tools.yml',
            site_repo: publicList.site?.repo ?? null,
            site_commit: publicList.site?.commit ?? null,
        },
        tools,
        surfaces: registries.surfaces,
        tags: registries.tags,
    };
}

/**
 * Refresh facts/registries.yml from public-tools.yml when that file exists.
 * Returns true when it rewrote the registry, false when the list is absent.
 */
export function refreshRegistryFromPublicList(repoRoot, publicToolsPath) {
    if (!publicToolsPath || !fs.existsSync(publicToolsPath)) return false;
    const publicList = yaml.load(fs.readFileSync(publicToolsPath, 'utf8'));
    const current = loadRegistries(repoRoot);
    const next = mergePublicTools(current, publicList, { file: 'docmap/public-tools.yml' });
    fs.writeFileSync(path.join(repoRoot, 'facts/registries.yml'), yaml.dump(next, { lineWidth: 100 }));
    return true;
}
