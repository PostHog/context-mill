"""Recognize finite key projections. Unknown filters leave the inventory open."""

import ast

from registry_source import Entry, literal
from registry_writes import key_name, mutations


def constant(sources, path, value):
    names = set()
    while isinstance(value, ast.Name):
        if (path, value.id) in names:
            raise ValueError("Cyclic input " + value.id)
        names.add((path, value.id))
        origin, _, node, sites = sources.origins(path, value.id)
        for file, symbol, start in sites:
            if any(mutations(sources.module(file)[0].body, symbol, start)):
                raise ValueError("Modified input " + value.id)
        path, value = origin, node
    return path, value


def options(sources, path, expr):
    path, node = constant(sources, path, expr)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return options(sources, path, node.left) | options(sources, path, node.right)
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)) and all(literal(v) is not None for v in node.elts):
        return {v.value for v in node.elts}
    raise ValueError("Expected a fixed set of string keys")


def filter_keys(sources, path, keys, conditions, key):
    for guard in conditions:
        if (
            isinstance(guard, ast.Compare)
            and isinstance(guard.left, ast.Name)
            and guard.left.id == key
            and len(guard.ops) == 1
            and isinstance(guard.ops[0], (ast.Eq, ast.NotEq))
            and literal(guard.comparators[0])
        ):
            token = literal(guard.comparators[0])
            deny = isinstance(guard.ops[0], ast.NotEq)
            keys = {k: v for k, v in keys.items() if (k == token) != deny}
            continue
        if not (
            isinstance(guard, ast.Compare)
            and isinstance(guard.left, ast.Name)
            and guard.left.id == key
            and len(guard.ops) == 1
            and isinstance(guard.ops[0], (ast.In, ast.NotIn))
        ):
            raise ValueError("Unsupported registry filter")
        selected = options(sources, path, guard.comparators[0])
        deny = isinstance(guard.ops[0], ast.NotIn)
        keys = {k: v for k, v in keys.items() if (k in selected) != deny}
    return keys


def fixed_inputs(sources, path, expr):
    if isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name) and expr.func.id == "range":
        if len(expr.args) == 1 and not expr.keywords and "range" not in sources.module(path)[1]:
            origin, limit = constant(sources, path, expr.args[0])
            if isinstance(limit, ast.Constant) and type(limit.value) is int and 0 <= limit.value <= 10_000:
                return [(str(i), (origin, limit)) for i in range(limit.value)]
    origin, node = constant(sources, path, expr)
    if isinstance(node, (ast.Tuple, ast.List)) and all(literal(x) for x in node.elts):
        return [(v.value, (origin, v)) for v in node.elts]
    raise ValueError("Dynamic registry comprehension")


def comprehension(sources, path, node, env, mapping):
    if len(node.generators) != 1 or node.generators[0].is_async:
        raise ValueError("Unsupported registry iteration")
    loop = node.generators[0]
    source = loop.iter
    if (
        isinstance(source, ast.Call)
        and isinstance(source.func, ast.Attribute)
        and not source.args
        and not source.keywords
    ):
        target = loop.target
        if source.func.attr == "items" and isinstance(target, ast.Tuple) and len(target.elts) == 2:
            target = target.elts[0]
        elif source.func.attr != "keys" or not isinstance(target, ast.Name):
            raise ValueError("Unsupported registry iteration")
        if isinstance(target, ast.Name) and isinstance(node.key, ast.Name) and target.id == node.key.id:
            keys = mapping(path, source.func.value, env)
            return filter_keys(sources, path, keys, loop.ifs, target.id)
    if isinstance(loop.target, ast.Tuple) and isinstance(source, (ast.List, ast.Tuple)) and not loop.ifs:
        if not isinstance(node.key, ast.Name) or not all(isinstance(v, ast.Name) for v in loop.target.elts):
            raise ValueError("Unresolved tuple key")
        names = [a.id for a in loop.target.elts]
        if names.count(node.key.id) != 1:
            raise ValueError("Unresolved tuple target")
        entries = {}
        for row in source.elts:
            if not isinstance(row, (ast.List, ast.Tuple)) or len(row.elts) != len(names):
                raise ValueError("Missing registry tuple value")
            item = row.elts[names.index(node.key.id)]
            key = literal(item)
            if not key or key in entries:
                raise ValueError("Ambiguous tuple key")
            entries[key] = Entry(path, node, node.end_lineno, node.value, origin=(path, item))
        return entries
    if not isinstance(loop.target, ast.Name) or loop.ifs:
        raise ValueError("Dynamic registry comprehension")
    entries = {}
    for token, origin in fixed_inputs(sources, path, source):
        if (
            isinstance(origin[1], ast.Constant)
            and type(origin[1].value) is int
            and not isinstance(node.key, ast.JoinedStr)
        ):
            raise ValueError("Expected a string key for a numerical range")
        name = key_name(node.key, (loop.target.id, token))
        if name in entries:
            raise ValueError("Duplicate generated key " + name)
        entries[name] = Entry(path, node, node.end_lineno, node.value, origin=origin)
    return entries
