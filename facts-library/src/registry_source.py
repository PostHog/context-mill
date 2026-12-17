"""Find declarations and their inputs in immutable Python blobs."""

import ast
import subprocess
from dataclasses import dataclass
from functools import cache
from pathlib import PurePosixPath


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
    origin: tuple[str, ast.AST] | None = None
    members_from: tuple[str, str] | None = None


class Sources:
    def __init__(self, sha):
        self.sha = sha
        self.files = {}

    # Resolve only imports actually used by a registry. The SHA, never HEAD, supplies every blob.
    @cache
    def module(self, path):
        if not path.endswith(".py") or path.startswith("/") or ".." in path.split("/"):
            raise ValueError("Invalid Python module " + path)
        proc = subprocess.run(
            ["git", "cat-file", "blob", f"{self.sha}:{path}"], capture_output=True, timeout=10
        )
        if proc.returncode:
            raise ValueError("Cannot read Python module " + path)
        text = proc.stdout.decode("utf-8-sig").replace("\r\n", "\n")
        self.files[path] = text
        tree = ast.parse(text, path)
        names = {}
        for stmt in tree.body:
            dest = target(stmt)
            if isinstance(dest, ast.Name):
                names[dest.id] = stmt.value
            if isinstance(stmt, (ast.FunctionDef, ast.ClassDef)):
                names[stmt.name] = stmt
            if isinstance(stmt, ast.ClassDef):
                for attr in stmt.body:
                    field = target(attr)
                    if isinstance(field, ast.Name):
                        names[stmt.name + "." + field.id] = attr.value
            if isinstance(stmt, ast.ImportFrom):
                parts = list(PurePosixPath(path).parts[: -stmt.level]) if stmt.level else []
                if stmt.module:
                    parts.extend(stmt.module.split("."))
                for a in stmt.names:
                    names[a.asname or a.name] = ("/".join(parts), a.name, stmt.lineno)
        return tree, names

    def origins(self, path, name):
        """Return a declaration and each module that binds it, including renamed imports."""
        seen = set()
        sites = []
        while (path, name) not in seen:
            seen.add((path, name))
            node = self.module(path)[1].get(name)
            if not isinstance(node, tuple):
                if node is not None:
                    sites.append((path, name, node.lineno))
                return path, name, node, list(reversed(sites))
            sites.append((path, name, node[2]))
            prefix, name, _ = node
            try:
                self.module(prefix + ".py")
                path = prefix + ".py"
            except ValueError:
                path = prefix + "/__init__.py"
        raise ValueError("Cyclic registry import " + name)
