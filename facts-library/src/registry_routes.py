"""Read Python controllers and route registrations from syntax."""

import ast
import hashlib
import re
from registry_source import Entry, keyword, literal, name_of, snippet, target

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
        yield Entry(path, decorator or method, method.lineno, method, hints), cls.name + "." + method.name


def registration_calls(path, node, targets, guards=()):
    if isinstance(node, ast.If):
        test = snippet(node.test)
        for child in node.body:
            yield from registration_calls(path, child, targets, (*guards, "if " + test))
        for child in node.orelse:
            yield from registration_calls(path, child, targets, (*guards, "unless " + test))
        return
    if isinstance(node, ast.Call) and name_of(node.func) in targets:
        arg = node.args[0] if node.args else keyword(node, "prefix")
        yield Entry(path, node, node.end_lineno, node, (snippet(node.func), *guards)), literal(arg)
    for child in ast.iter_child_nodes(node):
        yield from registration_calls(path, child, targets, guards)
