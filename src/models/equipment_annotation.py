import json
import re
import uuid
from dataclasses import dataclass
from sqlite3 import Row
from typing import Literal, TypedDict, cast

from src.bootstrap import get_settings
from src.hashing import encode_sha256_to_b64
from src.sqlite.connect import SqliteDatabase
from src.sqlite.query_builder import (
  DeleteQuery,
  SelectQuery,
  UnionQuery,
  UpdateQuery,
  build_junction_array_sql,
)
from src.sqlite.table import (
  Field,
  GeometryField,
  Table,
  datetime_field,
  hash_field,
  uuid_field,
  uuid_fk_field,
  uuid_list_junction_model,
)

app_settings = get_settings()

EquipmentGeometry = Literal["POINT", "POLYGON"]

SINGLE_ATTRIBUTE_TABLES = {
  "confidence": "observation_confidence",
  "affiliation": "affiliation",
  "status": "equipment_status",
  "visibility": "equipment_visibility",
  "configuration": "equipment_configuration",
}
MULTI_ATTRIBUTE_FIELDS = ("modification", "camouflage", "alternatives")
NUMERIC_FIELDS = ("heading", "elevation", "speed")


@dataclass
class AnnotationModels:
  annotation: type[Table]
  junctions: dict[str, type[Table]]


def single_attribute_table(field: str):
  if field == "affiliation":
    return field

  if field == "confidence":
    "observation_confidence"

  return f"equipment_{field}"


def equipment_annotation_models(geometry_type: EquipmentGeometry) -> AnnotationModels:
  table_name = f"equipment_{geometry_type.lower()}"

  class EquipmentAnnotation(Table):
    _table_name = table_name
    id = uuid_field(True, False)
    image = hash_field(False)
    geometry = GeometryField(str, geometry_type=geometry_type)
    equipment = uuid_field(False, False)
    confidence = uuid_fk_field(
      "observation_confidence", "id", False, False, "NO ACTION", "RESTRICT"
    )
    affiliation = uuid_fk_field(
      "affiliation", "id", False, False, "NO ACTION", "RESTRICT"
    )
    status = uuid_fk_field(
      "equipment_status", "id", False, False, "NO ACTION", "RESTRICT"
    )
    visibility = uuid_fk_field(
      "equipment_visibility", "id", False, False, "NO ACTION", "RESTRICT"
    )
    configuration = uuid_field(False, False)
    heading_deg = Field(float)
    elevation_deg = Field(float)
    speed_mps = Field(float)
    created_by_user_id = Field(str)
    modified_by_user_id = Field(str)
    created_at_timestamp = datetime_field(False)
    modified_at_timestamp = datetime_field(True)

  EquipmentAnnotation.__name__ = f"{table_name.title().replace('_', '')}Table"

  junctions = {
    field: uuid_list_junction_model(EquipmentAnnotation, field)
    for field in MULTI_ATTRIBUTE_FIELDS
  }

  return AnnotationModels(EquipmentAnnotation, junctions)


def create_equipment_annotation_tables():
  geometries = ("POINT", "POLYGON")
  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    for g in geometries:
      models = equipment_annotation_models(g)

      db.create_table(models.annotation)
      for junction in models.junctions.values():
        db.create_table(junction)
        db.create_table_indexes(junction)


class AnnotationUpdate(TypedDict):
  type: Literal["activity", "equipment"]
  data: dict[str, int | str | None]


def update_annotations(payloads: list[AnnotationUpdate]):
  wkt_pattern = re.compile(
    r"^(?:SRID=\d+;)?(POINT|POLYGON|MULTIPOLYGON)", re.IGNORECASE
  )

  upsert_models: dict[str, list[Table]] = {"equipment": [], "activity": []}
  list_writes: list[tuple[AnnotationModels, uuid.UUID, dict[str, list[uuid.UUID]]]] = []

  update_query = UpdateQuery().set_excluded(
    "geometry",
    "equipment",
    *SINGLE_ATTRIBUTE_TABLES,
    "heading_deg",
    "speed_mps",
    "modified_by_user_id",
    "modified_at_timestamp",
  )

  for payload in payloads:
    annotation_type = payload.get("type")

    if annotation_type not in upsert_models:
      raise ValueError(f"Invalid annotation type: {annotation_type}")

    data = payload.get("data")
    if data is None:
      raise ValueError("Missing annotation data")

    geometry_wkt = data.get("geometry", "")
    match = wkt_pattern.search(geometry_wkt)
    if match is None:
      raise ValueError(f"Invalid WKT: {geometry_wkt}")

    geometry = match.group(1).upper()
    models = equipment_annotation_models(cast(EquipmentGeometry, geometry))
    upsert_models[annotation_type].append(models.annotation.from_dict(data, True))

    parent_id = uuid.UUID(data["id"])
    field_ids = {
      field: [uuid.UUID(u) for u in data.get(field) or []]
      for field in MULTI_ATTRIBUTE_FIELDS
    }
    list_writes.append((models, parent_id, field_ids))

  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    for models_list in upsert_models.values():
      if not models_list:
        continue

      db.insert_models(models_list, "id", update_query)

    for models, parent_id, field_ids in list_writes:
      for field, ids in field_ids.items():
        db.set_uuid_list(models.junctions[field], parent_id, ids)


def delete_annotations(payload: dict[str, list[str]]):
  supported_keys = {"equipment": {"point", "polygon"}, "activity": {"multipolygon"}}

  def parse_key(key: str) -> tuple[str, str]:
    try:
      annotation_type, geometry = key.split("_", 1)

    except ValueError:
      raise ValueError(f"Invalid payload key format: {key}")

    if annotation_type not in supported_keys:
      raise ValueError(f"Unsupported annotation type: {annotation_type}")

    if geometry not in supported_keys[annotation_type]:
      raise ValueError(f"Unsupported geometry type for '{annotation_type}': {geometry}")

    return annotation_type, geometry

  def resolve_model(annotation_type: str, geometry: str):
    if annotation_type == "equipment":
      return equipment_annotation_models(geometry).annotation

    if annotation_type == "activity":
      raise NotImplementedError("Annotation deletion not implemented for activity")

    raise RuntimeError(f"Invalid annotation type: {annotation_type}")

  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    for key, ids in payload.items():
      annotation_type, geometry = parse_key(key)
      model = resolve_model(annotation_type, geometry)
      uuids = [uuid.UUID(u) for u in ids]
      db.delete_by_ids(model, uuids)


def get_equipment_annotations_by_image(image_id: bytes):

  def map_row(row: Row) -> dict:
    r = dict(row)
    data = {
      field: {"id": r[f"{field}_id"], "label": r[f"{field}_label"]}
      for field in ("equipment", *SINGLE_ATTRIBUTE_TABLES)
    }

    for field in MULTI_ATTRIBUTE_FIELDS:
      data[field] = json.loads(r[field])

    for field in NUMERIC_FIELDS:
      data[field] = r[field]

    return {
      "id": r["id"],
      "geometry": json.loads(r["geometry"]),
      "label": r["label"],
      "data": data,
      "metadata": {
        "created_by_user_id": r["created_by_user_id"],
        "modified_by_user_id": r["modified_by_user_id"],
        "created_at_timestamp": r["created_at_timestamp"],
        "modified_at_timestamp": r["modified_at_timestamp"],
      },
    }

  def build_subquery(geometry: EquipmentGeometry):
    table = f"equipment_{geometry.lower()}"

    select_fields = [
      "uuid_blob_to_str(a.id) AS id",
      "AsGeoJSON(a.geometry) AS geometry",
      "e.equipment.display_name || '\n' || observation_confidence.name  AS label",
      "uuid_blob_to_str(a.equipment) AS equipment_id",
      "e.equipment.display_name AS equipment_label",
    ]

    query = (
      SelectQuery()
      .from_(f"{table} a")
      .inner_join("e.equipment", "e.equipment.id = a.equipment")
    )

    for field, attribute_table in SINGLE_ATTRIBUTE_TABLES.items():
      select_fields += [
        f"uuid_blob_to_str({field}) AS {field}_id",
        f"{attribute_table}.name AS {field}_label",
      ]
      query = query.inner_join(
        f"{attribute_table}", f"{attribute_table}.id = a.{field}"
      )

    for field in MULTI_ATTRIBUTE_FIELDS:
      ref_table = "e.equipment" if field == "alternatives" else f"a.equipment_{field}"
      ref_column = "display_name" if field == "alternatives" else "name"
      array_sql = build_junction_array_sql(
        f"{table}_{field}", ref_table, ref_column, "a"
      )
      select_fields.append(f"({array_sql}) AS {field}")

    select_fields += [
      "a.heading_deg AS heading",
      "a.elevation_deg AS elevation",
      "a.speed_mps AS speed",
      "a.created_by_user_id AS created_by_user_id",
      "a.modified_by_user_id AS modified_by_user_id",
      "a.created_at_timestamp AS created_at_timestamp",
      "a.modified_at_timestamp AS modified_at_timestamp",
    ]

    return query.select(*select_fields).where("a.image = ?", image_id)

  geometries = ["POINT", "POLYGON"]
  subqueries = [build_subquery(g) for g in geometries]
  select_sql, params = UnionQuery(*subqueries).build()

  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    db.conn.row_factory = Row
    cursor = db.conn.cursor()

    try:
      cursor.execute(f"ATTACH DATABASE '{app_settings.EQUIPMENT_DB}' AS e")

      return [map_row(r) for r in cursor.execute(select_sql, params)]
    finally:
      cursor.execute("DETACH DATABASE e")


class GhostSearch(TypedDict):
  polygon_wkt: str
  datetime_collected: int
  future: bool


def get_annotation_ghosts(payload: GhostSearch):
  polygon_wkt = payload["polygon_wkt"]
  datetime = payload["datetime_collected"]
  future = payload["future"]

  return get_annotation_ghosts_by_geometry(polygon_wkt, datetime, future)


class GhostResult(TypedDict):
  image_id: str
  datetime: int
  annotations: list[dict]


def get_annotation_ghosts_by_geometry(
  polygon_wkt: str, datetime: int, future: bool
) -> list[GhostResult]:
  ghost_data: dict[str, GhostResult] = {}

  def map_row(row: Row):
    r = dict(row)

    image_id = encode_sha256_to_b64(r["image"])

    ghost_result = ghost_data.setdefault(
      image_id,
      GhostResult(image_id=image_id, datetime=r["datetime"], annotations=[]),
    )

    attribute_data = {
      field: {"id": r[f"{field}_id"], "label": r[f"{field}_label"]}
      for field in ("equipment", *SINGLE_ATTRIBUTE_TABLES)
    }

    for field in MULTI_ATTRIBUTE_FIELDS:
      attribute_data[field] = json.loads(r[field])

    for field in NUMERIC_FIELDS:
      attribute_data[field] = r[field]

    ghost_result["annotations"].append(
      {
        "id": r["id"],
        "geometry": json.loads(r["geometry"]),
        "label": r["label"],
        "data": attribute_data,
      }
    )

  def build_subquery(geometry: EquipmentGeometry):
    table = f"equipment_{geometry.lower()}"

    select_fields = [
      "uuid_blob_to_str(a.id) AS id",
      "a.image AS image",
      "i.images.datetime_collected AS datetime",
      "AsGeoJSON(e.geometry) AS geometry",
      "e.equipment.display_name || '\n' || observation_confidence.name AS label",
      "uuid_blob_to_str(e.equipment) AS equipment_id",
      "e.equipment.display_name AS equipment_label",
    ]

    query = (
      SelectQuery()
      .select(*select_fields)
      .from_(f"{table} a")
      .cross_join("poly")
      .inner_join("i.images", "i.images.id = a.image")
      .inner_join("e.equipment", "e.equipment.id = a.equipment")
    )

    for field, attribute_table in SINGLE_ATTRIBUTE_TABLES.items():
      select_fields += [
        f"uuid_blob_to_str(a.{field}) AS {field}_id",
        f"{attribute_table}.name AS {field}_label",
      ]
      query = query.inner_join(
        f"{attribute_table}", f"{attribute_table}.id = a.{field}"
      )

    for field in MULTI_ATTRIBUTE_FIELDS:
      ref_table = "e.equipment" if field == "alternatives" else f"a.equipment_{field}"
      ref_column = "display_name" if field == "alternatives" else "name"
      array_sql = build_junction_array_sql(
        f"{table}_{field}", ref_table, ref_column, "a"
      )
      select_fields.append(f"({array_sql}) AS {field}")

    select_fields += [
      "a.heading_deg AS heading",
      "a.elevation_deg AS elevation",
      "a.speed_mps AS speed",
    ]

    return query.where(f"i.images.datetime_collected {date_op} ?", datetime).where(
      "ST_Intersects(a.geometry, poly.geom)"
    )

  date_op = ">" if future else "<"

  attach_statements = (
    ("i", app_settings.INDEX_DB),
    ("e", app_settings.EQUIPMENT_DB),
  )

  polygon_cte = (
    SelectQuery()
    .select("geom", "ST_Area(geom) AS area")
    .from_("(SELECT ST_GeomFromText(?, 4326) AS geom) AS tmp", polygon_wkt)
  )

  geometries: tuple[EquipmentGeometry, ...] = ("POINT", "POLYGON")
  subqueries = [build_subquery(g) for g in geometries]
  select_sql, params = UnionQuery(*subqueries, cte=polygon_cte, cte_name="poly").build()

  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    db.conn.row_factory = Row
    cursor = db.conn.cursor()

    attached: list[str] = []
    try:
      for alias, attach_db in attach_statements:
        cursor.execute(f"ATTACH DATABASE '{attach_db}' AS {alias}")
        attached.append(alias)

      for r in cursor.execute(select_sql, params):
        map_row(r)

      return sorted(ghost_data.values(), key=lambda d: d["datetime"])

    finally:
      for alias in reversed(attached):
        cursor.execute(f"DETACH DATABASE {alias}")


class AnnotationConvert(TypedDict):
  id: str
  geometry: str
  modified_by_user_id: str
  modified_at_timestamp: int


class AnnotationConvertBatch(TypedDict):
  conversions: list[AnnotationConvert]


class ConvertParams(TypedDict):
  id: bytes
  geometry: str
  modified_by_user_id: str
  modified_at_timestamp: int


class AnnotationConvertError(Exception):
  def __init__(self, id: str, reason: str):
    self.id = id
    self.reason = reason
    super().__init__(f"Failed to convert {id}: {reason}")


def convert_annotation(payload: AnnotationConvertBatch):
  def build_migrate_sql(field: str):
    return f"""
      INSERT OR IGNORE INTO equipment_polygon_{field} (parent_id, value)
      SELECT parent_id, value FROM equipment_point_{field} WHERE parent_id = :id;
    """

  insert_sql = """
    INSERT INTO equipment_polygon(
      id,
      image,
      equipment,
      confidence,
      status,
      affiliation,
      visibility,
      configuration,
      heading_deg,
      elevation_deg,
      speed_mps,
      created_by_user_id,
      modified_by_user_id,
      created_at_timestamp,
      modified_at_timestamp,
      geometry
    )
    SELECT
      id,
      image,
      equipment,
      confidence,
      status,
      affiliation,
      visibility,
      configuration,
      heading_deg,
      elevation_deg,
      speed_mps,
      created_by_user_id,
      :modified_by_user_id,
      created_at_timestamp,
      :modified_at_timestamp,
      ST_GeomFromText(:geometry, 4326)
    FROM equipment_point
    WHERE id = :id;
  """

  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    with db.transaction() as cursor:
      for item in payload["conversions"]:
        params = cast(ConvertParams, item.copy())
        params["id"] = uuid.UUID(item["id"]).bytes
        cursor.execute(insert_sql, params)

        if cursor.rowcount == 0:
          raise AnnotationConvertError(item["id"], "no matching equipment_point row")

        for field in MULTI_ATTRIBUTE_FIELDS:
          migrate_sql = build_migrate_sql(field)
          cursor.execute(migrate_sql, params)

        delete_query = (
          DeleteQuery().from_("equipment_point").where("id = ?", params["id"])
        )
        delete_sql, delete_params = delete_query.build()
        cursor.execute(delete_sql, delete_params)
