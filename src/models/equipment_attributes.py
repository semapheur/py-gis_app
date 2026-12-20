import json
from typing import Literal

from src.bootstrap import get_settings
from src.sqlite.connect import SqliteDatabase
from src.sqlite.query_builder import SelectQuery
from src.sqlite.table import Field, SqliteValue, Table, uuid_field, uuid_fk_field

app_settings = get_settings()

EQUIPMENT_CATEGORIES = {
  "ground_vehicle": "Ground vehicle",
  "watercraft": "Watercraft",
  "aircraft": "Aircraft",
}

EQUIPMENT_ATTRIBUTES = ("function", "role")

EQUIPMENT_ATTRIBUTE_TABLES = tuple(
  f"{category}_{attribute}"
  for category in EQUIPMENT_CATEGORIES
  for attribute in EQUIPMENT_ATTRIBUTES
)


def valid_equipment_attribute_table(table: str):
  category, separator, attribute = table.rpartition("_")

  if not (
    bool(separator)
    and category in EQUIPMENT_CATEGORIES
    and attribute in EQUIPMENT_ATTRIBUTES
  ):
    raise ValueError(f"Invalid equipment attribute table: {table}")

  return category, attribute


def get_equipment_attribute_tables():
  return [
    {"name": f"{name}_{attribute}", "label": f"{label} {attribute}"}
    for name, label in EQUIPMENT_CATEGORIES.items()
    for attribute in EQUIPMENT_ATTRIBUTES
  ]


def equipment_function_model(category: str):
  table_name = f"{category}_function"

  class EquipmentFunction(Table):
    _table_name = table_name
    id = uuid_field(True, False)
    parent = uuid_field(False, True)
    name = Field(str, unique=True, nullable=False)
    short_name = Field(str, nullable=True)
    description = Field(str, nullable=True)

  EquipmentFunction.__name__ = f"{table_name.title().replace('_', '')}Table"

  return EquipmentFunction


def equipment_role_model(category: str):
  if category not in EQUIPMENT_CATEGORIES:
    raise ValueError(f"Invalid equipment category: {category!r}")

  table_name = f"{category}_role"

  short_field = (
    {
      "designator": Field(str, unique=True, nullable=False),
    }
    if category == "watercraft"
    else {
      "short_name": Field(str, nullable=True),
    }
  )

  attributes = {
    "_table_name": table_name,
    "id": uuid_field(True, False),
    "function": uuid_fk_field(
      f"{category}_function",
      "id",
      False,
      True,
      on_delete="NO ACTION",
      on_update="CASCADE",
    ),
    "name": Field(str, unique=True, nullable=False),
    "description": Field(str, nullable=True),
    **short_field,
  }

  return type(
    f"{table_name.title().replace('_', '')}Table",
    (Table,),
    attributes,
  )


def create_equipment_attribute_tables():
  with SqliteDatabase(app_settings.EQUIPMENT_DB) as db:
    for category in EQUIPMENT_CATEGORIES:
      db.create_table(equipment_function_model(category))
      db.create_table(equipment_role_model(category))


def build_query(table: str, category: str, attribute: Literal["function", "role"]):
  reference_column = "parent" if attribute == "function" else "function"
  reference_table = table if attribute == "function" else f"{category}_function"
  short_column = (
    "designator" if category == "watercraft" and attribute == "role" else "short_name"
  )

  return (
    SelectQuery()
    .select(
      "uuid_blob_to_str(id) AS id",
      f"json_object('value', uuid_blob_to_str({reference_column}), 'label', (SELECT r.name FROM {reference_table} AS r WHERE r.id = {table}.{reference_column})) AS {reference_column}",
      "name",
      short_column,
      "description",
    )
    .from_(table)
    .order_by("name")
  )


def parse_selected_attributes(
  category: str, attribute: str, records: list[dict[str, SqliteValue]]
):
  parent_key = "parent" if attribute == "function" else "function"
  short_column = (
    "designator" if category == "watercraft" and attribute == "role" else "short_name"
  )

  return [
    {
      "id": record["id"],
      parent_key: json.loads(record[parent_key]),
      "name": record["name"],
      short_column: record[short_column],
      "description": record["type"],
    }
    for record in records
  ]


def get_equipment_attribute_data(table: str):
  category, attribute = valid_equipment_attribute_table(table)

  query = build_query(table, category, attribute)
  with SqliteDatabase(app_settings.EQUIPMENT_DB) as db:
    records = db.select_records(query)

  return parse_selected_attributes(category, attribute, records)


def search_equipment_attribute_parent(table: str, search_query: str):
  category, attribute = valid_equipment_attribute_table(table)
  short_column = (
    "designator" if category == "watercraft" and attribute == "role" else "short_name"
  )

  query = (
    SelectQuery()
    .select(
      "uuid_blob_to_str(id) AS value",
      f"name || ' (' || {short_column} || ')'  AS label",
    )
    .from_(table)
    .where("name LIKE ?", f"%{search_query}%")
  )

  model = (
    equipment_function_model(category)
    if attribute == "function"
    else equipment_role_model(category)
  )

  with SqliteDatabase(app_settings.EQUIPMENT_DB) as db:
    return db.select_model_records(model, query, True)
