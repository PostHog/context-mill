# Facts Library (HogRef)

Map outward-facing surfaces in `PostHog/posthog`, extract git-quoted facts for domains you track, and draft 1-miss or 1-surface fixes for `PostHog/posthog.com`. Everything runs as a single HostHog TypeScript service backed by Postgres (`PGlite` locally) and exposes the same deterministic verifiers to humans and coding agents via `POST /mcp`.

## Run Locally

Install exact-pinned dependencies, build, and start the local dev server at `http://127.0.0.1:4321`.

```bash
cd facts-library
pnpm install
pnpm dev
```

Run the full verification suite with real `PGlite` Postgres and temporary git fixture repos:

```bash
pnpm typecheck
pnpm test
pnpm audit --audit-level=low
```

In development (`NODE_ENV=development`), requests default to `dev@posthog.com` and read local git checkouts at `POSTHOG_REPO_PATH` and `POSTHOG_DOCS_REPO_PATH` when present. In production on HostHog, `requireActor` fails closed (`401`) unless `x-auth-request-email` is set by the auth proxy.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `4321` | HTTP bind port |
| `DATABASE_URL` | local `PGlite` in `.repos/pglite` | Postgres connection string |
| `POSTHOG_REPO_PATH` | local checkout or bare mirror | `PostHog/posthog` git source |
| `POSTHOG_DOCS_REPO_PATH` | local checkout or bare mirror | `PostHog/posthog.com` git target |
| `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | unset | Optional key for background workers |

## The Main Loop

On a schedule (or manual click in `Sync`), HogRef runs one recurring 3-step loop against `PostHog/posthog` `main`. Cold start is the first pass when `last_sha` is empty.

```mermaid
flowchart LR
  batch["Batch main changes"] -->|touched files| reconcile["Reconcile facts"]
  reconcile -->|verified facts| docs["Update docs"]
  docs -->|advance last_sha| batch
```

- **Batch main changes.** Auto-fetches `origin/<branch>` without touching local working trees, reads commits in `last_sha..HEAD` (or `HEAD` on run one), and packs merged PRs into touched file slices.
- **Reconcile facts.** Splits into two subflows: light repo-wide surface mapping (`Map surfaces`, proposing new rules when unmapped code appears) and deep per-file fact extraction (`Extract facts`) on tracked domains only. Background workers use a least-privilege tool allowlist and can never auto-queue doc fixes or activate rules.
- **Update docs.** Recompiles touched `Reference` sections, marks `posthog.com` coverage (`covered` or `miss`) with `docs_checked_sha`, deterministically flags stale facts or patches when code or docs paths move or change, and drafts 1-miss patches strictly on demand.

Two concurrency rules keep facts accurate on small HostHog boxes:

- **Across stages and ticks: never concurrent.** A tick moves strictly `Batch -> Reconcile -> Update docs`, and tick `N+1` waits for tick `N` to advance `last_sha` so older commits can't overwrite newer facts.
- **Inside a stage: parallel up to worker slots.** Disjoint files inside `Reconcile facts` or disjoint 1-miss patches inside `Update docs` can run concurrently when worker slots exceed `1` (`1` by default on HostHog).

## The Five Workflows

Lifecycle state lives per domain and per surface rather than on one global pipeline. Trigger every change on the screen where you make the call.

| Workflow | Screen | Trigger |
| :--- | :--- | :--- |
| 1. Map and group surfaces | `/proposals` | `Approve & scan` on an entrypoint or grouping rule |
| 2. Track one domain | `/catalog/:domain` (untracked) | `Track <domain>` on the 1-hop surface table |
| 3. Inspect facts and fix gaps | `/catalog/:domain` (tracked) | `Fix this miss` (per-fact sidebar) or `Fix this surface` |
| 4. Sync merged `main` PRs | `/sync` | Schedule or `Sync main now` (`Scan entrypoints` on cold start) |
| 5. Steer the worker pool | `/queue` | `Pause queue`, `Run next`, or `Cancel` on upcoming tasks |

On tracked domains, `Surfaces & Facts` renders top-level `Surface` cards (toggleable to `By Procedure`) nesting individual fact rows directly inside each card, with domain-scoped pending rules in their own `Proposals` subtab next to `Fixes`. Click any nested fact row to inspect its verbatim git quote against current `posthog.com` text, use `Re-check stale` when docs or code files move, or switch to `Reference` to read and export compiled Markdown. `/sync` also displays live `Repository Bindings` for `PostHog/posthog` and `PostHog/posthog.com` with 1-click `Fetch & bump` overrides.

## Connect Coding Agents

Point Claude Code, Cursor, or Antigravity at stateless Streamable HTTP `POST /mcp`. Agents share the exact same deterministic verifiers as background workers, so Postgres rejects mismatched git quotes, invalid paths, unflagged `flag_gated` surfaces, and equal-priority rule conflicts before writing a row.

```bash
curl -s http://127.0.0.1:4321/mcp \
  -H 'content-type: application/json' \
  -H 'x-auth-request-email: vincent@posthog.com' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

| Tool | Action |
| :--- | :--- |
| `list_decisions` / `resolve_decisions` | Read active rules or dry-run triggers for a file |
| `upsert_decision` / `set_decision_status` | Propose, edit, or activate a Triggered Decision |
| `query_facts` / `settle_facts` | Search facts or settle git-verified quotes and docs status |
| `contest_fact` | Flag a suspect fact into `/proposals` |
| `settle_doc_section` | Settle a citation-checked `Reference` Markdown section |
| `queue_targeted_doc_fix` / `settle_doc_change` | Queue or settle a 1-miss or 1-surface `posthog.com` diff |
| `control_work_queue` / `enqueue_job` | Pause, resume, prioritize, cancel, or enqueue worker tasks |
