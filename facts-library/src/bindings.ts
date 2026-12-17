import { verifyWorker, forbidReplacement } from './lineage.js'
import { requireTrackedFact } from './tracking.js'
import { z } from 'zod'
import {
    code,
    currentFact,
    prepareReview,
    getBindings,
    savePassages,
    saveStatus,
    settleInput,
    type BindingInput,
    type Judgment,
    type Passage,
    type DocBinding,
    passage,
} from './binding-store.js'
import type { Sql, SqlTx } from './db.js'
import {
    type HitWindow,
    docReader,
    indexDocs,
    hitPages,
    searchDocs,
    searchInput,
    verifyDocExcerpt,
} from './docs-search.js'
import type { GitReader } from './git.js'
import { IncompleteJob } from './jobs.js'
import type { FactsTool } from './tools.js'

export { changedDocsChecks } from './binding-replay.js'
export { getBindings, type BindingInput, type DocCheck, type DocBinding } from './binding-store.js'
export { searchDocs, verifyDocExcerpt } from './docs-search.js'

function counts(bindings: DocBinding[], hits: Map<string, Set<number>>) {
    let supports = 0
    let conflicts = 0
    let judged = 0
    for (const b of bindings) {
        if (b.verdict === 'supports') supports++
        if (b.verdict === 'contradicts') conflicts++
        const lines = hits.get(b.path)
        for (let n = b.line; n <= b.end_line; n++) {
            if (lines?.delete(n)) judged++
        }
    }
    return { supports, conflicts, judged }
}

async function verifyPassages(git: GitReader, input: Judgment) {
    const read = docReader(git, input.docs_sha)
    const seen = new Set<string>()
    const verified: Passage[] = []
    for (const item of input.bindings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)) {
        const binding = { ...item, ...(await verifyDocExcerpt(git, input.docs_sha, item, read)) }
        const key = JSON.stringify([item.path, item.line, binding.end_line])
        if (seen.has(key)) throw new Error('A passage can receive only one judgment per batch')
        seen.add(key)
        verified.push(binding)
    }
    return verified
}

function classify(
    input: Judgment,
    total: number,
    verified: boolean,
    bindings: DocBinding[],
    hits: Map<string, Set<number>>
) {
    const { supports, conflicts, judged } = counts(bindings, hits)
    const remaining = total - judged
    if (input.miss_reason && (remaining || conflicts || supports)) {
        throw new Error('A miss requires a fully reviewed search with only unrelated results')
    }
    const alternate = input.aliases.some((alias) => alias.toLowerCase() !== input.query.toLowerCase())
    if (input.miss_reason && !total && !(verified && alternate)) {
        throw new Error('Zero hits require an independent review with another search term and a reason')
    }
    const status = remaining || conflicts ? 'unknown' : supports ? 'covered' : input.miss_reason ? 'miss' : 'unknown'
    return { status, supports, conflicts, total, judged, remaining }
}

interface Worker {
    jobId?: number
    signal: AbortSignal
    judge: (hits: HitWindow[]) => Promise<BindingInput['bindings']>
    check: (tx: SqlTx) => Promise<void>
}

async function judgedPassages(
    git: GitReader,
    input: Judgment,
    index: Awaited<ReturnType<typeof indexDocs>>,
    worker: Worker
) {
    const checked = new Map<string, Passage>()
    for await (const hits of hitPages(git, input.docs_sha, index, worker.signal)) {
        for (const item of await worker.judge(hits)) {
            const binding = passage.parse(item)
            const end_line = binding.end_line ?? binding.line
            const original = hits.find(
                (h) =>
                    h.path === binding.path &&
                    h.line >= binding.line &&
                    h.line <= end_line &&
                    binding.line >= h.first &&
                    end_line < h.first + h.lines.length
            )
            if (
                !original ||
                original.lines
                    .slice(binding.line - original.first, end_line - original.first + 1)
                    .join('\n')
                    .trim() !== binding.excerpt
            )
                throw new IncompleteJob('The judgment must cover its exact source window.')
            const id = JSON.stringify([binding.path, binding.line, end_line])
            const previous = checked.get(id)
            if (previous && previous.verdict !== binding.verdict)
                throw new IncompleteJob('One passage received contradictory judgments.')
            checked.set(id, { ...binding, end_line })
        }
    }
    return [...checked.values()]
}

function checkPassages(input: Judgment, verified: Passage[], hits: Map<string, Set<number>>) {
    for (const b of verified) {
        const lines = hits.get(b.path)
        let found = false
        for (let n = b.line; n <= b.end_line; n++)
            if (lines?.has(n)) {
                found = true
                break
            }
        if (!found) throw new Error('Choose a passage returned by this search.')
        if (b.verdict !== 'unrelated') {
            let rest = b.excerpt.toLowerCase()
            for (const word of [input.query, ...input.aliases]) rest = rest.replaceAll(word.toLowerCase(), '')
            if (!/[\p{L}\p{N}]/u.test(rest)) throw new Error('A bare mention cannot establish a claim')
        }
    }
}

export async function settleBindings(
    sql: Sql,
    git: GitReader,
    raw: BindingInput,
    actor: string,
    reviewed = false,
    worker?: Worker
) {
    const input = settleInput.parse(raw)
    const original = await currentFact(sql, input)
    const search = await indexDocs(git, input)
    const verified = worker ? await judgedPassages(git, input, search, worker) : await verifyPassages(git, input)
    checkPassages(input, verified, search.hits)
    worker?.signal.throwIfAborted()
    return sql.withTransaction(async (tx) => {
        await worker?.check(tx)
        const { id: factId, revision, author } = await currentFact(tx, input, true)
        if (original.revision !== revision || original.id !== factId)
            throw new IncompleteJob('Source evidence changed during review. Retry the docs check.')
        await requireTrackedFact(tx, input.code)
        if (worker?.jobId) {
            const job = await verifyWorker(tx, actor, worker.jobId, 'crawl_behavior')
            const { rows } = await tx.query(
                `select 1 from facts f join facts s on s.id=coalesce(f.parent_surface_id,f.id)
              join fact_labels fl on fl.fact_id=f.id join labels l on l.id=fl.label_id
              where f.id=$1 and l.slug=$2 and (s.code=$3 or f.code=$4)`,
                [factId, job.domain_slug, job.payload.surface_code ?? null, job.payload.recheck_code ?? null]
            )
            if (!rows.length) throw new IncompleteJob('The job did not request this claim.')
        } else await forbidReplacement(tx, [], [input.code])
        const before = await prepareReview(tx, factId, input, search, verified, actor, author)
        await savePassages(tx, factId, input, search, verified, actor)
        await tx.query('update doc_checks set job_run_id=$2 where fact_id=$1', [factId, worker?.jobId ?? null])
        const after = await getBindings(tx, input.code)
        const result = classify(input, search.total, reviewed && !!actor.trim(), after.bindings, search.hits)
        const primary = after.bindings.find((b) => b.verdict === (result.conflicts ? 'contradicts' : 'supports'))
        await saveStatus(tx, factId, input, actor, result.judged, result.status, primary)
        const check = { ...after.check, judged_count: result.judged, miss_reason: input.miss_reason ?? null }
        await tx.query(
            `insert into fact_changes (fact_id,change_kind,before_state,after_state,changed_by)
             values ($1,'updated',$2::jsonb,$3::jsonb,$4)`,
            [factId, JSON.stringify(before), JSON.stringify({ ...after, check, source_author: author }), actor]
        )
        worker?.signal.throwIfAborted()
        return result
    })
}

export function bindingTools(sql: Sql, git: GitReader): FactsTool<any, any>[] {
    return [
        {
            name: 'search_docs',
            title: 'Find candidate docs passages',
            description:
                'Case-insensitive literal search of contents/docs at docs_sha. Supply aliases for alternate names. Follow next_offset until null. Hits alone prove nothing.',
            inputSchema: searchInput,
            execute: (input) => searchDocs(git, input),
        },
        {
            name: 'settle_bindings',
            title: 'Check and record judgments against docs',
            description:
                'Read each passage in context and judge the full claim. Provide exact lines, excerpt and rationale per judgment. Submit pages with the same search. Conflicts and unreviewed hits keep coverage unknown. Only give miss_reason once all hits are unrelated. Zero hits require independent review with distinct aliases and a reason. Only set restart=true to deliberately discard an unfinished or conflicting review.',
            inputSchema: settleInput,
            execute: (input, ctx) => settleBindings(sql, git, input, ctx.actor, true),
        },
        {
            name: 'get_bindings',
            title: 'Inspect a fact’s docs evidence',
            description:
                'Return every binding and the checked search for one fact, including contradictory and unrelated passages.',
            inputSchema: z.strictObject({ code }),
            execute: (input) => getBindings(sql, input.code),
        },
    ]
}
