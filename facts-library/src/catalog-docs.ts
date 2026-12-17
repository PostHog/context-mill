import { factsByCode } from './catalog-facts.js'
import { formatDomainName, listDomainsSidebar } from './catalog-shell.js'
import { annotateDocChangesStaleness } from './catalog-staleness.js'
import type { CatalogFactItem, DocChangeItem, SidebarDomain } from './catalog-types.js'
import type { Sql } from './db.js'
import type { GitReader } from './git.js'
import { assertPublicText, publicFacts, draftTarget } from './publication.js'
import { VerificationError } from './settlement-schema.js'
import { extractFactCitations, type DocChangeRow, type DocSectionRow } from './verify.js'

export async function getDocChangeDetail(
    sql: Sql,
    domainSlug: string,
    fixId: number,
    git?: GitReader
): Promise<{
    domains: SidebarDomain[]
    docChange: DocChangeItem
    facts: CatalogFactItem[]
} | null> {
    const [domains, { rows }] = await Promise.all([
        listDomainsSidebar(sql),
        sql.query<DocChangeRow>(`select * from doc_changes where id = $1 and domain_slug = $2`, [fixId, domainSlug]),
    ])
    const rawDocChange = rows[0]
    if (!rawDocChange) return null
    const [[docChange], facts] = await Promise.all([
        annotateDocChangesStaleness(sql, git, [rawDocChange]),
        factsByCode(sql, rawDocChange.fact_codes, git),
    ])
    if (docChange?.status === 'ready' && !docChange.is_stale) {
        try {
            await draftTarget(sql, domainSlug, docChange.fact_codes, docChange.target_path)
            await assertPublicText(sql, docChange.patch_diff + '\n' + docChange.pr_brief_md)
        } catch (error) {
            if (!(error instanceof VerificationError)) throw error
            docChange.is_stale = true
            docChange.stale_reasons.push('The evidence or public visibility changed. Review the source again.')
        }
    }
    return { domains, docChange: docChange!, facts }
}

// The browser and the Markdown download must withhold the same cached sections
// if today's source or visibility rules no longer support their claims.
export async function checkedReference(sql: Sql, domainSlug: string, labelId: string | number) {
    const { rows: sections } = await sql.query<DocSectionRow>(
        'select * from doc_sections where label_id=$1 order by position,section_key',
        [labelId]
    )
    const header = `# ${formatDomainName(domainSlug)} Reference\n`
    if (!sections.length) return { sections, markdown: `${header}\n_No compiled reference sections yet._\n` }
    for (const section of sections) {
        const cited = extractFactCitations(section.body_md)
        if (!cited.length || cited.some((code) => !section.fact_codes.includes(code)))
            throw new VerificationError('Reference citations changed. Compile the reference again.')
    }
    await publicFacts(
        sql,
        domainSlug,
        sections.flatMap((section) => section.fact_codes)
    )
    const body = sections
        .map(
            (s) =>
                `## ${s.heading}\n\n${s.body_md.replace(/<!--\s*(?:facts|prerequisites|procedures)\s*:[^>]*-->\s*/gi, '').trim()}`
        )
        .join('\n\n')
    const markdown = `${header}\n${body}\n`
    await assertPublicText(sql, markdown)
    return { sections, markdown }
}

export async function exportDomainReferenceMarkdown(sql: Sql, domainSlug: string): Promise<string | null> {
    const { rows: labelRows } = await sql.query<{ id: string | number; slug: string }>(
        `select id, slug from labels where slug = $1`,
        [domainSlug]
    )
    if (!labelRows[0]) return null
    return (await checkedReference(sql, domainSlug, labelRows[0].id)).markdown
}
