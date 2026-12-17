import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inventory } from './inventory.js'
import { run, setup } from './test/catalog-fixture.test.js'

const path = 'records.py'
const roots = [{ path, symbols: ['Report.columns'] }]

test('a qualified class member includes the shared columns and the computed column the class adds', async (t) => {
    const { fixture, git } = await setup(t)
    writeFileSync(
        join(fixture.dir, path),
        [
            'BASE={"title": Text()}',
            'class Other:',
            '    columns={"secret":Text()}',
            'class Report:',
            '    columns: dict = {**BASE, "summary": Expression()}',
            '    columns["units"] = Integer()',
            'Report.columns["notes"] = Text()',
        ].join('\n')
    )
    run(fixture.dir, 'add', '.')
    run(fixture.dir, 'commit', '-qm', 'Create model')
    const result = await inventory(git, run(fixture.dir, 'rev-parse', 'HEAD'), { roots })
    assert.deepEqual(result.issues, [])
    assert.deepEqual(result.candidates.map((c) => c.name).sort(), ['notes', 'summary', 'title', 'units'])
})

test('a dynamic member assignment keeps discovery open', async (t) => {
    const { fixture, git } = await setup(t)
    writeFileSync(
        join(fixture.dir, path),
        'class Report:\n    columns={"id": Number()}\nif enabled:\n    Report.columns["team"]=Number()'
    )
    run(fixture.dir, 'add', '.')
    run(fixture.dir, 'commit', '-qm', 'Create conditional')
    const result = await inventory(git, run(fixture.dir, 'rev-parse', 'HEAD'), { roots })
    assert.ok(result.issues.some((i) => i.includes('mutation')))
})

test('a method-local name does not edit a class member', async (t) => {
    const { fixture, git } = await setup(t)
    writeFileSync(
        join(fixture.dir, path),
        [
            'class Report:',
            '    columns = {"id": Number()}',
            '    def render(self):',
            '        columns = []',
            '        columns.append("local")',
            '        return columns',
        ].join('\n')
    )
    run(fixture.dir, 'add', '.')
    run(fixture.dir, 'commit', '-qm', 'Class method with a local variable')
    const result = await inventory(git, run(fixture.dir, 'rev-parse', 'HEAD'), { roots })
    assert.deepEqual(result.issues, [])
    assert.deepEqual(
        result.candidates.map((c) => c.name),
        ['id']
    )
})
