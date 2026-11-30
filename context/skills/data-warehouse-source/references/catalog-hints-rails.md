---
title: Catalog hints recipe for Rails
description: "Rails recipe for the catalog hints step. It says where Rails Active Record models and db/schema.rb state tables, columns, enums, and comments."
---

# Catalog hints recipe for Rails

Use this recipe with `catalog-hints.md`. It tells you where Rails code states each fact, and how a model and an attribute map to the real table and column names.

## Where models live

- Models are in `app/models/**/*.rb`. A model is a class that extends `ApplicationRecord` or `ActiveRecord::Base`.
- A Rails model does not list its columns. `db/schema.rb` or `db/structure.sql` lists them. These files show the current schema. They are not migration history, so use them for the real table and column names.
- Read the model for meaning. Read the schema file for names.

## Table name

- `self.table_name = "..."` in the model sets the table name.
- Without it, Rails converts the class name to snake_case and makes it plural. `OrderItem` maps to `order_items`. `Person` maps to `people`.
- `config/initializers/inflections.rb` can add plural rules. `pluralize_table_names = false` in the app configuration turns off the plural.
- A module that defines `table_name_prefix`, such as `billing_`, adds that prefix to the tables of its models.
- A subclass of a model, without its own `self.table_name`, shares the table of its parent. The `type` column stores the class name.
- Find the result in `db/schema.rb` as a `create_table "order_items"` line before you use it.

## Column name

- The attribute name is the column name. `t.integer "total_cents"` in `db/schema.rb` is the column `total_cents`.
- `alias_attribute :total, :total_cents` gives a second name to the column `total_cents`. Use the column name.
- `belongs_to :customer` stores the column `customer_id`, or the column that its `foreign_key:` option names. `belongs_to :owner, polymorphic: true` stores `owner_id` and `owner_type`.
- `has_many` and `has_one` add no column to this table.

## Enums

- `enum :status, { pending: 0, paid: 1 }` and the older `enum status: { pending: 0, paid: 1 }` store the integers.
- `enum :status, [:pending, :paid]` stores the position in the list: `0` for `pending` and `1` for `paid`.
- `enum :status, { pending: "pending" }` stores the strings.

## Comments and other facts

- The `comment:` option on `create_table` or on a column line in `db/schema.rb`.
- A `#` comment in the model.
- A `# == Schema Information` block at the top of a model comes from a gem that copies the schema. It gives names and types, not meaning.
- `monetize :total_cents` from the `money-rails` gem stores the amount in the currency's smallest unit, such as cents. A `total_currency` column, when present, stores the currency.

## Soft delete

- `default_scope { where(deleted_at: nil) }` hides rows with `deleted_at` set.
- `acts_as_paranoid` from the `paranoia` gem hides rows with `deleted_at` set.
- `include Discard::Model` from the `discard` gem marks rows with `discarded_at`. It hides them only where the code calls `kept` or adds a default scope.

## Skip

`db/migrate/`, `db/seeds.rb`, `spec/`, `test/`, `test/fixtures/`, `spec/factories/`, and the values in `config/database.yml` and `config/credentials*`.

## Example

`app/models/order.rb`:

```ruby
class Order < ApplicationRecord
  enum :status, { pending: 0, paid: 1, refunded: 2 }
  monetize :total_cents
  default_scope { where(deleted_at: nil) }
end
```

`db/schema.rb` lists `create_table "orders"` with the columns `status`, `total_cents`, and `deleted_at`:

```json
[
  {"table_name": "orders", "column_name": "", "description": "Rows with deleted_at set are deleted. The app's default scope hides them.", "code_path": "app/models/order.rb", "code_line": 4, "commit_sha": ""},
  {"table_name": "orders", "column_name": "status", "description": "Order state. 0 is pending, 1 is paid, 2 is refunded.", "code_path": "app/models/order.rb", "code_line": 2, "commit_sha": ""},
  {"table_name": "orders", "column_name": "total_cents", "description": "Order total in cents.", "code_path": "app/models/order.rb", "code_line": 3, "commit_sha": ""}
]
```
