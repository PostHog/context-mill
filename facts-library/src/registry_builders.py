"""Static calls that forward or return dictionaries. Never invoke a product function."""

import ast
from dataclasses import dataclass

from registry_source import Entry, snippet, target
from registry_comprehensions import fixed_inputs
from registry_writes import key_name
from registry_writes import factory_statements


@dataclass
class Argument:
    path: str
    value: ast.expr


def arguments(path, call, function, *, forwarded=None):
    signature = function.args
    position = [a.arg for a in signature.posonlyargs + signature.args]
    named = [a.arg for a in signature.args + signature.kwonlyargs]
    if function.decorator_list or signature.vararg or (signature.kwarg and forwarded is None) or len(call.args) > len(position):
        raise ValueError("Unsupported registry signature " + function.name)
    assigned = dict(zip(position, call.args))
    for item in call.keywords:
        if item.arg is not None and item.arg not in named and signature.kwarg and forwarded is not None:
            if item.arg==forwarded:
                raise ValueError("Member overwritten through keyword arguments")
            continue
        if item.arg not in named or item.arg in assigned:
            raise ValueError("Unresolved argument to " + function.name)
        assigned[item.arg] = item.value
    required = set(position[: len(position) - len(signature.defaults)])
    required.update(arg.arg for arg, v in zip(signature.kwonlyargs, signature.kw_defaults) if v is None)
    if required - assigned.keys() or any(isinstance(v, ast.Starred) for v in assigned.values()):
        raise ValueError("Incomplete arguments for " + function.name)
    return {k: Argument(path, v) for k, v in assigned.items()}


def loop_keys(sources, path, loop, env, mapping):
    source = loop.iter
    variable = loop.target
    if loop.orelse:
        raise ValueError("Unsupported registry loop")
    if (
        isinstance(source, ast.Call)
        and isinstance(source.func, ast.Attribute)
        and source.func.attr == "items"
    ):
        if source.args or source.keywords or not isinstance(variable, ast.Tuple) or len(variable.elts) != 2:
            raise ValueError("Unsupported mapping iteration")
        values = mapping(path, source.func.value, env)
        inputs = [(key, (entry.path, entry.node)) for key, entry in values.items()]
        variable = variable.elts[0]
    else:
        inputs = fixed_inputs(sources, path, source)
    if not isinstance(variable, ast.Name) or len(inputs) * len(loop.body) > 10000:
        raise ValueError("Unsupported loop inputs")
    for key, origin in inputs:
        binding = (variable.id, key)
        for stmt in loop.body:
            dest = target(stmt)
            if isinstance(dest, ast.Name):
                binding = (dest.id, key_name(stmt.value, binding))
            elif (
                isinstance(dest, ast.Subscript)
                and isinstance(dest.value, ast.Name)
                and isinstance(env.get(dest.value.id), dict)
            ):
                fields = env[dest.value.id]
                child = key_name(dest.slice, binding)
                if child in fields:
                    raise ValueError("Duplicate builder key " + child)
                fields[child] = Entry(path, stmt, stmt.end_lineno, stmt.value, origin=origin)
            else:
                raise ValueError("Unresolved builder assignment " + snippet(stmt))


def returned_map(sources, path, function, args, mapping, apply_updates):
    flags = {
        k: a.value.value
        for k, a in args.items()
        if isinstance(a.value, ast.Constant) and type(a.value.value) is bool
    }
    locals_ = dict(args)
    for stmt in factory_statements(function, flags, set()):
        if isinstance(stmt, ast.For):
            loop_keys(sources, path, stmt, locals_, mapping)
            continue
        if isinstance(stmt, ast.Return):
            return mapping(path, stmt.value, locals_)
        if isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant):
            continue
        if isinstance(stmt, ast.AnnAssign) or (isinstance(stmt, ast.Assign) and len(stmt.targets) == 1):
            target = stmt.target if isinstance(stmt, ast.AnnAssign) else stmt.targets[0]
            if isinstance(target, ast.Name) and isinstance(stmt.value, (ast.Dict, ast.DictComp)):
                locals_[target.id] = mapping(path, stmt.value, locals_)
                continue
            if isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name):
                items = locals_.get(target.value.id)
                if isinstance(items, dict):
                    apply_updates(items, path, target.value.id, 0, [stmt], env=locals_)
                    continue
        raise ValueError("Unresolved step in " + function.name + ": " + snippet(stmt))
    raise ValueError("Missing return in " + function.name)


def forwarded_map(sources, path, call, mapping, apply_updates, pending):
    file, name, function, _ = sources.origins(path, call.func.id)
    if not isinstance(function, ast.FunctionDef):
        raise ValueError("Cannot enumerate " + snippet(call))
    key = (file, name)
    if key in pending:
        raise ValueError("Cyclic registry builder " + name)
    pending.add(key)
    try:
        return returned_map(sources, file, function, arguments(path, call, function), mapping, apply_updates)
    finally:
        pending.remove(key)
