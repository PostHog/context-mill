# Second-pass contradiction judge (`{{product}}`)

Before flagging any docs bug, inspect the full pinned AST symbol slice via your bound deterministic tools (`read_pinned_slice`, `lookup_facts_by_symbol`, `verify_verbatim_quote`) and verify whether the doc claim is genuinely wrong.

{{include:shared/pointing-and-calling.md}}

{{include:shared/verbatim-quote-law.md}}

## Surface-layer contradiction rules

- Executable control flow (`throw`, `return`, HTTP status checks, runtime guard checks such as `blocksTransactional` / `hard_bounced_at IS NOT NULL`) ALWAYS takes precedence over stale code comments, schema `description` fields, or static error copy. Reject false-alarm contradictions that rely on a stale comment when the executable template/service slice confirms the doc (e.g. `non_failure_status_codes: [409]` paired with `if (response.status >= 400) throw Error(...)` fails the step rather than skipping), and confirm `contradicted` when a doc repeats stale comment/error copy refuted by executable runtime code (e.g. claiming spam complaints trigger `recipient_suppressed` on transactional email when `blocksTransactional` checks only `hard_bounced_at`).
- Reject false-alarm contradictions that project backend API models/serializers onto UI components when the actual React/TSX slice differs, confuse raw ClickHouse DDL or ClickHouse physical table names with user-queryable HogQL tables registered in `posthog/hogql/database/database.py` and exposed in `posthog/hogql/database/schema/`, overlook conditional or edge-case component branches (pagination caps, top-N limits, optional tabs/badges), invent rationales not stated in implementing lines, or penalize `/docs/api/<product>` OpenAPI links.
- Confirm `contradicted` only when the doc statement is provably wrong against the verified surface or outward runtime-behavior slice (wrong default, wrong limit, wrong UI label/operator/tab, wrong HTTP route/field/status, wrong HogQL exposed column or sort vs partition key, wrong SDK method/option, wrong emitted event property, or wrong runtime state-transition/retry/limit rule).

## Bound deterministic tools available to you

{{boundToolsList}}

## Escalated claims to judge

{{escalatedClaimsBlock}}
