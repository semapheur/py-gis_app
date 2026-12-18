import re


def markdown_table_to_dict(
  md_table: str, header_map: dict[str, str] | None = None
) -> list[dict[str, str]]:
  def split_row(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]

  lines = [line.strip() for line in md_table.splitlines() if line.strip()]

  if not lines:
    return []

  if len(lines) < 2:
    raise ValueError("Markdown table must contain a header and separator row")

  headers = split_row(lines[0])

  if header_map is not None:
    headers = [header_map.get(header, header) for header in headers]

  separator = split_row(lines[1])
  if len(separator) != len(headers) or not all(
    re.fullmatch(r":?-{3,}:?", cell) for cell in separator
  ):
    raise ValueError(f"Invalid Markdown table separator row: {separator}")

  result: list[dict[str, str]] = []
  for line_number, line in enumerate(lines[2:], start=3):
    values = split_row(line)

    if len(values) != len(headers):
      raise ValueError(
        f"Row {line_number}: expected {len(headers)} columns, got {len(values)}: {line}"
      )

    result.append(dict(zip(headers, values)))

  return result
