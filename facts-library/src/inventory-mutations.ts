import ts from 'typescript'
import { gates, literal, type ScriptOutput, unwrap, walk } from './inventory-controls.js'

const mutators = new Set([
    'push',
    'unshift',
    'splice',
    'pop',
    'shift',
    'fill',
    'copyWithin',
    'set',
    'add',
    'clear',
    'delete',
])

function standalone(node: ts.Node) {
    return ts.isExpressionStatement(node.parent) && ts.isSourceFile(node.parent.parent)
}

function owner(expr: ts.Expression): string | undefined {
    const bare = unwrap(expr)
    if (ts.isIdentifier(bare)) return bare.text
    if (ts.isPropertyAccessExpression(bare) || ts.isElementAccessExpression(bare)) return owner(bare.expression)
}

// Follow static additions. A conditional write or a mutation through an alias
// needs review before another scan can retire an entry.
export function registryWrites(
    source: ts.SourceFile,
    name: string,
    out: ScriptOutput,
    add: (item: ts.Expression, row: boolean) => void,
    before: number
) {
    const aliases = new Set([name])
    const tracks = (expr: ts.Expression) => aliases.has(owner(expr) ?? '')
    const direct = (expr: ts.Expression) => ts.isIdentifier(expr) && expr.text === name
    const uncertain = (node: ts.Node) => out.issue(node, 'Review a dynamic write to ' + name)
    walk(source, (node) => {
        if (node.pos >= before) return
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer &&
            ts.isIdentifier(unwrap(node.initializer)) &&
            tracks(node.initializer)
        ) {
            aliases.add(node.name.text)
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
            const method = node.expression.name.text
            const base = node.expression.expression
            if (
                ['assign', 'defineProperty', 'defineProperties', 'set'].includes(method) &&
                ts.isIdentifier(base) &&
                ['Object', 'Reflect'].includes(base.text)
            ) {
                if (node.arguments[0] && tracks(node.arguments[0])) uncertain(node)
            }
            if (!tracks(base) || !mutators.has(method)) return
            if (
                !standalone(node) ||
                !direct(base) ||
                node.questionDotToken ||
                node.expression.questionDotToken ||
                !['push', 'unshift'].includes(method)
            )
                return uncertain(node)
            for (const arg of node.arguments) {
                if (ts.isSpreadElement(arg)) add(arg.expression, false)
                else add(arg, true)
            }
        }
        if (ts.isDeleteExpression(node) && tracks(node.expression)) return uncertain(node)
        if (
            !ts.isBinaryExpression(node) ||
            node.operatorToken.kind < ts.SyntaxKind.FirstAssignment ||
            node.operatorToken.kind > ts.SyntaxKind.LastAssignment ||
            !tracks(node.left)
        )
            return
        const target = node.left
        if (
            node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
            !standalone(node) ||
            !(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) ||
            !direct(target.expression)
        )
            return uncertain(node)
        const key = ts.isPropertyAccessExpression(target) ? target.name.text : literal(target.argumentExpression)
        if (!key || key === 'length' || /^[0-9]+$/.test(key)) return uncertain(node)
        out.emit(node, key, gates(node.right))
    })
}
