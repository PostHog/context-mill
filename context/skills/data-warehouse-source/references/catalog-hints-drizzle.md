---
title: Catalog hints recipe for Drizzle
description: "Drizzle recipe for the catalog hints step. It says where Drizzle schema files state tables, columns, enums, and comments."
---

# Catalog hints recipe for Drizzle

Use this recipe with `catalog-hints.md`. It tells you where Drizzle code states each fact, and how a table and a column map to the real names.

## Where tables live

- The `schema` option in `drizzle.config.*` points at the schema files, such as `src/db/schema.ts`.
- A table is a `pgTable(...)` or `mysqlTable(...)` call.

## Table name

- The first string argument is the table name. `export const orderItems = pgTable("order_items", { ... })` maps to the table `order_items`. The variable name is not the table name.
- `pgSchema("billing").table("invoices", { ... })` puts the table `invoices` in the `billing` schema.
- A table function made with `pgTableCreator` or `mysqlTableCreator` can change the name. ``pgTableCreator((name) => `shop_${name}`)`` maps `"orders"` to `shop_orders`.

## Column name

- The first string argument of a column builder is the column name. `createdAt: timestamp("created_at")` maps to the column `created_at`.
- A builder without a name, such as `createdAt: timestamp()`, uses the object key, `createdAt`. When the code sets `casing: "snake_case"` in the `drizzle(...)` call or in `drizzle.config.*`, the column is `created_at`.
- `.references(() => customers.id)` marks a foreign key column. A `relations(...)` call adds no column.

## Enums

- `pgEnum("order_status", ["pending", "paid"])` and `mysqlEnum("status", ["pending", "paid"])` store the strings.
- `text("status", { enum: ["pending", "paid"] })` stores the strings.
- An `integer` column that the code fills from a constant map stores the numbers of that map.

## Comments and other facts

- A `/** */` or `//` comment on or above a column or a table.

## Soft delete

Drizzle has no default filter. State a soft-delete filter only when one shared helper adds it to every query of the table, such as `isNull(orders.deletedAt)`.

## Skip

The migrations folder that the `out` option of `drizzle.config.*` names, often `drizzle/`, with its `meta/` snapshots. Also seed scripts, tests, and the values in `.env` files.

## Example

`src/db/schema.ts`:

```ts
import { integer, pgEnum, pgTable, serial } from "drizzle-orm/pg-core";

export const orderStatus = pgEnum("order_status", ["pending", "paid", "refunded"]);

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  status: orderStatus("status").notNull(),
  // Order total in cents.
  totalCents: integer("total_cents").notNull(),
});
```

The table is `orders`. The columns are `id`, `status`, and `total_cents`:

```json
[
  {"table_name": "orders", "column_name": "status", "description": "Order state, stored as pending, paid, or refunded.", "code_path": "src/db/schema.ts", "code_line": 3, "commit_sha": ""},
  {"table_name": "orders", "column_name": "total_cents", "description": "Order total in cents.", "code_path": "src/db/schema.ts", "code_line": 8, "commit_sha": ""}
]
```
