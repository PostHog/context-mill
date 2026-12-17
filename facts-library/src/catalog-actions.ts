import { basename } from 'node:path'
import { getDomainCatalogData } from './catalog-domain.js'
import { queueRechecks } from './recheck.js'
import { formatDomainName } from './catalog-shell.js'
import type { Sql } from './db.js'
import { type DecisionRow, listDecisions, setDecisionStatus } from './decisions.js'
import type { GitReader } from './git.js'
import type { WorkItem, JobRunRow, JobScheduler } from './jobs.js'

export class UnknownDomain extends Error {}

async function discover(jobs: JobScheduler, decision: DecisionRow, slug: string | null, actor: string) {
    const enqueued = []
    const paths = decision.triggers.paths ?? []
    for (const path of paths.length ? paths : [null]) {
        const payload = { decision_id: decision.id, ...(slug ? { domain_slug: slug } : {}), ...(path ? { path } : {}) }
        const scopeLabel = `${decision.id}: ${path ?? decision.title}`
        enqueued.push(
            await jobs.enqueue('discover_surfaces', payload, actor, { priority: 60, domainSlug: slug, scopeLabel })
        )
    }
    return enqueued
}

export async function recheckStaleDomainFacts(
    sql: Sql,
    jobs: JobScheduler,
    git: GitReader,
    domainSlug: string,
    actor: string
): Promise<{ domain: string; staleFacts: number; enqueued: JobRunRow[] }> {
    const data = await getDomainCatalogData(sql, { domainSlug, filter: 'stale' }, git)
    if (data.activeDomain?.slug !== domainSlug) throw new UnknownDomain(`Domain "${domainSlug}" does not exist`)
    const stale = data.facts.filter((f) => f.is_stale)
    const enqueued = await queueRechecks(sql, jobs, actor, { domain: domainSlug, codes: stale.map((f) => f.code) })
    return { domain: domainSlug, staleFacts: stale.length, enqueued }
}

type Work = { domain: { slug: string; tracked: boolean }; enqueued: JobRunRow[] }

export async function rescanDomainAndFanOut(
    sql: Sql,
    jobs: JobScheduler,
    domainSlug: string,
    actor: string,
    modelAvailable: boolean
): Promise<Work> {
    const {
        rows: [domain],
    } = await sql.query<Work['domain']>('select slug,tracked from labels where slug=$1', [domainSlug])
    if (!domain) throw new UnknownDomain(`Domain "${domainSlug}" does not exist`)
    const decisions = await listDecisions(sql, { status: 'active', kind: 'entrypoint' })
    const enqueued: JobRunRow[] = []
    for (const decision of decisions) {
        if (decision.apply.add_labels?.includes(domainSlug) || decision.triggers.labels?.includes(domainSlug)) {
            enqueued.push(...(await discover(jobs, decision, domainSlug, actor)))
        }
    }
    if (domain.tracked) {
        enqueued.push(...(await trackDomainAndFanOut(sql, jobs, domainSlug, actor, modelAvailable)).enqueued)
    } else if (!enqueued.length) {
        const scopeLabel = `${formatDomainName(domainSlug)}: Discover surfaces`
        enqueued.push(
            await jobs.enqueue('discover_surfaces', { domain_slug: domainSlug }, actor, {
                priority: 60,
                domainSlug,
                scopeLabel,
            })
        )
    }
    return { domain, enqueued }
}

export async function trackDomainAndFanOut(
    sql: Sql,
    jobs: JobScheduler,
    domainSlug: string,
    actor: string,
    modelAvailable: boolean
): Promise<Work> {
    const {
        rows: [domain],
    } = await sql.query<{ id: string | number; slug: string; tracked: boolean }>(
        'update labels set tracked=true,updated_by=$2,updated_at=now() where slug=$1 returning id,slug,tracked',
        [domainSlug, actor]
    )
    if (!domain) throw new UnknownDomain(`Domain "${domainSlug}" does not exist`)

    const { rows: surfaces } = await sql.query<{ code: string; public_name: string; path: string }>(
        `
        select f.code,f.public_name,(select path from fact_pins where fact_id=f.id order by id limit 1) as path
        from facts f join fact_labels fl on fl.fact_id=f.id
        where $2::boolean and fl.label_id=$1 and f.status='active' and f.fact_type='surface'
            and f.exposure in ('public','flag_gated') and not f.needs_recheck
        order by f.code`,
        [domain.id, modelAvailable]
    )
    const tasks: WorkItem[] = surfaces.map((row) => ({
        queue: 'crawl_behavior',
        payload: { domain_slug: domainSlug, surface_code: row.code },
        options: {
            domainSlug,
            scopeLabel: formatDomainName(domainSlug) + ' · ' + row.public_name + ' · ' + basename(row.path ?? ''),
        },
    }))
    tasks.push({
        queue: 'compile_reference',
        payload: { domain_slug: domainSlug },
        options: { priority: 40, domainSlug },
    })
    const enqueued = await jobs.enqueueMany(tasks, actor)
    return { domain: { slug: domain.slug, tracked: domain.tracked }, enqueued }
}

export async function approveDecisionAndQueue(
    sql: Sql,
    jobs: JobScheduler,
    decisionId: string,
    status: DecisionRow['status'],
    actor: string,
    shouldEnqueue: boolean,
    revision?: string
): Promise<{ decision: DecisionRow; enqueued: JobRunRow[] }> {
    const decision = await setDecisionStatus(sql, decisionId, status, actor, revision)
    const enqueued =
        shouldEnqueue && status === 'active' && decision.kind === 'entrypoint'
            ? await discover(jobs, decision, decision.apply.add_labels?.[0] ?? null, actor)
            : []
    return { decision, enqueued }
}
