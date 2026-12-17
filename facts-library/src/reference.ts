import type { Sql } from './db.js'
import { boundVersion } from './discovery.js'
import type { JobHandlerContext } from './jobs.js'
import { verifiedLevels } from './evidence-store.js'
import { verifyAndSettleDocSection } from './verify.js'

interface Entry {
    code: string
    fact_type: string
    public_name: string
    summary: string
    requires_reproduction: boolean
    evidence_note: string
}
const sections = [
    ['prerequisite', 'prerequisites', 'Prerequisites'],
    ['procedure', 'procedures', 'Procedures'],
    ['surface', 'facts', 'Mapped surfaces'],
    ['behavior', 'facts', 'Documented behavior'],
] as const

// Rebuild the whole derived view or leave the prior one intact. The public export rechecks eligibility.
export async function compileReference(sql: Sql, slug: string, ctx: JobHandlerContext) {
    await ctx.setStep('load_facts')
    const sha = await boundVersion(sql)
    const { rows } = await sql.query<Entry>(
        `select f.code,f.fact_type,f.public_name,f.summary,f.evidence_note,f.requires_reproduction
        from facts f join fact_labels fl on fl.fact_id=f.id join labels l on l.id=fl.label_id
        left join facts p on f.parent_surface_id=p.id
        where l.slug=$1 and f.status='active' and f.exposure='public' and f.last_seen_sha=$2
        and not f.needs_recheck and not f.docs_stale
        and (p.id is null or (p.status='active' and p.exposure='public' and not p.needs_recheck))
        order by f.fact_type,f.code`,
        [slug, sha]
    )
    const levels = await verifiedLevels(
        sql,
        rows.filter((r) => r.requires_reproduction || !r.evidence_note).map((r) => r.code)
    )
    const eligible: Entry[] = []
    for (const row of rows) {
        if (row.requires_reproduction || !row.evidence_note) {
            const level = levels.get(row.code) ?? 'unproven'
            if (level === 'unproven' || (row.requires_reproduction && level !== 'reproduced')) continue
        }
        eligible.push(row)
    }
    await ctx.setStep('compile_sections')
    return sql.withTransaction(async (tx) => {
        const scoped: Sql = { ...sql, query: tx.query.bind(tx), withTransaction: (fn) => fn(tx) }
        await tx.query(`delete from doc_sections where label_id=(select id from labels where slug=$1)`, [slug])
        let position = 0
        for (const [type, kind, heading] of sections) {
            const group = eligible.filter((r) => r.fact_type === type)
            // A section must stay within both the citation and Markdown size limits.
            for (let i = 0; i < group.length; i += 20) {
                ctx.signal.throwIfAborted()
                const entries = group.slice(i, i + 20)
                const lines = entries.map((r, j) =>
                    [
                        '<!-- facts: ' + r.code + ' -->',
                        (type === 'procedure' ? i + j + 1 + '. ' : '- ') +
                            '`' +
                            r.public_name +
                            '`' +
                            (r.summary ? ' ' + r.summary : ''),
                    ].join('\n')
                )
                await verifyAndSettleDocSection(scoped, {
                    domain_slug: slug,
                    section_key: type + '-' + i,
                    section_kind: kind,
                    position: position++,
                    heading,
                    source_sha: sha,
                    body_md: lines.join('\n'),
                })
            }
        }
        return {
            sections_compiled: position,
            eligible: eligible.length,
            withheld: rows.length - eligible.length,
            incomplete: !eligible.length || eligible.length !== rows.length,
            reason: !eligible.length ? 'No verified public claims to export.' : undefined,
        }
    })
}
