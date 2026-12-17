"""Enumerate registration sites from pinned Python syntax. Never import the tree being audited."""

import ast
import json
import re
import subprocess
import sys
from pathlib import Path

# In isolated mode the selected product repository is never on the import path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from registry_source import Entry, Sources, keyword, literal, name_of, snippet, target  # noqa: E402
from registry_derived import derive  # noqa: E402
from registry_builders import Argument, forwarded_map  # noqa: E402
from registry_comprehensions import comprehension  # noqa: E402
from registry_lookups import collect_writes  # noqa: E402
from registry_members import implementations, project, select  # noqa: E402
from registry_routes import registration_calls, viewset  # noqa: E402
from registry_writes import expand, mutations, references, factory_statements, member_statements  # noqa: E402

request = json.load(sys.stdin)
root, sha = request["root"], request["sha"]
if not re.fullmatch("[0-9a-f]{40}", sha):
    raise ValueError("Expected a full commit SHA")
sources = Sources(sha)
issues, rows = set(), []
symbols, calls = root.get("symbols", []), root.get("calls", [])
matched = set()


def issue(path, node, reason):
    issues.add(f"{path}:{getattr(node, 'lineno', 1)}: {reason[:240]}")


def emit(entry, name):
    if not name:
        return issue(entry.path, entry.node, "Unresolved name " + snippet(entry.value))
    hints = list(entry.hints)
    if name.rsplit(".", 1)[-1].startswith("_"):
        hints.append("Private spelling")
    if isinstance(entry.value, ast.Call):
        for item in entry.value.keywords:
            if item.arg and re.search(
                "flag|scope|hidden|access|staff|plan|internal|permission", item.arg, re.I
            ):
                hints.append(snippet(item))
    row = dict(name=name, path=entry.path, line=entry.node.lineno, end=entry.end, hints=hints)
    if entry.origin:
        path, value = entry.origin
        row["input"] = dict(path=path, line=value.lineno, end=value.end_lineno)
    rows.append(row)


def derived(path, symbol, node):
    return derive(path, symbol, node, root, sources, resolve, issue, matched)


def rows_by_name(path, node):
    items = {}
    for row in node.elts:
        name = literal(row)
        if isinstance(row, ast.Dict):
            values = {literal(k): literal(v) for k, v in zip(row.keys, row.values)}
            name = next((values[k] for k in root.get("fields", ["id", "name", "key"]) if values.get(k)), None)
        if name is None:
            issue(path, row, "Unknown row identity " + snippet(row))
        elif name in items:
            issue(path, row, "Duplicate row " + name)
        else:
            items[name] = Entry(path, row, row.end_lineno, row)
    return items


def mapping(path, node, env, before=None):
    if isinstance(node, ast.Name):
        if isinstance(arg := env.get(node.id), Argument):
            return mapping(arg.path, arg.value, {})
        return env[node.id] if node.id in env else resolve(path, node.id, before)
    if isinstance(node, ast.DictComp):
        try:
            return comprehension(sources, path, node, env, mapping)
        except ValueError as exc:
            issue(path, node, str(exc) + ": " + snippet(node))
            return {}
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Call):
        origin, member, symbol, bindings = select(sources, path, node.value, node.attr, [])
        return resolve(origin, symbol) if symbol else mapping(origin, member, bindings)
    if isinstance(node, (ast.List, ast.Tuple)):
        return rows_by_name(path, node)
    if isinstance(node, ast.Dict):
        items = {}
        seen = set()
        for k, v in zip(node.keys, node.values):
            if k is None:
                items.update(mapping(path, v, env, node.lineno if not env else None))
            elif literal(k):
                if k.value in seen:
                    issue(path, k, "Duplicate literal key " + k.value)
                seen.add(k.value)
                hints = ("alias: " + v.value,) if literal(v) else ()
                entry = Entry(path, k, v.end_lineno, v, hints)
                if isinstance(v, ast.Call) and (children := keyword(v, "children")):
                    entry.nested = mapping(path, children, env)
                items[k.value] = entry
            else:
                issue(path, k, "Dynamic mapping key " + snippet(k))
        return items
    if isinstance(node, ast.Call):
        result = derived(path, name_of(node.func), node)
        if result is not None:
            return result
        children = keyword(node, "children")
        if children:
            return mapping(path, children, env)
        if root.get("members") and isinstance(node.func, ast.Name):
            try:
                return forwarded_map(sources, path, node, mapping, apply_updates, resolving)
            except ValueError as exc:
                issue(path, node, str(exc))
                return {}
    issue(path, node, "Cannot enumerate " + snippet(node))
    return {}


def factory(path, node):
    """Follow local dictionary construction inside a named registration factory."""
    env = {}
    for stmt in factory_statements(node, root.get("factoryArgs", {}), matched):
        if isinstance(stmt, ast.Return):
            return mapping(path, stmt.value, env)
        label = target(stmt)
        if isinstance(label, ast.Name) and (
            isinstance(stmt.value, (ast.Dict, ast.DictComp))
            or (isinstance(stmt.value, ast.Call) and keyword(stmt.value, "children"))
        ):
            env[label.id] = mapping(path, stmt.value, env)
        else:
            for symbol, items in env.items():
                apply_updates(items, path, symbol, 0, [stmt], env=env)
    issue(path, node, "Cannot resolve registry factory " + node.name)
    return {}


# Follow named maps, imported dictionaries, in-order updates and nested namespace factories.
resolving = set()


def apply_updates(items, path, name, start, body, before=None, env=None):
    for stmt in mutations(body, name, start):
        if before is not None and stmt.lineno >= before:
            continue
        call = stmt.value if isinstance(stmt, ast.Expr) else None
        if (
            isinstance(call, ast.Call)
            and isinstance(call.func, ast.Attribute)
            and references(call.func.value, name)
            and call.func.attr == "update"
            and len(call.args) == 1
            and not call.keywords
        ):
            items.update(mapping(path, call.args[0], env or {}, stmt.lineno))
            continue
        try:
            for write in expand(path, stmt, name, sources):
                entry = Entry(path, stmt, write.statement.end_lineno, write.value, origin=write.origin)
                if isinstance(write.value, ast.Call) and (children := keyword(write.value, "children")):
                    entry.nested = mapping(path, children, env or {})
                items[write.key] = entry
        except ValueError as e:
            issue(path, stmt, str(e) + ": " + snippet(stmt))


def resolve(path, name, before=None):
    requested_path = path
    path, name, node, sites = sources.origins(path, name)
    if node is None:
        issue(path, None, "Missing registry " + name)
        return {}
    key = (path, name)
    if key in resolving:
        issue(path, node, "Cyclic registry " + name)
        return {}
    resolving.add(key)
    try:
        result = derived(path, name, node)
        if result is not None:
            return result
        if isinstance(node, ast.FunctionDef):
            return factory(path, node)
        if isinstance(node, ast.ClassDef):
            children = next((a.value for a in node.body if name_of(target(a)) == "children"), None)
            if not children:
                issue(path, node, "Class has no static children mapping")
                return {}
            return mapping(path, children, {})
        items = mapping(path, node, {})
        if "." in name:
            owner, member = name.split(".", 1)
            cls = sources.module(path)[1][owner]
            apply_updates(items, path, member, node.lineno, member_statements(cls, member))
        for location, label, start in sites:
            stop = before if requested_path == location else None
            apply_updates(items, location, label, start, sources.module(location)[0].body, stop)
        return items
    finally:
        resolving.remove(key)


def emit_leaf(entry, name):
    if not root.get("members"):
        return emit(entry, name)
    try:
        for child, identifier in project(sources, entry, name, root["members"], resolve, mapping):
            emit(child, identifier)
    except ValueError as exc:
        issue(entry.path, entry.node, name + ": " + str(exc))


def flatten(items, prefix="", stack=()):
    for name, entry in items.items():
        path, value = entry.path, entry.value
        full = prefix + name
        if isinstance(value, ast.Call):
            ref = name_of(value.func)
            if entry.nested is not None:
                flatten(entry.nested, full + ".", stack)
                continue
            if not value.args and not value.keywords and ref:
                mod, symbol, decl, _ = sources.origins(path, ref)
                if isinstance(decl, ast.ClassDef) and not any(
                    name_of(target(a)) == "children" for a in decl.body
                ):
                    emit_leaf(entry, full)
                    continue
                if isinstance(decl, (ast.ClassDef, ast.FunctionDef)):
                    if (mod, symbol) in stack:
                        issue(path, value, "Cyclic namespace " + symbol)
                    else:
                        flatten(resolve(mod, symbol), full + ".", (*stack, (mod, symbol)))
                    continue
        emit_leaf(entry, full)


def inspect(path):
    tree, names = sources.module(path)
    if rule := root.get("implementations"):
        for entry, label in implementations(path, tree, rule, resolve, issue):
            emit(entry, label)
        return
    if rule := root.get("writes"):
        for entry, label in collect_writes(path, tree, rule, issue):
            emit(entry, label)
        return
    for symbol in symbols:
        if symbol not in names:
            continue
        matched.add(symbol)
        decl = names[symbol]
        if isinstance(decl, ast.ClassDef) and (actions := list(viewset(path, decl))):
            for entry, label in actions:
                emit(entry, label)
            continue
        flatten(resolve(path, symbol))
    if calls or not symbols:
        for entry, label in registration_calls(path, tree, calls or ["register", "path", "re_path"]):
            matched.add(name_of(entry.node.func))
            emit(entry, label)


for path in request["paths"]:
    try:
        inspect(path)
    except (ValueError, SyntaxError, RecursionError, subprocess.TimeoutExpired) as e:
        issue(path, e, str(e))

for s in [*symbols, *calls]:
    if s not in matched:
        issue(root["path"], None, "Missing symbol or call " + s)
for rule in root.get("derived", []):
    if ("derived", rule["path"], rule["symbol"]) not in matched:
        issue(rule["path"], None, "Unused naming rule " + rule["symbol"])
for argument in root.get("factoryArgs", {}):
    if ("argument", argument) not in matched:
        issue(root["path"], None, "Unused factory argument " + argument)
print(json.dumps(dict(rows=rows, files=sources.files, issues=sorted(issues))))
