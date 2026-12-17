import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inventory, type Root } from './inventory.js'
import { findSources } from './lookout.js'
import { setup, run } from './test/catalog-fixture.test.js'

async function reader(t: TestContext) {
    const { git, fixture } = await setup(t)
    return async (root: Root, files: Record<string, string>) => {
        for (const [path, text] of Object.entries(files)) writeFileSync(join(fixture.dir, path), text)
        run(fixture.dir, 'add', '.')
        run(fixture.dir, 'commit', '-qm', 'Change a structural input')
        const sha = run(fixture.dir, 'rev-parse', 'HEAD')
        const report = await inventory(git, sha, { roots: [root] })
        return { ...report, names: report.candidates.map((r) => r.name).sort(), git, sha }
    }
}

test('language search finds parser files, follows rule references and keeps alternative labels', async (t) => {
    const scan = await reader(t)
    const query = { path: 'Flow.g4', contract: 'grammar', symbols: ['read'] } as const
    const result = await scan(
        { ...query, symbols: [...query.symbols] },
        {
            'Flow.g4': [
                'parser grammar Flow;',
                'options {tokenVocab=FlowLexer;}',
                'read: value EOF;',
                'value: WORD # Literal',
                "     | <assoc=right> left=value '+' right=value ';' # Sum // quoted ;",
                '     ;',
                'internal: OTHER;',
            ].join('\n'),
        }
    )
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.names, ['read', 'value', 'value.Literal', 'value.Sum'])
    const hits = await findSources(result.git, { sha: result.sha, terms: ['Flow'] })
    assert.equal(hits.items.find((x) => x.path === 'Flow.g4')?.area, 'schema')
    const invalid = await scan(
        { path: 'Flow.g4', contract: 'grammar' },
        { 'Flow.g4': 'parser grammar Flow;\nread: unknown;' }
    )
    assert.ok(invalid.issues.some((i) => i.includes('Missing parser rule')))
})

test('schema inputs stay distinct across named models and flag unhandled composition', async (t) => {
    const scan = await reader(t)
    const path = 'fields.json'
    const result = await scan(
        { path, contract: 'schema', symbols: ['Open', 'Update'] },
        {
            [path]: JSON.stringify(
                {
                    components: {
                        schemas: {
                            Open: { properties: { id: { type: 'string' } } },
                            Update: {
                                properties: { id: { readOnly: true }, notify: { type: 'boolean' } },
                                oneOf: [{}],
                            },
                            Unused: { properties: { name: {} } },
                        },
                    },
                },
                null,
                2
            ),
        }
    )
    assert.deepEqual(result.names, ['Open.id', 'Update.id', 'Update.notify'])
    assert.ok(result.candidates.find((c) => c.name === 'Update.id')?.hints.includes('readOnly'))
    assert.ok(result.issues.some((i) => i.includes('oneOf')))
    const duplicate = await scan(
        { path, contract: 'schema' },
        { [path]: '{"definitions":{"Open":{"properties":{"id":{},"id":{}}}}}' }
    )
    assert.ok(duplicate.issues.some((i) => i.includes('Ambiguous')))
})

test('a registry member includes its inherited fields, generated widths and a filtered base', async (t) => {
    const scan = await reader(t)
    const result = await scan(
        { path: 'app.py', symbols: ['PAGES'], members: ['table', 'fields'] },
        {
            'models.py': [
                'WIDTHS = 3',
                'BASE = {"label": Text(), "extra": Text(), "private": Text()}',
                'class Base:',
                '    fields = {**{k:v for k,v in BASE.items() if k not in {"extra","private"}},',
                '        **{f"size_{i}": Integer() for i in range(WIDTHS)},',
                '        "secret": Text(hidden=True)}',
                'class Visible(Base):pass',
            ].join('\n'),
            'app.py': 'from models import Visible\nPAGES = {"summary": Page(table=Visible(),permission="read")}',
        }
    )
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.names, [
        'summary.label',
        'summary.secret',
        'summary.size_0',
        'summary.size_1',
        'summary.size_2',
    ])
    assert.ok(result.candidates.every((c) => c.hints.some((h) => h.includes('permission='))))
    assert.ok(result.candidates.find((c) => c.name === 'summary.secret')?.hints.includes('hidden=True'))
    assert.ok(result.candidates.find((c) => c.name === 'summary.size_1')?.input?.quote.includes('WIDTHS = 3'))
})

test('a declaration built from a closed map fails on dynamic filters or calls', async (t) => {
    const scan = await reader(t)
    const path = 'model.py'
    const root = { path, symbols: ['PAGES'], members: ['fields'] }
    const source = [
        'def choices(*,extra):',
        '    out={"now": Value()}',
        '    if extra:',
        '        out["later"]=Value()',
        '    return out',
        'PAGES={"view": Page(fields=choices(extra=True))}',
    ].join('\n')
    const valid = await scan(root, { [path]: source })
    assert.deepEqual(valid.names, ['view.later', 'view.now'])
    assert.deepEqual(valid.issues, [])
    for (const bad of [
        source.replace('extra=True', 'extra=flag()'),
        'BASE={"x":Return()}\nPAGES={"view": Page(fields={k:v for k,v in BASE.items() if active(k)})}',
        'PAGES={"view": Page(fields=load())}',
    ]) {
        const invalid = await scan(root, { [path]: bad })
        assert.ok(invalid.issues.length > 0)
    }
})

test('post-construction writes carry their input, guard and unresolved names', async (t) => {
    const scan = await reader(t)
    const path = 'install.py'
    const result = await scan(
        { path, writes: { lookup: 'lookup', member: 'fields' } },
        {
            [path]: [
                'def install(db):',
                '    report=db.lookup("report")',
                '    if can_read:',
                '        for group in ["daily", "monthly"]:',
                '            key=f"total_{group}"',
                '            report.fields[key]=Count()',
                '    report.fields[compute()]=Count()',
            ].join('\n'),
        }
    )
    assert.deepEqual(result.names, ['report.total_daily', 'report.total_monthly'])
    assert.ok(result.candidates.every((c) => c.hints.includes('if can_read') && c.input?.quote.includes('lookup')))
    assert.ok(result.issues.some((i) => i.includes('Unresolved registry write')))
})

test('two constructors sharing a factory keep their own dependent columns and access guards', async (t) => {
    const scan = await reader(t)
    const result = await scan(
        { path: 'factory.py', symbols: ['VIEWS'], members: ['table', 'columns'] },
        {
            'factory.py': [
                'def columns(*, show):',
                '    out={"value": Text()}',
                '    if show:',
                '        out["who"]=Text()',
                '    return out',
                'def create(*,fields,scope,**options):',
                '    return Table(columns={"id":Id(),**fields},scope=scope,**options)',
                'A=columns(show=True)',
                'B=columns(show=False)',
                'staff=create(fields=A,scope="staff")',
                'reader=create(fields=B,scope="reader")',
                'VIEWS={"one": Node(table=staff), "two": Node(table=reader)}',
            ].join('\n'),
        }
    )
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.names, ['one.id', 'one.value', 'one.who', 'two.id', 'two.value'])
    assert.ok(result.candidates.find((c) => c.name === 'one.id')?.hints.some((h) => h.includes('staff')))
    assert.ok(result.candidates.find((c) => c.name === 'two.id')?.hints.every((h) => !h.includes('staff')))
})

test('an alternate implementation supplies its label without a manual list of names', async (t) => {
    const scan = await reader(t)
    const result = await scan(
        { path: 'definitions.py', implementations: { nameFrom: 'key', member: 'fields' } },
        {
            'definitions.py': [
                'class Plain:',
                '    fields={"label":Text()}',
                '    def key(self):return "plain"',
                'class Possible:',
                '    fields={"hidden":Secret()}',
                '    def key(self):return choose()',
            ].join('\n'),
        }
    )
    assert.deepEqual(result.names, ['plain.label'])
    assert.ok(result.issues.some((i) => i.includes('Possible')))
    assert.ok(result.candidates[0]?.input?.quote.includes('def key'))
})

test('unmodeled updates and deletes cannot silently shrink a registration family', async (t) => {
    const scan = await reader(t)
    const result = await scan(
        { path: 'actions.py', writes: { lookup: 'fetch', member: 'fields' } },
        {
            'actions.py':
                't=db.fetch("list")\nt.fields["shown"]=Text()\nt.fields.update(load())\ndel t.fields["shown"]',
        }
    )
    assert.ok(result.issues.some((s) => s.includes('mutation')))
    assert.ok(result.issues.some((s) => s.includes('removal')))
})
