import ts from 'typescript'
import type { Root } from './inventory.js'

export const defaultFields = ['id', 'key', 'path', 'name', 'label', 'title', 'value']
const actionKeys = ['onClick', 'onSelect', 'onCheckedChange', 'onValueChange', 'onSubmit', 'href', 'to', 'route']
const gateKey =
    /flag|permission|access|staff|disabled|hidden|internal|gated|condition|visible|requires|plan|role|cloud/i

export function unwrap(node: ts.Expression): ts.Expression {
    while (
        ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isTypeAssertionExpression(node)
    )
        node = node.expression
    return node
}

export function literal(node: ts.Node | undefined): string | undefined {
    if (!node) return undefined
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text
    if (ts.isComputedPropertyName(node)) return literal(node.expression)
    if (ts.isJsxExpression(node)) return literal(node.expression)
    return undefined
}

export function emitField(obj: ts.ObjectLiteralExpression, keys: string[], out: ScriptOutput, required = true) {
    for (const key of keys) {
        const prop = obj.properties.find((p) => p.name && (literal(p.name) ?? p.name.getText()) === key)
        if (!prop || !ts.isPropertyAssignment(prop)) continue
        const value = unwrap(prop.initializer)
        if (ts.isConditionalExpression(value)) {
            for (const arm of [value.whenTrue, value.whenFalse]) out.emit(obj, literal(arm), gates(arm))
            return
        }
        if (literal(value)) return out.emit(obj, literal(value))
    }
    if (required) out.emit(obj)
}

export function gates(node: ts.Node): string[] {
    const hints = new Set<string>()
    function add(text: string): void {
        hints.add(text.replace(/\s+/g, ' ').slice(0, 200))
    }
    for (let p = node.parent; p; p = p.parent) {
        if (
            ts.isBinaryExpression(p) &&
            (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                p.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
            p.right.pos <= node.pos
        )
            add(p.left.getText())
        if (ts.isIfStatement(p) || ts.isConditionalExpression(p)) {
            const condition = ts.isIfStatement(p) ? p.expression : p.condition
            if (condition.end <= node.pos) {
                const alt = ts.isIfStatement(p) ? p.elseStatement : p.whenFalse
                add((alt && alt.pos <= node.pos ? 'unless ' : 'if ') + condition.getText())
            }
        }
    }
    if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
            if (prop.name && gateKey.test(prop.name.getText())) add(prop.getText())
        }
    }
    return [...hints]
}

export function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
    visit(node)
    ts.forEachChild(node, (n) => walk(n, visit))
}

export interface ScriptOutput {
    issue(node: ts.Node, message: string): void
    emit(node: ts.Node, name?: string, extra?: string[]): void
    matched(key: string): void
}

export function emitCall(node: ts.CallExpression, fields: string[], out: ScriptOutput): void {
    const { emit } = out
    const [first, second] = node.arguments
    if (first && ts.isObjectLiteralExpression(first)) return emitField(first, fields, out)
    if (first && ts.isConditionalExpression(first)) {
        for (const arm of [first.whenTrue, first.whenFalse]) emit(arm, literal(arm))
        return
    }
    const label = literal(second)
    const hints = node.arguments.filter(ts.isObjectLiteralExpression).flatMap(gates)
    emit(node, literal(first), label ? ['label: ' + label, ...hints] : hints)
}

function jsxControl(
    node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    root: Root,
    auto: boolean,
    { emit, matched }: ScriptOutput
): void {
    const attrs = node.attributes.properties.filter(ts.isJsxAttribute)
    const guards = attrs.filter((a) => gateKey.test(a.name.getText()))
    for (const attr of attrs) {
        const event = attr.name.getText()
        if (!root.events?.includes(event)) continue
        matched('event:' + event)
        // An event pin covers only the handler. Keep its sibling access conditions in full.
        const siblings = guards.filter((a) => a !== attr && !['role', 'accessKey'].includes(a.name.getText()))
        emit(
            attr,
            event,
            siblings.map((a) => a.getText())
        )
    }
    const tag = node.tagName.getText()
    const selected = root.calls?.includes(tag)
    if (selected) matched('call:' + tag)
    if (!selected && !auto) return
    if (
        !attrs.some(
            (attr) =>
                actionKeys.includes(attr.name.getText()) ||
                (['htmlType', 'type'].includes(attr.name.getText()) && literal(attr.initializer) === 'submit') ||
                (selected && attr.name.getText() === 'aria-label')
        )
    )
        return
    const el = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : undefined
    const text = el?.children
        .filter(ts.isJsxText)
        .map((n) => n.text.trim())
        .filter(Boolean)
        .join(' ')
    const keys = root.fields ?? ['aria-label', 'title', 'label', 'data-attr', 'name', 'id', 'tooltip']
    const name = keys.map((k) => literal(attrs.find((p) => p.name.getText() === k)?.initializer)).find(Boolean)
    const hints = guards.map((a) => a.getText().slice(0, 200))
    const span = el && el.end - node.pos < 1500 ? el : node
    if (!name && !text) {
        // A variable can identify the control without exposing its runtime value.
        for (const attr of attrs) {
            if (!['title', 'aria-label'].includes(attr.name.getText())) continue
            const expr = attr.initializer
            if (expr && ts.isJsxExpression(expr) && expr.expression && ts.isIdentifier(expr.expression)) {
                emit(span, expr.expression.text, [...hints, 'Dynamic label. Verify the visible name before accepting.'])
                return
            }
        }
    }
    emit(span, root.fields ? name || text : text || name, hints)
}

// Component actions and factory registrations may be nested in menus, flags or callbacks.
export function controls(source: ts.SourceFile, root: Root, out: ScriptOutput): void {
    const fields = root.fields ?? defaultFields
    const auto = !root.symbols && !root.calls && !root.fields && !root.events
    walk(source, (node) => {
        if (ts.isCallExpression(node)) {
            const fn = node.expression.getText()
            const name = fn.split('.').pop()!
            const selector = root.calls?.find((key) => key === name || key === fn)
            if (selector || (auto && /^(?:register|addRoute|register[A-Z]\w+)$/.test(name))) {
                if (selector) out.matched('call:' + selector)
                emitCall(node, fields, out)
            }
        } else if (ts.isObjectLiteralExpression(node) && (auto || (root.fields && !root.symbols && !root.calls))) {
            const hasAction = node.properties.some((p) => p.name && actionKeys.includes(p.name.getText()))
            if (hasAction || root.fields) emitField(node, fields, out, hasAction)
        } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            jsxControl(node, root, auto, out)
        }
    })
}

// Type declarations are leads, never proof the implementation exposes them.
export function variantNames(decl: ts.TypeAliasDeclaration, fields: string[], out: ScriptOutput): void {
    const variants = ts.isUnionTypeNode(decl.type) ? decl.type.types : [decl.type]
    for (const clause of variants) {
        let name: string | undefined
        if (ts.isLiteralTypeNode(clause)) name = literal(clause.literal)
        if (ts.isTypeLiteralNode(clause)) {
            for (const member of clause.members) {
                if (
                    ts.isPropertySignature(member) &&
                    fields.includes(member.name.getText()) &&
                    member.type &&
                    ts.isLiteralTypeNode(member.type)
                )
                    name ??= literal(member.type.literal)
            }
        }
        out.emit(clause, name, ['Declared variant of ' + decl.name.text + '. Check runtime reachability.'])
    }
}
