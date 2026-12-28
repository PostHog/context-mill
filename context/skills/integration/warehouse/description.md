# Connect the detected data sources

Your task input lists the data sources the wizard found in this project. Each
one carries a **kind** (the PostHog source-type name, e.g. `Postgres`,
`Stripe`), a **label**, the **signal** it was detected by, and a **mode**. The
`kind` is the only valid source type. The `label` is display text, and it is
often not a valid source type: the kind `HuggingFace` has the label `Hugging
Face`. Pass the kind verbatim to every tool, and use the `label` only in text
you show the user.

Every source goes to PostHog's connect page, whatever its mode. OAuth sources
included: the user signs in on that page.

The signal also names the file that holds it. An example signal is: found
`OPENAI_API_KEY` in apps/api/.env.local. The wizard read that file itself.
Trust the path it gives you. Do not assume the key is in `.env`.

## Reference files

{references}

Consult the source docs above for per-source requirements and sync behavior.

## Tools

- **`connect_sources`** (`mcp__wizard-tools__connect_sources`) — shows the user
  a "Connect your data sources" screen with PostHog's connect page for each
  kind, and waits while they open them. Pass `kinds`: 1 to 12 kinds, each once.
  The wizard fetches every link itself, so you never see, write, or repeat a
  URL. On the page the user enters the credentials or signs in, and PostHog
  creates the source when they save it. It returns:

  ```json
  {
    "outcome": "done" | "skipped" | "unavailable",
    "sources": [{ "kind": "Stripe", "opened": true, "connected": true }],
    "connectedChecked": true,
    "failed": [{ "kind": "Postgres", "reason": "PostHog denied access" }]
  }
  ```

  `opened` means the user opened or copied the page, not that they saved it.
  `connected` is true only when PostHog lists a new source of that kind,
  created while the screen was open. `connectedChecked: false` means the
  wizard could not read the source list, so `connected` tells you nothing.
- **`external-data-sources-list`** — the sources the project has. It decides
  which sources were connected only when `connectedChecked` is false.
- **`external-data-sources-wizard`** — the fields a source type needs. Call it
  only when you need a field's caption to word a hint in your report, and
  always pass `source_type`. The unfiltered response describes every source
  and runs to hundreds of KB.

## Guiding tenets

1. **No secret passes through you.** The user enters every credential on
   PostHog's connect page. Never ask for a credential, never read one from a
   file, and never put one in a tool argument. Never invent a host, password,
   or API key.

2. **One `connect_sources` call for every source.** Call it once, with the kind
   of every source in your task input, even a kind the project already has. Do not call it per source, and do not
   call it again after it returns: a skip ends the step.

3. **Write no URL.** The tool never gives you a link. Do not build a connect or
   new-source URL, and do not put one in your report or handoff.

4. **Opening is not connecting.** An opened page is a handoff, not a
   connection. Never claim a source is connected unless `connect_sources`
   marks it `connected`, or, when `connectedChecked` is false,
   `external-data-sources-list` shows it as new.

5. **Change no project code.** This step connects external data. It edits
   nothing in the app.

## Workflow

If your tools have no `connect_sources`, follow the connect step your task
prompt gives instead of this workflow. When your task prompt gives no connect
step of its own, this wizard is too old to connect sources. Do not improvise a
connect step: connect nothing, list every source as left to finish in PostHog,
tell the user to rerun with `npx @posthog/wizard@latest`, and use the `failed`
status below.

1. `[STATUS] Connecting data sources`
2. Call `external-data-sources-list` and note the `id` of every source that
   already exists. You need these only when `connectedChecked` is false.
3. Call `connect_sources` once with the kinds in your task input, in the order
   it lists them. The tool takes at most 12 kinds: past 12, pass the first 12
   and report the rest as left to finish in PostHog.
4. Read the result:
   - **Every kind in `failed`** — no screen was shown, whatever the `outcome`
     says. Connect nothing, and report each kind with its `reason`.
   - **`done`** — the user finished the screen. A kind whose `connected` is
     true is connected. When `connectedChecked` is false, call
     `external-data-sources-list` again instead: a source whose `id` was not
     in the first list is connected. Any other kind is left for the user to
     finish in PostHog.
   - **`skipped`** — the user skipped the screen. A kind whose `connected` is
     true still counts, since a source saved before the skip was connected.
     When `connectedChecked` is false, call `external-data-sources-list` once
     to find them by `id`. Every other kind is skipped by the user.
   - **`unavailable`** — nobody can answer in this run, such as a CI or
     headless run. Connect nothing, and list every source in your report as
     waiting to be connected in PostHog.
   - Any other kind in **`failed`** is skipped with the `reason` the tool
     gives.

## Your report section

Put a finished markdown section in your handoff's `reportSection`. The
reporting step includes it as its own section rather than rewriting it, so
write it for the user. Give it a heading, then one line that counts what you
connected:

- `Connected N of M detected sources.`

Then write one line per source saying which end it reached:

- **connected** — step 4 of the workflow counts it. Say that the first
  sync can take a while, and that the user can turn tables off in the app.
- **left to finish in PostHog** — the user can still connect it from the data
  warehouse in PostHog. Add the hint for the kind below, if one applies.
- **skipped** — say why, in one line: the user skipped, the run could not ask,
  or the tool's failure reason.

Hints for a source left to finish, the top reasons a first attempt fails:

- **The host must be reachable from PostHog's network.** `localhost`,
  `127.0.0.1`, and private hosts (`10.x`, `192.168.x`, `172.16–31.x`) are
  rejected: PostHog connects from its own infrastructure. Managed Postgres
  (Neon, Supabase, RDS behind strict rules) often needs PostHog's egress IPs
  allowlisted first.
- **Supabase** is its own kind. It needs the Session pooler host and the
  database password, not the `anon` or `service_role` key.
- **Scope a database source to one schema, and never sync auth tables.** The
  schema must be the user's own, never `auth` or another internal schema.
- **Many SaaS sources need a specific key type or plan**: **Stripe** a
  restricted key (`rk_live_…`), not `sk_live_…`; **Sentry** an
  internal-integration token, not a DSN; **RevenueCat** a v2 secret key with
  read scopes; **Convex** the Professional plan; **Twilio** an API Key SID and
  Secret, not the account auth token; **Mailchimp** a key with its `-usX`
  suffix. For send-only services such as Resend and Mailgun, the key already in
  the env is usually restricted — the import needs one with read access.

Claim nothing you did not observe. When you connected no source, say so in the
first line and give the reason. For example: `Connected 0 of 5 detected
sources. The user skipped the connect screen, so all 5 are left to finish in
PostHog.` Do not call the step complete, successful, or set up.

## Task status

Pick your `complete_task` status from what you connected. Use only the values
the tool accepts:

- **`done`** — you connected at least one source. Name the connected sources in
  the handoff, and name each source left to finish in PostHog.
- **`not needed`** — you connected no source, and a retry cannot change that.
  Use this when the user skipped, when the outcome was `unavailable`, when
  the user opened pages but saved none, or when every kind failed for a reason
  a retry cannot clear, such as an unknown source kind. Say which reason
  applies.
- **`failed`** — you connected no source because every kind is in `failed`
  with a reason a retry could clear, such as `the request to PostHog failed`,
  or because your tools have no `connect_sources` and your task prompt gives no
  connect step. Put the reasons in the handoff. Never use it for a user who skipped.

## Status

Report progress with `[STATUS]` messages. End with one `[STATUS]` line carrying
the same count as your report section, such as
`Connected 2 of 5 sources; 3 left to finish in PostHog`.
