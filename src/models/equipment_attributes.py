from src.bootstrap import get_settings
from src.sqlite.connect import SqliteDatabase
from src.sqlite.table import Field, Table, uuid_field, uuid_fk_field

EQUIPMENT_CATEGORIES = {
  "ground_vehicle": "Ground vehicle",
  "watercraft": "Watercraft",
  "aircraft": "Aircraft",
}

app_settings = get_settings()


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


def equipment_role_model(
  category: str,
  *,
  extra_fields: dict[str, Field] | None = None,
):
  if category not in EQUIPMENT_CATEGORIES:
    raise ValueError(f"Invalid equipment category: {category!r}")

  table_name = f"{category}_role"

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
    **(extra_fields or {}),
  }

  EquipmentRole = type(
    f"{table_name.title().replace('_', '')}Table",
    (Table,),
    attributes,
  )

  return EquipmentRole


def watercraft_role_model():
  return equipment_role_model(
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

      db.create_table(equipment_function_model(category))
      db.create_table(equipment_role_model(category, extra_fields=extra_fields))
