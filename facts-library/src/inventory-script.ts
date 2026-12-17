import { posix } from 'node:path'
import ts from 'typescript'
import { registryWrites } from './inventory-mutations.js'
import type { Collector, Root } from './inventory.js'
import {
    controls,
    defaultFields,
    emitCall,
    emitField,
    gates,
    literal,
    unwrap,
    variantNames,
    walk,
    type ScriptOutput,
} from './inventory-controls.js'

interface Dependency {
    path: string
    original: string
    node: ts.Node
}

class Registries {
    private constants = new Map<string, ts.Expression>()
    private imports = new Map<string, Dependency>()
    private resolving = new Set<string>()
    private checkedWrites = new Set<string>()
    readonly dependencies: (Dependency & { row: boolean })[] = []

    constructor(
        private out: ScriptOutput,
        private fields: string[]
    ) {}

    private index(source: ts.SourceFile): void {
        for (const stmt of source.statements) {
            if (ts.isVariableStatement(stmt)) {
                for (const decl of stmt.declarationList.declarations) {
                    if (decl.initializer && ts.isIdentifier(decl.name))
                        this.constants.set(decl.name.text, decl.initializer)
                }
            } else if (ts.isImportDeclaration(stmt)) {
                const bindings = stmt.importClause?.namedBindings
                const path = literal(stmt.moduleSpecifier)
                if (!path || !bindings || !ts.isNamedImports(bindings)) continue
                for (const item of bindings.elements) {
                    this.imports.set(item.name.text, {
                        path,
                        original: item.propertyName?.text ?? item.name.text,
                        node: item,
                    })
                }
            }
        }
    }

    private writes(source: ts.SourceFile, name: string, before = Infinity) {
        const key = name + '@' + before
        if (this.checkedWrites.has(key)) return
        this.checkedWrites.add(key)
        registryWrites(source, name, this.out, (item, row) => this.registry(item, row), before)
    }

    private reference(node: ts.Identifier, row: boolean): void {
        const name = node.text
        if (this.resolving.has(name)) return this.out.issue(node, 'Cyclic registry reference ' + name)
        this.writes(
            node.getSourceFile(),
            name,
            ts.isSpreadAssignment(node.parent) || ts.isSpreadElement(node.parent) ? node.getStart() : Infinity
        )
        const ref = this.constants.get(name)
        if (ref) {
            this.resolving.add(name)
            this.registry(ref, row)
            this.resolving.delete(name)
            return
        }
        const imp = this.imports.get(name)
        if (imp) this.dependencies.push({ ...imp, row })
        else this.out.issue(node, 'Unresolved registry reference ' + name)
    }

    private registry(expr: ts.Expression, row = false): void {
        const node = unwrap(expr)
        if (ts.isIdentifier(node)) return this.reference(node, row)
        if (ts.isArrayLiteralExpression(node)) {
            for (const el of node.elements) {
                if (ts.isSpreadElement(el)) this.registry(el.expression)
                else this.registry(el, true)
            }
        } else if (ts.isObjectLiteralExpression(node) && !row) {
            const seen = new Set<string>()
            for (const p of node.properties) {
                if (ts.isSpreadAssignment(p)) {
                    this.registry(p.expression)
                } else {
                    const key = p.name && (ts.isIdentifier(p.name) ? p.name.text : literal(p.name))
                    if (key && seen.has(key)) this.out.issue(p, 'Duplicate object key ' + key)
                    if (key) seen.add(key)
                    const hints = ts.isPropertyAssignment(p) ? gates(p.initializer) : []
                    this.out.emit(p, key, hints)
                }
            }
        } else if (ts.isObjectLiteralExpression(node)) {
            emitField(node, this.fields, this.out)
        } else if (ts.isCallExpression(node)) {
            emitCall(node, this.fields, this.out)
        } else {
            this.out.emit(node, literal(node))
        }
    }

    private json(source: ts.SourceFile, symbols: string[]): void {
        const stmt = source.statements[0]
        if (!stmt || !ts.isExpressionStatement(stmt)) return this.out.issue(source, 'Missing JSON root')
        const obj = stmt.expression
        if (!symbols.length || !ts.isObjectLiteralExpression(obj)) return this.registry(obj)
        for (const prop of obj.properties) {
            const key = literal(prop.name)
            if (key && symbols.includes(key) && ts.isPropertyAssignment(prop)) {
                this.out.matched('symbol:' + key)
                this.registry(prop.initializer)
            }
        }
    }

    inspect(source: ts.SourceFile, symbols: string[], row = false): void {
        if (source.fileName.endsWith('.json')) return this.json(source, symbols)
        this.index(source)
        for (const s of symbols) {
            const expr = this.constants.get(s)
            if (expr) {
                this.out.matched('symbol:' + s)
                if (!row && (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr))) {
                    this.out.emit(expr.parent, s, ['Function declaration. Check callers for reachability.'])
                } else {
                    this.registry(expr, row)
                    this.writes(source, s)
                }
            }
        }
        for (const stmt of source.statements) {
            if (ts.isTypeAliasDeclaration(stmt) && symbols.includes(stmt.name.text)) {
                this.out.matched('symbol:' + stmt.name.text)
                variantNames(stmt, this.fields, this.out)
            }
            if (!ts.isFunctionDeclaration(stmt) || !stmt.name || !symbols.includes(stmt.name.text)) continue
            this.out.matched('symbol:' + stmt.name.text)
            let cases = 0
            if (stmt.body)
                walk(stmt.body, (item) => {
                    if (ts.isCaseClause(item)) {
                        cases++
                        this.out.emit(item, literal(item.expression))
                    }
                })
            if (!cases) this.out.emit(stmt, stmt.name.text, ['Function declaration. Check callers for reachability.'])
        }
    }
}

async function findDependency(file: string, path: string, out: Collector): Promise<string | undefined> {
    if (!path.startsWith('.')) return undefined
    const base = posix.join(posix.dirname(file), path.replace(/\.js$/, ''))
    const choices = /\.(?:tsx?|jsx?|json)$/.test(base)
        ? [base]
        : ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'].map((suffix) => base + suffix)
    for (const choice of choices) {
        try {
            await out.read(choice)
            return choice
        } catch {
            /* Try the next module extension. */
        }
    }
    return undefined
}

function parse(file: string, text: string, out: Collector): ts.SourceFile | undefined {
    const json = file.endsWith('.json')
    // The compiler accepts comments and trailing commas in JSON. Product manifests use strict JSON.
    if (json) JSON.parse(text)
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, json ? ts.ScriptKind.JSON : undefined)
    const diagnostics = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics
    for (const d of diagnostics) {
        const line = source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1
        out.issue(file, line, ts.flattenDiagnosticMessageText(d.messageText, ' '))
    }
    return diagnostics.length ? undefined : source
}

export async function collectScript(paths: string[], root: Root, out: Collector): Promise<void> {
    const visiting = new Set<string>()
    const matched = new Set<string>()
    async function scan(file: string, requested?: string, row = false): Promise<void> {
        const source = parse(file, await out.read(file), out)
        if (!source) return
        const line = (offset: number) => source.getLineAndCharacterOfPosition(offset).line + 1
        const local = new Set<string>()
        const sink: ScriptOutput = {
            issue: (node, message) => out.issue(file, line(node.getStart()), message),
            matched: (key) => {
                local.add(key)
                if (!requested) matched.add(key)
            },
            emit(node, name, extra = []) {
                if (!name)
                    return out.issue(file, line(node.getStart()), 'Dynamic name. Review ' + node.getText().slice(0, 80))
                out.found(file, line(node.getStart()), line(node.end - 1), name, [
                    ...new Set([...extra, ...gates(node)]),
                ])
            },
        }
        const registry = new Registries(sink, root.fields ?? defaultFields)
        registry.inspect(source, requested ? [requested] : (root.symbols ?? []), row)
        if (!requested && (!root.symbols || root.calls || root.events)) controls(source, root, sink)
        if (requested && !local.has('symbol:' + requested)) out.issue(file, 1, 'Missing imported symbol ' + requested)
        for (const { path, original, node, row: importedRow } of registry.dependencies) {
            const target = await findDependency(file, path, out)
            if (!target) {
                sink.issue(node, 'Unresolved import ' + path)
                continue
            }
            const key = target + ':' + original
            if (visiting.has(key)) {
                sink.issue(node, 'Cyclic import ' + key)
                continue
            }
            visiting.add(key)
            try {
                await scan(target, original, importedRow)
            } finally {
                visiting.delete(key)
            }
        }
    }
    for (const path of paths) {
        try {
            await scan(path)
        } catch (e) {
            out.issue(path, 1, e instanceof Error ? e.message : String(e))
        }
    }
    for (const [kind, selectors] of Object.entries({ symbol: root.symbols, call: root.calls, event: root.events })) {
        for (const key of selectors ?? []) {
            if (!matched.has(kind + ':' + key)) out.issue(root.path, 1, 'Missing ' + kind + ' ' + key)
        }
    }
}
