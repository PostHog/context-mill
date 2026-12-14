---
title: Catalog hints from the project's code
description: Send table and column descriptions from the project's ORM models for a connected database source
---

# Catalog hints from the project's code

After a sync, PostHog's AI sees only the names and types of a table's columns. It guesses what `status = 3` or `amount` means. The project's code often states those facts. This step reads the code and sends the facts to PostHog with `external-data-sources-catalog-hints-create`. PostHog stores them now and applies them after the first sync. A description from code ranks above an AI draft. A canonical source description and a user's edit rank above it.

You read code in this step. You do not change it.

## When to run this step

Run this step once for each source that meets all of these conditions:

- The source exists in PostHog. Either `connect_sources` marks it connected, or `external-data-sources-create` returned success for it. When `connect_sources` has `connectedChecked: false`, the source counts when `external-data-sources-list` lists it.
- Its kind is an app database: `Postgres`, `Supabase`, `MySQL`, `MSSQL`, `CockroachDB`, or `Oracle`.
- `external-data-sources-retrieve` shows its `access_method` as `warehouse`. Skip a `direct` source, because it never syncs, and PostHog applies descriptions and checks joins only after a sync.

Skip every other source. A SaaS source such as `Stripe` has canonical descriptions that are better than descriptions from code. A warehouse such as `Snowflake` or `BigQuery` rarely holds the tables that the project's models define.

Skip the step for all sources in these cases:

- No database source exists in PostHog after the setup.
- The user did not choose the step. Step 1 tells you how to check.
- Your prompt has a `## Catalog hints` section that says `No ORM models or SQL files found. Skip the catalog hints step.`
- The tool is not available. Step 2 tells you how to check.

A skipped step is not a failure of the run. It never changes whether a source counts as connected.

## 1. Read the catalog hints section of your prompt

The setup agent can add this section to your prompt:

```
## Catalog hints
ORM and SQL signals:
- Django
- Prisma
- SQL: db/structure.sql
```

- **Each signal line** names an ORM that the setup agent found, such as `- Django`. Read the recipe for that ORM from the table below. The subagents in step 5 search the whole project for the models. A `- SQL:` line also names a current SQL schema file.
- **`No ORM models or SQL files found. Skip the catalog hints step.`** Skip the step. Write this line in the report: `Found no ORM models in the project, so no code descriptions were sent.`
- **`The user did not choose this step. Skip the catalog hints step.`** Skip the step. Do not read the models, and write nothing about the step in the report.
- **No `## Catalog hints` section.** Nobody asked the user. The step saves text about the user's code in PostHog, so skip it, unless the user asked you for descriptions or joins from the code. When the user asked, find the ORMs yourself with the markers in the table below.

## 2. Check that the tool exists

Run `info external-data-sources-catalog-hints-create` before you read any code. The tool is behind a feature flag, so most projects do not have it yet.

Skip the step for every source when `exec` answers with one of these:

- The tool is unknown.
- The tool "exists, but it is not enabled on this PostHog connection".
- The connection "is missing the required scope(s)".

Do not search for another tool. Do not ask the user to reauthorize. Write this line in the report: `Code descriptions are not available for this project yet.`

When a later `call` of the tool answers in one of these ways, stop the step for every source in the same way.

## 3. Pick the recipe for each ORM

| ORM | Markers | Recipe |
|---|---|---|
| Django | `manage.py`, `django` in the Python dependencies, `from django.db import models` | `references/catalog-hints-django.md` |
| Rails (Active Record) | `rails` or `activerecord` in `Gemfile`, `app/models/`, `db/schema.rb` | `references/catalog-hints-rails.md` |
| Prisma | a `schema.prisma` file or a `prisma/schema/` folder, `prisma` or `@prisma/client` in `package.json` | `references/catalog-hints-prisma.md` |
| SQLAlchemy | `sqlalchemy`, `flask-sqlalchemy`, or `sqlmodel` in the Python dependencies, `__tablename__` | `references/catalog-hints-sqlalchemy.md` |
| TypeORM | `typeorm` in `package.json`, `@Entity(` | `references/catalog-hints-typeorm.md` |
| Drizzle | `drizzle-orm` in `package.json`, `drizzle.config.*`, `pgTable(` or `mysqlTable(` | `references/catalog-hints-drizzle.md` |
| Sequelize | `sequelize` or `sequelize-typescript` in `package.json`, `Model.init(` or `sequelize.define(` | `references/catalog-hints-sequelize.md` |

A project can use more than one ORM. Read only the recipes for the ORMs that you find.

A current SQL schema file, such as `schema.sql` or `db/structure.sql`, is also a source of facts. Its `COMMENT ON TABLE`, `COMMENT ON COLUMN`, and `CHECK (status IN (...))` statements state facts. Its table and column names are the real names. A migration file is history, not the current schema. Do not use it. Never open a SQL file that holds rows, such as a database dump or a seed file. Tell each subagent the same.

When you find no ORM and no SQL schema file, skip the step. Write this line in the report: `Found no ORM models in the project, so no code descriptions were sent.`

## 4. Choose the tables

Find the source `id` in `external-data-sources-list`. Call `external-data-sources-retrieve` with that `id`. Its `schemas` rows are the only list of valid tables. Each row has an `id`, a `name`, and `should_sync`.

1. Keep only the rows with `should_sync: true`. The user chose those tables when they connected the source.
2. Describe at most 50 tables for each source, in listing order.
3. Get the columns of each table that you kept. Call `external-data-schemas-retrieve` with the row's `id`, all calls in one message. Its `available_columns` list holds the column names in `name`. When the list is empty, the source has not reported the columns yet. Give that table no columns in the subagent prompt.

In this step, "the listing" means these rows and their `available_columns`.

## 5. Give the tables to subagents in batches

`[STATUS] Reading models for <label>`

Do not read the models yourself. Subagents find, read, and describe the model of every table that you chose, and they send the descriptions. A subagent can send because it has `call_posthog_tool` or the PostHog `exec` tool. One agent that reads 40 models in a row stops early and skips most of them.

1. Split the tables that you chose into batches of about 10 tables, in the order of step 4.
2. Your next tool calls are the subagent calls: one `dispatch_agent` call for each batch, all in one message, so that they run at the same time. When your subagent tool is named `Agent`, use it.
3. Write each subagent prompt from the template below. A subagent cannot see your prompt or the listing, so its prompt must hold every fact that it needs. List every other source of the project in each prompt, also a source that existed before this run. Call `external-data-sources-list` for the kind and the id of each source. Call `external-data-sources-retrieve` with each id for its table names in `schemas`. Copy each table name exactly, because `Customer` and `customer` are different names.
4. Wait for all the subagents. Collect the saved counts and the table lines from their answers.
5. When a subagent fails or returns no table lines, dispatch its batch one more time.
6. When a subagent had no tool to send with, it returns a JSON array. Send that array yourself under step 7. Send every item, and do not choose a subset.

When you have no subagent tool, do the batches yourself, one batch after the other. Finish every batch before you go to step 7. Reading only the files in your prompt does not finish the step.

Each batch has these steps:

1. Find the model of each table in the batch. Search the whole project, not only the files that a prompt names. Models are often in many folders, such as `app/models/` and `products/*/models/`. Use two searches:
   - Search once for all the table names as strings. A model that sets its own table name states it, such as `db_table = "orders"` in Django or `@@map("orders")` in Prisma. Put every name in one pattern, such as `"(orders|order_items|customers)"`.
   - For the tables that the first search did not find, search once for their model classes. Use the recipe's naming rule to turn each table name into a class name. For Django, drop the app prefix and search without case, such as `class (orderitem|customer)\(` for `shop_orderitem` and `shop_customer`. Django writes the class name in lowercase, so this search finds `class OrderItem(`.
   - A listed name can have a schema prefix, such as `public.orders`. Compare the part after the last dot. Send the table name exactly as the listing gives it.
2. Write down the result before you read any model: one line for each table, with the file of its model or `no model`.
3. Read the model of each table that has a file. Read all of its fields, and the comments, docstrings, and enum classes that the model uses.
4. Keep a model only when more than half of its stored fields map to names in the table's columns. A stored field is a field that has a column. A relation list or a computed property is not a stored field. A matching table name alone is not sufficient. A `User` model in one app can have the same name as a `users` table in a different database.
5. Write the descriptions for each model that you kept, under the rules of step 6.
6. Send the descriptions yourself under step 7, with the source id from your prompt. Use `call_posthog_tool` with the tool `external-data-sources-catalog-hints-create` and the input `{"id": "<source id>", "descriptions": [ ... ]}`. When you have the PostHog `exec` tool, you can use it instead. When you have neither tool, do not send.
7. Find and send the joins of the batch's tables, under "Joins in each batch" below.
8. Answer with one line for each table in the batch: `<table> | <model file, or no model> | <number of descriptions saved, or the reason for none>`. Then write the total `saved` count of descriptions, and the `saved` count of joins. When you did not send, put the descriptions as one JSON array before the lines.

Subagent prompt template:

````text
You find and read ORM models and write column descriptions. Do not change any file.

Read these files first:
- <the path of this file, such as .claude/skills/data-warehouse-source-setup/references/catalog-hints.md>. Do the "Each batch has these steps" list of its step 5, and follow its rules in step 6.
- <the path of each recipe that you read, such as .claude/skills/data-warehouse-source-setup/references/catalog-hints-django.md>.

Source id: <the source id from external-data-sources-list>

Other sources in this project, one on each line: kind | source id | its table names, exactly as PostHog lists them. Write "none" when there is no other source.
- Stripe | <source id> | Customer, Invoice, Subscription

Tables, one on each line: the name exactly as the source lists it | its column names.
- public.shop_order | id, status, amount_cents, customer_id, created_at
- public.shop_customer | id, email, tier, deleted_at

Send the descriptions and the joins yourself, then answer with one line for each table and the saved counts.
````

### Joins in each batch

After the descriptions, look for joins in the models that you kept. Send a join only when the code states it. Each join has one of three origins. Look for all three, also when the project has one schema file and you did not use subagents:

- **`identify`**: the column whose value the code passes to the PostHog `identify` call, such as `posthog.identify(user.distinct_id)`. The target is persons. Search the whole project once for `identify(` to find the call.
- **`vendor_id`**: a column that stores the ID of a record in another source of this project, and the code writes that ID into the column, such as `user.stripe_customer_id = customer.id`. The target is that source's table and its ID column, from the "Other sources" list in your prompt. A column name such as `stripe_customer_id` alone is not sufficient. Find the line that writes it.
- **`orm`**: a column that holds the ID of a row in another table of the same source, when the database does not enforce the relation. Models often do not declare these, so look for them in this order:
  1. List the batch's columns that hold one ID, such as a name that ends in `_id` or `Id`.
  2. Remove each column that has a foreign key in the database, because PostHog reads those from the database. The recipe tells you how the code shows a foreign key.
  3. Remove each column that has a type column beside it, such as `owner_id` with `owner_type`. It points to more than one table.
  4. Search the code once for all the names that are left, in one pattern. Send a join when a relation in the model or a line of code names the other table, such as `User.find(log.user_id)` or `prisma.user.findFirst({ where: { id: log.userId } })`. A column name alone is not sufficient.
  5. Skip an ID that another company's service made, such as an AI response ID. It matches no table of the app.

Send the joins with `call_posthog_tool`, the tool `data-catalog-join-candidates-create`, and an input of this shape:

```text
{"source_id": "<source id>", "candidates": [
  {"table_name": "public.shop_order", "column_name": "customer_id", "target_kind": "table", "target_source_id": "<source id>", "target_table_name": "public.shop_customer", "target_column_name": "id", "origin": "orm"},
  {"table_name": "public.shop_customer", "column_name": "distinct_id", "target_kind": "persons", "origin": "identify"}
]}
```

- Name each table and column exactly as the listing gives it. A join inside the same source uses the source id from your prompt as `target_source_id`.
- A join to persons has no target source, table or column.
- A 400 answer stores nothing and names each refused `candidates[i]` with the reason. Remove those items, and send the rest one more time.
- When the tool is not available, skip the joins. A skipped join step does not change the descriptions.
- PostHog checks each join against the synced data before it shows the join as a proposal. A person accepts or rejects each proposal.

Before you send a JSON array that a subagent returned, check each item. It has the three keys of step 6. Its `table_name` is in the listing. Its `column_name` is empty or is in that table's `available_columns`. Remove an item that fails. When two items describe the same table and column, remove the later item.

## 6. Write the descriptions

Each description is one item of this exact shape:

```json
{"table_name": "public.orders", "column_name": "status", "description": "Order state. 1 is paid, 2 is refunded."}
```

- **`table_name`**: the name exactly as the listing gives it.
- **`column_name`**: the real column name exactly as `available_columns` gives it. This is often not the ORM field name. A camelCase field such as `createdAt` often maps to a snake_case column such as `created_at`. The recipe tells you how to find the real name. An empty string describes the whole table.
- **`description`**: 1 or 2 sentences, 500 characters at most.

Follow these rules for each description:

- **Write only what the code states.** Do not guess from a name. When the code states nothing about a column except its name and type, send no description for that column.
- **Keep the strength of a rule that the code states.** Use the code's own words for counts and conditions, such as `exactly one`, `at most one`, `required`, or `unique`. Do not change `exactly one` to `at most one`.
- **State enum values as the database stores them.** An integer enum stores the number, not the label. For an integer enum, write `1 is paid, 2 is refunded`, not `PAID or REFUNDED`. A string enum stores its value, and that value can differ from the label. The recipe tells you which value each ORM stores.
- **State units.** When the code states a unit, such as cents, seconds, or a currency column, put the unit in the description.
- **State soft-delete filters.** When the code hides rows by default, describe the filter in the table description. For example: `Rows with deleted_at set are deleted. The app's default query hides them.`
- **Do not describe joins.** Do not write which table or column a foreign key points to, such as `orders.customer_id = customers.id`. Describe a foreign key column only when the code states a different fact about it.
- **Do not repeat the type.** A description such as `A text column.` adds no fact. Send none.
- **Never copy values from `.env` files, fixtures, seed data, or test data.** Never put a host, a password, a token, a key, or a connection string in a description. PostHog refuses text that looks like a credential.
- **Skip code that does not define the current schema.** Skip tests, fixtures, factories, seed scripts, migration history, generated code, `node_modules`, `vendor`, and build output. Skip dead code, such as commented-out models and models in a folder that the app does not load.
- **Send the fixed shape only.** Each item has the three keys above and no other keys. Write no other text in the tool call.

## 7. Send the descriptions

Call the tool with the source `id` from `external-data-sources-list` and the `descriptions` array. Follow the schema that `info` returned. For example:

```text
exec({ "command": "call external-data-sources-catalog-hints-create {\"id\": \"<source id>\", \"descriptions\": [ ... ]}" })
```

- Send every description that you wrote, or every item that passed the check in step 5. Do not choose a subset, merge items, or shorten a description.
- Send the items of each batch in a separate call. A call holds at most 500 descriptions.
- A success response is `{"saved": N}`. Add `N` to the count for this source.

When the tool answers with a 400 error, it stored nothing from that call. The error detail names each refused item as `descriptions[i]` with a reason:

- **The table is not in this source.** Remove the item.
- **The column is not in the table.** Use the column name from `available_columns` when the item used the ORM field name. Otherwise remove the item.
- **An earlier item describes the same table and column.** Remove the later item.
- **The text looks like a credential.** Remove the item.

The detail lists at most 20 refused items. Before you send the call again, check every remaining item against the listing. Send the corrected call one more time. Never send it a third time. When the second call also fails, count the items that it held as refused.

Stop the step for this source when the tool answers with any other error. One example is a 400 error that names no `descriptions[i]` item, such as the limit of 5000 descriptions for each source. Another example is a 429 error for too many calls. Write the error in the report.

`[STATUS] Sent <N> code descriptions for <label>`

## 8. Report the result

Report only what the tool saved. The count for a source is the sum of `saved` over its successful calls, from the subagents' answers and your own calls. Separate the count into column descriptions and table descriptions, from the items in those calls.

For each source, also add a coverage line from the table lines that the subagents returned in step 5, such as `Postgres: checked 41 synced tables, found a model for 39, and described 31.` A table counts as described when the tool saved at least one description for it.

Add a join line for each source when the subagents saved joins, such as `Postgres: sent 12 joins from the code. PostHog checks them after the tables sync, and a person reviews each one.`

Add one line for each database source to the report and to the `complete_task` handoff. Examples:

- `Postgres: 42 column descriptions and 6 table descriptions from the code apply after the first sync.`
- `Postgres: 38 column descriptions from the code apply after the first sync. PostHog refused 4 descriptions. The setup agent dropped them and sent the rest.`
- `Postgres: described 50 of 120 synced tables. The step stops at 50 tables for each source.`
- `Postgres: PostHog saved no code descriptions. <reason>`
- `Code descriptions are not available for this project yet.`
- `Found no ORM models in the project, so no code descriptions were sent.`

A description applies only to a column that syncs. Do not say that descriptions are already visible in PostHog.
