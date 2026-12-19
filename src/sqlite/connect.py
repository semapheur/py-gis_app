from __future__ import annotations

import json
import os
import re
import sqlite3
from collections.abc import Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, TypeVar

from src.sqlite.query_builder import DeleteQuery, InsertQuery, SelectQuery, UpdateQuery
from src.sqlite.table import Field, GeometryField, SqliteValue, Table
from src.sqlite.utils import uuid_blob_to_str

T = TypeVar("T", bound=Table)


class SqliteDatabase:
  def __init__(
    self,
    db_path: Path,
    spatial: bool = False,
    wal: bool = True,
    foreign_keys: bool = True,
  ):
    self.db_path = db_path
    self.spatial = spatial
    self.wal = wal
    self.foreign_keys = foreign_keys
    self.conn = None

  def __enter__(self):
    if not self.db_path.parent.exists():
      raise FileNotFoundError(f"Directory does not exist: {self.db_path.parent}")

    if self.db_path.suffix.lower() not in {".db", ".sqlite"}:
      raise ValueError(f"Invalid db path: {self.db_path}")

    self.conn = sqlite3.connect(self.db_path, timeout=10)
    self.conn.create_function("uuid_blob_to_str", 1, uuid_blob_to_str)

    if self.foreign_keys:
      self.conn.execute("PRAGMA foreign_keys = ON")

    if self.wal:
      self.conn.execute("PRAGMA journal_mode=WAL")
      self.conn.execute("PRAGMA synchronous=NORMAL")
    else:
      self.conn.execute("PRAGMA journal_mode=DELETE")

    if self.spatial:
      self.conn.enable_load_extension(True)
      self.conn.load_extension(os.environ["SPATIALITE"])
      self._ensure_spatial_metadata()

    return self

  def __exit__(self, exc_type, exc_val, exc_tb):
    if not self.conn:
      return False

    try:
      if exc_type is None:
        self.conn.commit()
      else:
        self.conn.rollback()
    finally:
      self.conn.close()
      self.conn = None

  def _check_connection(self):
    if self.conn is None:
      raise RuntimeError("Database not connected")

  def _ensure_spatial_metadata(self):
    if self.conn is None:
      raise RuntimeError("Database not connected")

    cursor = self.conn.cursor()
    cursor.execute("""
      SELECT name FROM sqlite_master
      WHERE type='table' AND name='spatial_ref_sys'
    """)
    exists = cursor.fetchone() is not None
    if not exists:
      cursor.execute("SELECT InitSpatialMetaData(1)")
      self.conn.commit()

  @contextmanager
  def transaction(self):
    self._check_connection()
    if self.conn.in_transaction:
      raise RuntimeError("A transaction is already active on this connection")

    cursor = self.conn.cursor()
    try:
      cursor.execute("BEGIN TRANSACTION")
      yield cursor
      cursor.execute("COMMIT")
    except Exception:
      cursor.execute("ROLLBACK")
      raise

  def create_table(self, table: type[Table]) -> bool:
    if self.conn is None:
      raise RuntimeError("Database not connected")

    if table_exists(self.conn, table.table_name()):
      return False

    cursor = self.conn.cursor()
    cursor.execute(table.create_table_sql())

    for sql in table.add_geometry_sql():
      cursor.execute(sql)

    return True

  def create_fts_table(self, table: type[Table], columns: Sequence[str]):
    self._check_connection()

    table_name = table.table_name()
    fts_name = f"{table_name}_fts"

    if table_exists(self.conn, fts_name):
      return

    fts_columns = ",".join(columns)
    fts_options = f"{fts_columns},content='{table_name}'"

    create_sql = (
      f"""CREATE VIRTUAL TABLE IF NOT EXISTS {fts_name} USING fts5({fts_options})"""
    )

    new = ",".join([f"new.{c}" for c in columns])

    trigger_after_insert = f"""
    CREATE TRIGGER {table_name}_ai AFTER INSERT ON {table_name}
    BEGIN
      INSERT INTO {fts_name}(rowid,{fts_columns})
      VALUES (new.rowid,{new});
    END
    """

    update_parts = [f"{c} = new.{c}" for c in columns]
    trigger_after_update = f"""CREATE TRIGGER {table_name}_au AFTER UPDATE ON {table_name}
    BEGIN
      UPDATE {fts_name}
      SET {",".join(update_parts)}
      WHERE rowid = new.rowid;
    END
    """

    trigger_after_delete = f"""
      CREATE TRIGGER {table_name}_ad AFTER DELETE ON {table_name}
      BEGIN
        DELETE FROM {fts_name}
        WHERE rowid = old.rowid;
      END
    """

    cursor = self.conn.cursor()
    cursor.execute(create_sql)
    cursor.execute(trigger_after_insert)
    cursor.execute(trigger_after_update)
    cursor.execute(trigger_after_delete)

  def list_tables(self, include_internal: bool = False) -> list[str]:
    self._check_connection()

    sql = "SELECT name FROM sqlite_master WHERE type = 'table'"

    if not include_internal:
      patterns = ("sqlite_%", "spatial_%", "idx_%")
      for pattern in patterns:
        sql += f" AND name NOT LIKE '{pattern}'"

    sql += " ORDER BY name"

    cursor = self.conn.cursor()
    cursor.execute(sql)
    return [row[0] for row in cursor.fetchall()]

  def create_table_indexes(self, table: type[Table]):
    if not table._indexes:
      raise ValueError(f"Table {table.table_name()} has no specified indexes")

    if self.conn is None:
      raise RuntimeError("Database not connected")

    cursor = self.conn.cursor()

    for sql in table.create_index_sql():
      cursor.execute(sql)

  def insert_models(
    self,
    models: Sequence[T],
    conflict_index: str | None = None,
    update_query: UpdateQuery | None = None,
    returning: str | None = None,
  ) -> list[Any] | None:
    self._check_connection()

    if not models:
      return

    table = type(models[0])
    table_name = table.table_name()
    geometry_fields = table.geometry_fields()

    rows = []
    for obj in models:
      row = {}
      for name, field in obj._fields.items():
        value = getattr(obj, name, None)
        if isinstance(field, GeometryField):
          row[name] = field.to_wkt(value)
        else:
          row[name] = field.serialize_to_sql(value)

      rows.append(row)

    columns = list(rows[0].keys())
    placeholders = [
      f"GeomFromText(:{col}, {geometry_fields[col].srid})"
      if col in geometry_fields
      else f":{col}"
      for col in columns
    ]

    query = (
      InsertQuery()
      .into(table_name)
      .columns(*columns)
      .values_placeholders(*placeholders)
    )

    if conflict_index is not None:
      query.on_conflict(conflict_index)

      if update_query is None:
        query.do_nothing()
      else:
        query.do_update(update_query)

    if returning is not None:
      query.returning(returning)

    sql, _ = query.build()

    cursor = self.conn.cursor()

    if returning is not None:
      results = []
      for row in rows:
        cursor.execute(sql, row)
        results.append(cursor.fetchone())
      return results

    cursor.executemany(sql, rows)
    return

  def select_records(self, query: SelectQuery) -> list[dict[str, SqliteValue]]:
    self._check_connection()
    sql, params = query.build()
    cursor = self.conn.cursor()
    cursor.row_factory = sqlite3.Row
    rows = cursor.execute(sql, params).fetchall()
    return [dict(row) for row in rows]

  def _column_info(self, table: type[Table], query: SelectQuery):
    geo_regex = re.compile("^As(GeoJSON|Text)")

    info: list[tuple[str, Field | GeometryField | None, bool, str]] = []
    for name, alias in query.columns:
      col = alias or name
      field = table._fields.get(col)
      is_geo = isinstance(field, GeometryField)
      geo_format = ""
      if is_geo:
        regex_match = geo_regex.search(name)
        if regex_match is not None:
          geo_format = regex_match.group()

      info.append((col, field, is_geo, geo_format))

    return info

  @staticmethod
  def _decode_value(raw: Any, field: Field | None, is_geo: bool, geo_format: str):
    if field is None:
      return raw

    if is_geo:
      if raw is None:
        return None

      return json.loads(raw) if geo_format == "AsGeoJSON" else raw

    return field.deserialize_from_sql(raw)

  def select_model_records(
    self, table: type[Table], query: SelectQuery, to_json: bool = False
  ) -> list[dict[str, Any]]:
    self._check_connection()

    sql, params = query.build()
    rows = self.conn.cursor().execute(sql, params).fetchall()
    column_info = self._column_info(table, query)

    result: list[dict[str, Any]] = []
    for row in rows:
      out_row = {}
      for i, (col, field, is_geo, geo_format) in enumerate(column_info):
        value = self._decode_value(row[i], field, is_geo, geo_format)
        out_row[col] = (
          field.serialize_to_json(value) if (to_json and field is not None) else value
        )

      result.append(out_row)

    return result

  def select_models(self, table: type[T], query: SelectQuery) -> list[T]:
    self._check_connection()

    sql, params = query.build()
    rows = self.conn.cursor().execute(sql, params).fetchall()
    column_info = self._column_info(table, query)

    models: list[T] = []
    for row in rows:
      obj = table.__new__(table)

      for name in table._fields:
        setattr(obj, name, None)

      for i, (col, field, is_geo, geo_format) in enumerate(column_info):
        if field is None:
          continue

        setattr(obj, col, self._decode_value(row[i], field, is_geo, geo_format))

      models.append(obj)

    return models

  def delete_by_ids(self, table: type[Table], ids: list[Any]) -> int:
    self._check_connection()

    table_name = table.table_name()

    pk_field = None
    pk_name = None

    for name, field in table._fields.items():
      if field.primary_key:
        pk_field = field
        pk_name = name
        break

    if pk_field is None or pk_name is None:
      raise ValueError(f"{table.__name__} has no primary key field")

    id_type = pk_field.sql_column_type()

    cursor = self.conn.cursor()

    cursor.execute(f"""
      CREATE TEMPORARY TABLE IF NOT EXISTS temp_delete_ids (
        id {id_type}
      )
    """)

    cursor.execute("DELETE FROM temp_delete_ids")

    serialized_ids = []
    for i in ids:
      serialized = pk_field.serialize_to_sql(i)
      serialized_ids.append((serialized,))

    cursor.executemany("INSERT INTO temp_delete_ids (id) VALUES (?)", serialized_ids)

    cursor.execute(f"""
      DELETE FROM {table_name}
      WHERE {pk_name} IN (SELECT id FROM temp_delete_ids)
    """)

    rows_deleted = cursor.rowcount

    cursor.execute("DROP TABLE temp_delete_ids")
    return rows_deleted

  def convert_geometry(
    self,
    source_table: type[Table],
    target_table: type[Table],
    id: Any,
    geometry_wkt: str,
    srid: int = 4326,
  ):

    self._check_connection()
    cursor = self.conn.cursor()

    geometry_columns = source_table.geometry_names()
    if len(geometry_columns) != 1:
      raise ValueError(
        f"Source table {source_table.__name__} must have a single geometry column. Found {len(geometry_columns)}"
      )

    geometry_column = geometry_columns[0]

    source_columns = source_table.column_names(True)
    target_columns = target_table.column_names(True)

    common_columns = set(source_columns).intersection(target_columns)
    if not common_columns:
      raise ValueError(
        f"No common columns between {source_table} and {target_table} "
        f"(excluding geometry). "
        f"Source columns: {sorted(source_columns)}, "
        f"Target columns: {sorted(target_columns)}"
      )

    self._validate_field_compatibility(source_table, target_table, common_columns)

    column_list = ", ".join(sorted(common_columns))

    params = {"id": id, "geometry": geometry_wkt, "srid": srid}
    cursor.execute(
      f"""
      INSERT INTO '{target_table.table_name()}'({column_list}, '{geometry_column}')
      SELECT {column_list}, ST_GeomFromText(:geometry, :srid)
      FROM '{source_table.table_name()}'
      WHERE id = :id
    """,
      params,
    )

    if cursor.rowcount == 0:
      raise ValueError(f"Failed to insert into {target_table}")

    cursor.execute(
      f"DELETE FROM '{source_table.table_name()}' WHERE id = :id", {"id": id}
    )

  def set_uuid_list(self, junction: type[Table], parent_id: Any, values: list[Any]):
    self._check_connection()

    table_name = junction.table_name()
    parent_field = junction._fields["parent_id"]
    value_field = junction._fields["value"]
    serialized_parent = parent_field.serialize_to_sql(parent_id)

    cursor = self.conn.cursor()
    delete_query = (
      DeleteQuery().from_(table_name).where("parent_id = ?", serialized_parent)
    )
    delete_sql, delete_params = delete_query.build()
    cursor.execute(delete_sql, delete_params)

    if values:
      rows = [(serialized_parent, value_field.serialize_to_sql(v)) for v in values]
      cursor.executemany(
        f"INSERT INTO {table_name} (parent_id, value) VALUES (?, ?)", rows
      )

  def _validate_field_compatibility(
    self, source_model: type[Table], target_model: type[Table], common_columns: set[str]
  ):

    issues: list[str] = []
    for col in common_columns:
      source_field = source_model._fields[col]
      target_field = target_model._fields[col]

      if source_field.sql_type != target_field.sql_type:
        issues.append(
          f"Column '{col}': SQL type mismatch "
          f"({source_field.sql_type} -> {target_field.sql_type})"
        )

      if source_field.nullable and not target_field.nullable:
        issues.append(f"Column '{col}': Source is nullable but target is NOT NULL")

      if source_field.primary_key != target_field.primary_key:
        issues.append(
          f"Column '{col}': Primary key mismatch "
          f"(source: {source_field.primary_key}, target: {target_field.primary_key})"
        )

    if issues:
      raise ValueError(
        f"Field compatibility issues between {source_model.__name__} "
        f"and {target_model.__name__}:\n"
        + "\n".join(f"  - {issue}" for issue in issues)
      )


def table_exists(db: sqlite3.Connection, table_name: str) -> bool:
  cursor = db.cursor()

  cursor.execute(
    """
    SELECT name FROM sqlite_master
    WHERE type='table' AND name=?
  """,
    (table_name,),
  )
  return cursor.fetchone() is not None


def get_tables(db_path: Path) -> list[str]:
  with SqliteDatabase(db_path) as db:
    return db.list_tables()


@contextmanager
def spatialite_connect(db_path: Path):
  extensions = {".db", ".sqlite"}
  if not db_path.parent.exists() or db_path.suffix.lower() not in extensions:
    raise ValueError(f"Invalid database path: {db_path!s}")

  db = sqlite3.connect(db_path)

  try:
    db.enable_load_extension(True)
    db.load_extension(os.environ["SPATIALITE"])

    cursor = db.cursor()

    cursor.execute("""
      SELECT name FROM sqlite_master
      WHERE type='table' AND name='spatial_ref_sys';
    """)
    meta_exists = cursor.fetchone() is not None
    if not meta_exists:
      cursor.execute("SELECT InitSpatialMetaData(1);")
      db.commit()

    yield db
    db.commit()

  finally:
    db.close()


def insert_records(
  db: sqlite3.Connection,
  table: str,
  rows: list[Mapping[str, SqliteValue]],
  geometry_column: str,
  srid: int = 4326,
):
  if not rows:
    return

  columns = list(rows[0].keys())
  placeholders: list[str] = []
  for col in columns:
    if col == geometry_column:
      placeholders.append(f"GeomFromText(:{col}, {srid})")
    else:
      placeholders.append(f":{col}")

  columns_sql = ", ".join(columns)
  placeholder_sql = ", ".join(placeholders)

  sql = f"INSERT INTO {table} ({columns_sql}) VALUES ({placeholder_sql})"

  db.cursor().executemany(sql, rows)
