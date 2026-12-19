#!/usr/bin/env python3.14
"""Parse Python files with ast.parse and report common static AST issues.

Checks:
  * Syntax errors
  * Duplicate literal keys in dict literals
  * Identity comparisons (`is` / `is not`) against non-bool/None constants
  * Tuple assertions (`assert (cond, msg)`)
  * Mutable default arguments (`list`, `dict`, `set`)

Usage: check_ast.py [PATH ...] [-e EXCLUDE_DIR ...]
"""

import argparse
import ast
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


def check_file(path: Path) -> list[tuple[int, str, str]]:
  issues: list[tuple[int, str, str]] = []
  try:
    text = path.read_text(encoding="utf-8")
    tree = ast.parse(text, filename=str(path))
  except SyntaxError as exc:
    issues.append((exc.lineno or 0, "SYNTAX", exc.msg))
    return issues
  except (OSError, UnicodeDecodeError) as exc:
    issues.append((0, "READ", str(exc)))
    return issues

  for node in ast.walk(tree):
    if isinstance(node, ast.Dict):
      seen: list[object] = []
      for key in node.keys:
        if isinstance(key, ast.Constant):
          if key.value in seen:
            issues.append((key.lineno, "DUPKEY", f"duplicate dict key {key.value!r}"))
          else:
            seen.append(key.value)

    elif isinstance(node, ast.Compare):
      for op, comp in zip(node.ops, node.comparators):
        if (
          isinstance(op, (ast.Is, ast.IsNot))
          and isinstance(comp, ast.Constant)
          and not isinstance(comp.value, (bool, type(None)))
        ):
          issues.append(
            (node.lineno, "ISCONST", f"identity comparison with {comp.value!r}")
          )

    elif isinstance(node, ast.Assert) and isinstance(node.test, ast.Tuple):
      issues.append((node.lineno, "ASSERTTUPLE", "assert on a tuple is always truthy"))

    elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
      for default in node.args.defaults + node.args.kw_defaults:
        if isinstance(default, (ast.List, ast.Dict, ast.Set)):
          issues.append(
            (node.lineno, "MUTDEF", f"mutable default argument in {node.name}()")
          )

  return sorted(issues)


def main() -> int:
  parser = argparse.ArgumentParser(
    description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
  )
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
    for lineno, code, message in issues:
      print(f"{path}:{lineno}: [{code}] {message}")
    total_issues += len(issues)

  print(f"Checked {len(files)} file(s): {total_issues} issue(s)")
  return 1 if total_issues else 0


if __name__ == "__main__":
  sys.exit(main())
