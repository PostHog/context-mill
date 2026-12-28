# PostHog Data Warehouse — Source Setup

This skill connects a data source the project already uses (a database like Postgres/MySQL, or an API-key source like Stripe) to PostHog's data warehouse, so the data can be queried alongside product analytics.

The wizard has already scanned the project and lists the detected sources in your prompt. Each detected source has a **kind** (e.g. `Postgres`, `Stripe` — this is the PostHog source-type name), a **label**, and a **mode**. The `kind` is the only valid source type. The `label` is display text, and it is often not a valid source type: the kind `HuggingFace` has the label `Hugging Face`. Pass the kind verbatim to every tool, and use the `label` only in text you show the user.

Every source goes to PostHog's connect page, whatever its mode, OAuth sources included: the user enters the credentials or signs in on that page, and PostHog creates the source when they save it.

Each detected source also names the signal that matched it, and the file that holds it. An example signal is: found `OPENAI_API_KEY` in apps/api/.env.local. The wizard read that file itself. Trust the path it gives you. Do not assume the key is in `.env`.

## Reference files

{references}

Consult the PostHog data warehouse source docs above for source-specific requirements and sync behavior.

## Tools you will use

You have the wizard's local tools available, and the PostHog tools below:

{{> mcp-tool-calling}}

- **`mcp__wizard-tools__connect_sources`** — shows the user a "Connect your data sources" screen with PostHog's connect page for each kind, and waits while they open them. Pass `kinds`: 1 to 12 kinds, each once. The wizard fetches every link itself, so you never see, write, or repeat a URL. It returns `{ "outcome": "done" | "skipped" | "unavailable", "sources": [{ "kind", "opened", "connected" }], "connectedChecked", "failed": [{ "kind", "reason" }] }`. `opened` means the user opened or copied the page, not that they saved it. `connected` is true only when PostHog lists a new source of that kind, created while the screen was open. `connectedChecked: false` means the wizard could not read the source list, so `connected` tells you nothing.
- **`external-data-sources-list`** — the sources the project has. It decides which sources were created only when `connectedChecked` is false.
- **`external-data-sources-retrieve`** and **`external-data-schemas-retrieve`** — one source's tables, and one table's columns. The catalog hints step uses them, with `external-data-sources-list`, to choose tables and to find joins to other sources.
- **`external-data-sources-wizard`** — the fields a source type needs. Call it only when you need a field's caption to word a hint in your report, and always pass `source_type`. The unfiltered response describes every source and is hundreds of KB, so never call it without `source_type`.
- **`external-data-sources-catalog-hints-create`** — sends table and column descriptions from the project's code for a database source that exists in PostHog. Only the catalog hints step uses it. `references/catalog-hints.md` tells you how. Most projects do not have this tool yet.
- **`data-catalog-join-candidates-create`** — sends the joins that the project's code states. Only the catalog hints step uses it. Most projects do not have this tool yet.
- **`mcp__wizard-tools__check_env_keys`** — tells you which `.env` keys EXIST, and in which file. Call it with `keys` and **no `filePath`**. It then scans every `.env` file in the project, including `.env.local` and nested files such as `apps/api/.env`. Pass `filePath` only to limit the check to one file. It answers `{ "status": "present" | "missing", "foundIn": [file paths] }` for each key. It never returns values.

## Guiding tenets

1. **No secret passes through you.** The user enters every credential on PostHog's connect page. Never ask for a credential, never read one from a file, and never put one in a tool argument. Never fabricate a host, password, or API key.

2. **One `connect_sources` call for every source.** Call it once, with the kind of every source in your prompt, even a kind the project already has. Do not call it per source, and do not call it again after it returns: a skip ends the run's connect step.

3. **Write no URL.** The tool never gives you a link. Do not build a connect or new-source URL, and do not put one in your report.

4. **Report what was created, not what was opened.** An opened page is a handoff, not a created source. Never claim a source is connected unless `connect_sources` marks it `connected`, or, when `connectedChecked` is false, `external-data-sources-list` shows it as new. The exact wording for each case is in **Report** and **Task status** below.

5. **Don't modify project code.** This skill connects external data; it does not edit the user's application. Make no source-code changes. The catalog hints step reads the project's models. Reading code is allowed. Changing it is not.

## Workflow

If your prompt lists no detected sources, emit `[ABORT] No data source detected` and stop. The wizard middleware catches `[ABORT]` and terminates the run.

If your tools have no `connect_sources`, follow the connect step your prompt gives instead of this workflow. When your prompt gives no connect step of its own, this wizard is too old to connect sources. Do not improvise a connect step: create nothing, list every source as left to finish in PostHog, tell the user to rerun with `npx @posthog/wizard@latest warehouse`, and use the `failed` status below.

1. `[STATUS] Connecting data sources`
2. Call `external-data-sources-list` and note the `id` of every source that already exists. You need these only when `connectedChecked` is false.
3. Call `mcp__wizard-tools__connect_sources` once with the kinds in your prompt, in the order it lists them. The tool takes at most 12 kinds: past 12, pass the first 12 and report the rest as left to finish in PostHog.
4. Read the result:
   - **Every kind in `failed`** — no screen was shown, whatever the `outcome` says. Create nothing, emit `[ABORT] Source creation failed`, and report each kind with its `reason`.
   - **`done`** — the user finished the screen. A kind whose `connected` is true was created. When `connectedChecked` is false, call `external-data-sources-list` again instead: a source whose `id` was not in the first list was created. Any other kind is left for the user to finish in PostHog.
   - **`skipped`** — the user skipped the screen. A kind whose `connected` is true still counts, since a source saved before the skip was created. When `connectedChecked` is false, call `external-data-sources-list` once to find them by `id`. Every other kind is skipped by the user.
   - **`unavailable`** — nobody can answer in this run (CI / headless). Create nothing, and list every source in your report as waiting to be connected in PostHog.
   - Any other kind in **`failed`** is skipped with the `reason` the tool gives.

### Catalog hints for each connected database source

Run this step after `connect_sources` returns and you have read the result, so the user finishes every source before you start to read code.

Run it once for each source with an app database kind that `references/catalog-hints.md` counts as existing in PostHog. The kinds are `Postgres`, `Supabase`, `MySQL`, `MSSQL`, `CockroachDB`, and `Oracle`. Skip SaaS sources such as `Stripe`, because their canonical descriptions are better than descriptions from code. Follow `references/catalog-hints.md`. You choose the synced tables. Subagents find, read, and describe their models in batches of about 10 tables, and they send the descriptions.

Skip the step when no such database source exists, or when the `## Catalog hints` section of your prompt says to skip it. When the tool is not available, skip the step and report `Code descriptions are not available for this project yet.` A skipped or refused catalog hints step is not a failure. It never changes the count of created sources, the abort cases, or the task status.

## Report

After the connect step, write the report file requested by the wizard.

Start the report with one line that counts what was created:

- `Created N of M detected sources in PostHog.`

Count a source as created only by the rule in step 4 of the workflow. An opened page is a handoff, not a created source. Then summarize:

- Which sources were created in PostHog. Say that the first sync can take a while, and that the user can turn tables off in the app.
- Which sources are left to finish in PostHog, with the hint below that applies to each.
- Any source that was skipped, and why.
- The catalog hints result for each connected database source. Report only the counts that the tool saved, and say that they apply after the first sync. Say how many refused descriptions you dropped, and how many tables you described when the 50-table limit applied. Add a coverage line for each source. For example: `Postgres: 42 column descriptions from the code apply after the first sync.` and `Postgres: checked 41 synced tables, found a model for 39, and described 31.` `references/catalog-hints.md` has the other lines.

Hints for a source left to finish, the top reasons a first attempt fails:

- **The host must be reachable from PostHog's network.** `localhost`, `127.0.0.1`, and private/RFC-1918 hosts (`10.x`, `192.168.x`, `172.16–31.x`) are rejected — PostHog connects from its own infrastructure, not the user's machine. Serverless/managed Postgres (Neon, Supabase, RDS behind strict rules) often also needs PostHog's egress IPs allowlisted first.
- **Supabase** is its own kind. It needs the Session pooler host and the **database** password (Supabase → Settings → Database), not an `anon` or `service_role` key, and not the account password.
- **Many SaaS sources need a specific key type or plan**: **Sentry** wants an internal-integration token (not a DSN or personal token); **RevenueCat** a v2 secret key with read scopes; **Convex** requires the Professional plan; **Twilio** an API Key SID + Secret (not the account auth token); **Mailchimp** a key with its `-usX` datacenter suffix. For send-only services (Resend, Mailgun) the key in the env is often restricted — the warehouse import needs a full/read-access key.
- **Stripe wants a _restricted_ key (`rk_live_…`), not a secret key (`sk_live_…`).** It needs Read on Balance transactions, Charges, Customers, Disputes, Payment methods, Payouts, and Products (Core); Read on Coupons, Credit notes, Invoices, Prices, and Subscriptions (Billing); Read on Connect (if the account uses it); and Write on Webhooks for the real-time sync webhook. Point the user to https://posthog.com/docs/cdp/sources/stripe#option-1-restricted-api-key-recommended for the dashboard steps.

When no source was created, say so in the first line and give the reason. For example: `Created 0 of 5 detected sources in PostHog. The user skipped the connect screen, so all 5 are left to finish in PostHog.` Do not describe the run as complete, successful, or set up.

## Status

Report progress with `[STATUS]` prefixed messages (e.g. `Connecting data sources`, `Connected Postgres`, `Reading models for Postgres`, `Sent 42 code descriptions for Postgres`).

Emit a final `[STATUS]` line that carries the same count as the report, e.g. `[STATUS] Created 2 of 5 sources; 3 left to finish in PostHog`.

## Task status

When the wizard gives you a `complete_task` tool, pick the status from what was created. Use only the values it accepts:

- **`done`** — you created at least one source in PostHog. Name the created sources in the handoff. Also name each source left to finish in PostHog.
- **`not needed`** — you created no source, and a retry cannot change that. Use this when the user skipped, when the outcome was `unavailable`, when the user opened pages but saved none, or when every kind failed for a reason a retry cannot clear, such as an unknown source kind. Say which reason applies in the handoff.
- **`failed`** — you created no source because every kind is in `failed` with a reason a retry could clear, or because your tools have no `connect_sources` and your prompt gives no connect step. Put the reasons in the handoff. Never use it for a user who skipped.

Without a `complete_task` tool, the report's first line carries this outcome instead.

The catalog hints step never changes the status. Pick the status from the created sources only. Add the catalog hints result to the handoff, such as `42 code descriptions for Postgres apply after the first sync` or `Code descriptions are not available for this project yet`.

## Abort statuses

Report abort states with `[ABORT]` prefixed messages:

- No data source detected
- Source creation failed

## Framework guidelines

{commandments}
