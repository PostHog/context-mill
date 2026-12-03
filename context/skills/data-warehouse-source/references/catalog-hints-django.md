---
title: Catalog hints recipe for Django
description: "Django recipe for the catalog hints step. It says where Django models state tables, columns, choices, and comments."
---

# Catalog hints recipe for Django

Use this recipe with `catalog-hints.md`. It tells you where Django code states each fact, and how a model and a field map to the real table and column names.

## Where models live

- Models are in `<app>/models.py`, or in a `<app>/models/` package that imports them in `__init__.py`.
- A model is a class that extends `models.Model`, or extends a project base class that extends it.
- `INSTALLED_APPS` in the settings module lists the apps. An app that is not in this list has no tables.

## Table name

- `Meta.db_table` sets the table name.
- Without `db_table`, the name is `<app_label>_<model name in lowercase>`. Django adds no underscore between words. `OrderItem` in the app `shop` maps to `shop_orderitem`.
- The app label is `AppConfig.label` when the app's `apps.py` sets it. Otherwise it is the last part of the app's module path: `apps.shop` gives `shop`. `Meta.app_label` on the model overrides both.
- An abstract model (`Meta.abstract = True`) has no table. Its fields are columns in the table of each child model.
- A proxy model (`Meta.proxy = True`) has no table. It uses the table of its parent.
- A child of a concrete model has its own table with its own fields, and a `<parent>_ptr_id` column.
- A model with `Meta.managed = False` still maps to a real table. Keep it.

## Column name

- `db_column=` sets the column name.
- Without `db_column`, the column name is the field name.
- A `ForeignKey` or `OneToOneField` named `customer` stores the column `customer_id`. It has a foreign key in the database, unless it sets `db_constraint=False`. A plain `IntegerField` or `UUIDField` that holds an ID, such as `customer_id = models.IntegerField()`, has none.
- A `ManyToManyField` has no column in this table. Skip it.

## Enums and choices

- `choices=` on a field lists the allowed values.
- In an `IntegerChoices` class, `PAID = 1, "Paid"` stores `1`. The label `Paid` is not stored.
- In a `TextChoices` class, `PAID = "paid", "Paid"` stores `paid`.
- In a list of pairs, such as `[(1, "Paid"), (2, "Refunded")]`, the first item of each pair is stored.

## Comments and other facts

- `help_text=`, `verbose_name=`, and `db_comment=` on a field.
- `Meta.db_table_comment` and the model's docstring describe the table.
- A `#` comment on or above a field.

## Soft delete

- The first manager on the model, or the one that `Meta.default_manager_name` names, is the default manager. When its `get_queryset()` filters rows, such as `filter(deleted_at__isnull=True)`, state that filter in the table description.
- A base class from a soft-delete library also hides rows. Read the library base class name and the column it uses from the model.

## Skip

`migrations/`, `tests/`, `fixtures/`, `factories.py`, `conftest.py`, and the values in `settings.py`.

## Example

`shop/models.py`:

```python
from django.db import models


class Order(models.Model):
    class Status(models.IntegerChoices):
        PAID = 1, "Paid"
        REFUNDED = 2, "Refunded"

    status = models.IntegerField(choices=Status.choices)
    total = models.IntegerField(help_text="Order total in cents.")
    customer = models.ForeignKey("Customer", on_delete=models.PROTECT)
```

The table is `shop_order`. The columns are `status`, `total`, and `customer_id`. The code states facts for two of them:

```json
[
  {"table_name": "shop_order", "column_name": "status", "description": "Order state. 1 is paid, 2 is refunded."},
  {"table_name": "shop_order", "column_name": "total", "description": "Order total in cents."}
]
```
