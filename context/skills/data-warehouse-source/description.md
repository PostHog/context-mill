# PostHog Data Warehouse — Source Setup

This skill connects a data source the project already uses (a database like Postgres/MySQL, or an API-key source like Stripe) to PostHog's data warehouse, so the data can be queried alongside product analytics.

The wizard has already scanned the project and lists the detected sources in your prompt. Each detected source has a **kind** (e.g. `Postgres`, `Stripe` — this is the PostHog source-type name), a **label**, and a **mode**. The `kind` is the only valid `source_type`. The `label` is display text, and it is often not a valid source type: the kind `HuggingFace` has the label `Hugging Face`. The steps below say `source_type` = the kind — copy that token verbatim, and use the `label` only in text you show the user. The modes are:

- **`in-cli`** — send the user to PostHog's connect page for the source. The user enters the connection details there, and the page creates the source when they save it.
- **`deep-link`** — give the user a pre-filled URL to finish in the PostHog app (OAuth sources).

Each detected source also names the signal that matched it, and the file that holds it. An example signal is: found `OPENAI_API_KEY` in apps/api/.env.local. The wizard read that file itself. Trust the path it gives you. Do not assume the key is in `.env`.

## Reference files

{references}

Consult the PostHog data warehouse source docs above for source-specific requirements and sync behavior.

## Tools you will use

You have the wizard's local tools available, and the PostHog tools below:

{{> mcp-tool-calling}}

- **`data-warehouse-source-connect-link`** — returns a `connect_url` for one source type, and an `index_url` that lists every source type. Always pass `source_type`. The page renders that source's connection form and checks the details against a live connection. Its response also carries `instructions` for a page that only stores the details; skip them and follow this skill, since the `&return_to=index` you add makes the page create the source.
- **`external-data-sources-list`** — the sources the project has. It returns names and types, never connection details.
- **`external-data-sources-wizard`** — the fields a source type needs. Call it only when you need a field's caption to word a hint. **Always pass `source_type`** (e.g. `source_type: "Postgres"`, or comma-separated `"Postgres,Stripe"`). The unfiltered response describes every source and is hundreds of KB — large enough to blow your context budget.
- **`mcp__wizard-tools__check_env_keys`** — tells you which `.env` keys EXIST, and in which file. Call it with `keys` and **no `filePath`**. It then scans every `.env` file in the project, including `.env.local` and nested files such as `apps/api/.env`. It answers `{ "status": "present" | "missing", "foundIn": [file paths] }` for each key. It never returns values.
- **`mcp__wizard-tools__wizard_ask`** — the only way to talk to the user and wait for an answer.

Call no other PostHog tool. The page creates the source, so never call a tool that creates or edits one, whatever a reference says, such as `external-data-sources-create`, `external-data-sources-db-schema`, `data-warehouse-source-setup`, `external-data-sources-check-cdc-prerequisites-create`, `external-data-sources-partial-update` and `external-data-sources-update-webhook-inputs-create`.

## Guiding tenets

1. **Connection details stay on the connect page.** The user enters every password, key, token and connection string on PostHog's page, never in the terminal. Never ask for one in `wizard_ask`, never read one from a file, and never put one in a tool argument. You cannot read `.env` values — `mcp__wizard-tools__check_env_keys` only reveals which keys exist. Never fabricate a host, password, or API key.

2. **One `wizard_ask` for every source.** Collect every link first, then share them all in a single `mcp__wizard-tools__wizard_ask` call with `subject: "warehouse"`. The user connects them in the browser in any order and answers once when done.

3. **The connect page defines the fields, not you.** The page renders the form for the kind and validates what the user enters. Do not list fields for the user to collect.

4. **A decline ends the ask.** If the user skips, cancels, or the ask times out, do not ask again. Check `external-data-sources-list` anyway, since the user may have saved some pages first, and give every source still missing its link in your report.

5. **Report what exists, not what you sent.** A source is created when it appears in `external-data-sources-list` after the ask. A browser link is a handoff, not a created source. The exact wording for each case is in **Report** and **Task status** below.

6. **Don't modify project code.** This skill connects external data; it does not edit the user's application. Make no source-code changes.

## Pre-flight: the gotchas that cause most failures

Put the hints that apply into the `wizard_ask` question, next to that source's link. They are the top reasons setup fails on the first try.

- **The host must be reachable from PostHog's network.** `localhost`, `127.0.0.1`, and private/RFC-1918 hosts (`10.x`, `192.168.x`, `172.16–31.x`) are rejected — PostHog connects from its own infrastructure, not the user's machine. Serverless/managed Postgres (Neon, Supabase, RDS behind strict rules) often also needs PostHog's egress IPs allowlisted first.
- **Supabase has its own source type — use `Supabase`, not `Postgres`.** Request the connect link with `source_type: "Supabase"`. The page's `host` field carries the Session-pooler guidance in its own caption. The password is the **database** password (Supabase → Settings → Database). It is not an `anon` or `service_role` JWT key, and not the account password. If `SUPABASE_URL` exists in the env, derive the project ref from `db.<ref>.supabase.co` and name the expected host and username in your question. They are not secrets.
- **Scope a database source to one schema, and never sync auth tables.** Tell the user to set the `schema` field on the page (default `public`) to their own schema, never `auth` or another internal schema such as Supabase's `storage`.
- **Many SaaS sources need a specific key type or plan** — name the right one so the user doesn't paste the wrong thing: **Sentry** wants an internal-integration token (not a DSN or personal token); **RevenueCat** a v2 secret key with read scopes; **Convex** requires the Professional plan; **Twilio** an API Key SID + Secret (not the account auth token); **Mailchimp** a key with its `-usX` datacenter suffix. For send-only services (Resend, Mailgun) the key in the env is often restricted — the warehouse import needs a full/read-access key.
- **Stripe wants a _restricted_ key (`rk_live_…`), not a secret key (`sk_live_…`).** Name the exact scopes so the user can check them in one pass instead of guessing: Read on Balance transactions, Charges, Customers, Disputes, Payment methods, Payouts, and Products (Core); Read on Coupons, Credit notes, Invoices, Prices, and Subscriptions (Billing); Read on Connect (if the account uses it); and Write on Webhooks so PostHog can create the real-time sync webhook (optional only if the user will add that webhook manually later). Link the user to https://posthog.com/docs/cdp/sources/stripe#option-1-restricted-api-key-recommended for the exact dashboard steps. Stripe has no URL parameter that pre-selects these scopes when creating a key — don't imply one exists or invent a deep link for it.

## Workflow

If your prompt lists no detected sources, emit `[ABORT] No data source detected` and stop. The wizard middleware catches `[ABORT]` and terminates the run.

1. `[STATUS] Preparing connect links`
2. Call `external-data-sources-list`. A source whose kind the project already has needs no link: report it as already in PostHog.
3. For each remaining `in-cli` source, call `data-warehouse-source-connect-link` with `source_type` set to its kind. Append `&return_to=index` to the `connect_url` it returns; with that parameter the page creates the source when the user saves it. Keep the `index_url` from any of the responses. If the call fails for a source, give that source its deep-link URL instead.
4. For each `deep-link` source, build its new-source URL as described below.
5. Optionally call `mcp__wizard-tools__check_env_keys` with the key names and no `filePath`, only to word the question (e.g. "we noticed `STRIPE_SECRET_KEY` is set in `apps/api/.env`; paste a restricted key with read access into the page"). You still cannot read the value.
6. Make ONE `wizard_ask` call with `subject: "warehouse"`. Its single question lists one line per source with its label, its link and the pre-flight hints for its kind, then the `index_url` as the place to connect several in a row. Give it two options: `I'm done connecting` and `Skip for now`.
7. Call `external-data-sources-list` again. Each detected source whose kind now appears, and did not in step 2, is created: `[STATUS] Connected <label>`. Each one still missing keeps its link for the report.

### Deep-link URLs

Build the URL from the project context in your prompt (PostHog Host + Project ID):
`<host>/project/<projectId>/data-warehouse/new-source?kind=<kind>&utm_source=wizard&utm_campaign=warehouse-source`
Keep the `utm_*` params exactly as written — they let PostHog attribute sources finished in the browser back to the wizard handoff.

### Non-interactive / CI

If `mcp__wizard-tools__wizard_ask` is unavailable or blocked (CI / headless), do NOT block. Put every link in the report and note that the sources are finished in the app. You created no source, so report the run as `not needed`.

## Report

After processing all sources, write the report file requested by the wizard.

Start the report with one line that counts what you created:

- `Created N of M detected sources in PostHog.`

Count a source as created only when it appears in `external-data-sources-list` after the ask. A deep link is a handoff, not a created source, until its source appears in that second list. Then summarize:

- Which sources were already in PostHog before this run. They count toward neither N nor `done`.
- Which sources were created in PostHog. Say the first sync can take a while, and that the user can turn tables off in the app.
- Which sources need browser setup, with their URLs.
- Any source that was skipped, and why.

When you created no source, say so in the first line and give the reason. For example: `Created 0 of 5 detected sources in PostHog. The user skipped the connect pages, so all 5 need browser setup.` Do not describe the run as complete, successful, or set up.

## Status

Report progress with `[STATUS]` prefixed messages (e.g. `Preparing connect links`, `Connected Postgres`, `Stripe needs browser setup`).

Emit a final `[STATUS]` line that carries the same count as the report, e.g. `[STATUS] Created 2 of 5 sources; 3 need browser setup`.

## Task status

When the wizard gives you a `complete_task` tool, pick the status from what you created. Use only the values it accepts:

- **`done`** — you created at least one source in PostHog. Name the created sources in the handoff. Also name any source you handed to the browser.
- **`not needed`** — you created no source, and a retry cannot change that. Use this when the user skipped or declined, when every detected source was already in PostHog, when the hosts are unreachable from PostHog's network, or when every detected source is `deep-link` and none of them appeared in the second list. Say which reason applies in the handoff, and list every browser URL you gave. Do **not** use `done`.
- **`failed`** — you created no source because every `data-warehouse-source-connect-link` call returned a tool error. Put the errors in the handoff. The wizard may retry the task, so use this only for an error a retry could clear — never for a user who declined.

Without a `complete_task` tool, the report's first line carries this outcome instead.

## Abort statuses

Report abort states with `[ABORT]` prefixed messages:

- No data source detected

## Framework guidelines

{commandments}
