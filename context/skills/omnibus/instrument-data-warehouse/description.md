# Connect data warehouse sources to PostHog

Use this skill to connect the tools a project already uses to PostHog's data warehouse: its databases (Postgres, MySQL, Supabase, Snowflake, BigQuery, and more) and the services it calls (Stripe, Hubspot, Salesforce, Zendesk, Shopify, and more). PostHog syncs their tables into the warehouse, where they can be queried and joined with product analytics.

This skill connects sources in PostHog. It does not change the project's code.

## Reference files

{references}

`sources.md` explains sync methods and the IP addresses PostHog connects from. Each source page lists the credentials that source needs, the plan or key type it requires, and the tables it syncs. Read the page for a source before you connect it.

## Tools

Use the PostHog MCP server when it is connected. Otherwise use the `hog` CLI: `hog api call <tool> '<json input>'` calls the same tools, `hog api call <tool> -` reads the input from stdin, and `hog api schema <tool>` shows the input a tool takes.

- **`external-data-sources-wizard`** returns the fields each source type needs. Always pass `source_type` with the kinds you need, such as `"Postgres,Stripe"`. The unfiltered response describes every source and is hundreds of KB.
- **`data-warehouse-source-connect-link`** returns a `connect_url` for one `source_type`. The page behind it shows that source's connection form. The user signs in with OAuth or enters the credentials there, and PostHog stores them encrypted. The page does not create the source.
- **`data-warehouse-stored-credentials-list`** lists the credentials the user stored through that page, newest first, filtered by `source_type`. It returns a `credential_id` and expiry for each, never the secrets.
- **`data-warehouse-source-setup`** creates a source in one call from `{"credential_id": "<uuid>"}` in `payload`. It finds every table, turns them all on with default sync settings, and registers a webhook where the source supports one.
- **`external-data-sources-create`** creates a source with the tables and sync types you pick in `payload.schemas`. Its `payload` also takes a `credential_id`. Use it when the user wants only some tables.
- **`external-data-sources-db-schema`** checks credentials and lists the tables a source can sync, with the incremental fields each offers.

## Guiding rules

1. **The connect link is the default.** It keeps every secret out of the conversation, and it handles OAuth sources too. Never ask the user to paste a secret into the chat.
2. **Never print a secret.** Never write a password, API key, or token into a message, a summary, a file, or a command line. Name the key, never its value.
3. **Stored credentials are single-use and personal.** Each one works for one setup or update, expires 24 hours after the user stores it, and is visible only to the PostHog user who filled in the page. That must be the user this session is logged in as. A failed call does not use the credential up.
4. **Connect only what the user picked.** Connect nothing they didn't agree to.
5. **`source_type` is the PostHog kind.** Use the exact name `external-data-sources-wizard` returns, such as `Postgres`, `Stripe`, or `Hubspot`. Display names can differ from it. The connect link and the stored credential must use the same kind, or setup fails with `credential_source_type_mismatch`.
6. **Report what you created, not what you attempted.** A link the user hasn't finished is a handoff, not a connected source.

## Instructions

Follow these steps IN ORDER:

STEP 1: Find the project's sources.
  - Look for database drivers and ORMs in the dependency files (`pg`, `mysql2`, `prisma`, `drizzle-orm`, `psycopg`, `sqlalchemy`, `@supabase/supabase-js`, `mongodb`, `@google-cloud/bigquery`, `snowflake-sdk`), and for SDKs of services such as `stripe`, `@hubspot/api-client`, `jsforce`, `node-zendesk`, `@shopify/shopify-api`, and `resend`.
  - Look at the names of the keys in env files and env templates, such as `DATABASE_URL`, `SUPABASE_URL`, and `STRIPE_SECRET_KEY`. Read key names only. Don't print the values.
  - Call `external-data-sources-wizard` with the kinds you found to confirm PostHog supports each one.
  - Check which sources the project already has in PostHog with `external-data-sources-list`, and skip those.
  - If you find no source, tell the user so, and that they can connect one later from the data warehouse in PostHog. Stop here.

STEP 2: Agree the list with the user.
  - Show the sources you found and what each would sync. Ask which to connect.
  - Check the source pages for requirements the user should know before they open a link. Common ones:
    - PostHog connects from its own servers, so a database on `localhost` or a private network address never works. Some managed databases also need PostHog's IP addresses allowed first, which `sources.md` lists.
    - **Supabase** is its own kind, `Supabase`, not `Postgres`. It needs the Session pooler host, not the project URL, and the database password, not an API key.
    - **Stripe** connects with a restricted API key or OAuth. A restricted key needs the read permissions the Stripe page lists, plus Write on Webhooks for real-time sync.
    - Some services need a specific key type or plan, which their page names.

STEP 3: Send a connect link for each source the user picked.
  - Call `data-warehouse-source-connect-link` with `source_type` set to the kind. Send the user the `connect_url` it returns, and say what to have ready, such as a restricted Stripe key or a Hubspot login.
  - You can send the links for several sources at once. Then wait until the user says they have finished the pages.

STEP 4: Create each source from its stored credential.
  - Call `data-warehouse-stored-credentials-list` with the `source_type`, and take the newest `credential_id`. If there is none, the user hasn't finished that page, or finished it while logged in as someone else. Ask them to check, and send a new link if theirs expired.
  - For a source with a small fixed set of tables, such as Stripe or Zendesk, call `data-warehouse-source-setup` with `source_type` and `payload: {"credential_id": "<uuid>"}`.
  - For a database, `data-warehouse-source-setup` turns on every table, which can be costly on a large one. Call `external-data-sources-db-schema` with the same `credential_id` to list the tables, which does not use the credential up. Ask the user which tables to sync, then call `external-data-sources-create` with the `credential_id` and those tables in `payload.schemas`. Use `incremental` sync on the field the schema call suggests where one exists, and `full_refresh` otherwise.
  - If the response has a `webhook` with `pending_inputs`, ask the user for those values and submit them with `external-data-sources-update-webhook-inputs-create`.
  - A failed call returns a `message` and, for most causes, a `code`. On `credential_expired` or `credential_not_found`, send a new connect link. On anything else, tell the user the message and go on to the next source.

STEP 5: Fall back when the connect link can't be used.
  - If the connect link tool fails, or the user asks you to use credentials they already gave you, you may create a source from those credentials instead. This also covers credentials in the project's environment, but only after the user agrees to use them, and only for a host PostHog can reach. A development `.env` usually points at `localhost` or test data, so confirm which environment each one belongs to.
  - Ask `external-data-sources-wizard` for the kind's fields and pass exactly those in `payload`. Never guess or invent a value. With `hog api call`, pass the input on stdin with `-`, never on the command line.
  - OAuth sources have no fallback here: they always go through a page. When the connect link can't be used, give the user the new-source page in PostHog instead:
    `<PostHog app host>/project/<project ID>/data-warehouse/new-source?kind=<kind>`
  - The app host is where the user logs in, such as `https://us.posthog.com` or `https://eu.posthog.com`, not the ingestion host. Take it and the project ID from the tool or CLI which started this setup. If you have no project ID, call the PostHog MCP server's `projects-get` tool, or ask the user.

STEP 6: Report.
  - Start with one line that counts what you created: `Connected N of M sources in PostHog.` Count a source only when a setup or create call succeeded.
  - List the connected sources and the tables each syncs, then any source still waiting on the user with its link, then any source you skipped and why.
  - When you connected none, say so in that first line and give the reason. Don't describe the run as complete or set up.
  - Tell the user the first sync can take a while, and that the synced tables appear in the data warehouse in PostHog, where they can query them with SQL.

## Key principles

- **Connect link first**: Credentials go through PostHog's page, not the conversation.
- **No secrets in the output**: Never print, log, or write a credential value.
- **Consent first**: Connect only the sources the user picked.
- **No code changes**: This skill changes PostHog, not the project.
