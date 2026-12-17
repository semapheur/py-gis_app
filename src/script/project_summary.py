import argparse
import re
import subprocess
from pathlib import Path

# File extensions to include in the Markdown content
CODE_EXTENSIONS = {
  ".py",
  ".pyi",
  ".rs",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".svelte",
  ".vue",
  ".html",
  ".css",
  ".scss",
  ".sass",
  ".json",
  ".jsonc",
  ".toml",
  ".yaml",
  ".yml",
  ".xml",
  ".sql",
  ".sh",
  ".bash",
  ".ps1",
  ".bat",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".rb",
  ".php",
  ".lua",
  ".wgsl",
  ".glsl",
  ".vert",
  ".frag",
  ".graphql",
  ".proto",
}

# Configuration files without conventional extensions
CONFIG_FILES = {
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".env.example",
  "Dockerfile",
  "Containerfile",
  "Makefile",
  "Justfile",
  "justfile",
  "CMakeLists.txt",
}

LANGUAGES = {
  ".py": "python",
  ".pyi": "python",
  ".rs": "rust",
  ".js": "javascript",
  ".jsx": "jsx",
  ".ts": "typescript",
  ".tsx": "tsx",
  ".svelte": "svelte",
  ".vue": "vue",
  ".html": "html",
  ".css": "css",
  ".scss": "scss",
  ".json": "json",
  ".jsonc": "jsonc",
  ".toml": "toml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".xml": "xml",
  ".sql": "sql",
  ".sh": "bash",
  ".bash": "bash",
  ".ps1": "powershell",
  ".wgsl": "wgsl",
  ".md": "markdown",
}


def git_files(root: Path) -> list[Path]:
  """Return tracked and untracked files, respecting Git exclusions."""

  result = subprocess.run(
    [
      "git",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--deduplicate",
      "-z",
    ],
    cwd=root,
    capture_output=True,
    check=True,
  )

  names = [p for p in result.stdout.split(b"\0") if p]

  # Also exclude tracked files matching ignore rules.
  ignored = subprocess.run(
    ["git", "check-ignore", "--no-index", "--stdin", "-z"],
    cwd=root,
    input=b"\0".join(names) + b"\0",
    capture_output=True,
    check=False,
  )

  if ignored.returncode not in (0, 1):
    raise RuntimeError(ignored.stderr.decode(errors="replace"))

  excluded = set(ignored.stdout.split(b"\0"))

  files = [
    Path(name.decode("utf-8", errors="surrogateescape"))
    for name in names
    if name not in excluded
  ]

  return sorted(
    (p for p in files if (root / p).is_file() and not (root / p).is_symlink()),
    key=lambda p: str(p).lower(),
  )


def build_tree(root: Path, files: list[Path]) -> list[str]:
  lines = [root.name + "/"]
  tree = {}

  for path in files:
    node = tree
    for part in path.parts:
      node = node.setdefault(part, {})

  def walk(node: dict, prefix: str = ""):
    entries = sorted(
      node.items(),
      key=lambda item: (not bool(item[1]), item[0].lower()),
    )

    for i, (name, children) in enumerate(entries):
      last = i == len(entries) - 1
      connector = "└── " if last else "├── "

      lines.append(prefix + connector + name)

      if children:
        extension = "    " if last else "│   "
        walk(children, prefix + extension)

  walk(tree)
  return lines


def is_code_file(path: Path) -> bool:
  """Determine whether a file contains code or configuration."""

  return (
    path.suffix.lower() in CODE_EXTENSIONS
    or path.name in CONFIG_FILES
    or path.name.startswith(".env.")
  )


def code_fence(content: str) -> str:
  """Choose a fence longer than any backtick run in the content."""

  runs = re.findall(r"`+", content)
  length = max((len(run) for run in runs), default=0)
  return "`" * max(3, length + 1)


def merge_project(root: Path, output: Path):
  root = root.resolve()
  output = output.resolve()

  files = [path for path in git_files(root) if (root / path).resolve() != output]

  tree = build_tree(root, files)
  code_files = [path for path in files if is_code_file(path)]

  with output.open("w", encoding="utf-8", newline="\n") as md:
    md.write(f"# Project: {root.name}\n\n")

    md.write("## Project Structure\n\n")
    md.write("```text\n")
    md.write("\n".join(tree))
    md.write("\n```\n\n")

    md.write("## Source Code and Configuration\n\n")

    for path in code_files:
      absolute = root / path

      try:
        content = absolute.read_text(encoding="utf-8")
      except (UnicodeError, OSError) as exc:
        print(f"Skipping {path}: {exc}")
        continue

      language = LANGUAGES.get(path.suffix.lower(), "")
      fence = code_fence(content)

      md.write(f"### `{path.as_posix()}`\n\n")
      md.write(f"{fence}{language}\n")
      md.write(content)

      if not content.endswith("\n"):
        md.write("\n")

      md.write(f"{fence}\n\n")

  print(f"Created: {output}")
  print(f"Project files: {len(files)}")
  print(f"Code/config files: {len(code_files)}")


def main():
  parser = argparse.ArgumentParser(
    description="Merge project source files into Markdown."
  )

  parser.add_argument(
    "root",
    type=Path,
    nargs="?",
    default=Path.cwd(),
    help="Project root directory (default: current directory)",
  )

  parser.add_argument(
    "-o",
    "--output",
    type=Path,
    default=None,
    help="Output Markdown file",
  )

  args = parser.parse_args()

  root = args.root.resolve()

  if not root.is_dir():
    parser.error(f"Not a directory: {root}")

  output = args.output.resolve() if args.output else root / "build/project_snapshot.md"

  try:
    merge_project(root, output)
  except (subprocess.CalledProcessError, FileNotFoundError) as exc:
    parser.error(
      f"Git command failed: {exc}. "
      "Ensure Git is installed and the project is a Git repository."
    )


if __name__ == "__main__":
  main()
