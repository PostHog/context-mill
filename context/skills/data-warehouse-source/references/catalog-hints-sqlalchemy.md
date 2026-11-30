---
title: Catalog hints recipe for SQLAlchemy
description: "SQLAlchemy recipe for the catalog hints step. It says where SQLAlchemy, Flask-SQLAlchemy, and SQLModel models state tables, columns, enums, and comments."
---

# Catalog hints recipe for SQLAlchemy

Use this recipe with `catalog-hints.md`. It tells you where SQLAlchemy code states each fact, and how a model and an attribute map to the real table and column names. It also covers Flask-SQLAlchemy and SQLModel, which use SQLAlchemy.

## Where models live

- A declarative model is a class that extends a base made with `DeclarativeBase` or `declarative_base()`. In Flask-SQLAlchemy the base is `db.Model`. In SQLModel the class has `table=True`.
- An imperative table is a `Table("orders", metadata, Column(...), ...)` call.
- Search for `__tablename__`, `Table(`, `mapped_column(`, and `Column(` to find them.

## Table name

- `__tablename__ = "orders"` sets the table name.
- The first argument of `Table("orders", metadata, ...)` is the table name. A model with `__table__ = Table(...)` uses that table.
- `__table_args__ = {"schema": "billing"}` puts the table in the `billing` schema.
- A base class can compute `__tablename__` with `@declared_attr`. Read that function to get the name.
- Flask-SQLAlchemy without `__tablename__` uses the class name in snake_case: `OrderItem` maps to `order_item`.
- SQLModel without `__tablename__` uses the class name in lowercase: `OrderItem` maps to `orderitem`.

## Column name

- A string as the first argument sets the column name: `mapped_column("status_code", Integer)` and `Column("status_code", Integer)` store the column `status_code`. The `name=` argument does the same.
- Without a name argument, the column name is the attribute name.
- In SQLModel, `Field(sa_column=Column("status_code", ...))` sets the column name.
- A `relationship()` attribute has no column. The attribute with `ForeignKey("customers.id")` has the column.

## Enums

- A column of SQLAlchemy's `Enum(OrderStatus)` type, with a Python `enum.Enum`, stores each member's name, such as `PAID`. It does not store the member's value.
- `Enum(OrderStatus, values_callable=lambda e: [m.value for m in e])` stores the member values.
- An `Integer` column that the code fills with `OrderStatus.PAID.value` stores the number.

## Comments and other facts

- `comment=` and `doc=` on `Column` or `mapped_column`.
- `"comment"` in `__table_args__` describes the table.
- The class docstring and a `#` comment on or above an attribute.

## Soft delete

SQLAlchemy has no built-in soft delete. A `do_orm_execute` event with `with_loader_criteria`, such as `with_loader_criteria(Order, Order.deleted_at.is_(None))`, hides rows. State that filter in the table description.

## Skip

`alembic/versions/`, `migrations/`, `tests/`, `conftest.py`, factories, seed scripts, and the values in settings and `.env` files.

## Example

`app/models/order.py`:

```python
import enum

from sqlalchemy import Enum, Integer
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class OrderStatus(enum.Enum):
    PAID = 1
    REFUNDED = 2


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[OrderStatus] = mapped_column(Enum(OrderStatus))
    total: Mapped[int] = mapped_column("total_cents", Integer, comment="Order total in cents.")
```

The table is `orders`. The columns are `id`, `status`, and `total_cents`. The `status` column stores the names `PAID` and `REFUNDED`, not the numbers:

```json
[
  {"table_name": "orders", "column_name": "status", "description": "Order state, stored as PAID or REFUNDED.", "code_path": "app/models/order.py", "code_line": 18, "commit_sha": ""},
  {"table_name": "orders", "column_name": "total_cents", "description": "Order total in cents.", "code_path": "app/models/order.py", "code_line": 19, "commit_sha": ""}
]
```
