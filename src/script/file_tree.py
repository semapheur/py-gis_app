import argparse
from collections.abc import Iterable
from pathlib import Path


def build_tree(
  root: Path, prefix="", exclude_dirs: Iterable[str] | None = None
) -> list[str]:
  exclude_dirs = set(exclude_dirs or [])
  lines = [str(root)]

  def walk(path: Path, prefix=""):
    entries = sorted(
      (p for p in path.iterdir() if not (p.is_dir() and p.name in exclude_dirs)),
      key=lambda p: p.name,
    )

    for i, entry in enumerate(entries):
      connector = "└── " if i == len(entries) - 1 else "├── "
      lines.append(prefix + connector + entry.name)

      if entry.is_dir():
        extensions = "    " if i == len(entries) - 1 else "│   "
        walk(entry, prefix + extensions)

  walk(root)
  return lines


def main():
  parser = argparse.ArgumentParser(description="Print a directory tree.")
  parser.add_argument(
    "path",
    nargs="?",
    default=".",
    help="Root directory (default: current directory)",
  )
  parser.add_argument(
    "-e",
    "--exclude",
    nargs="*",
    default=[],
    help="Directories to exclude",
  )

  args = parser.parse_args()

  root = Path(args.path).resolve()

  if not root.exists():
    parser.error(f"{root} does not exist")

  print("\n".join(build_tree(root, exclude_dirs=args.exclude)))


if __name__ == "__main__":
  main()
