import json
from sqlite3 import Row

from src.bootstrap import get_settings
from src.sqlite.connect import SqliteDatabase
from src.sqlite.query_builder import SelectQuery, UnionQuery
from src.sqlite.table import (
  Field,
  GeometryField,
  Table,
  datetime_field,
  hash_field,
  uuid_field,
  uuid_fk_field,
)

app_settings = get_settings()


class PersonnelPointAnnotation(Table):
  _table_name = "personnel_point"
  id = uuid_field(True, False)
  image = hash_field(False)
  geometry = GeometryField(str, geometry_type="POINT")
  confidence = uuid_fk_field(
    "observation_confidence", "id", False, False, "NO ACTION", "RESTRICT"
  )
  affiliation = uuid_fk_field(
    "affiliation", "id", False, False, "NO ACTION", "RESTRICT"
  )
  created_by_user_id = Field(str)
  modified_by_user_id = Field(str)
  created_at_timestamp = datetime_field(False)
  modified_at_timestamp = datetime_field(True)


class PersonnelPolygonAnnotation(Table):
  _table_name = "personnel_polygon"
  id = uuid_field(True, False)
  image = hash_field(False)
  geometry = GeometryField(str, geometry_type="POLYGON")
  min_count = Field(float)
  max_count = Field(float)
  confidence = uuid_fk_field(
    "observation_confidence", "id", False, False, "NO ACTION", "RESTRICT"
  )
  affiliation = uuid_fk_field(
    "affiliation", "id", False, False, "NO ACTION", "RESTRICT"
  )
  created_by_user_id = Field(str)
  modified_by_user_id = Field(str)
  created_at_timestamp = datetime_field(False)
  modified_at_timestamp = datetime_field(True)


PERSONNEL_MODELS: dict[str, type[Table]] = {
  "POINT": PersonnelPointAnnotation,
  "POLYGON": PersonnelPolygonAnnotation,
}
PERSONNEL_UPDATE_FIELDS = {
  "POINT": ("geometry", "confidence", "affiliation"),
  "POLYGON": ("geometry", "min_count", "max_count", "confidence", "affiliation"),
}


def create_personnel_annotation_tables():
  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    _ = db.create_table(PersonnelPointAnnotation)
    _ = db.create_table(PersonnelPolygonAnnotation)


def get_personnel_annotations_by_image(image_id: bytes):
  def map_row(row: Row) -> dict:
    r = dict(row)
    return {
      "id": r["id"],
      "geometry": json.loads(r["geometry"]),
      "label": r["label"],
      "data": {
        "affiliation": {"id": r["affiliation_id"], "label": r["affiliation_label"]},
        "confidence": {"id": r["confidence_id"], "label": r["confidence_label"]},
        "min_count": r["min_count"],
        "max_count": r["max_count"],
      },
      "metadata": {
        k: r[k]
        for k in (
          "created_by_user_id",
          "modified_by_user_id",
          "created_at_timestamp",
          "modified_at_timestamp",
        )
      },
    }

  def build_subquery(geometry: str):
    is_point = geometry == "POINT"

    label = (
      "'Pax' || '\n' || observation_confidence.name AS label"
      if is_point
      else "'Pax (' || CAST(p.min_count AS INT)"
      " || '-' || CAST(p.max_count AS INT) || ')' || '\n' || observation_confidence.name AS label"
    )

    fields = [
      "uuid_blob_to_str(p.id) AS id",
      "AsGeoJSON(p.geometry) AS geometry",
      label,
      "uuid_blob_to_str(p.affiliation) AS affiliation_id",
      "affiliation.name AS affiliation_label",
      "uuid_blob_to_str(p.confidence) AS confidence_id",
      "observation_confidence.name AS confidence_label",
      "NULL AS min_count" if is_point else "p.min_count AS min_count",
      "NULL AS max_count" if is_point else "p.max_count AS max_count",
      "p.created_by_user_id AS created_by_user_id",
      "p.modified_by_user_id AS modified_by_user_id",
      "p.created_at_timestamp AS created_at_timestamp",
      "p.modified_at_timestamp AS modified_at_timestamp",
    ]
    return (
      SelectQuery()
      .select(*fields)
      .from_(f"personnel_{geometry.lower()} p")
      .inner_join("affiliation", "affiliation.id = p.affiliation")
      .inner_join("observation_confidence", "observation_confidence.id = p.confidence")
      .where("p.image = ?", image_id)
    )

  sql, params = UnionQuery(*[build_subquery(g) for g in ("POINT", "POLYGON")]).build()

  with SqliteDatabase(app_settings.ANNOTATION_DB, spatial=True) as db:
    db.conn.row_factory = Row
    cur = db.conn.cursor()
    return [map_row(r) for r in cur.execute(sql, params)]
