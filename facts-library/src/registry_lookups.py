"""Collect keys added after a lookup. Keep conditional and unresolved writes visible."""

import ast
from dataclasses import dataclass

from registry_source import Entry, literal, name_of, snippet, target


@dataclass(frozen=True)
class Owner:
    name: str
    call: ast.Call
    conditions: tuple


def value_of(expr, env, lookup):
    if isinstance(expr, ast.Name):
        return env.get(expr.id)
    if literal(expr) is not None:
        return expr.value
    if isinstance(expr, ast.JoinedStr):
        parts = []
        for part in expr.values:
            if isinstance(part, ast.FormattedValue) and part.format_spec is None and part.conversion == -1:
                part = part.value
            text = value_of(part, env, lookup)
            if not isinstance(text, str):
                return None
            parts.append(text)
        return "".join(parts)
    if isinstance(expr, (ast.Tuple, ast.List)):
        return tuple(value_of(item, env, lookup) for item in expr.elts)
    if isinstance(expr, ast.IfExp) and isinstance(expr.orelse, ast.Constant) and expr.orelse.value is None:
        value = value_of(expr.body, env, lookup)
        if isinstance(value, Owner):
            return Owner(value.name, value.call, (*value.conditions, "if " + snippet(expr.test)))
    if isinstance(expr, ast.Call) and name_of(expr.func) == lookup:
        name = value_of(expr.args[0], env, lookup) if len(expr.args) == 1 and not expr.keywords else None
        if isinstance(name, tuple) and all(isinstance(k, str) for k in name):
            name = ".".join(name)
        return Owner(name if isinstance(name, str) else "", expr, ())
    return None


def bind(env, key, value):
    if isinstance(key, ast.Name):
        env[key.id] = value
    elif isinstance(key, (ast.List, ast.Tuple)):
        complete = isinstance(value, tuple) and len(value) == len(key.elts)
        for i, k in enumerate(key.elts):
            bind(env, k, value[i] if complete else None)


def collect_writes(path, tree, rule, issue):
    lookup, member = rule["lookup"], rule["member"]
    accounted = set()

    def statements(body, env, guards):
        for node in body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                yield from statements(node.body, {}, ())
            elif isinstance(node, ast.If):
                for children, word in [(node.body, "if "), (node.orelse, "unless ")]:
                    yield from statements(children, env.copy(), (*guards, word + snippet(node.test)))
                for child in ast.walk(node):
                    if isinstance(child, ast.Name) and isinstance(child.ctx, ast.Store):
                        env[child.id] = None
            elif isinstance(node, ast.With):
                yield from statements(node.body, env, guards)
            elif isinstance(node, ast.For):
                values = value_of(node.iter, env, lookup)
                if not isinstance(values, tuple) or len(values) > 1000:
                    values = (None,)
                for value in values:
                    local = env.copy()
                    bind(local, node.target, value)
                    yield from statements(
                        node.body,
                        local,
                        (*guards, "for " + snippet(node.target) + " in " + snippet(node.iter)),
                    )
            elif (key := target(node)) is not None:
                if (
                    isinstance(key, ast.Subscript)
                    and isinstance(key.value, ast.Attribute)
                    and key.value.attr == member
                ):
                    owner = value_of(key.value.value, env, lookup)
                    if not isinstance(owner, Owner):
                        continue
                    accounted.add(id(key))
                    child = value_of(key.slice, env, lookup)
                    if not owner.name or not isinstance(child, str) or not child:
                        issue(path, node, "Unresolved registry write " + snippet(key))
                        continue
                    hints = ("Parent: " + owner.name, *owner.conditions, *guards)
                    yield (
                        Entry(path, node, node.end_lineno, node.value, hints, origin=(path, owner.call)),
                        owner.name + "." + child,
                    )
                else:
                    bind(env, key, value_of(node.value, env, lookup))

    yield from statements(tree.body, {}, ())
    for node in ast.walk(tree):
        if id(node) in accounted:
            continue
        if isinstance(node, ast.Subscript) and isinstance(node.ctx, (ast.Store, ast.Del)):
            if isinstance(node.value, ast.Attribute) and node.value.attr == member:
                issue(path, node, "Check unresolved receiver or removal " + snippet(node))
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in {"update", "pop", "clear", "setdefault", "popitem"}
        ):
            if isinstance(node.func.value, ast.Attribute) and node.func.value.attr == member:
                issue(path, node, "Check indirect registry mutation " + snippet(node))
