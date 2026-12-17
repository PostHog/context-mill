import { z } from 'zod'
import type { Sql } from './db.js'
import { EXPOSURE_LEVELS, FACT_KINDS } from './decisions.js'
import type { GitReader } from './git.js'
import { FACT_CODE_RE, SettleFactsInputSchema, VerificationError } from './settlement-schema.js'
import { verifyAndSettleFacts } from './settlement.js'
import type { FactsTool } from './tools.js'

const query = z.strictObject({
    q: z.string().trim().max(200).optional(),
    fact_type: z.enum(['surface', 'prerequisite', 'procedure', 'behavior']).optional(),
    kind: z.enum(FACT_KINDS).optional(),
    exposure: z.enum(EXPOSURE_LEVELS).optional(),
    status: z.enum(['proposed', 'active', 'contested', 'removed']).default('active'),
    label: z.string().trim().max(80).optional(),
    after: z.string().max(100).optional(),
    path: z.string().max(400).optional(),
    limit: z.number().int().min(1).max(100).default(25),
})

async function queryFacts(sql: Sql, input: z.infer<typeof query>) {
    const where = ['f.status=$1']
    const args: unknown[] = [input.status]
    if (input.q) where.push(`f.search_tsv @@ plainto_tsquery('simple',$${args.push(input.q)})`)
    for (const field of ['fact_type', 'kind', 'exposure'] as const) {
        if (input[field]) where.push(`f.${field}=$${args.push(input[field])}`)
    }
    if (input.label)
        where.push(`exists (select 1 from fact_labels fl join labels l on l.id=fl.label_id
                    where fl.fact_id=f.id and l.slug=$${args.push(input.label)})`)
    if (input.after) where.push(`f.code>$${args.push(input.after)}`)
    if (input.path)
        where.push(`exists (select 1 from fact_pins fp where fp.fact_id=f.id and fp.path=$${args.push(input.path)})`)

    const { rows } = await sql.query<{ code: string }>(
        `select f.code, f.canonical_key, f.fact_type, f.kind, f.internal_name, f.public_name, f.summary, f.exposure,
                f.release_stage, f.feature_flags, f.status, f.last_seen_sha,
                coalesce((select jsonb_agg(jsonb_build_object('slug',l.slug,'tier',l.tier) order by l.slug)
                          from fact_labels fl join labels l on l.id=fl.label_id where fl.fact_id=f.id),'[]') labels,
                coalesce((select jsonb_agg(to_jsonb(p)-'id'-'fact_id' order by path,start_line,end_line)
                          from fact_pins p where p.fact_id=f.id),'[]') pins
         from facts f where ${where.join(' and ')} order by f.code limit $${args.push(input.limit + 1)}`,
        args
    )
    const facts = rows.slice(0, input.limit)
    return { count: facts.length, facts, next_after: rows.length > input.limit ? facts.at(-1)!.code : null }
}

const contest = z.strictObject({
    code: z.string().regex(FACT_CODE_RE),
    reason: z.string().trim().min(3).max(1000),
})

export async function contestFact(sql: Sql, input: z.infer<typeof contest>, actor: string) {
    return sql.withTransaction(async (tx) => {
        const {
            rows: [row],
        } = await tx.query<{ id: string; status: string }>('select id,status from facts where code=$1 for update', [
            input.code,
        ])
        if (!row || row.status === 'removed')
            throw new VerificationError(`Fact ${input.code} does not exist or was removed`)
        const {
            rows: [fact],
        } = await tx.query(
            `update facts set status='contested',updated_by=$2,updated_at=now()
             where id=$1 returning id,code,status,updated_by`,
            [row.id, actor]
        )
        await tx.query(
            `insert into fact_changes(fact_id,change_kind,before_state,after_state,changed_by)
             values($1,'updated',$2::jsonb,$3::jsonb,$4)`,
            [
                row.id,
                JSON.stringify({ status: row.status }),
                JSON.stringify({ status: 'contested', reason: input.reason }),
                actor,
            ]
        )
        return { fact, reason: input.reason }
    })
}

export function factTools(sql: Sql, git: GitReader): FactsTool<any, any>[] {
    return [
        {
            name: 'query_facts',
            title: 'Search surfaces and behavior',
            description:
                'Search by text, fact type, status, kind, exposure, label or exact source path. Each fact includes source pins and labels. Continue with after set to next_after until null.',
            inputSchema: query,
            execute: (input) => queryFacts(sql, query.parse(input)),
        },
        {
            name: 'settle_facts',
            title: 'Verify source pins and save facts',
            description:
                'Supply exact git quotes from the bound source commit. Conflicting rules and duplicate IDs block settlement. Leave docs fields empty. Use settle_bindings separately for every coverage judgment.',
            inputSchema: SettleFactsInputSchema,
            execute: (input, ctx) => verifyAndSettleFacts(sql, git, input, ctx.actor),
        },
        {
            name: 'contest_fact',
            title: 'Dispute a fact',
            description:
                'Give a concrete reason. This removes the fact from active use until independent verification resolves the dispute.',
            inputSchema: contest,
            execute: (input, ctx) => contestFact(sql, contest.parse(input), ctx.actor),
        },
    ]
}
