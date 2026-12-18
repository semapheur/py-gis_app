from src.bootstrap import get_settings
from src.sqlite.connect import SqliteDatabase
from src.sqlite.table import Field, Table, uuid_field, uuid_fk_field

EQUIPMENT_CATEGORIES = {
  "ground_vehicle": "Ground vehicle",
  "watercraft": "Watercraft",
  "aircraft": "Aircraft",
}

app_settings = get_settings()


def equipment_kind_model(category: str):
  table_name = f"{category}_kind"

  class EquipmentKind(Table):
    _table_name = table_name
    id = uuid_field(True, False)
    parent = uuid_field(False, True)
    name = Field(str, unique=True, nullable=False)
    short_name = Field(str, nullable=True)
    description = Field(str, nullable=True)

  EquipmentKind.__name__ = f"{table_name.title().replace('_', '')}Table"

  return EquipmentKind


def equipment_function_model(
  category: str,
  *,
  extra_fields: dict[str, Field] | None = None,
):
  if category not in EQUIPMENT_CATEGORIES:
    raise ValueError(f"Invalid equipment category: {category!r}")

  table_name = f"{category}_function"

  attributes = {
    "_table_name": table_name,
    "id": uuid_field(True, False),
    "kind": uuid_fk_field(
      f"{category}_kind",
      "id",
      False,
      True,
      on_delete="NO ACTION",
      on_update="CASCADE",
    ),
    "name": Field(str, unique=True, nullable=False),
    "description": Field(str, nullable=True),
    **(extra_fields or {}),
  }

  EquipmentFunction = type(
    f"{table_name.title().replace('_', '')}Table",
    (Table,),
    attributes,
  )

  return EquipmentFunction


def watercraft_function_model():
  return equipment_function_model(
    "watercraft",
    extra_fields={
      "designator": Field(str, nullable=False),
    },
  )


def create_equipment_attribute_tables():
  with SqliteDatabase(app_settings.EQUIPMENT_DB) as db:
    for category in EQUIPMENT_CATEGORIES:
      extra_fields = (
        {
          "designator": Field(str, unique=True, nullable=False),
        }
        if category == "watercraft"
        else {
          "short_name": Field(str, nullable=True),
        }
      )

      db.create_table(equipment_kind_model(category))
      db.create_table(equipment_function_model(category, extra_fields=extra_fields))
