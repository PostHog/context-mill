---
title: Catalog hints recipe for Sequelize
description: "Sequelize recipe for the catalog hints step. It says where Sequelize models state tables, columns, enums, and comments."
---

# Catalog hints recipe for Sequelize

Use this recipe with `catalog-hints.md`. It tells you where Sequelize code states each fact, and how a model and an attribute map to the real table and column names.

## Where models live

- A model is a `Model.init(attributes, options)` call, a `sequelize.define("Order", attributes, options)` call, or a `sequelize-typescript` class with `@Table`.
- Projects made with `sequelize-cli` keep models in `models/` and load them in `models/index.js`.
- The `define` option of `new Sequelize(...)` sets defaults for every model, such as `underscored` and `freezeTableName`. Read it before you map any name.

## Table name

- The `tableName` option sets the table name. In `sequelize-typescript`, `@Table({ tableName: "orders" })` does the same.
- Without `tableName`, Sequelize makes the model name plural and keeps its case. The model `Order` maps to the table `Orders`.
- `freezeTableName: true` uses the model name without a change. The model `Order` maps to `Order`.
- `underscored: true` makes the plural name snake_case. The model `OrderItem` maps to `order_items`.

## Column name

- The `field` option on an attribute sets the column name: `totalCents: { type: DataTypes.INTEGER, field: "total_cents" }`.
- Without `field`, the column name is the attribute name. `underscored: true` makes it snake_case: `createdAt` maps to `created_at`.
- With `timestamps` on, which is the default, Sequelize adds `createdAt` and `updatedAt`. With `underscored: true`, they are `created_at` and `updated_at`.
- `belongsTo(Customer, { foreignKey: "customer_id" })` stores the column `customer_id`. Without a `foreignKey` option, find the column in `available_columns`. Do not guess the default name.
- In `sequelize-typescript`, `@ForeignKey(() => Customer)` on an attribute, or the name in `@BelongsTo(() => Customer, "customerId")`, names that column.
- A model does not prove that the database has the foreign key, because most projects make their tables with migrations. Search `migrations/` once for `FOREIGN KEY` and `references`, and read only the matches. A column has a foreign key only when a match names it for its table. A relation in the model without such a match is a join to send. Without a `migrations/` folder, the project makes its tables from the models, and each association has a foreign key unless it sets `constraints: false`.
- `hasMany` and `belongsToMany` add no column to this table.

## Enums

- `DataTypes.ENUM("pending", "paid")`, and `type: DataTypes.ENUM` with `values: ["pending", "paid"]`, store the strings.
- An `INTEGER` column that the code fills from a constant map stores the numbers of that map.

## Comments and other facts

- `comment:` on an attribute.
- A `/** */` or `//` comment on or above an attribute.
- A getter that converts the stored value. For example, `get() { return this.getDataValue("total") / 100; }` means that the database stores cents.

## Soft delete

`paranoid: true` adds `deletedAt`, or `deleted_at` with `underscored: true`. Queries hide rows with that column set, unless a query sets `paranoid: false`. State that filter in the table description.

## Skip

`migrations/` for everything except the foreign key search, `seeders/`, tests, and the values in `config/config.json`, `config/config.js`, and `.env` files. Those files often hold database passwords.

## Example

`models/order.js`:

```js
const { DataTypes, Model } = require("sequelize");

class Order extends Model {}

Order.init(
  {
    status: { type: DataTypes.ENUM("pending", "paid", "refunded"), allowNull: false },
    totalCents: { type: DataTypes.INTEGER, field: "total_cents", comment: "Order total in cents." },
  },
  { sequelize, tableName: "orders", paranoid: true, underscored: true },
);
```

The table is `orders`. The columns are `id`, `status`, `total_cents`, `created_at`, `updated_at`, and `deleted_at`:

```json
[
  {"table_name": "orders", "column_name": "", "description": "Rows with deleted_at set are deleted. The app's queries hide them by default."},
  {"table_name": "orders", "column_name": "status", "description": "Order state, stored as pending, paid, or refunded."},
  {"table_name": "orders", "column_name": "total_cents", "description": "Order total in cents."}
]
```
