---
title: Catalog hints recipe for Prisma
description: "Prisma recipe for the catalog hints step. It says where a Prisma schema states tables, columns, enums, and comments."
---

# Catalog hints recipe for Prisma

Use this recipe with `catalog-hints.md`. It tells you where a Prisma schema states each fact, and how a model and a field map to the real table and column names.

## Where models live

- Models are `model Order { ... }` blocks in `prisma/schema.prisma`.
- A schema can also be a folder of `.prisma` files, such as `prisma/schema/`. The `schema` key under `prisma` in `package.json`, or in `prisma.config.ts`, can point at another path.

## Table name

- `@@map("orders")` in the model sets the table name.
- Without `@@map`, the table name is the model name exactly. Prisma does not change the case or make the name plural. The model `Order` maps to the table `Order`.
- `@@schema("billing")` puts the table in the `billing` schema.

## Column name

- `@map("created_at")` on a field sets the column name.
- Without `@map`, the column name is the field name exactly. The field `createdAt` maps to the column `createdAt`.
- A relation field, such as `customer Customer @relation(fields: [customerId], references: [id])`, has no column. The scalar field in `fields`, here `customerId`, has the column.
- That relation has a foreign key in the database, unless the `datasource` block sets `relationMode = "prisma"`. An ID field that no `@relation` names has no foreign key, such as `userId Int?` on an audit log.

## Enums

- An `enum OrderStatus { PAID REFUNDED }` block lists the values.
- The database stores the value name, such as `PAID`. `@map("paid")` on a value changes the stored value to `paid`.

## Comments and other facts

- A `///` comment above a model or a field. Prisma keeps these comments in the schema.
- A `///` comment that only names a code type, such as `/// [RateLimits] @zod.custom.use(ZRateLimits)`, states no meaning. Read that type and describe what the column holds, or send no description.
- A `//` comment on or above a field.

## Soft delete

Prisma has no built-in soft delete. Find the file that calls `new PrismaClient()`. A client extension (`$extends` with a `query` block) or a middleware (`$use`) that adds a filter such as `deletedAt: null` hides rows. State that filter in the table description.

## Skip

`prisma/migrations/`, `prisma/seed.*`, generated client code in `node_modules/`, and models or fields marked `@@ignore` or `@ignore`.

## Example

`prisma/schema.prisma`:

```prisma
/// One order that a customer placed.
model Order {
  id         Int         @id @default(autoincrement())
  /// Order total in cents.
  total      Int
  status     OrderStatus
  customerId Int         @map("customer_id")

  @@map("orders")
}

enum OrderStatus {
  PAID
  REFUNDED
}
```

The table is `orders`. The columns are `id`, `total`, `status`, and `customer_id`:

```json
[
  {"table_name": "orders", "column_name": "", "description": "One order that a customer placed."},
  {"table_name": "orders", "column_name": "total", "description": "Order total in cents."},
  {"table_name": "orders", "column_name": "status", "description": "Order state, stored as PAID or REFUNDED."}
]
```
