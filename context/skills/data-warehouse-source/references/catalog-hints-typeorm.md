---
title: Catalog hints recipe for TypeORM
description: "TypeORM recipe for the catalog hints step. It says where TypeORM entities state tables, columns, enums, and comments."
---

# Catalog hints recipe for TypeORM

Use this recipe with `catalog-hints.md`. It tells you where TypeORM code states each fact, and how an entity and a property map to the real table and column names.

## Where entities live

- An entity is a class with the `@Entity()` decorator. Files are often `src/entity/*.ts` or `*.entity.ts`.
- The `entities` option of the `DataSource`, or of `TypeOrmModule.forRoot` in NestJS, lists the entities or the paths to them.
- The `namingStrategy` option of the same configuration changes the default table and column names. Read it before you map any name.

## Table name

- `@Entity("orders")` or `@Entity({ name: "orders" })` sets the table name. `@Entity({ schema: "billing" })` puts the table in the `billing` schema.
- Without a name, the default naming strategy uses the class name in snake_case: `OrderItem` maps to `order_item`.
- A `@ChildEntity()` class shares the table of its parent, which has `@TableInheritance`.

## Column name

- `@Column({ name: "created_at" })` sets the column name. The same `name` option works on `@PrimaryGeneratedColumn`, `@CreateDateColumn`, `@UpdateDateColumn`, and `@DeleteDateColumn`.
- Without a name, the default naming strategy keeps the property name. The property `createdAt` maps to the column `createdAt`.
- A snake_case naming strategy, such as `SnakeNamingStrategy` from `typeorm-naming-strategies`, maps `createdAt` to `created_at`.
- `@ManyToOne` with `@JoinColumn({ name: "customer_id" })` stores the column `customer_id`. Without a `name`, the default naming strategy stores the relation name and the referenced column in camelCase: `customer` maps to `customerId`.
- `@OneToMany` and `@ManyToMany` add no column to this table.

## Enums

- `@Column({ type: "enum", enum: OrderStatus })` stores the TypeScript enum values. A numeric enum stores numbers. A string enum stores strings.
- A numeric enum without explicit values counts from 0 in the order of its members.
- `type: "simple-enum"` stores the values in the same way.

## Comments and other facts

- `comment:` in the options of `@Column`.
- A `/** */` or `//` comment above a property or a class.
- A column `transformer` converts values. For example, `to: (value) => Math.round(value * 100)` means that the database stores cents.

## Soft delete

`@DeleteDateColumn()` marks rows as deleted. TypeORM's `find` methods hide those rows unless the query sets `withDeleted: true`. State that filter in the table description.

## Skip

`migrations/`, seed scripts, `test/`, `*.spec.ts`, `dist/`, and the values in `ormconfig.*` and `.env` files.

## Example

`src/entity/order.entity.ts`:

```ts
import { Column, DeleteDateColumn, Entity, PrimaryGeneratedColumn } from "typeorm";

export enum OrderStatus {
  Paid = 1,
  Refunded = 2,
}

@Entity("orders")
export class Order {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: "enum", enum: OrderStatus })
  status: OrderStatus;

  @Column({ name: "total_cents", comment: "Order total in cents." })
  totalCents: number;

  @DeleteDateColumn({ name: "deleted_at" })
  deletedAt: Date | null;
}
```

The table is `orders`. The columns are `id`, `status`, `total_cents`, and `deleted_at`:

```json
[
  {"table_name": "orders", "column_name": "", "description": "Rows with deleted_at set are deleted. The app's queries hide them by default.", "code_path": "src/entity/order.entity.ts", "code_line": 19, "commit_sha": ""},
  {"table_name": "orders", "column_name": "status", "description": "Order state. 1 is paid, 2 is refunded.", "code_path": "src/entity/order.entity.ts", "code_line": 13, "commit_sha": ""},
  {"table_name": "orders", "column_name": "total_cents", "description": "Order total in cents.", "code_path": "src/entity/order.entity.ts", "code_line": 16, "commit_sha": ""}
]
```
