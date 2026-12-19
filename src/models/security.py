import json
import uuid
from typing import Literal, TypedDict, cast

from src.bootstrap import get_settings
from src.sqlite.connect import SqliteDatabase
from src.sqlite.query_builder import SelectQuery, UpdateQuery, build_junction_array_sql
from src.sqlite.table import (
  Field,
  SqliteValue,
  Table,
  uuid_field,
  uuid_list_junction_model,
)
from src.sqlite.validator import min_value, one_of

type PartnerType = Literal["country", "group"]

SECURITY_TABLES = ("classification", "keyword", "partner")

app_settings = get_settings()


class ClassificationTable(Table):
  _table_name = "classification"

  id = uuid_field(True, False)
  name = Field(str, nullable=False)
  short_name = Field(str, nullable=False)
  level = Field(int, unique=True, nullable=False, validators=[min_value(0)])
  ordering = Field(int, nullable=False)


class KeywordTable(Table):
  _table_name = "keyword"

  id = uuid_field(True, False)
  name = Field(str, nullable=False)
  short_name = Field(str, nullable=False)
  ordering = Field(int, nullable=False)


class PartnerTable(Table):
  _table_name = "partner"

  id = uuid_field(True, False)
  name = Field(str, nullable=False)
  short_name = Field(str, nullable=False)
  type = Field(str, nullable=False, validators=[one_of("country", "group")])


member_junction = uuid_list_junction_model(PartnerTable, "members")


def create_security_tables():
  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.create_table(ClassificationTable)
    db.create_table(KeywordTable)
    db.create_table(PartnerTable)
    db.create_table(member_junction)
    db.create_table_indexes(member_junction)


def get_security_attribute_tables():
  return [{"name": t, "label": t.capitalize()} for t in SECURITY_TABLES]


def validate_security_table(table: str):
  if table not in SECURITY_TABLES:
    raise ValueError(f"Invalid attribute table: {table}")


def parse_member_uuids(payload: PartnerInsert | PartnerUpdate) -> list[uuid.UUID]:
  if payload["type"] == "country":
    return []
  return list({uuid.UUID(m["value"]) for m in payload["members"]})


def select_security_query(table: str):
  if table == "classification":
    return (
      SelectQuery()
      .select("uuid_blob_to_str(id) AS id", "name", "short_name", "level", "ordering")
      .from_("classification")
    )

  if table == "keyword":
    return (
      SelectQuery()
      .select("uuid_blob_to_str(id) AS id", "name", "short_name", "ordering")
      .from_("keyword")
    )

  if table == "partner":
    array_sql = build_junction_array_sql(
      "partner_members", "partner", "name", "partner"
    )
    return (
      SelectQuery()
      .select(
        "uuid_blob_to_str(id) AS id",
        "name",
        "short_name",
        "type",
        f"({array_sql}) AS members",
      )
      .from_("partner")
    )

  raise ValueError(f"Invalid security table: {table}")


def parse_selected_members(records: list[dict[str, SqliteValue]]):
  return [
    {
      "id": record["id"],
      "name": record["name"],
      "short_name": record["short_name"],
      "type": record["type"],
      "members": [
        {"value": m["id"], "label": m["label"]}
        for m in json.loads(record["members"])
      ]
      if isinstance(record["members"], str) and record["members"] != "[]"
      else [],
    }
    for record in records
  ]


def get_security_data(table: str):
  validate_security_table(table)
  query = select_security_query(table)

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    records = db.select_records(query)

  if table != "partner":
    return records

  return parse_selected_members(records)


def get_security_options(table: str):
  validate_security_table(table)
  query = (
    SelectQuery()
    .select(
      "uuid_blob_to_str(id) AS value", "name || ' (' || short_name || ')' as label"
    )
    .from_(table)
  )

  if table == "partner":
    query = query.order_by("short_name")
  else:
    query = query.order_by("ordering")

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    return db.select_records(query)


def get_next_ordering(table: str) -> int:
  query = (
    SelectQuery().select("COALESCE(MAX(ordering) + 1, 0) AS ordering").from_(table)
  )
  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    records = db.select_records(query)

  value = records[0]["ordering"]
  if not isinstance(value, (int, float, str)):
    raise ValueError(f"Invalid ordering value for {table}: {value!r}")
  return int(value)


class ClassificationInsert(TypedDict):
  name: str
  short_name: str
  level: int
  ordering: int | None


def insert_classification(payload: ClassificationInsert):
  new_id = uuid.uuid4()
  ordering = payload.get("ordering")

  if ordering is None:
    ordering = get_next_ordering("classification")

  record = {
    "id": new_id,
    "name": payload["name"],
    "short_name": payload["short_name"],
    "level": payload["level"],
    "ordering": ordering,
  }

  table_row = ClassificationTable.from_dict(record)

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.insert_models([table_row])

  return {
    "id": str(new_id),
    "name": payload["name"],
    "short_name": payload["short_name"],
    "level": payload["level"],
    "ordering": ordering,
  }


class KeywordInsert(TypedDict):
  name: str
  short_name: str
  ordering: int | None


def insert_keyword(payload: KeywordInsert):

  new_id = uuid.uuid4()
  ordering = payload.get("ordering")

  if ordering is None:
    ordering = get_next_ordering("keyword")

  record = {
    "id": new_id,
    "name": payload["name"],
    "short_name": payload["short_name"],
    "ordering": ordering,
  }

  table_row = KeywordTable.from_dict(record)

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.insert_models([table_row])

  return {
    "id": str(new_id),
    "name": payload["name"],
    "short_name": payload["short_name"],
    "ordering": ordering,
  }


class MemberValue(TypedDict):
  value: str
  label: str


class PartnerInsert(TypedDict):
  id: str
  name: str
  short_name: str
  type: PartnerType
  members: list[MemberValue]


def insert_partner(payload: PartnerInsert):
  new_id = uuid.uuid4()

  partner_type = payload["type"]

  record = {
    "id": new_id,
    "name": payload["name"],
    "short_name": payload["short_name"],
    "type": partner_type,
  }

  members = parse_member_uuids(payload)
  table_row = PartnerTable.from_dict(record)

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.insert_models([table_row])

    if members:
      db.set_uuid_list(member_junction, new_id, members)

  return {
    "id": str(new_id),
    "name": payload["name"],
    "short_name": payload["short_name"],
    "type": partner_type,
    "members": [m["label"] for m in payload["members"]],
  }


type SecurityInsert = ClassificationInsert | KeywordInsert | PartnerInsert


def insert_security(table_name: str, payload: SecurityInsert):
  if table_name == "classification":
    return insert_classification(cast(ClassificationInsert, payload))

  elif table_name == "keyword":
    return insert_keyword(cast(KeywordInsert, payload))

  elif table_name == "partner":
    return insert_partner(cast(PartnerInsert, payload))

  raise ValueError(f"No such security table exists: {table_name}")


class ClassificationUpdate(TypedDict):
  id: str
  name: str
  short_name: str
  level: int
  ordering: int | None


def update_classification(payload: ClassificationUpdate):
  update_id = uuid.UUID(payload["id"])
  ordering = payload.get("ordering")

  if ordering is None:
    ordering = get_next_ordering("classification")

  update_fields = {
    "id": update_id,
    "name": payload["name"],
    "short_name": payload["short_name"],
    "level": payload["level"],
    "ordering": ordering,
  }

  table_row = ClassificationTable.from_dict(update_fields)
  update_query = UpdateQuery().set_excluded("name", "short_name", "level", "ordering")

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.insert_models([table_row], "id", update_query)

  return {
    "id": payload["id"],
    "name": payload["name"],
    "short_name": payload["short_name"],
    "level": payload["level"],
    "ordering": ordering,
  }


class KeywordUpdate(TypedDict):
  id: str
  name: str
  short_name: str
  ordering: int | None


def update_keyword(payload: KeywordUpdate):
  update_id = uuid.UUID(payload["id"])
  ordering = payload.get("ordering")

  if ordering is None:
    ordering = get_next_ordering("keyword")

  update_fields = {
    "id": update_id,
    "name": payload["name"],
    "short_name": payload["short_name"],
    "ordering": ordering,
  }

  table_row = KeywordTable.from_dict(update_fields)
  update_query = UpdateQuery().set_excluded("name", "short_name", "ordering")

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.insert_models([table_row], "id", update_query)

  return {
    "id": payload["id"],
    "name": payload["name"],
    "short_name": payload["short_name"],
    "ordering": ordering,
  }


class PartnerUpdate(TypedDict):
  id: str
  name: str
  short_name: str
  type: PartnerType
  members: list[MemberValue]


def update_partner(payload: PartnerUpdate):
  update_id = uuid.UUID(payload["id"])

  partner_type = payload["type"]

  update_fields = {
    "id": update_id,
    "name": payload["name"],
    "short_name": payload["short_name"],
    "type": partner_type,
  }

  table_row = PartnerTable.from_dict(update_fields)
  update_query = UpdateQuery().set_excluded("name", "short_name", "type")

  members = parse_member_uuids(payload)

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    db.insert_models([table_row], "id", update_query)
    db.set_uuid_list(member_junction, update_id, members)

  return {
    "id": payload["id"],
    "name": payload["name"],
    "short_name": payload["short_name"],
    "type": partner_type,
    "members": payload["members"],
  }


type SecurityUpdate = ClassificationUpdate | KeywordUpdate | PartnerUpdate


def update_security(table_name: str, payload: SecurityUpdate):
  if table_name == "classification":
    return update_classification(cast(ClassificationUpdate, payload))

  elif table_name == "keyword":
    return update_keyword(cast(KeywordUpdate, payload))

  elif table_name == "partner":
    return update_partner(cast(PartnerUpdate, payload))

  raise ValueError(f"No such security table exists: {table_name}")


def search_partner(search_query: str, country_only: bool = False):
  query = (
    SelectQuery()
    .select(
      "uuid_blob_to_str(p.id) AS value",
      "p.name || ' (' || p.short_name || ')'  AS label",
    )
    .from_(f"{PartnerTable.table_name()} p")
    .where("p.name LIKE ?", f"%{search_query}%")
  )

  if country_only:
    query = query.where("p.type = 'country'")

  with SqliteDatabase(app_settings.ATTRIBUTE_DB) as db:
    return db.select_model_records(PartnerTable, query, True)
