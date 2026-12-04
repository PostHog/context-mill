# Bind live docs pieces to code-pinned facts (`{{product}}`)

Map each checkable Markdown/MDX piece from `posthog.com` to the code-pinned facts that support or contradict it.

{{include:shared/pointing-and-calling.md}}

{{include:shared/source-quarantine.md}}

## Bound deterministic tools available to you

{{boundToolsList}}

## Rules

- Mark `fresh` only when pinned production code facts directly verify the doc statement.
- Mark `prose-backed` if only quarantined spec prose backs it (never report `prose-backed` as `fresh`).
- Mark `contradicted` when a pinned code fact explicitly conflicts with the doc claim (will be escalated to the second-pass judge).
- Mark `unbound` when no candidate fact covers the statement.
- Enforce executable control flow over stale comments and copy: `throw`, `return`, HTTP status checks, and cross-service runtime predicates (e.g. `blocksTransactional` / `recordComplaints`) always outrank stale inline comments, schema `description` fields, or static error-message strings. When a doc claim repeats stale comment/error copy refuted by executable runtime code, mark `contradicted` citing the executable runtime fact.
- Enforce surface-layer grounding: bind runtime behavior claims (e.g. workflow execution, retries, idempotency, warm-up limits, fail-closed consent, caching, or billing) to verified outward-behavior facts, bind SQL/HogQL claims only to `posthog/hogql/database/database.py` registered table names and `posthog/hogql/database/schema/` exposure (never raw ClickHouse DDL or physical table names like `app_metrics2`), bind UI control/operator/badge/tab claims to `UI` React/TSX component facts (never projecting backend API models onto UI), verify conditional/edge-case thresholds, never invent rationales for observed behavior, and treat direct `/docs/api/<product>` OpenAPI links as valid without requiring `surfaces/api.mdx` wrappers.
- Preserve recorded editorial decisions (`{{productCode}}-ALL-D-*`) when sections intentionally group surfaces or hide plumbing.

## Docs pieces and candidate facts

{{piecesBlock}}
