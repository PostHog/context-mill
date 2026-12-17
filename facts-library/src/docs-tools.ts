import { z } from 'zod'
import type { Sql } from './db.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import type { JobScheduler } from './jobs.js'
import { assertPublicText, draftTarget } from './publication.js'
import { FACT_CODE_RE, SLUG_RE } from './settlement-schema.js'
import type { FactsTool } from './tools.js'
import {
    SettleDocChangeInputSchema,
    SettleDocSectionInputSchema,
    VerificationError,
    verifyAndSettleDocChange,
    verifyAndSettleDocSection,
} from './verify.js'

export const DraftRequest = z.strictObject({
    domain_slug: z.string().regex(SLUG_RE),
    fact_codes: z.array(z.string().regex(FACT_CODE_RE)).min(1).max(2),
    target_path: z.string().trim().min(1).max(400).optional(),
    target_repo: z.literal(DEFAULT_DOCS_REPO).default(DEFAULT_DOCS_REPO),
    note: z.string().trim().max(1000).optional(),
})

export async function queueDraft(
    sql: Sql,
    jobs: JobScheduler,
    git: GitReader,
    raw: z.input<typeof DraftRequest>,
    actor: string
) {
    const input = DraftRequest.parse(raw)
    const codes = [...new Set(input.fact_codes)]
    const { target_path, target_sha } = await draftTarget(sql, input.domain_slug, codes, input.target_path)
    if (input.note) await assertPublicText(sql, input.note)
    if (!(await git.fileExistsAtSha(target_sha, target_path, DEFAULT_DOCS_REPO))) {
        throw new VerificationError('Target page does not exist at the bound docs commit.')
    }
    const payload = { ...input, target_path, target_sha, fact_codes: codes }
    const job = await jobs.enqueue('draft_docs_fix', payload, actor, {
        domainSlug: input.domain_slug,
        scopeLabel: `${codes.join(' & ')} in ${target_path}`,
    })
    return { job }
}

export function docsTools(sql: Sql, jobs: JobScheduler, git: GitReader): FactsTool<any, any>[] {
    return [
        {
            name: 'settle_doc_section',
            title: 'Save a reference section',
            description:
                'Supply Markdown with fact citation comments and a source commit. Citations must be current public facts in the same domain.',
            inputSchema: SettleDocSectionInputSchema,
            async execute(input) {
                return { section: await verifyAndSettleDocSection(sql, input) }
            },
        },
        {
            name: 'settle_doc_change',
            title: 'Check and save a local docs patch',
            description:
                'Supply a one-file diff at the bound posthog.com commit. Keep citations in fact_codes. Verify public eligibility and git apply before saving. No PR is opened.',
            inputSchema: SettleDocChangeInputSchema,
            async execute(input, ctx) {
                return { doc_change: await verifyAndSettleDocChange(sql, input, ctx.actor, null, git) }
            },
        },
        {
            name: 'queue_targeted_doc_fix',
            title: 'Request a local docs draft',
            description:
                'Only on explicit request. Choose one checked miss or contradiction and optionally a supporting public fact. Supply an existing contents/docs Markdown target for a miss. This creates a draft locally.',
            inputSchema: DraftRequest,
            execute: (input, ctx) => queueDraft(sql, jobs, git, input, ctx.actor),
        },
    ]
}
