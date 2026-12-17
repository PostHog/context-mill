"""Finite expansions with pinned implementation and input sources."""

import ast
import hashlib
from registry_source import Entry, literal


def reachable_suffixes(path, graph, base_count, resolve):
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
def derive(path, symbol, node, root, sources, resolve, issue, matched):
    recipe = next((r for r in root.get("derived", []) if r["path"] == path and r["symbol"] == symbol), None)
    if not recipe:
        return None
    matched.add(("derived", path, symbol))
    source = recipe.get("from", path)
    sources.module(source)
    digest = hashlib.sha256(sources.files[path].encode())
    if source != path:
        digest.update(b"\0" + sources.files[source].encode())
    if recipe["sha256"] != digest.hexdigest():
        issue(path, node, "Recheck naming rule for changed source " + symbol)
        return {}
    base = resolve(source, recipe["input"])
    graph = recipe.get("suffixGraph")
    suffixes = reachable_suffixes(path, graph, len(base), resolve) if graph else [""]
    result = {}
    for stem, entry in base.items():
        if "replace" in recipe:
            stem = stem.replace(*recipe["replace"])
        for suffix in suffixes:
            name = recipe.get("prefix", "") + stem + suffix
            if name in result:
                issue(path, node, "Conflicting derived key " + name)
            hints = (
                *entry.hints,
                f"Derived from {path}:{node.lineno} using {symbol}. Verify before publishing.",
            )
            source_map = (path, recipe["membersFrom"]) if recipe.get("membersFrom") else None
            result[name] = Entry(
                entry.path, entry.node, entry.end, entry.value, hints, members_from=source_map
            )
    return result
