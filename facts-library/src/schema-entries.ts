import ts from 'typescript'
import { literal } from './inventory-controls.js'
import type { Collector, Root } from './inventory.js'

function members(node: ts.Node | undefined) {
    if (!node || !ts.isObjectLiteralExpression(node)) throw new Error('Expected a literal object in the schema')
    const entries = new Map<string, ts.PropertyAssignment>()
    for (const prop of node.properties) {
        const name = prop.name && literal(prop.name)
        if (!name || !ts.isPropertyAssignment(prop) || entries.has(name))
            throw new Error('Ambiguous schema property ' + name)
        entries.set(name, prop)
    }
    return entries
}

export async function schemaEntries(path: string, root: Root, out: Collector) {
    const text = await out.read(path)
    JSON.parse(text)
    const doc = ts.parseJsonText(path, text)
    const stmt = doc.statements[0]
    if (!stmt || !ts.isExpressionStatement(stmt)) throw new Error('Missing JSON schema root')
    const top = members(stmt.expression)
    let defs = top.get('definitions') ?? top.get('$defs')
    if (!defs && top.has('components')) defs = members(top.get('components')!.initializer).get('schemas')
    const models = members(defs?.initializer)
    const line = (p: number) => doc.getLineAndCharacterOfPosition(p).line + 1
    for (const name of root.symbols ?? models.keys()) {
        const model = models.get(name)
        if (!model) {
            out.issue(path, 1, 'Missing schema definition ' + name)
            continue
        }
        const attrs = members(model.initializer)
        const fields = attrs.get('properties')
        if (!fields) {
            out.issue(path, line(model.getStart(doc)), 'No direct properties on ' + name)
            continue
        }
        for (const [key, prop] of members(fields.initializer)) {
            const hints = ['Schema declaration only. Check which callers can supply or observe the property.']
            const row = JSON.parse(prop.initializer.getText(doc))
            if (row && typeof row === 'object') {
                for (const k of ['readOnly', 'writeOnly', 'deprecated', 'x-internal']) if (row[k]) hints.push(k)
            }
            out.found(path, line(prop.getStart(doc)), line(prop.end), name + '.' + key, hints)
        }
        for (const k of ['allOf', 'oneOf', 'anyOf', 'patternProperties', '$ref']) {
            if (attrs.has(k)) out.issue(path, line(model.getStart(doc)), 'Check ' + name + ' declaration using ' + k)
        }
    }
}
