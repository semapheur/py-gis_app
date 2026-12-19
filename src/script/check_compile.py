#!/usr/bin/env python3.14
"""Byte-compile Python files with py_compile to catch syntax and compile errors.

Usage: check_compile.py [PATH ...] [-e EXCLUDE_DIR ...]
"""

import argparse
import py_compile
import sys
from collections.abc import Iterable
from pathlib import Path

DEFAULT_EXCLUDES = {".git", ".venv", "venv", "__pycache__", "build", "dist"}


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


def check_compile(files: Iterable[Path]) -> list[tuple[Path, str]]:
  errors: list[tuple[Path, str]] = []
  for path in files:
    try:
      py_compile.compile(str(path), doraise=True)
    except (py_compile.PyCompileError, OSError) as exc:
      errors.append((path, str(exc)))
  return errors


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

  errors = check_compile(files)
  print(f"Checked {len(files)} file(s): {len(errors)} error(s)")
  for path, message in errors:
    print(f"{path}: {message}")

  return 1 if errors else 0


if __name__ == "__main__":
  sys.exit(main())
