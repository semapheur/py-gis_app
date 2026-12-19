#!/usr/bin/env python3.14
"""Scan Python files with symtable for referenced-but-undefined global names.

Usage: check_symtable.py [PATH ...] [-e EXCLUDE_DIR ...]
"""

import argparse
import builtins
import symtable
import sys
from collections.abc import Iterable
from pathlib import Path

DEFAULT_EXCLUDES = {".git", ".venv", "venv", "__pycache__", "build", "dist"}
BUILTIN_NAMES = set(dir(builtins)) | {
  "__name__",
  "__file__",
  "__doc__",
  "__package__",
  "__spec__",
  "__all__",
  "__conditional_annotations__",
}


def iter_python_files(paths: Iterable[Path], exclude_dirs: set[str]) -> list[Path]:
  files: list[Path] = []
  for target in paths:
    if target.is_file():
      if target.suffix == ".py":
        files.append(target)
      continue
    if not target.is_dir():
      continue
    for p in target.rglob("*.py"):
      if any(part in exclude_dirs for part in p.parts):
        continue
      files.append(p)
  return sorted(set(files))


def check_file(path: Path) -> list[tuple[str, str]]:
  try:
    text = path.read_text(encoding="utf-8")
    root = symtable.symtable(text, str(path), "exec")
  except (SyntaxError, OSError, UnicodeDecodeError) as exc:
    return [("<module>", str(exc))]

  module_globals = {
    sym.get_name()
    for sym in root.get_symbols()
    if sym.is_assigned() or sym.is_imported()
  }

  issues: list[tuple[str, str]] = []

  def walk(table: symtable.SymbolTable) -> None:
    for sym in table.get_symbols():
      if (
        sym.is_global()
        and sym.is_referenced()
        and not sym.is_assigned()
        and not sym.is_imported()
      ):
        name = sym.get_name()
        if name not in module_globals and name not in BUILTIN_NAMES:
          issues.append((table.get_name(), name))

    for child in table.get_children():
      walk(child)

  walk(root)
  return issues


def main() -> int:
  parser = argparse.ArgumentParser(description=__doc__)
  parser.add_argument(
    "paths",
    nargs="*",
    type=Path,
    default=[Path("src")],
    help="Files or directories to check (default: src)",
  )
  parser.add_argument(
    "-e",
    "--exclude",
    nargs="*",
    default=[],
    help="Additional directory names to exclude",
  )
  args = parser.parse_args()

  exclude_dirs = DEFAULT_EXCLUDES | set(args.exclude)
  files = iter_python_files(args.paths, exclude_dirs)
  if not files:
    print("No Python files found.", file=sys.stderr)
    return 1

  total_issues = 0
  for path in files:
    issues = check_file(path)
    for scope, name in issues:
      print(f"{path}: undefined name '{name}' in {scope}")
    total_issues += len(issues)

  print(f"Checked {len(files)} file(s): {total_issues} issue(s)")
  return 1 if total_issues else 0


if __name__ == "__main__":
  sys.exit(main())
