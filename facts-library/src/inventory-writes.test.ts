import { startTracking } from './tracking.js'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { classifyCandidates, listCandidates, scanScope } from './discovery.js'
import { inventory } from './inventory.js'
import { replay } from './replay.js'
import { actor, bindFixture, run, setup } from './test/catalog-fixture.test.js'

const scope = { roots: [{ path: 'columns.py', symbols: ['FIELDS'], namespace: 'column' }] }
const domain_slug = 'columns'
const ctx = { runId: 1, signal: new AbortController().signal, setStep: async () => {} }
const initial = "FIELDS = {'id': Field()}"
const generated = [
    'from labels import NAMES as labels',
    initial,
    'for key in labels:',
    '    FIELDS["prefix_" + key] = TextField()',
    '    FIELDS[f"has_{key}"] = BooleanField()',
    'class Table:',
    '    fields = FIELDS',
    'raise RuntimeError("This source must never run")',
].join('\n')
function commit(dir: string, source: string, labels = 'NAMES = ["one", "two"]') {
    writeFileSync(join(dir, 'columns.py'), source)
    writeFileSync(join(dir, 'labels.py'), labels)
    run(dir, 'add', '.')
    run(dir, 'commit', '-qm', 'Update registry inputs')
    return run(dir, 'rev-parse', 'HEAD')
}

test('an imported list adds two columns per item after the declaration, with both origins at the requested revision', async (t) => {
    const { fixture, git } = await setup(t)
    const keys = Array.from({ length: 34 }, (_, i) => 'channel' + i)
    const sha = commit(fixture.dir, generated, 'NAMES = [\n' + keys.map((v) => '    "' + v + '",').join('\n') + '\n]')
    commit(fixture.dir, initial)
    const result = await inventory(git, sha, scope)
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((r) => r.name).sort(),
        ['id', ...keys.flatMap((k) => ['prefix_' + k, 'has_' + k])].sort()
    )
    assert.deepEqual(result.files, ['columns.py', 'labels.py'])
    const row = result.candidates.find((c) => c.name === 'has_channel8')!
    assert.match(row.quote, /for key in labels:/)
    assert.match(row.quote, /BooleanField/)
    assert.deepEqual(row.input, { path: 'labels.py', start_line: 10, end_line: 10, quote: '"channel8",' })
})

test('writes from unknown inputs prevent an otherwise complete scan', async (t) => {
    const { fixture, git } = await setup(t)
    for (const extra of [
        'for k in plugin_columns():\n    FIELDS[k] = Field()',
        "if enabled:\n    FIELDS['extra'] = Field()",
        'FIELDS[lookup()] = Field()',
        "for k in ['a','b']:\n    if available(k):\n        FIELDS[k] = Field()",
        "for k in ['a','b']:\n    if k == 'b': break\n    FIELDS[k] = Field()",
        "alias = FIELDS\nalias['extra'] = Field()",
        'FIELDS |= make_extra_fields()',
        "del FIELDS['id']",
        'FIELDS.update(new=Field())',
        "NAMES=['a']\nNAMES.append(name)\nfor k in NAMES:\n    FIELDS[k] = Field()",
    ]) {
        const sha = commit(fixture.dir, initial + '\n' + extra)
        const result = await inventory(git, sha, scope)
        assert.ok(result.issues.length, extra)
    }
})

test('sync moves input pins, retires removed generated keys and keeps the cursor behind new unresolved entries', async (t) => {
    const { fixture, git, sql } = await setup(t)
    const first = commit(fixture.dir, generated)
    await bindFixture(sql, first, fixture.sha2)
    await startTracking(sql, domain_slug, actor)
    const begin = await scanScope(sql, git, domain_slug, scope, actor)
    assert.equal(begin.pending, 5)
    const { items } = await listCandidates(sql, domain_slug)
    await classifyCandidates(
        sql,
        git,
        {
            domain_slug,
            source_sha: first,
            decisions: items.map((item) => ({
                key: item.identity,
                disposition: 'public',
                rationale: 'Listed as columns in the query editor.',
            })),
        },
        actor
    )
    const pins = async () =>
        sql.query<{ path: string; start_line: number }>(
            `select p.path,p.start_line from fact_pins p join facts f on p.fact_id=f.id where f.internal_name='prefix_one' order by path`
        )
    assert.deepEqual(
        (await pins()).rows.map((p) => p.path),
        ['columns.py', 'labels.py']
    )
    assert.equal((await replay(sql, git, first, fixture.sha2, ctx)).incomplete, false)
    const moved = commit(fixture.dir, generated, '# moved\nNAMES = ["one", "two"]')
    await bindFixture(sql, moved, fixture.sha2)
    assert.equal((await replay(sql, git, moved, fixture.sha2, ctx)).incomplete, false)
    assert.equal((await pins()).rows[1]?.start_line, 2)
    const next = commit(fixture.dir, generated, 'NAMES = [\n    "one",\n    "third",\n]')
    await bindFixture(sql, next, fixture.sha2)
    assert.equal((await replay(sql, git, next, fixture.sha2, ctx)).incomplete, true)
    const after = await listCandidates(sql, domain_slug)
    assert.ok(after.items.some((c) => c.details.name === 'prefix_third' && c.disposition === 'pending'))
    assert.equal((await sql.query("select id from facts where status='removed'")).rows.length, 2)
})

test('a changed loop input in the importing module must never produce a partial success', async (t) => {
    const { fixture, git } = await setup(t)
    const src = generated.replace('for key in labels:', "labels.append('third')\nfor key in labels:")
    const result = await inventory(git, commit(fixture.dir, src), scope)
    assert.ok(result.issues.length)
})
test('a registry re-export includes literal additions at the import site', async (t) => {
    const { fixture, git } = await setup(t)
    const sha = commit(
        fixture.dir,
        "from labels import INITIAL as FIELDS\nFIELDS['local']=Field()",
        "INITIAL = {'external':Field()}"
    )
    const result = await inventory(git, sha, scope)
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.candidates.map((r) => r.name).sort(), ['external', 'local'])
})
test('a scan with an unsupported write cannot retire a previously reviewed column', async (t) => {
    const { fixture, sql, git } = await setup(t)
    const first = commit(fixture.dir, generated)
    await bindFixture(sql, first, fixture.sha2)
    await startTracking(sql, domain_slug, actor)
    await scanScope(sql, git, domain_slug, scope, actor)
    const { items } = await listCandidates(sql, domain_slug)
    await classifyCandidates(
        sql,
        git,
        {
            domain_slug,
            source_sha: first,
            decisions: items.map((item) => ({
                key: item.identity,
                disposition: 'public',
                rationale: 'Listed in the field picker.',
            })),
        },
        actor
    )
    const next = commit(fixture.dir, generated.replace('for key in labels:', 'for key in dynamic_keys():'))
    await bindFixture(sql, next, fixture.sha2)
    const report = await scanScope(sql, git, domain_slug, scope, actor)
    assert.ok(report.incomplete && report.issues.length > 0)
    assert.equal((await sql.query("select code from facts where status='removed'")).rows.length, 0)
})

test('unconditional TypeScript keys and pushes extend their own registry', async (t) => {
    const { fixture, git } = await setup(t)
    writeFileSync(
        join(fixture.dir, 'actions.ts'),
        [
            'const tools = [{key:"initial"}]',
            'tools.push({key:"more",permission:"edit"})',
            'const flags = {alpha:true}',
            'flags.beta = false',
            'flags["gamma"] = {staffOnly:true}',
            'const other=[]',
            'other.push({key:"different"})',
        ].join('\n')
    )
    const sha = commit(fixture.dir, initial)
    const scan = await inventory(git, sha, { roots: [{ path: 'actions.ts', symbols: ['tools', 'flags'] }] })
    assert.deepEqual(scan.issues, [])
    assert.deepEqual(scan.candidates.map((r) => r.name).sort(), ['alpha', 'beta', 'gamma', 'initial', 'more'])
    assert.match(scan.candidates.find((r) => r.name === 'gamma')!.quote, /staffOnly/)
    assert.match(scan.candidates.find((r) => r.name === 'more')!.hints.join(' '), /permission/)
})

test('dynamic or conditional TypeScript writes cannot produce a complete result', async (t) => {
    const { fixture, git } = await setup(t)
    for (const edit of [
        'if(enabled) tools.push({key:"conditional"})',
        'tools[key] = action',
        'const also=tools; also.push(additional)',
        'Object.assign(tools, external)',
        'tools.splice(0,1)',
        'delete tools[0]',
        'tools = chooseActions()',
    ]) {
        writeFileSync(join(fixture.dir, 'actions.ts'), 'let tools = [{key:"initial"}]\n' + edit)
        const sha = commit(fixture.dir, initial)
        const result = await inventory(git, sha, { roots: [{ path: 'actions.ts', symbols: ['tools'] }] })
        assert.ok(result.issues.length, edit)
    }
})

test('a declaration copied earlier cannot inherit registrations added afterward', async (t) => {
    const { fixture, git } = await setup(t)
    const rows = [
        ['cols.py', "BASE = {'early': Field()}\nFIELDS = {**BASE}\nBASE['later'] = Field()"],
        ['cols.ts', 'const base = [{key: "early"}]\nconst FIELDS = [...base]\nbase.push({key: "later"})'],
    ] as const
    for (const [path, content] of rows) {
        writeFileSync(join(fixture.dir, path), content)
        const sha = commit(fixture.dir, initial)
        const result = await inventory(git, sha, { roots: [{ path, symbols: ['FIELDS'] }] })
        assert.deepEqual(result.issues, [])
        assert.deepEqual(
            result.candidates.map((c) => c.name),
            ['early'],
            path
        )
    }
})

test('a mutation in a registry factory or condition must appear or block the scan', async (t) => {
    const { fixture, git } = await setup(t)
    const statements = [
        "def FIELDS():\n    selection = {'early': Field()}\n    selection['late'] = Field()\n    return selection",
        "FIELDS = {'early': Field()}\nif enabled:\n    FIELDS = {'late': Field()}",
    ]
    for (const text of statements) {
        const result = await inventory(git, commit(fixture.dir, text), scope)
        assert.ok(result.issues.length > 0 || result.candidates.some((c) => c.name === 'late'), text)
    }
})

test('factory branches need an explicit value and cannot silently shrink a reviewed scope', async (t) => {
    const { fixture, sql, git } = await setup(t)
    const sha = commit(
        fixture.dir,
        [
            'def FIELDS(*, standard):',
            "    fields = {'shared': Field()}",
            '    if not standard:',
            "        fields['other'] = Field()",
            '    else:',
            "        fields['normal'] = Field()",
            '    return fields',
        ].join('\n')
    )
    const choose = (standard: boolean) => ({ roots: [{ ...scope.roots[0]!, factoryArgs: { standard } }] })
    const unresolved = await inventory(git, sha, scope)
    assert.match(unresolved.issues.join(' '), /standard/)
    const ordinary = await inventory(git, sha, choose(true))
    assert.deepEqual(ordinary.issues, [])
    assert.deepEqual(ordinary.candidates.map((r) => r.name).sort(), ['normal', 'shared'])
    const alternate = await inventory(git, sha, choose(false))
    assert.deepEqual(alternate.issues, [])
    assert.deepEqual(alternate.candidates.map((r) => r.name).sort(), ['other', 'shared'])
    await bindFixture(sql, sha, fixture.sha2)
    await scanScope(sql, git, domain_slug, choose(true), actor)
    await assert.rejects(scanScope(sql, git, domain_slug, choose(false), actor), /existing roots/)
})

test('generated namespaces follow the children returned by a factory, without registering the container', async (t) => {
    const { fixture, git } = await setup(t)
    const sha = commit(
        fixture.dir,
        [
            'def metadata():',
            '    container=Node(children={"columns": Field(), "tables": Field()})',
            '    return container',
            'def FIELDS(*, external):',
            '    children={"always": Field()}',
            '    if external:',
            '        children["system"]=Node(children={"info": metadata()})',
            '    return Node(children=children)',
        ].join('\n')
    )
    const roots = [{ ...scope.roots[0]!, factoryArgs: { external: true } }]
    const result = await inventory(git, sha, { roots })
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.candidates.map((c) => c.name).sort(), [
        'always',
        'system.info.columns',
        'system.info.tables',
    ])
})

test('a previously implicit factory branch can be pinned only if the selected sources still include every existing registration', async (t) => {
    const { fixture, git, sql } = await setup(t)
    const first = commit(fixture.dir, initial)
    await bindFixture(sql, first, fixture.sha2)
    await startTracking(sql, domain_slug, actor)
    await scanScope(sql, git, domain_slug, scope, actor)
    const modified = commit(
        fixture.dir,
        [
            'def FIELDS(*, include_base):',
            '    keys={"new": Field()}',
            '    if include_base:',
            '        keys["id"] = Field()',
            '    return keys',
        ].join('\n')
    )
    await bindFixture(sql, modified, fixture.sha2)
    const select = (include_base: boolean) => ({ roots: [{ ...scope.roots[0]!, factoryArgs: { include_base } }] })
    await assert.rejects(scanScope(sql, git, domain_slug, select(false), actor), /existing roots/)
    assert.equal((await scanScope(sql, git, domain_slug, select(true), actor)).total, 2)
})
