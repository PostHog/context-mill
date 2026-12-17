"""Project child registrations from named arguments and class dictionaries."""

import ast
import hashlib
import re
from dataclasses import replace
from registry_writes import mutations
from registry_builders import arguments

from registry_source import keyword, literal, name_of, snippet, target

ACCESS = re.compile("flag|scope|hidden|access|staff|plan|internal|permission|entitlement", re.I)


def unwrap(sources, path, node):
    seen = set()
    while isinstance(node, ast.Name):
        if (path, node.id) in seen:
            raise ValueError("Cyclic member reference")
        seen.add((path, node.id))
        path, _, node, _ = sources.origins(path, node.id)
    return path, node


def constructed_member(path, node, function, member, hints):
    # Accept a single straight-line constructor. Extra caller options can be
    # passed through only when none of them supplies the projected member.
    ret = function.body[-1]
    if not isinstance(ret,ast.Return) or not isinstance(ret.value,ast.Call):
        raise ValueError("Expected a returned constructor in " + function.name)
    args = arguments(path, node, function, forwarded=member)
    for stmt in function.body[:-1]:
        if isinstance(stmt,ast.Expr) and isinstance(stmt.value,ast.Constant):
            continue
        if not isinstance(target(stmt),ast.Name) or target(stmt).id in args:
            raise ValueError("Check conditional factory " + function.name)
    for key in ret.value.keywords:
        if not key.arg:
            if not function.args.kwarg or name_of(key.value)!=function.args.kwarg.arg:
                raise ValueError("Computed constructor options")
        elif ACCESS.search(key.arg):
            hints.append(snippet(key))
    fields=keyword(ret.value,member)
    if not isinstance(fields,ast.Dict):
        raise ValueError("Check dynamic constructor member " + member)
    hints.append("Constructor: "+function.name)
    return fields,args


def select(sources, path, value, member, hints):
    path, node = unwrap(sources, path, value)
    if not isinstance(node, ast.Call):
        raise ValueError("No constructor for " + member)
    hints.extend(snippet(k) for k in node.keywords if k.arg and ACCESS.search(k.arg))
    if any(k.arg is None for k in node.keywords):
        raise ValueError("Unresolved arguments to " + name_of(node.func))
    explicit = keyword(node, member)
    if explicit is not None:
        return path, explicit, None, {}
    if not isinstance(node.func, ast.Name):
        raise ValueError("Cannot follow constructor for " + member)
    original=path
    path, name, cls, _ = sources.origins(path, node.func.id)
    if isinstance(cls,ast.FunctionDef):
        fields,env=constructed_member(original,node,cls,member,hints)
        return path,fields,None,env
    if not isinstance(cls, ast.ClassDef):
        raise ValueError("Unresolved factory " + name)
    members = [n for n in cls.body if name_of(target(n)) == member]
    ancestors = set()
    while not members and len(cls.bases) == 1 and isinstance(cls.bases[0], ast.Name):
        if (
            (path, name) in ancestors
            or cls.decorator_list
            or any(isinstance(n, ast.FunctionDef) and n.name == "__init__" for n in cls.body)
        ):
            raise ValueError("Check inherited " + name + "." + member)
        ancestors.add((path, name))
        path, name, cls, _ = sources.origins(path, cls.bases[0].id)
        if not isinstance(cls, ast.ClassDef):
            raise ValueError("Cannot prove inherited " + member)
        hints.append("Inherited from " + name)
        members = [n for n in cls.body if name_of(target(n)) == member]
    if len(members) != 1 or members[0].value is None:
        raise ValueError("Unresolved " + name + "." + member)
    for statement in cls.body:
        if ACCESS.search(name_of(target(statement))):
            hints.append(snippet(statement))
    return path, members[0].value, name + "." + member, {}


def local_map(sources, selector):
    path, qualified = selector
    model, method, name = qualified.split(".")
    cls = sources.module(path)[1].get(model)
    if not isinstance(cls, ast.ClassDef):
        raise ValueError("Missing class for " + qualified)
    functions = [n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == method]
    if len(functions) != 1:
        raise ValueError("Missing method for " + qualified)
    body = functions[0].body
    inputs = [n for n in body if isinstance(target(n), ast.Name) and target(n).id == name]
    if len(inputs) != 1 or any(mutations(body, name, inputs[0].lineno)):
        raise ValueError("Recheck local mapping " + qualified)
    return path, inputs[0].value


def project(sources, parent, name, members, resolve, mapping):
    path, node = parent.path, parent.value
    hints = [*parent.hints, "Parent: " + name]
    symbol,env = None,{}
    if parent.members_from:
        path, node = local_map(sources, parent.members_from)
        hints.append("Generated from " + parent.members_from[1])
    else:
        for member in members:
            if env:
                raise ValueError("Nested factory projection requires review")
            path, node, symbol,env = select(sources, path, node, member, hints)
    entries = resolve(path, symbol) if symbol else mapping(path, node, env)
    if not entries:
        raise ValueError("No child registrations for " + name)
    signature = hashlib.sha256(ast.dump(parent.value).encode()).hexdigest()
    hints.append("Parent declaration SHA-256: " + signature)
    for key, entry in entries.items():
        origin = entry.origin or (parent.path, parent.node)
        yield replace(entry, hints=(*entry.hints, *hints), origin=origin), name + "." + key


def implementations(path, tree, selector, resolve, issue):
    """Keep alternate implementations separate, even if they advertise the same name."""
    attr = selector["member"]
    for cls in tree.body:
        if not isinstance(cls, ast.ClassDef):
            continue
        decls = [n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == selector["nameFrom"]]
        if not decls:
            continue
        keys = [k for k in cls.body if name_of(target(k)) == attr]
        if not keys:
            issue(path, cls, "Check inherited " + cls.name + "." + attr)
            continue
        body = [
            n for n in decls[0].body if not isinstance(n, ast.Expr) or not isinstance(n.value, ast.Constant)
        ]
        if (
            len(decls) != 1
            or len(keys) != 1
            or len(body) != 1
            or not isinstance(body[0], ast.Return)
            or not literal(body[0].value)
        ):
            issue(path, cls, "Unresolved implementation " + cls.name)
            continue
        name = literal(body[0].value)
        for key, entry in resolve(path, cls.name + "." + attr).items():
            policy = (
                *entry.hints,
                "Parent: " + name,
                "Implementation: " + cls.name,
                "Verify the selection branch.",
            )
            yield replace(entry, hints=policy, origin=entry.origin or (path, body[0])), name + "." + key
