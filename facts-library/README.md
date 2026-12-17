# Facts Library

HogRef connects a user action to the code that implements it, the passages that explain it, and any correction a writer wants to make. It runs separately from the context-mill release pipeline.

## Run locally

Use Node 22.19 or newer, pnpm 10.34.9, Git, and Python 3.11 or newer. The Python reader uses the standard library. It parses the source without importing the application.

```sh
cd facts-library
pnpm install --frozen-lockfile
export POSTHOG_REPO_PATH=/path/to/posthog
export POSTHOG_DOCS_REPO_PATH=/path/to/posthog.com
FACTS_OFFLINE=1 pnpm dev
```

Open [HogRef](http://127.0.0.1:4321). Development uses a private PGlite directory under `.repos`. Set `PGLITE_DATA_DIR` for an isolated run. `FACTS_OFFLINE=1` pins Git reads to the local checkouts and disables Git network access. Set `FACTS_SOURCE_REF` and `FACTS_DOCS_REF` to choose commits instead of the local heads. Leave provider credentials unset for a fully local run.

In production use `DATABASE_URL` and the HostHog authentication proxy. The proxy must set the actor email and strip caller-supplied identity headers. Provide local Git directories or a writable `FACTS_REPOS_DIR` for the two public mirrors. Production reads require authentication except for `/healthz`.

## Review a domain

1. In **Catalog**, click **Track** for a saved domain to start discovery. For a new domain, use **Map a domain** under **Proposals**, inspect the sources and click **Track**. Previewing registrations alone gives no permission to write to the catalog.
2. Review the source for each proposal. Check permissions, flags, rollout rules and alternative routes. Save unresolved questions as **Keep pending**. Account for internal entries and duplicates. The scan remains incomplete until every candidate and extraction issue is resolved.
3. In **Catalog**, open a surface to see its facts. **Unchecked** shows surfaces without a docs check. Select a claim to compare the source with the docs or request an independent check.
4. Use **Fixes** to inspect local drafts. Each draft needs current public evidence, one confirmed gap or conflict, and an applicable single-file patch. A passing patch check establishes applicability. A reviewer still checks the wording. The service has no PR publishing action.
5. In **Sync**, refresh the two snapshots and reconcile changes. **Queue** shows pending, active, incomplete, failed, and completed work. Pausing the queue leaves the current item running.

A completed scan accounts for the configured sources only. Compare the results with an independent inventory. An unlisted entry point, ambiguous access condition, or unresolved dynamic registration needs investigation. A name match in docs does not establish that a behavior is documented.

## Inspect a discovery pass

The first model-backed pass freezes its candidate set, suggestions, abstentions and failed judgments before review. Approving a displayed suggestion queues its behavior check. A different operator decision remains a separate record. A pending or failed initial pass cannot be replaced with manual catalog writes.

Use the authenticated `GET /api/domains/{slug}/lineage` endpoint to follow jobs, approvals, claims, docs checks and drafts. Read the original answers at `GET /api/domains/{slug}/passes/{job_id}`. Keep both responses private.

## Review a docs comparison

After a rejected response, use **Retry rejected batches** to record just those registrations in another pass. Select **Check behavior** on an approved surface to retry its claims. Earlier passes and job outcomes remain visible.

The worker checks related names in ordered lists. When the docs name fewer operations than the prose describes, it can propose a missing member from the source. A lead stays private under **Proposals**. Review the entire group before using related names in a claim. Changing a related approval also invalidates dependent work.

## Configure discovery

[scopes.json](./scopes.json) contains starting points for the command palette, SQL, notebooks, and managed reverse proxy. `FACTS_SCOPES_PATH` can point to another JSON file. The outer keys are domain slugs. Each domain has `roots` and optional `context` ranges for surrounding access checks.

```json
{
  "example": {
    "roots": [
      { "path": "frontend/src/actions.ts", "symbols": ["ACTIONS"], "fields": ["key"], "namespace": "action" }
    ]
  }
}
```

Select an object or array with `symbols`, registration calls or JSX controls with `calls`, and preferred label fields with `fields`. Use a distinct namespace for different entry points that share a name. For finite generated names, a `derived` rule pins the implementation with a digest. A changed generator requires a fresh check. Use `Report.columns` to select a Python class member that extends a shared dictionary. For a Python dictionary populated from a literal list or tuple, the review shows the assignment and the input that supplied each key. For a factory with alternative branches, supply the boolean argument in `factoryArgs`. Updating a previous scope this way must preserve every existing registration. A computed list, unselected branch or other unsupported mutation keeps discovery open.

## Connect agents

Send stateless JSON-RPC to `POST /mcp`. Use `tools/list` to read the input contracts. Each tool enforces the same evidence rules as the UI.

```sh
curl -s http://127.0.0.1:4321/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

| Goal | Tools |
| --- | --- |
| Find and account for candidates | `find_sources`, `scan_scope`, `list_candidates`, `classify_candidates` |
| Apply policy | `list_decisions`, `resolve_decisions`, `upsert_decision`. Approve proposals in the browser. |
| Check evidence | `query_facts`, `settle_facts`, `contest_fact`, `inspect_evidence` |
| Compare docs | `search_docs`, `settle_bindings`, `get_bindings` |
| Get another opinion | `request_verification`, `list_verifications`, `claim_verification`, `submit_verification` |
| Prepare a local change | `settle_doc_section`, `queue_targeted_doc_fix` |
| Manage work | `enqueue_job`, `control_work_queue` |

Only a running draft worker can create a local edit. It chooses the replacement and brief, then checks the result against the approved source, docs and permission state. An edit with a missing or mismatched job receipt stays unavailable.

Treat conditional claims, free-form explanations and missing evidence requirements as needing reproduction. A narrow declaration can qualify on source alone only if a checked rule can reconstruct the statement from the pins.

An independent reviewer claims a request and returns the method and evidence under the same identity. A reproduction also needs setup, repeatable steps, expected and observed results. Store credentials outside prompts, screenshots, and reports. If evidence changes, the previous review stays in the history.

### Model judgments

The worker runs every judgment through the Pi Agent SDK. Choose an approved endpoint before sending source and documentation excerpts.

| `FACTS_PI_PROVIDER` | Configuration |
| --- | --- |
| `anthropic` | `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` |
| `gateway` | `LLM_GATEWAY_URL`, `LLM_MODEL` and `LLM_GATEWAY_API_KEY`. The gateway must stream chat completions with strict function arguments and a model ID. |

With no explicit route, a configured gateway takes precedence over Anthropic. Choose a versioned Sonnet or Opus model in Pi's catalog. The worker never switches providers on error.

Each request gives Pi one submission tool and no catalog permissions. A valid result needs the requested model ID, one complete tool call, the original typed arguments and coverage of every requested index. An interrupted stream, extra text, a repaired argument or an unsupported runtime leaves that judgment incomplete. Review suggestions separately before adding them to Catalog.


## Check the build

```sh
pnpm typecheck
pnpm build
pnpm test
pnpm audit --audit-level=low
```

The tests run against temporary Git repositories and PGlite. They cover missing registrations, incorrect evidence, more than one docs match, restricted content, competing reviewers, interrupted work, upgrades, and changed or removed surfaces.

### Check the shape of a source

You can follow a Python registry into a child mapping with `"members": ["table", "fields"]`. Each candidate keeps its parent name and the registration or input that supplied it. A separate root with `"writes": {"lookup": "get_table", "member": "fields"}` finds assignments after construction. Use `"implementations": {"nameFrom": "external_name", "member": "fields"}` for classes whose method returns their registered name. A reviewed generator can select a local mapping with `membersFrom` and the exact source digest.

For a JSON Schema or OpenAPI document, set `contract` to `schema` and list the models in `symbols`. For an ANTLR parser file, set `contract` to `grammar` and list the entry rules. These readers identify declarations. Confirm visibility, access and runtime support separately.
