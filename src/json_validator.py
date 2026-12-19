import json
import types
from dataclasses import MISSING, dataclass, fields
from typing import (
  Any,
  Literal,
  Optional,
  Self,
  TypedDict,
  Union,
  dataclass_transform,
  get_args,
  get_origin,
  get_type_hints,
)

class ErrorMessage(TypedDict):
  field: str
  error: str

class ValidationError(Exception):
  def __init__(self, errors: list[ErrorMessage]):
    self.errors = errors
    super().__init__(json.dumps(errors, indent=2))

@dataclass_transform()
class JsonModel:
  def __init_subclass__(cls, **kwargs):
    super().__init_subclass__(**kwargs)
    dataclass(cls)

  def __post_init__(self):
    self._validate()

  def _validate(self):
    errors = []
    hints = get_type_hints(self.__class__)

    for field in fields(self):
      value = getattr(self, field.name)
      expected_type = hints.get(field.name)

      error = self._check_type(field.name, value, expected_type)
      if error:
        errors.append(error)

    if errors:
      raise ValidationError(errors)

  def _check_type(
    self, name: str, value: Any, expected_type: Any
  ) -> Optional[ErrorMessage]:
    if expected_type is None or expected_type is Any:
      return None

    origin = get_origin(expected_type)
    args = get_args(expected_type)

    if origin in (Union, types.UnionType):
      if value is None and type(None) in args:
        return None

      non_none = [a for a in args if a is not type(None)]
      for t in non_none:
        if self._check_type(name, value, t) is None:
          return None

      return ErrorMessage(
        field=name,
        error=f"expected {expected_type}, got {type(value).__name__}",
      )

    if origin is Literal:
      if value not in args:
        return ErrorMessage(
          field=name,
          error=f"expected one of {args}, got {value!r}",
        )
      return None

    if origin is list:
      if not isinstance(value, list):
        return ErrorMessage(
          field=name, error=f"expected list, got {type(value).__name__}"
        )
      if args:
        for i, item in enumerate(value):
          item_error = self._check_type(f"{name}[{i}]", item, args[0])
          if item_error is not None:
            return item_error

      return None

    if origin is dict:
      if not isinstance(value, dict):
        return {"field": name, "error": f"expected dict, got {type(value).__name__}"}

      return None

    if isinstance(expected_type, type) and not isinstance(value, expected_type):
      return ErrorMessage(
        field=name,
        error=f"expected {expected_type.__name__}, got {type(value).__name__}",
      )

    return None

  @classmethod
  def from_json(cls, raw: Union[str, bytes, dict]) -> Self:
    if isinstance(raw, (str, bytes)):
      try:
        data = json.loads(raw)
      except json.JSONDecodeError as e:
        raise ValidationError(
          [ErrorMessage(field="__root__", error=f"Invalid JSON: {e}")]
        )
    else:
      data = raw

    if not isinstance(data, dict):
      raise ValidationError(
        [
          ErrorMessage(
            field="__root__",
            error=f"expected dict, got {type(data).__name__}",
          )
        ]
      )

    field_names = {f.name for f in fields(cls)}
    kwargs = {k: v for k, v in data.items() if k in field_names}

    missing: list[ErrorMessage] = []
    for f in fields(cls):
      if f.name not in data and f.default is f.default_factory is MISSING:
        missing.append(ErrorMessage(field=f.name, error="required field missing"))

    if missing:
      raise ValidationError(missing)

    return cls(**kwargs)

  def to_dict(self) -> dict:
    return {f.name: getattr(self, f.name) for f in fields(self)}

  def to_json(self) -> str:
    return json.dumps(self.to_dict())
