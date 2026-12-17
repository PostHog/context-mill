import { z } from 'zod'
import { getRepoBindingsStatus, refreshRepoBinding } from './catalog-repositories.js'
import type { Sql } from './db.js'
import { DEFAULT_DOCS_REPO, DEFAULT_MAIN_REPO, type GitReader, GitValidationError, assertSafeRepoSlug } from './git.js'
import { contentType, field, localRedirect, readAction, unsupported, type FactsApp } from './route-input.js'

const repository = z.object({ repo: z.string().trim().default('all') })

export function registerRepositoryRoutes(app: FactsApp, sql: Sql, git: GitReader) {
    const inspect = (forceRemote: boolean) => getRepoBindingsStatus(sql, git, { checkRemote: true, forceRemote })
    app.get('/api/repos', async (c) => {
        const check = c.req.query('check')
        return c.json({ bindings: await inspect(check === '1' || check === 'true') })
    })
    app.post('/api/repos/check', async (c) => {
        const type = contentType(c)
        if (!type) return unsupported(c)
        const redirectTo = type === 'form' ? field((await c.req.parseBody()).redirect_to) : undefined
        const bindings = await inspect(true)
        return type === 'form' ? c.redirect(localRedirect(redirectTo, '/sync'), 303) : c.json({ bindings })
    })
    app.post('/api/repos/refresh', async (c) => {
        const input = await readAction(c, repository, 'Invalid repository', (f) => ({ repo: field(f.repo) }))
        if (input instanceof Response) return input
        const { repo } = input.data
        const targets =
            repo === 'all' ? [DEFAULT_MAIN_REPO, DEFAULT_DOCS_REPO].filter((slug) => git.hasRepo(slug)) : [repo]
        try {
            const refreshed = []
            for (const slug of targets) refreshed.push(await refreshRepoBinding(sql, git, assertSafeRepoSlug(slug)))
            const bindings = await inspect(false)
            return input.isForm
                ? c.redirect(localRedirect(input.redirectTo, '/sync'), 303)
                : c.json({ refreshed, bindings })
        } catch (error) {
            if (error instanceof GitValidationError) return c.json({ error: error.message }, 400)
            return c.json(
                { error: error instanceof Error ? error.message : 'Failed to refresh repository binding' },
                502
            )
        }
    })
}
