# Connect PostHog data warehouse sources

Use this skill to connect the databases and services a project already uses to PostHog's data warehouse, so their data can be queried next to product analytics. Use it when the user wants data from Stripe, Hubspot, their own database, or another tool in PostHog. Credentials go through PostHog's connect link page, never through the conversation. This skill changes PostHog, not the project's code.

Connected tables sit next to the project's events. The user can query them with SQL and join them to events and persons, build revenue analytics from Stripe and other billing tools, sync their columns onto person properties, and chart them on dashboards.

Supported sources: Postgres, MySQL, Supabase, Neon, Snowflake, BigQuery, Redshift, MongoDB, ClickHouse, Convex, Amazon S3, Stripe, Chargebee, Paddle, Polar, RevenueCat, Hubspot, Salesforce, Attio, Zendesk, Intercom, Shopify, WooCommerce, GitHub, Linear, Sentry, Google Ads, Meta Ads, Klaviyo, Mailchimp, Resend, Twilio, and more.

## Reference files

{references}

`sources.md` lists every source, then explains sync methods and the IP addresses PostHog connects from, from its "Where synced rows are written" section onward. Read only that part. Each source reference lists the credentials that source needs, the plan or key type it requires, and the tables it syncs. Read the one for a source before you connect it.

## API tools

{{> mcp-tool-calling}}

The hog CLI takes the same tool names: `hog api info <tool>`, then `hog api call <tool> '<json input>'`, or `-` to read the input from stdin.

- `external-data-sources-wizard`: the fields each source type needs. Always pass `source_type`, such as `"Postgres,Stripe"`. The unfiltered response is hundreds of KB.
- `external-data-sources-list`: the sources the project already has.
- `data-warehouse-source-connect-link`: a `connect_url` for one `source_type`. On that page the user signs in with OAuth or enters credentials, and PostHog stores them encrypted. The page doesn't create the source.
- `data-warehouse-stored-credentials-list`: the credentials the user stored, newest first, with a `credential_id` each, never the secrets.
- `data-warehouse-source-setup`: creates a source from `payload: {"credential_id": "<uuid>"}`, with every table turned on and a webhook where the source supports one.
- `external-data-sources-db-schema`: lists a source's tables and their incremental fields. Takes the same `credential_id` without using it up.
- `external-data-sources-create`: creates a source with the tables you pick in `payload.schemas`. Its `payload` also takes a `credential_id`.
- `external-data-sources-update-webhook-inputs-create`: sends the webhook values a new source still needs.

A stored credential works for one setup, expires 24 hours after the user stores it, and is visible only to the PostHog user who filled in the page, so that must be the user this session is logged in as. A failed call doesn't use it up. `source_type` is the exact kind `external-data-sources-wizard` returns, such as `Hubspot`, and the link, the credential, and the setup call must use the same one.

## Instructions

{{> skills-and-tools}}

Follow these steps IN ORDER:

STEP 1: Analyze the codebase and detect the sources.
  - Look for database drivers and ORMs in the dependency files (`pg`, `mysql2`, `prisma`, `psycopg`, `sqlalchemy`, `@supabase/supabase-js`, `mongodb`, `snowflake-sdk`), and for service SDKs such as `stripe`, `@hubspot/api-client`, `jsforce`, and `@shopify/shopify-api`.
  - Look at the names of the keys in env files, such as `DATABASE_URL` and `STRIPE_SECRET_KEY`. Read key names only, never the values.
  - Call `external-data-sources-wizard` for the kinds you found and `external-data-sources-list` at the same time. Skip kinds PostHog doesn't support and sources the project already has.
  - If you find no source, tell the user they can connect one later from the data warehouse in PostHog, and stop.

STEP 2: Agree the list with the user.
  - Show the sources you found and what each would sync. Ask which to connect, and connect nothing else.
  - Tell the user about requirements from the source references before they open a link:
    - PostHog connects from its own servers, so a database on `localhost` or a private network never works. Some managed databases need PostHog's IP addresses allowed first.
    - **Supabase** is its own kind, `Supabase`. It needs the Session pooler host and the database password, not an API key.
    - **Stripe** takes a restricted API key or OAuth. A restricted key needs the read permissions its reference lists, plus Write on Webhooks for real-time sync.

STEP 3: Send a connect link for each source.
  - Call `data-warehouse-source-connect-link` with the kind, send the user the `connect_url`, and say what to have ready, such as a restricted Stripe key or a Hubspot login.
  - Send the links for several sources at once, then wait until the user says they finished.

STEP 4: Create each source from its stored credential.
  - Take the newest `credential_id` from `data-warehouse-stored-credentials-list` for the kind. If there is none, the user hasn't finished that page or used another PostHog login. Ask them to check, and send a new link if theirs expired.
  - For a source with a small fixed set of tables, such as Stripe or Zendesk, call `data-warehouse-source-setup` with the `credential_id`.
  - For a database, setup would sync every table, which can be costly. List the tables with `external-data-sources-db-schema`, ask which to sync, then call `external-data-sources-create` with those tables. Use `incremental` sync on the suggested field where one exists, and `full_refresh` otherwise.
  - If the response has a `webhook` with `pending_inputs`, ask the user for those values and send them with `external-data-sources-update-webhook-inputs-create`.
  - On `credential_expired` or `credential_not_found`, send a new link. On any other error, tell the user its `message` and go on to the next source.

STEP 5: Fall back when the connect link can't be used.
  - If the link tool fails, or the user asks you to use credentials they already gave, create the source from those with the fields `external-data-sources-wizard` lists. Credentials in the project's environment count only after the user agrees, and only for a host PostHog can reach. A development `.env` usually points at `localhost` or test data.
  - With `hog api call`, pass credentials on stdin with `-`, never on the command line.
  - OAuth sources always go through a page. When the link can't be used, give the user `<PostHog app host>/project/<project ID>/data-warehouse/new-source?kind=<kind>`. The app host is where the user logs in, such as `https://us.posthog.com`. Take it and the project ID from the tool or CLI which started this setup, or from the PostHog MCP server's `projects-get` tool.

STEP 6: Report.
  - Start with one line that counts what you created: `Connected N of M sources in PostHog.` Count a source only when a setup or create call succeeded. When you connected none, give the reason, and don't describe the run as complete.
  - List the connected sources and their tables, then each source still waiting on the user with its link, then any source you skipped and why.
  - Tell the user the first sync can take a while, and that the tables then appear in the data warehouse, where they can query them with SQL.
  - Offer the next step for what the user wants, and load its skill once a source is connected: `querying-posthog-data` to query the tables, `modeling-revenue-metrics` for revenue from a billing source, `adding-warehouse-person-properties` for person properties, or `building-a-dashboard` for a dashboard.

## Key principles

- **Connect link first**: Credentials go through PostHog's page. Never ask the user to paste a secret into the chat.
- **No secrets in the output**: Never print, log, or write a password, API key, or token. Name the key, never its value.
- **Consent first**: Connect only the sources the user picked.
- **Report what you created**: A link the user hasn't finished is a handoff, not a connected source.
