import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { classifyCandidates, listCandidates, scanScope } from './discovery.js'
import { createGitReader, DEFAULT_MAIN_REPO } from './git.js'
import { inventory, type Scope } from './inventory.js'
import { replay } from './replay.js'
import { actor, bindFixture, initFixtureRepo, run, setup } from './test/catalog-fixture.test.js'

function commit(dir: string, files: Record<string, string>): string {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true })
        writeFileSync(join(dir, path), text)
    }
    run(dir, 'add', '.')
    run(dir, 'commit', '-qm', 'change registry')
    return run(dir, 'rev-parse', 'HEAD')
}

const ctx = { runId: 1, signal: new AbortController().signal, setStep: async () => {} }
const controller = (permission: string, check: string) =>
    [
        'class ItemViewSet(ModelViewSet):',
        '    permission_classes = [' + permission + ']',
        '    def get_permissions(self):',
        '        return [' + check + '()]',
        '    def list(self, request):',
        '        return Response([])',
        '    @action(detail=True)',
        '    def inspect(self, request):',
        '        return Response({})',
        'class Unchanged(ViewSet):',
        '    def list(self, request): return []',
    ].join('\n')

test('a controller permission change reopens its actions and blocks sync before the checkpoint', async (t) => {
    const { fixture, sql, git } = await setup(t)
    const domain_slug = 'controller'
    const scope = { roots: [{ path: 'views.py', symbols: ['ItemViewSet', 'Unchanged'] }] }
    const first = commit(fixture.dir, { 'views.py': controller('AllowAny', 'IsAuthenticated') })
    await bindFixture(sql, first, fixture.sha2)
    await startTracking(sql, domain_slug, actor)
    await scanScope(sql, git, domain_slug, scope, actor)
    const approve = async (source_sha: string) => {
        const { items } = await listCandidates(sql, domain_slug, '', 25, true)
        return classifyCandidates(
            sql,
            git,
            {
                domain_slug,
                source_sha,
                decisions: items.map((item) => ({
                    key: item.identity,
                    disposition: 'public',
                    rationale: 'Registered in the example app.',
                })),
            },
            actor
        )
    }
    await approve(first)
    assert.equal((await replay(sql, git, first, fixture.sha2, ctx)).incomplete, false)
    for (const [permission, check] of [
        ['IsAdminUser', 'IsAuthenticated'],
        ['IsAdminUser', 'HasAccess'],
    ] as const) {
        const next = commit(fixture.dir, { 'views.py': controller(permission, check) })
        await bindFixture(sql, next, fixture.sha2)
        const result = await replay(sql, git, next, fixture.sha2, ctx)
        assert.equal(result.incomplete, true)
        assert.equal(result.pending, 2)
        const { items } = await listCandidates(sql, domain_slug, '', 25, true)
        assert.deepEqual(items.map((r) => r.details.name).sort(), ['ItemViewSet.inspect', 'ItemViewSet.list'])
        assert.ok(items.every((r) => r.details.hints.some((h) => h.includes('IsAdminUser'))))
        const { rows } = await sql.query<{ internal_name: string }>(
            'select internal_name from facts where needs_recheck order by internal_name'
        )
        assert.deepEqual(
            rows.map((r) => r.internal_name),
            ['ItemViewSet.inspect', 'ItemViewSet.list']
        )
        const resultSha = await sql.query('select last_processed_sha from repositories where slug=$1', [
            DEFAULT_MAIN_REPO,
        ])
        assert.equal(resultSha.rows[0]?.last_processed_sha, first)
        await approve(next)
    }
})

test('selected JSX events reopen on sibling access changes and ignore presentation props', async (t) => {
    const { fixture, sql, git } = await setup(t)
    const domain_slug = 'editor'
    const scope = { roots: [{ path: 'editor.tsx', events: ['onClick', 'onChange'] }] }
    const render = async (role: string, guard: string) => {
        const sha = commit(fixture.dir, {
            'editor.tsx': [
                'const save = visible && <Button',
                `    role="${role}" title="${role}" accessKey="${role[0]}"`,
                '    onClick={saveChanges}',
                `    disabled={${guard}}`,
                '    requiredPermission="write"',
                '/>',
                'const input = <Input onChange={edit} />',
            ].join('\n'),
        })
        await bindFixture(sql, sha, fixture.sha2)
        return sha
    }
    const source_sha = await render('button', 'readOnly')
    await startTracking(sql, domain_slug, actor)
    await scanScope(sql, git, domain_slug, scope, actor)
    const { items } = await listCandidates(sql, domain_slug, '', 25, true)
    const decisions = items.map((r) => ({
        key: r.identity,
        disposition: 'public' as const,
        rationale: 'Editor action.',
    }))
    await classifyCandidates(sql, git, { domain_slug, source_sha, decisions }, actor)
    const cosmetic = await render('menuitem', 'readOnly')
    assert.equal((await replay(sql, git, cosmetic, fixture.sha2, ctx)).incomplete, false)
    const restricted = await render('menuitem', '!isStaff')
    assert.equal((await replay(sql, git, restricted, fixture.sha2, ctx)).pending, 1)
    const pending = await listCandidates(sql, domain_slug, '', 25, true)
    assert.deepEqual(
        pending.items.map((r) => r.details.name),
        ['onClick']
    )
    assert.equal(pending.items[0]?.details.quote, 'onClick={saveChanges}')
    assert.deepEqual(pending.items[0]?.details.hints, ['disabled={!isStaff}', 'requiredPermission="write"', 'visible'])
})

test('production family selectors include newly registered operations and ignore lookalike names', async (t) => {
    const { dir } = initFixtureRepo(t)
    const git = createGitReader({ posthogRepoPath: dir })
    const scopes: Record<string, Scope> = JSON.parse(readFileSync(new URL('../scopes.json', import.meta.url), 'utf8'))
    const roots = Object.values(scopes)
        .flatMap((s) => s.roots)
        .filter((r) => ['proxy-cli', 'notebook-cli', 'notebook-custom'].includes(r.namespace ?? ''))
    assert.equal(roots.length, 3)
    const after = commit(
        dir,
        Object.fromEntries(
            roots.map((r) => [
                r.path,
                JSON.stringify({
                    'proxy-rotate': {},
                    'notebooks-archive': {},
                    'reusable-widgets-copy': {},
                    'ignored-proxy-list': {},
                    notebooksExtra: {},
                }),
            ])
        )
    )
    const actual = await inventory(git, after, { roots })
    assert.deepEqual(actual.issues, [])
    assert.deepEqual(
        actual.candidates.map((r) => r.key),
        [
            'cli:notebook-cli:notebooks-archive',
            'cli:notebook-cli:reusable-widgets-copy',
            'cli:proxy-cli:proxy-rotate',
            'mcp:notebook-custom:notebooks-archive',
        ]
    )
    const mixed = await inventory(git, after, {
        roots: [{ path: roots[0]!.path, include: ['notebooksExtra'], prefixes: ['proxy-', 'gone-'] }],
    })
    assert.deepEqual(
        mixed.candidates.map((r) => r.name),
        ['notebooksExtra', 'proxy-rotate']
    )
    assert.match(mixed.issues.join(), /Missing selected prefix: gone-/)
})

test('moving guarded command rows across named imports preserves their identities and visibility', async (t) => {
    const { dir } = initFixtureRepo(t)
    const git = createGitReader({ posthogRepoPath: dir })
    const path = 'menu.ts'
    const scope = { roots: [{ path, symbols: ['items'], namespace: 'commands', fields: ['id'] }] }
    const source = [
        'export const save = {id: "save", staffOnly: true}',
        'export const mode = {id: editable ? "edit" : "read", label: "mode"}',
        'export const list = [{id: "remove"}]',
    ].join('\n')
    const declaration = 'export const items = [save, mode, ...list]'
    const first = await inventory(git, commit(dir, { [path]: source + '\n' + declaration }), scope)
    const second = await inventory(
        git,
        commit(dir, {
            [path]: "import {save, mode as option, list} from './rows'\nexport const items = [save, option, ...list]",
            'rows.ts': source,
        }),
        scope
    )
    assert.deepEqual(first.issues, [])
    assert.deepEqual(second.issues, [])
    assert.deepEqual(
        second.candidates.map((r) => r.name),
        ['edit', 'read', 'remove', 'save']
    )
    assert.deepEqual(
        second.candidates.map((r) => r.key),
        first.candidates.map((r) => r.key)
    )
    assert.ok(second.candidates.every((r) => r.path === 'rows.ts'))
    assert.deepEqual(second.candidates.find((c) => c.name === 'save')?.hints, ['staffOnly: true'])
    assert.deepEqual(second.candidates.find((c) => c.name === 'edit')?.hints, ['if editable'])
    assert.deepEqual(second.candidates.find((c) => c.name === 'read')?.hints, ['unless editable'])
})

test('the shipped Command Palette covers remote providers alongside type-specific searches', async (t) => {
    const { dir } = initFixtureRepo(t)
    const git = createGitReader({ posthogRepoPath: dir })
    const scopes: Record<string, Scope> = JSON.parse(readFileSync(new URL('../scopes.json', import.meta.url), 'utf8'))
    const path = 'frontend/src/lib/components/CommandKSearch/commandKSources.ts'
    const roots = scopes['command-palette']!.roots.filter((r) => r.path === path)
    const sha = commit(dir, {
        [path]: [
            "export const REMOTE_SOURCES = ['events', 'notebooks'] as const",
            'const TYPE_SEARCHES = { workflows: () => [] }',
        ].join('\n'),
    })
    const result = await inventory(git, sha, { roots })
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((r) => r.key),
        ['ui:remote:events', 'ui:remote:notebooks', 'ui:type:workflows']
    )
})
