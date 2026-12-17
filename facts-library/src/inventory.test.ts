import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createGitReader } from './git.js'
import { inventory, type Scope } from './inventory.js'

function repo(t: TestContext, blobs: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'hogref-inventory-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    git('init', '-q')
    const commit = (files: Record<string, string>) => {
        for (const [path, text] of Object.entries(files)) {
            mkdirSync(dirname(join(dir, path)), { recursive: true })
            writeFileSync(join(dir, path), text)
        }
        git('add', '.')
        git(
            '-c',
            'user.name=Tester',
            '-c',
            'user.email=test@example.com',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-qm',
            'fixture'
        )
        return git('rev-parse', 'HEAD')
    }
    const sha = commit(blobs)
    const reader = createGitReader({ posthogRepoPath: dir })
    const scan = (roots: Scope['roots'], revision = sha) => inventory(reader, revision, { roots })
    return { scan, sha, dir, commit }
}

test('inventory visits every selector at the pinned revision, across 500-line reads and directory boundaries', async (t) => {
    const many = Array.from({ length: 1201 }, (_, i) => "  { key: 'row" + i + "', visible: true },").join('\n')
    const { scan, commit } = repo(t, {
        'src/options.ts': 'export const options = [\n' + many + '\n] as const',
        'src/actions.tsx': "import {options as opts} from './options'\nexport const list = [...opts, { key: 'last' }]",
        'src/test/skip.ts': "export const list = [{ key: 'ghost' }]",
        'src/x.test.ts': "export const list = [{ key: 'ghost' }]",
    })
    const root = { path: 'src', symbols: ['list'], namespace: 'menu' }
    commit({ 'src/options.ts': "export const options = [{key:'future'}]" })
    const result = await scan([root])
    assert.deepEqual(result.issues, [])
    assert.equal(result.candidates.length, 1202)
    assert.deepEqual(result.files, ['src/actions.tsx', 'src/options.ts'])
    assert.equal(result.candidates.find((c) => c.key === 'ui:menu:row1200')?.start_line, 1202)
    assert.equal(result.candidates.find((c) => c.name === 'row0')?.quote, "{ key: 'row0', visible: true },")
    assert.deepEqual(result, await scan([root]))
})

test('AST sites include only selected controls, shortcut calls, key handlers, and JSON keys with exact anchors', async (t) => {
    const { scan } = repo(t, {
        'ui.tsx': [
            'const app = enabled && <Button disabled={!canEdit} onClick={submit}>Save</Button>',
            "const items = [fixed('home','Home'), fixed('search','Search')]",
            "// fixed('removed')",
            "function handle(key:string) { switch (key) { case 'Enter': submit(); break; } }",
        ].join('\n'),
        'tools.json': '{\n "events-list": {"feature_flag":"events"},\n "events-send": {}\n}',
    })
    const result = await scan([
        { path: 'ui.tsx', calls: ['fixed', 'Button'], symbols: ['handle'] },
        { path: 'tools.json' },
    ])
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((c) => c.name),
        ['events-list', 'events-send', 'Enter', 'Save', 'home', 'search']
    )
    const save = result.candidates.find((c) => c.name === 'Save')!
    assert.match(save.hints.join(' '), /enabled/)
    assert.match(save.hints.join(' '), /canEdit/)
    assert.equal(result.candidates[0]?.start_line, 2)
    assert.match(result.candidates[0]!.hints.join(' '), /feature_flag/)
})

test('Python reads imports, spreads, alias updates, namespaces, and route actions without executing the source', async (t) => {
    const { scan, dir } = repo(t, {
        'pkg/local.py':
            'from .leaf import CHILD as subset\n' +
            'ROOT = {"groups":entry(), "system":Node(children={**subset, "_logs":Node(hidden=True)})}\n' +
            '# "removed":Node()\n' +
            'ALIASES = {"synonym":"groups"}\n' +
            'ROOT.update({k: ROOT[v] for k,v in ALIASES.items()})\n',
        'pkg/leaf.py': 'open("side_effect","w")\nCHILD = {k: Node(k) for k in ["events","groups"]}\n',
        'routes.py': [
            'if enterprise:',
            '    router.register("custom", MyViewSet)',
            'class MyViewSet:',
            '    @action(detail=True, methods=["POST"])',
            '    def inspect(self, request):',
            '        if not self.has_permission(): raise ValueError',
        ].join('\n'),
    })
    const result = await scan([
        { path: 'pkg/local.py', symbols: ['ROOT'], namespace: 'tree', kind: 'settings' },
        { path: 'routes.py', symbols: ['MyViewSet'], calls: ['register'] },
    ])
    assert.equal(existsSync(join(dir, 'side_effect')), false)
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((c) => c.name),
        ['MyViewSet.inspect', 'custom', 'groups', 'synonym', 'system._logs', 'system.events', 'system.groups']
    )
    assert.match(result.candidates.find((c) => c.name === 'synonym')!.hints.join(' '), /alias: groups/)
    assert.match(result.candidates.find((c) => c.name === 'system._logs')!.hints.join(' '), /hidden=True/)
    assert.match(result.candidates[0]!.hints.join(' '), /has_permission/)
    assert.ok(result.candidates.find((c) => c.name === 'custom')!.hints.includes('if enterprise'))
    assert.equal(result.candidates[0]?.start_line, 4)
    assert.equal(result.candidates[0]?.end_line, 5)
})

test('dynamic generators remain unresolved until an explicit, version-bound finite rule accounts for them', async (t) => {
    const path = 'registry.py'
    const source =
        'BASE = {"get": fn(), "set": fn()}\nSUFFIX = {"One":{"next":["If"]},"If":{"next":[]}}\nMAP = {**generate(), "getOne": fn()}\n'
    const { scan, commit } = repo(t, { [path]: source })
    const bare = { path, symbols: ['MAP'] }
    assert.match((await scan([bare])).issues.join(), /registry.py:3: Cannot enumerate/)
    const derived = [
        {
            path,
            symbol: 'generate',
            input: 'BASE',
            suffixGraph: { symbol: 'SUFFIX', next: 'next' },
            sha256: createHash('sha256').update(source).digest('hex'),
        },
    ]
    const result = await scan([{ ...bare, derived }])
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((c) => c.name),
        ['getIf', 'getOne', 'getOneIf', 'setIf', 'setOne', 'setOneIf']
    )
    assert.equal(result.candidates.find((c) => c.name === 'getOne')!.start_line, 3)
    const changed = commit({ [path]: source.replace('getOne', 'put') })
    const stale = await scan([{ ...bare, derived }], changed)
    assert.match(stale.issues.join(), /Recheck naming rule/)
    assert.deepEqual(
        stale.candidates.map((c) => c.name),
        ['put']
    )
})

test('malformed, missing, ambiguous, or dynamic declarations are visible as issues', async (t) => {
    const { scan } = repo(t, {
        'routes.ts': "register('list')\nregister('list')\nregister(dynamic)\n",
        'dynamic.py': 'from .missing import UNKNOWN\nROOT = {**UNKNOWN}\n',
        'bad.ts': 'const stale = [',
        'bad.py': 'unbalanced = (',
    })
    const result = await scan([
        { path: 'bad.ts' },
        { path: 'bad.py' },
        { path: 'dynamic.py', symbols: ['ROOT'] },
        { path: 'routes.ts', calls: ['register', 'missing'] },
        { path: 'does/not/exist' },
    ])
    const messages = result.issues.join('\n')
    for (const expected of [
        'bad.ts:1:',
        'bad.py:1:',
        'Cannot read Python module',
        'Duplicate list',
        'Dynamic name',
        'Missing call missing',
        'does/not/exist:1:',
    ])
        assert.ok(messages.includes(expected), messages)
})

test('distinguishes type variants, events, callback declarations, dynamic labels and API method candidates', async (t) => {
    const { scan } = repo(t, {
        'types.ts': "type Mode = 'search' | 'select'\ntype Row = { kind: 'target' } | { kind: 'action' }",
        'input.tsx':
            'const btn = flag && <Button title={link} onClick={copy} />\nconst input = <Input onCopy={copy} />',
        'actions.ts': "export const create = async () => fetch('/items')",
        'api.py': 'class ItemView:\n    def patch(self, request): return None',
    })
    const result = await scan([
        { path: 'types.ts', symbols: ['Mode', 'Row'], fields: ['kind'] },
        { path: 'input.tsx', events: ['onCopy'], calls: ['Button'] },
        { path: 'actions.ts', symbols: ['create'] },
        { path: 'api.py', symbols: ['ItemView'] },
    ])
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.candidates.map((c) => c.name).sort(), [
        'ItemView.patch',
        'action',
        'create',
        'link',
        'onCopy',
        'search',
        'select',
        'target',
    ])
    const hints = result.candidates.find((c) => c.name === 'link')!.hints
    assert.ok(hints.some((v) => v.includes('Dynamic label')))
    assert.ok(hints.includes('flag'))
})

test('self-closing controls pin only their own label and lines inside a parent element', async (t) => {
    const { scan } = repo(t, {
        'nested.tsx': [
            'export const menu = <div>Parent title',
            '    <Button title="Download" onClick={download} />',
            '    <Button title="Close" onClick={close} />',
            '</div>',
        ].join('\n'),
    })
    const result = await scan([{ path: 'nested.tsx', calls: ['Button'] }])
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((c) => [c.name, c.start_line, c.end_line]),
        [
            ['Close', 3, 3],
            ['Download', 2, 2],
        ]
    )
    assert.equal(result.candidates[0]?.quote, '<Button title="Close" onClick={close} />')
})

test('strict JSON and duplicate mapping keys cannot silently pass discovery', async (t) => {
    const { scan } = repo(t, {
        'tools.json': '{"query":{}, "query":{}}',
        'peer.json': '{"query":{},}',
        'registry.py': 'ENTRIES = {"same": 1, "same": 2}',
    })
    const result = await scan([
        { path: 'tools.json' },
        { path: 'peer.json' },
        { path: 'registry.py', symbols: ['ENTRIES'] },
    ])
    const issues = result.issues.join('\n')
    assert.match(issues, /tools\.json:1: Duplicate object key query/)
    assert.match(issues, /peer\.json:1:/)
    assert.match(issues, /registry\.py:1: Duplicate literal key same/)
})

test('both labels in a conditional registration remain reviewable', async (t) => {
    const { scan } = repo(t, { 'menu.ts': "export const menu = [{id: editable ? 'edit' : 'read'}]" })
    const result = await scan([{ path: 'menu.ts', symbols: ['menu'] }])
    assert.deepEqual(result.candidates.map((c) => c.name).sort(), ['edit', 'read'])
    assert.ok(result.candidates.every((c) => c.hints.some((h) => h.includes('editable'))))
})
