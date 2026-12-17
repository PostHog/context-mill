"""Enumerate registration sites from pinned Python syntax. Never import the tree being audited."""

import ast
import hashlib
import json
import re
import subprocess
import sys
from dataclasses import dataclass
from functools import cache
from pathlib import PurePosixPath

request = json.load(sys.stdin)
root, sha = request["root"], request["sha"]
if not re.fullmatch("[0-9a-f]{40}", sha):
    raise ValueError("Expected a full commit SHA")
files, issues, rows = {}, set(), []
symbols, calls = root.get("symbols", []), root.get("calls", [])
matched = set()


def issue(path, node, reason):
    issues.add(f"{path}:{getattr(node, 'lineno', 1)}: {reason[:240]}")


def snippet(node):
    return ast.unparse(node)[:160]


def literal(node):
    return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else None


def keyword(call, key):
    return next((item.value for item in call.keywords if item.arg == key), None)


def name_of(node):
    return node.id if isinstance(node, ast.Name) else getattr(node, "attr", "")


def target(stmt):
    if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1:
        return stmt.targets[0]
    if isinstance(stmt, ast.AnnAssign):
        return stmt.target
    return None


@dataclass
class Entry:
    path: str
    node: ast.AST
    end: int
    value: ast.AST
    hints: tuple = ()
    nested: dict | None = None


def emit(entry, name):
    if not name:
        return issue(entry.path, entry.node, "Unresolved name " + snippet(entry.value))
    hints = list(entry.hints)
    if name.rsplit(".", 1)[-1].startswith("_"):
        hints.append("Private spelling")
    if isinstance(entry.value, ast.Call):
        for item in entry.value.keywords:
            if item.arg and re.search("flag|scope|hidden|access|staff|plan|internal|permission", item.arg, re.I):
                hints.append(snippet(item))
    rows.append(dict(name=name, path=entry.path, line=entry.node.lineno, end=entry.end, hints=hints))


# Resolve only imports actually used by a registry. The SHA, never HEAD, supplies every blob.
@cache
def module(path):
    if not path.endswith(".py") or path.startswith("/") or ".." in path.split("/"):
        raise ValueError("Invalid Python module " + path)
    proc = subprocess.run(["git", "cat-file", "blob", f"{sha}:{path}"], capture_output=True, timeout=10)
    if proc.returncode:
        raise ValueError("Cannot read Python module " + path)
    text = proc.stdout.decode("utf-8-sig").replace("\r\n", "\n")
    files[path] = text
    tree = ast.parse(text, path)
    names = {}
    for stmt in tree.body:
        dest = target(stmt)
        if isinstance(dest, ast.Name):
            names[dest.id] = stmt.value
        if isinstance(stmt, (ast.FunctionDef, ast.ClassDef)):
            names[stmt.name] = stmt
        if isinstance(stmt, ast.ImportFrom):
            parts = list(PurePosixPath(path).parts[: -stmt.level]) if stmt.level else []
            if stmt.module:
                parts.extend(stmt.module.split("."))
            for a in stmt.names:
                names[a.asname or a.name] = ("/".join(parts), a.name)
    return tree, names


def definition(path, name):
    seen = set()
    while (path, name) not in seen:
        seen.add((path, name))
        node = module(path)[1].get(name)
        if not isinstance(node, tuple):
            return path, name, node
        prefix, name = node
        try:
            module(prefix + ".py")
            path = prefix + ".py"
        except ValueError:
            path = prefix + "/__init__.py"
    raise ValueError("Cyclic registry import " + name)


def reachable_suffixes(path, graph, base_count):
    """List every simple path in the declared variant graph, without running its code."""
    variants = resolve(path, graph["symbol"])
    edges = {}
    for name, variant in variants.items():
        value = variant.value
        if not isinstance(value, ast.Dict):
            raise ValueError("Invalid derived variant " + name)
        successors = next((v for k, v in zip(value.keys, value.values) if literal(k) == graph["next"]), None)
        if not isinstance(successors, (ast.List, ast.Tuple)) or not all(
            literal(k) in variants for k in successors.elts
        ):
            raise ValueError("Invalid derived edges for " + name)
        edges[name] = [literal(k) for k in successors.elts]
    suffixes = []
    pending = [(name,) for name in edges]
    while pending:
        seq = pending.pop()
        suffixes.append("".join(seq))
        if len(suffixes) * max(1, base_count) > 10_000:
            raise ValueError("Too many derived keys")
        pending.extend((*seq, nxt) for nxt in edges[seq[-1]] if nxt not in seq)
    return suffixes


# Expand finite key sets only on the reviewed version. The rule supplies naming
# operations, never an executable expression or a list of expected answers.
def derived(path, symbol, node):
    recipe = next((r for r in root.get("derived", []) if r["path"] == path and r["symbol"] == symbol), None)
    if not recipe:
        return None
    matched.add(("derived", path, symbol))
    source = recipe.get("from", path)
    module(source)
    digest = hashlib.sha256(files[path].encode())
    if source != path:
        digest.update(b"\0" + files[source].encode())
    if recipe["sha256"] != digest.hexdigest():
        issue(path, node, "Recheck naming rule for changed source " + symbol)
        return {}
    base = resolve(source, recipe["input"])
    graph = recipe.get("suffixGraph")
    suffixes = reachable_suffixes(path, graph, len(base)) if graph else [""]
    result = {}
    for stem, entry in base.items():
        if "replace" in recipe:
            stem = stem.replace(*recipe["replace"])
        for suffix in suffixes:
            name = recipe.get("prefix", "") + stem + suffix
            if name in result:
                issue(path, node, "Conflicting derived key " + name)
            hints = (*entry.hints, f"Derived from {path}:{node.lineno} using {symbol}. Verify before publishing.")
            result[name] = Entry(entry.path, entry.node, entry.end, entry.value, hints)
    return result


def comprehension(path, node, env):
    # Only project keys from a finite, explicit source. A filtered or calculated key needs review.
    if len(node.generators) == 1:
        loop = node.generators[0]
        key = name_of(node.key)
        if not loop.ifs and key:
            if isinstance(loop.iter, (ast.Tuple, ast.List)) and name_of(loop.target) == key:
                if all(literal(v) for v in loop.iter.elts):
                    return {literal(v): Entry(path, node, node.end_lineno, node.value) for v in loop.iter.elts}
            if isinstance(loop.iter, ast.Call) and isinstance(loop.iter.func, ast.Attribute):
                first = loop.target.elts[0] if isinstance(loop.target, ast.Tuple) else loop.target
                if loop.iter.func.attr in ("keys", "items") and name_of(first) == key:
                    return mapping(path, loop.iter.func.value, env)
    issue(path, node, "Dynamic registry comprehension " + snippet(node))
    return {}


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


def mapping(path, node, env):
    if isinstance(node, ast.Name):
        return env[node.id] if node.id in env else resolve(path, node.id)
    if isinstance(node, ast.DictComp):
        return comprehension(path, node, env)
    if isinstance(node, (ast.List, ast.Tuple)):
        return rows_by_name(path, node)
    if isinstance(node, ast.Dict):
        items = {}
        seen = set()
        for k, v in zip(node.keys, node.values):
            if k is None:
                items.update(mapping(path, v, env))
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
    issue(path, node, "Cannot enumerate " + snippet(node))
    return {}


def factory(path, node):
    """Follow local dictionary construction inside a named registration factory."""
    env = {}
    for stmt in node.body:
        if isinstance(stmt, ast.Return):
            return mapping(path, stmt.value, env)
        for assign in [stmt] if not isinstance(stmt, ast.If) else stmt.body + stmt.orelse:
            label = target(assign)
            if isinstance(label, ast.Name) and isinstance(assign.value, (ast.Dict, ast.DictComp)):
                env[label.id] = mapping(path, assign.value, env)
    issue(path, node, "Cannot resolve registry factory " + node.name)
    return {}


# Follow named maps, imported dictionaries, in-order updates and nested namespace factories.
resolving = set()


def resolve(path, name):
    path, name, node = definition(path, name)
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
        for stmt in module(path)[0].body:
            if stmt.lineno < node.lineno or not isinstance(stmt, ast.Expr) or not isinstance(stmt.value, ast.Call):
                continue
            call = stmt.value
            if isinstance(call.func, ast.Attribute) and name_of(call.func.value) == name:
                if call.func.attr == "update" and len(call.args) == 1 and not call.keywords:
                    items.update(mapping(path, call.args[0], {}))
                else:
                    issue(path, call, "Unknown registry mutation " + snippet(call))
        return items
    finally:
        resolving.remove(key)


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
                mod, symbol, decl = definition(path, ref)
                if isinstance(decl, ast.ClassDef) and not any(name_of(target(a)) == "children" for a in decl.body):
                    emit(entry, full)
                    continue
                if isinstance(decl, (ast.ClassDef, ast.FunctionDef)):
                    if (mod, symbol) in stack:
                        issue(path, value, "Cyclic namespace " + symbol)
                    else:
                        flatten(resolve(mod, symbol), full + ".", (*stack, (mod, symbol)))
                    continue
        emit(entry, full)


ACTIONS = {
    "list": "GET",
    "retrieve": "GET",
    "create": "POST",
    "update": "PUT",
    "partial_update": "PATCH",
    "destroy": "DELETE",
    "get": "GET",
    "post": "POST",
    "put": "PUT",
    "patch": "PATCH",
    "delete": "DELETE",
}


def action(method):
    return next(
        (d for d in method.decorator_list if isinstance(d, ast.Call) and name_of(d.func) == "action"),
        None,
    )


# Access policy belongs to the controller, even when an action's own signature never changes.
POLICY_NAME = re.compile(
    r"(?:^|_)(?:permissions?|scopes?|authenticators?|authentication|access|roles?|staff|admin|http_method_names)(?:_|$)"
)


def controller_policy(cls):
    guards = [
        *cls.bases,
        *(d for d in cls.decorator_list if POLICY_NAME.search(name_of(d.func if isinstance(d, ast.Call) else d))),
    ]
    labels = []
    for stmt in cls.body:
        method = isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef))
        key = stmt.name if method else name_of(target(stmt))
        if not POLICY_NAME.search(key) or (method and action(stmt)):
            continue
        guards.append(stmt)
        labels.append(key + "()" if method else snippet(stmt))
    if not guards:
        return []
    # AST fingerprints include full method bodies and decorators, excluding line moves and comments.
    digest = hashlib.sha256()
    for guard in guards:
        digest.update(ast.dump(guard).encode())
    return [*labels, "Controller policy SHA-256: " + digest.hexdigest()]


def viewset(path, cls):
    methods = [n for n in cls.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    registered = [m for m in methods if m.name in ACTIONS or action(m)]
    policy = controller_policy(cls)
    for method in registered:
        decorator = action(method)
        hints = ["controller: " + cls.name, "Inspect inherited routes and access policy", *policy]
        if not decorator:
            hints.append("method: " + ACTIONS[method.name])
        for guard in ast.walk(method):
            if isinstance(guard, ast.If) and re.search(
                "enabled|flag|access|scope|staff|permission|admin", snippet(guard.test), re.I
            ):
                hints.append("if " + snippet(guard.test))
        emit(Entry(path, decorator or method, method.lineno, method, hints), cls.name + "." + method.name)
    return bool(registered)


def registration_calls(path, node, targets, guards=()):
    if isinstance(node, ast.If):
        test = snippet(node.test)
        for child in node.body:
            registration_calls(path, child, targets, (*guards, "if " + test))
        for child in node.orelse:
            registration_calls(path, child, targets, (*guards, "unless " + test))
        return
    if isinstance(node, ast.Call) and name_of(node.func) in targets:
        matched.add(name_of(node.func))
        arg = node.args[0] if node.args else keyword(node, "prefix")
        emit(Entry(path, node, node.end_lineno, node, (snippet(node.func), *guards)), literal(arg))
    for child in ast.iter_child_nodes(node):
        registration_calls(path, child, targets, guards)


def inspect(path):
    tree, names = module(path)
    for symbol in symbols:
        if symbol not in names:
            continue
        matched.add(symbol)
        decl = names[symbol]
        if isinstance(decl, ast.ClassDef) and viewset(path, decl):
            continue
        flatten(resolve(path, symbol))
    if calls or not symbols:
        registration_calls(path, tree, calls or ["register", "path", "re_path"])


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
print(json.dumps(dict(rows=rows, files=files, issues=sorted(issues))))
