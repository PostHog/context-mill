# Connect the detected data sources

Your task input lists the data sources the wizard found in this project. Each
one carries a **kind** (the PostHog source-type name, e.g. `Postgres`,
`Stripe`), a **label**, the **signal** it was detected by, and a **mode**. The
`kind` is the only valid `source_type`. The `label` is display text, and it is
often not a valid source type: the kind `HuggingFace` has the label `Hugging
Face`. The steps below say `source_type` = the kind — copy that token verbatim,
and use the `label` only in text you show the user. The modes are:

- **`in-cli`** — send the user to PostHog's connect page for the source. The
  user enters the connection details there, and the page creates the source
  when they save it.
- **`deep-link`** — hand the user a pre-filled URL to finish in the PostHog app
  (OAuth sources).

The signal also names the file that holds it. An example signal is: found
`OPENAI_API_KEY` in apps/api/.env.local. The wizard read that file itself.
Trust the path it gives you. Do not assume the key is in `.env`.

## Reference files

{references}

Consult the source docs above for per-source requirements and sync behavior.

## Tools

These are the only tools this step uses:

- **`data-warehouse-source-connect-link`** — returns a `connect_url` for one
  source type, and an `index_url` that lists every source type. Always pass
  `source_type`. The page renders that source's connection form and checks the
  details against a live connection. Its response also carries `instructions`
  for a page that only stores the details; skip them and follow this skill,
  since the `&return_to=index` you add makes the page create the source.
- **`external-data-sources-list`** — the sources the project has. It returns
  names and types, never connection details.
- **`external-data-sources-wizard`** — the fields a source type needs. Call it
  only when you need a field's caption to word a hint, and always pass
  `source_type`. The unfiltered response describes every source and runs to
  hundreds of KB.
- **`check_env_keys`** — tells you which `.env` keys exist, and in which file.
  Call it with `keys` and **no `filePath`**. It then scans every `.env` file in
  the project, including `.env.local` and nested files such as `apps/api/.env`.
  It answers `{ "status": "present" | "missing", "foundIn": [file paths] }` for
  each key. It never returns values.
- **`wizard_ask`** — the only way to talk to the user and wait for an answer.

Call no other PostHog tool. The page creates the source, so never call a tool
that creates or edits one, whatever a reference says, such as
`external-data-sources-create`, `external-data-sources-db-schema`,
`data-warehouse-source-setup`,
`external-data-sources-check-cdc-prerequisites-create`,
`external-data-sources-partial-update` and
`external-data-sources-update-webhook-inputs-create`.

## Guiding tenets

1. **Connection details stay on the connect page.** The user enters every
   password, key, token and connection string on PostHog's page, never in the
   terminal. Never ask for one in `wizard_ask`, never read one from a file, and
   never put one in a tool argument. Never invent a host, password, or API key.

2. **One `wizard_ask` for every source.** Collect every link first, then share
   them all in a single `wizard_ask` call with `subject: "warehouse"`. The user
   connects them in the browser in any order and answers once when done.

3. **The connect page defines the fields, not you.** The page renders the form
   for the kind and validates what the user enters. Do not list fields for the
   user to collect.

4. **A decline ends the ask.** If the user skips, cancels, or the ask times
   out, do not ask again. Check `external-data-sources-list` anyway, since the
   user may have saved some pages first, and give every source still missing
   its link in your report.

5. **Change no project code.** This step connects external data. It edits
   nothing in the app.

6. **Report what exists, not what you sent.** A source is connected when it
   appears in `external-data-sources-list` after the ask. A link is a handoff,
   not a connection.

## Pre-flight: the gotchas that cause most failures

Put the hints that apply into the `wizard_ask` question, next to that source's
link. They are the top reasons a first attempt fails.

- **The host must be reachable from PostHog's network.** `localhost`,
  `127.0.0.1`, and private hosts (`10.x`, `192.168.x`, `172.16–31.x`) are
  rejected: PostHog connects from its own infrastructure, not this machine.
  Managed Postgres (Neon, Supabase, RDS behind strict rules) often needs
  PostHog's egress IPs allowlisted first.
- **Supabase has its own source type — use `Supabase`, not `Postgres`.**
  Request the connect link with `source_type: "Supabase"`. The page shows the
  Session-pooler guidance in the caption of its `host` field. The password is
  the database password from Settings → Database. It is neither the `anon` or
  `service_role` key nor the account password. When `SUPABASE_URL` exists in
  the env, read the project ref from `db.<ref>.supabase.co` and name the
  expected host and username in your question. They are not secrets.
- **Scope a database source to one schema, and never sync auth tables.** Tell
  the user to set the `schema` field on the page (default `public`) to their
  own schema, never `auth` or another internal schema such as Supabase's
  `storage`.
- **Many SaaS sources need a specific key type or plan.** Name the right one
  so the user does not paste the wrong thing: **Stripe** wants a restricted key
  (`rk_live_…`), not `sk_live_…`; **Sentry** an internal-integration token, not
  a DSN; **RevenueCat** a v2 secret key with read scopes; **Convex** the
  Professional plan; **Twilio** an API Key SID and Secret, not the account auth
  token; **Mailchimp** a key with its `-usX` suffix. For send-only services
  such as Resend and Mailgun, the key already in the env is usually restricted
  — the import needs one with read access.

## Workflow

1. `[STATUS] Preparing connect links`
2. Call `external-data-sources-list`. A source whose kind the project already
   has needs no link: report it as already in PostHog.
3. For each remaining `in-cli` source, call `data-warehouse-source-connect-link`
   with `source_type` set to its kind. Append `&return_to=index` to the
   `connect_url` it returns; with that parameter the page creates the source
   when the user saves it. Keep the `index_url` from any of the responses. If
   the call fails for a source, give that source its deep-link URL instead.
4. For each `deep-link` source, build its new-source URL as described below.
5. Optionally call `check_env_keys` with the key names and no `filePath`, only
   to word the question: "we noticed `STRIPE_SECRET_KEY` is set in
   `apps/api/.env`, paste a restricted key with read access into the page".
6. Make ONE `wizard_ask` call with `subject: "warehouse"`. Its single question
   lists one line per source with its label, its link and the pre-flight hints
   for its kind, then the `index_url` as the place to connect several in a row.
   Give it two options: `I'm done connecting` and `Skip for now`.
7. Call `external-data-sources-list` again. Each detected source whose kind now
   appears, and did not in step 2, is connected:
   `[STATUS] Connected <label>`. Each one still missing keeps its link for your
   report.

### Deep-link URLs

Build the URL against the PostHog **app** host — the `Base URL` the PostHog MCP
reports in its active-environment block (for example `https://us.posthog.com`).
Do **not** use the ingestion host shown as `PostHog Host` in your project
context (for example `https://us.i.posthog.com`): that serves the API, not the
app UI, so a link built from it lands the user nowhere.

`<app-host>/project/<projectId>/data-warehouse/new-source?kind=<kind>&utm_source=wizard&utm_campaign=warehouse-source`

Keep the `utm_*` parameters exactly as written — they attribute a source
finished in the browser back to this run.

### When you cannot ask

If `wizard_ask` is unavailable, do not block. Put every link in your report
section and say the user can finish them in the browser. You connected no
source, so report the task as `not needed`.

## Your report section

Put a finished markdown section in your handoff's `reportSection`. The
reporting step includes it as its own section rather than rewriting it, so
write it for the user. Give it a heading, then one line that counts what you
connected:

- `Connected N of M detected sources.`

Then write one line per source saying which of four ends it reached:

- **already in PostHog** — it was in the first `external-data-sources-list`.
  It counts toward neither N nor `done`.
- **connected** — it appeared in `external-data-sources-list` after the ask
  and not before. Say that the
  first sync can take a while, and that the user can turn tables off in the
  app.
- **needs the browser** — give the full URL.
- **skipped** — say why, in one line.

Claim nothing you did not observe. A deep link is a handoff, not a
connection, until its source appears in the second
`external-data-sources-list`.

When you connected no source, say so in that first line and give the reason.
For example: `Connected 0 of 5 detected sources. The user skipped the connect
pages, so all 5 need browser setup.` Do not call the step complete, successful,
or set up.

## Task status

Pick your `complete_task` status from what you connected. Use only the values
the tool accepts:

- **`done`** — you connected at least one source. Name the connected sources in
  the handoff, and name any source you handed to the browser.
- **`not needed`** — you connected no source, and a retry cannot change that.
  Use this when the user skipped or declined, when every detected source was
  already in PostHog, when the hosts are unreachable
  from PostHog's network, or when every detected source is `deep-link` and none of them appeared in the
  second list. Say
  which reason applies, and list every browser URL you gave. Do **not** use
  `done`.
- **`failed`** — you connected no source because every
  `data-warehouse-source-connect-link` call returned a tool error. Put the
  errors in the handoff. The wizard may retry the task, so use this only for an
  error a retry could clear — never for a user who declined.

## Status

Report progress with `[STATUS]` messages, such as `Preparing connect links`,
`Connected Postgres`, `Stripe needs browser setup`. End with one `[STATUS]`
line carrying the same count as your report section, such as
`Connected 2 of 5 sources; 3 need browser setup`.
