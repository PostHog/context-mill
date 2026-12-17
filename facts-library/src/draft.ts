import { z } from 'zod'
import type { Sql } from './db.js'
import type { JobHandlerContext } from './jobs.js'
import type { LlmClient } from './model.js'
import { DEFAULT_DOCS_REPO, type GitReader } from './git.js'
import { ask, WORKER } from './judgment.js'
import { assertPublicText, draftTarget } from './publication.js'
import { verifyAndSettleDocChange } from './verify.js'

const input = z.object({
    domain_slug: z.string().min(1),
    fact_codes: z.array(z.string()).min(1).max(2),
    target_repo: z.literal(DEFAULT_DOCS_REPO).default(DEFAULT_DOCS_REPO),
    target_path: z.string().optional(),
    target_sha: z.string().optional(),
    note: z.string().max(1000).optional(),
    patch_diff: z.string().optional(),
})
const suggestion = z.strictObject({
    before: z.string().min(1),
    after: z.string().min(1),
    brief: z.string().min(1).max(1600),
})
const prompt = [
    'Write the smallest supported fix. Only change one consecutive passage in this Markdown file.',
    'No private identifiers, implementation details or internal citations. Use only the supplied public facts.',
    'Return {"before":"exact complete lines","after":"replacement lines","brief":"why this helps the reader"}.',
].join(' ')

// Construct the hunk here. The model cannot choose files, paths, offsets or extra operations.
export function patchFor(path: string, file: string, before: string, after: string) {
    const text = '\n' + file.replace(/\r\n/g, '\n').replace(/\n$/, '') + '\n'
    const original = '\n' + before + '\n'
    const start = text.indexOf(original)
    if (start < 0 || start !== text.lastIndexOf(original) || before === after)
        throw new Error('The proposed change must replace one unique passage')
    const lines = text.slice(1, -1).split('\n')
    const at = start ? text.slice(1, start).split('\n').length : 0
    const removed = before.split('\n'),
        added = after.split('\n')
    const left = lines.slice(Math.max(0, at - 3), at),
        right = lines.slice(at + removed.length, at + removed.length + 3)
    const context = left.length + right.length
    const n = at - left.length + 1
    return [
        '--- a/' + path,
        '+++ b/' + path,
        `@@ -${n},${context + removed.length} +${n},${context + added.length} @@`,
        ...left.map((l) => ' ' + l),
        ...removed.map((l) => '-' + l),
        ...added.map((l) => '+' + l),
        ...right.map((l) => ' ' + l),
        '',
    ].join('\n')
}

export async function draft(sql: Sql, git: GitReader, client: LlmClient | null, raw: unknown, ctx: JobHandlerContext) {
    const job = input.parse(raw)
    const { target_sha, target_path, facts } = await draftTarget(sql, job.domain_slug, job.fact_codes, job.target_path)
    if (job.target_sha && job.target_sha !== target_sha) throw new Error('Docs moved. Refresh before drafting.')
    if (job.note) await assertPublicText(sql, job.note)
    let patch_diff = job.patch_diff
    let pr_brief_md = ''
    if (!patch_diff) {
        await ctx.setStep('read_target')
        const parts: string[] = []
        let start = 1
        while (true) {
            const page = await git.readLinesAtSha(target_sha, target_path, start, start + 499, DEFAULT_DOCS_REPO)
            parts.push(page.text)
            if (page.endLine >= page.totalLines) break
            start = page.endLine + 1
        }
        const file = parts.join('\n')
        const claims = facts.map(({ public_name, summary }) => ({ public_name, summary }))
        const proposal = await ask(client, prompt, { file, claims, note: job.note }, suggestion, ctx.signal)
        patch_diff = patchFor(target_path, file, proposal.before, proposal.after)
        pr_brief_md = proposal.brief
    }
    ctx.signal.throwIfAborted()
    await ctx.setStep('check_patch')
    const result = await verifyAndSettleDocChange(
        sql,
        { domain_slug: job.domain_slug, fact_codes: job.fact_codes, target_path, target_sha, patch_diff, pr_brief_md },
        WORKER,
        ctx.runId,
        git
    )
    return { doc_change_id: result.id, target_path, expected: 1, settled: 1 }
}
