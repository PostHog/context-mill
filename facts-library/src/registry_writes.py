"""Static mapping assignments after a registration site's initial declaration."""

import ast
from dataclasses import dataclass


@dataclass(frozen=True)
class Write:
    key: str
    statement: ast.stmt
    value: ast.expr
    origin: tuple[str, ast.AST] | None = None


def references(node, name):
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        return name == node.value.id + "." + node.attr
    return isinstance(node, ast.Name) and node.id == name


def writes_to(stmt, name):
    """Diagnose unsupported mutations while preserving ordinary dictionary reads."""
    for n in ast.walk(stmt):
        if isinstance(n, ast.Attribute) and references(n, name) and not isinstance(n.ctx, ast.Load):
            return True
        if isinstance(n, ast.Subscript) and references(n.value, name) and not isinstance(n.ctx, ast.Load):
            return True
        if isinstance(n, ast.AugAssign) and references(n.target, name):
            return True
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and references(n.func.value, name):
            if n.func.attr not in ("items", "keys", "values", "get", "copy", "index", "count"):
                return True
    return False


def mutations(body, name, start):
    aliases = {name}
    for stmt in body:
        if stmt.lineno < start:
            continue
        if isinstance(stmt, (ast.Assign, ast.AnnAssign)) and isinstance(stmt.value, ast.Name):
            targets = stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
            if stmt.value.id in aliases:
                aliases.update(t.id for t in targets if isinstance(t, ast.Name))
        rebound = stmt.lineno > start and any(
            references(item, name) and isinstance(item.ctx, (ast.Store, ast.Del)) for item in ast.walk(stmt)
        )
        if rebound or any(writes_to(stmt, alias) for alias in aliases):
            yield stmt


def key_name(expr, binding=None):
    if isinstance(expr, ast.Constant) and isinstance(expr.value, str):
        return expr.value
    if binding and references(expr, binding[0]):
        return binding[1]
    if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Add):
        return key_name(expr.left, binding) + key_name(expr.right, binding)
    if isinstance(expr, ast.JoinedStr):
        return "".join(key_name(part, binding) for part in expr.values)
    if isinstance(expr, ast.FormattedValue) and expr.conversion == -1 and expr.format_spec is None:
        return key_name(expr.value, binding)
    raise ValueError("Unresolved mapping key")


def assignment(stmt, name, binding=None, origin=None):
    if isinstance(stmt, ast.AnnAssign):
        dest = stmt.target
    elif isinstance(stmt, ast.Assign) and len(stmt.targets) == 1:
        dest = stmt.targets[0]
    else:
        raise ValueError("Unknown registry mutation")
    if not isinstance(dest, ast.Subscript) or not references(dest.value, name) or stmt.value is None:
        raise ValueError("Unknown registry mutation")
    if writes_to(stmt.value, name):
        raise ValueError("Nested registry mutation")
    return Write(key_name(dest.slice, binding), stmt, stmt.value, origin)


def choices(path, loop, sources):
    seq = loop.iter
    if isinstance(seq, ast.Name):
        origin, _, seq, sites = sources.origins(path, seq.id)
        for file, label, start in sites:
            if file == path and start >= loop.lineno:
                raise ValueError("Registry loop input must be defined before use")
            changes = mutations(sources.module(file)[0].body, label, start)
            if any(file != path or item.lineno < loop.lineno for item in changes):
                raise ValueError("The registry loop's input is modified")
        path = origin
    if not isinstance(seq, (ast.List, ast.Tuple)):
        raise ValueError("Registry loop needs a literal list or tuple")
    if not all(isinstance(n, ast.Constant) and isinstance(n.value, str) for n in seq.elts):
        raise ValueError("Registry loop input contains a dynamic value")
    if len(seq.elts) * len(loop.body) > 10_000:
        raise ValueError("Too many generated registrations")
    return path, seq.elts


def expand(path, stmt, name, sources):
    if not isinstance(stmt, ast.For):
        return [assignment(stmt, name)]
    if stmt.orelse or not isinstance(stmt.target, ast.Name) or stmt.target.id == name:
        raise ValueError("Unsupported registry loop")
    source, values = choices(path, stmt, sources)
    # Reject the whole loop on control flow or an unknown mutation. A partial
    # result would make an omitted registration look like a removal.
    writes = [
        assignment(child, name, (stmt.target.id, val.value), (source, val))
        for val in values
        for child in stmt.body
    ]
    if len({w.key for w in writes}) != len(writes):
        raise ValueError("Duplicate generated registration")
    return writes


def factory_statements(node, values, used):
    """Select only declared boolean arguments, never evaluate a Python expression."""
    arguments = {p.arg for p in node.args.args + node.args.posonlyargs + node.args.kwonlyargs}
    rebound = {n.id for n in ast.walk(node) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}

    def select(statements):
        for stmt in statements:
            if not isinstance(stmt, ast.If):
                yield stmt
                continue
            negate = isinstance(stmt.test, ast.UnaryOp) and isinstance(stmt.test.op, ast.Not)
            test = stmt.test.operand if negate else stmt.test
            if not isinstance(test, ast.Name) or test.id not in arguments or test.id in rebound:
                raise ValueError("Cannot determine registry branch " + ast.unparse(stmt.test)[:120])
            if test.id not in values:
                raise ValueError("Set factoryArgs." + test.id + " for " + node.name)
            used.add(("argument", test.id))
            yield from select(stmt.body if values[test.id] != negate else stmt.orelse)

    yield from select(node.body)


def member_statements(cls, name):
    for stmt in cls.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            # A local variable named like the member is unrelated. A write via
            # the instance could change the mapping after construction.
            args = stmt.args.posonlyargs + stmt.args.args
            if args and writes_to(stmt, args[0].arg + "." + name):
                raise ValueError("Method modifies registry member " + name)
        else:
            yield stmt
