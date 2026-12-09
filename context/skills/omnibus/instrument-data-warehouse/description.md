# Connect PostHog data warehouse sources

Use this skill to connect the databases and services a project already uses to PostHog's data warehouse, so their data can be queried next to product analytics. Use it when the user wants data from Stripe, Hubspot, their own database, or another tool in PostHog. Credentials go through PostHog's connect link page, never through the conversation. This skill changes PostHog, not the project's code.

Connected tables sit next to the project's events. The user can query them with SQL and join them to events and persons, build revenue analytics from Stripe and other billing tools, and chart them on dashboards.

Supported sources: Postgres, MySQL, Supabase, Neon, Snowflake, BigQuery, Redshift, MongoDB, ClickHouse, Convex, Amazon S3, Stripe, Chargebee, Paddle, Polar, RevenueCat, Hubspot, Salesforce, Attio, Zendesk, Intercom, Shopify, WooCommerce, GitHub, Linear, Sentry, Google Ads, Meta Ads, Klaviyo, Mailchimp, Resend, Twilio, and more.

## Reference files

{references}

`sources.md` lists every source, then explains sync methods and the IP addresses PostHog connects from, from its "Where synced rows are written" section onward. Read only that part. Each source reference lists the credentials that source needs, the plan or key type it requires, and the tables it syncs. Read the one for a source before you connect it.

## API tools

{{> mcp-tool-calling}}

- `external-data-sources-wizard`: the fields each source type needs. Always pass `source_type`, such as `"Postgres,Stripe"`. The unfiltered response is hundreds of KB.
- `external-data-sources-list`: the sources the project has.
- `data-warehouse-source-connect-link`: a `connect_url` for one `source_type`, and an `index_url` that lists every source type. On that page the user signs in with OAuth or enters the connection details, and PostHog checks them against a live connection. Its response also carries `instructions` for a page that only stores the details; skip them, since the `&return_to=index` you add makes the page create the source.

The connect page creates the source, so this skill calls no tool that creates or edits one: not `external-data-sources-create`, `external-data-sources-db-schema`, `data-warehouse-source-setup`, `external-data-sources-check-cdc-prerequisites-create`, `external-data-sources-partial-update` or `external-data-sources-update-webhook-inputs-create`. `source_type` is the exact kind `external-data-sources-wizard` returns, such as `Hubspot`.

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
    - A database source syncs the tables in the schema the user picks on the page, so they should pick their own schema and turn off tables they don't need.

STEP 3: Send every connect link at once.
  - For each source, call `data-warehouse-source-connect-link` with the kind and append `&return_to=index` to the `connect_url`; with that parameter the page creates the source when the user saves it.
  - Send the user every link in one message, with what to have ready for each, such as a restricted Stripe key or a Hubspot login, and the `index_url` as the place to connect several in a row. Then wait until the user says they finished.
  - Never ask the user to paste a password, key, token or connection string into the conversation, and never put one in a tool argument or a command line. When a user offers one, send them the link instead.
  - When the link tool fails, give the user `<PostHog app host>/project/<project ID>/data-warehouse/new-source?kind=<kind>`. The app host is where the user logs in, such as `https://us.posthog.com`. Take it and the project ID from the tool or CLI which started this setup, or from the PostHog MCP server's `projects-get` tool.

STEP 4: Check what was created.
  - Call `external-data-sources-list` again. A source is connected when its kind appears there and did not in STEP 1.
  - For a source still missing, ask the user whether they saved the page while logged in to this PostHog project, and send a new link if theirs stopped working.

STEP 5: Report.
  - Start with one line that counts what you created: `Connected N of M sources in PostHog.` Count a source only when it appears in `external-data-sources-list`. When you connected none, give the reason, and don't describe the run as complete.
  - List the connected sources, then each source still waiting on the user with its link, then any source you skipped and why.
  - Tell the user the first sync can take a while, and that the tables then appear in the data warehouse, where they can query them with SQL.
  - Offer the next step for what the user wants, and load its skill once a source is connected: `querying-posthog-data` to query the tables, `modeling-revenue-metrics` for revenue from a billing source, or `building-a-dashboard` for a dashboard.

## Key principles

- **Connect link only**: Connection details go through PostHog's page. Never ask the user to paste a secret into the chat.
- **No secrets in the output**: Never print, log, or write a password, API key, or token. Name the key, never its value.
- **Consent first**: Connect only the sources the user picked.
- **Report what you created**: A link the user hasn't finished is a handoff, not a connected source.
