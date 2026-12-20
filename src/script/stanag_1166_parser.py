#!/usr/bin/env python3
"""
Standalone, zero-dependency pure-Python parser for NATO STANAG 1166 (Edition 6)
"Standard Ship Designator System" PDF.

Extracts:
  1. watercraft_functions.json      (Annex A definitions & groupings + Annex B section headings)
  2. watercraft_roles.json  (Annex B ship designators, titles, descriptions)

Uses strictly the Python standard library (no external PDF packages).

Usage from Python:
functions, roles = parse_stanag_1166_pdf("stanag_1166.pdf", output_dir=".")

Usage from command line
python stanag_1166_parser.py path/to/stanag_1166.pdf -o .
"""

from __future__ import annotations

import argparse
import json
import re
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------


@dataclass
class TextSpan:
  x: float
  y: float
  text: str
  font_name: str
  font_size: float
  is_bold: bool
  is_italic: bool


@dataclass
class RectRule:
  x0: float
  y0: float
  x1: float
  y1: float

  @property
  def width(self) -> float:
    return abs(self.x1 - self.x0)

  @property
  def height(self) -> float:
    return abs(self.y1 - self.y0)


@dataclass
class ParsedPage:
  page_number: int  # 1-indexed
  spans: list[TextSpan]
  rects: list[RectRule]


# ---------------------------------------------------------------------------
# Pure-Python PDF reader (FlateDecode + WinAnsi Type1 + content streams)
# ---------------------------------------------------------------------------

# Standard Adobe AFM glyph widths (thousandths of an em) for Helvetica & Helvetica-Bold.
# Ensures exact cursor advancement across TJ kerning arrays and column jumps (<0.2pt error).
_HELV_WIDTHS: dict[str, int] = {
  " ": 278,
  "!": 278,
  '"': 355,
  "#": 556,
  "$": 556,
  "%": 889,
  "&": 667,
  "'": 191,
  "(": 333,
  ")": 333,
  "*": 389,
  "+": 584,
  ",": 278,
  "-": 333,
  ".": 278,
  "/": 278,
  "0": 556,
  "1": 556,
  "2": 556,
  "3": 556,
  "4": 556,
  "5": 556,
  "6": 556,
  "7": 556,
  "8": 556,
  "9": 556,
  ":": 278,
  ";": 278,
  "<": 584,
  "=": 584,
  ">": 584,
  "?": 556,
  "@": 1015,
  "A": 667,
  "B": 667,
  "C": 722,
  "D": 722,
  "E": 667,
  "F": 611,
  "G": 778,
  "H": 722,
  "I": 278,
  "J": 500,
  "K": 667,
  "L": 556,
  "M": 833,
  "N": 722,
  "O": 778,
  "P": 667,
  "Q": 778,
  "R": 722,
  "S": 667,
  "T": 611,
  "U": 722,
  "V": 667,
  "W": 944,
  "X": 667,
  "Y": 667,
  "Z": 611,
  "[": 278,
  "\\": 278,
  "]": 278,
  "^": 469,
  "_": 556,
  "`": 333,
  "a": 556,
  "b": 556,
  "c": 500,
  "d": 556,
  "e": 556,
  "f": 278,
  "g": 556,
  "h": 556,
  "i": 222,
  "j": 222,
  "k": 500,
  "l": 222,
  "m": 833,
  "n": 556,
  "o": 556,
  "p": 556,
  "q": 556,
  "r": 333,
  "s": 500,
  "t": 278,
  "u": 556,
  "v": 500,
  "w": 722,
  "x": 500,
  "y": 500,
  "z": 500,
  "{": 334,
  "|": 260,
  "}": 334,
  "~": 584,
}

_HELV_BOLD_WIDTHS: dict[str, int] = {
  " ": 278,
  "!": 333,
  '"': 474,
  "#": 556,
  "$": 556,
  "%": 889,
  "&": 722,
  "'": 238,
  "(": 333,
  ")": 333,
  "*": 389,
  "+": 584,
  ",": 278,
  "-": 333,
  ".": 278,
  "/": 278,
  "0": 556,
  "1": 556,
  "2": 556,
  "3": 556,
  "4": 556,
  "5": 556,
  "6": 556,
  "7": 556,
  "8": 556,
  "9": 556,
  ":": 333,
  ";": 333,
  "<": 584,
  "=": 584,
  ">": 584,
  "?": 611,
  "@": 975,
  "A": 722,
  "B": 722,
  "C": 722,
  "D": 722,
  "E": 667,
  "F": 611,
  "G": 778,
  "H": 722,
  "I": 278,
  "J": 556,
  "K": 722,
  "L": 611,
  "M": 833,
  "N": 722,
  "O": 778,
  "P": 667,
  "Q": 778,
  "R": 722,
  "S": 667,
  "T": 611,
  "U": 722,
  "V": 667,
  "W": 944,
  "X": 667,
  "Y": 667,
  "Z": 611,
  "[": 333,
  "\\": 278,
  "]": 333,
  "^": 584,
  "_": 556,
  "`": 333,
  "a": 556,
  "b": 611,
  "c": 556,
  "d": 611,
  "e": 556,
  "f": 333,
  "g": 611,
  "h": 611,
  "i": 278,
  "j": 278,
  "k": 556,
  "l": 278,
  "m": 889,
  "n": 611,
  "o": 611,
  "p": 611,
  "q": 611,
  "r": 389,
  "s": 556,
  "t": 333,
  "u": 611,
  "v": 556,
  "w": 778,
  "x": 556,
  "y": 556,
  "z": 500,
  "{": 389,
  "|": 280,
  "}": 389,
  "~": 584,
}


def _approx_char_width(ch: str, is_bold: bool = False) -> float:
  table = _HELV_BOLD_WIDTHS if is_bold else _HELV_WIDTHS
  return float(table.get(ch, 556 if ch.islower() else 667))


def _approx_text_width(
  text: str,
  font_size: float,
  char_space: float,
  word_space: float,
  h_scale: float,
  is_bold: bool,
) -> float:
  scale = h_scale / 100.0
  total = 0.0
  for ch in text:
    glyph_w = (_approx_char_width(ch, is_bold) / 1000.0) * font_size
    total += glyph_w + char_space
    if ch == " ":
      total += word_space
  return total * scale


def _decode_pdf_literal_string(raw: bytes, start: int) -> tuple[bytes, int]:
  """Decode a PDF literal string starting at the opening '('."""
  assert raw[start : start + 1] == b"("
  out = bytearray()
  i = start + 1
  depth = 1
  n = len(raw)

  while i < n and depth > 0:
    b = raw[i]
    if b == 0x5C:  # backslash escape
      i += 1
      if i >= n:
        break
      esc = raw[i]
      if esc == ord("n"):
        out.append(0x0A)
      elif esc == ord("r"):
        out.append(0x0D)
      elif esc == ord("t"):
        out.append(0x09)
      elif esc == ord("b"):
        out.append(0x08)
      elif esc == ord("f"):
        out.append(0x0C)
      elif esc in (ord("("), ord(")"), ord("\\")):
        out.append(esc)
      elif esc == 0x0D:  # line continuation
        if i + 1 < n and raw[i + 1] == 0x0A:
          i += 1
      elif esc == 0x0A:
        pass
      elif 0x30 <= esc <= 0x37:  # octal up to 3 digits
        oct_digits = bytes([esc])
        for _ in range(2):
          if i + 1 < n and 0x30 <= raw[i + 1] <= 0x37:
            i += 1
            oct_digits += bytes([raw[i]])
          else:
            break
        out.append(int(oct_digits, 8) & 0xFF)
      else:
        out.append(esc)
    elif b == ord("("):
      depth += 1
      out.append(b)
    elif b == ord(")"):
      depth -= 1
      if depth > 0:
        out.append(b)
    else:
      out.append(b)
    i += 1

  return bytes(out), i


def _decode_pdf_hex_string(raw: bytes, start: int) -> tuple[bytes, int]:
  """Decode a PDF hex string starting at the opening '<'."""
  end = raw.find(b">", start + 1)
  if end == -1:
    return b"", len(raw)
  hex_chars = re.sub(rb"\s+", b"", raw[start + 1 : end])
  if len(hex_chars) % 2 == 1:
    hex_chars += b"0"
  try:
    return bytes.fromhex(hex_chars.decode("ascii")), end + 1
  except ValueError:
    return b"", end + 1


def _decode_winansi(data: bytes) -> str:
  return data.decode("cp1252", errors="replace")


def _tokenize_content_stream(stream: bytes) -> list[tuple[str, Any]]:
  """
  Tokenize a PDF content stream into typed tokens:
    ('num', float), ('name', str), ('str', bytes), ('arr', list), ('op', str)
  """
  tokens: list[tuple[str, Any]] = []
  i = 0
  n = len(stream)
  whitespace = b" \t\r\n\f\x00"
  delimiters = b"()<>[]{}/%"

  def read_array(pos: int) -> tuple[list[tuple[str, Any]], int]:
    arr: list[tuple[str, Any]] = []
    pos += 1  # skip '['
    while pos < n:
      while pos < n and stream[pos] in whitespace:
        pos += 1
      if pos >= n:
        break
      ch = stream[pos]
      if ch == ord("]"):
        return arr, pos + 1
      if ch == ord("("):
        val, pos = _decode_pdf_literal_string(stream, pos)
        arr.append(("str", val))
      elif ch == ord("<"):
        val, pos = _decode_pdf_hex_string(stream, pos)
        arr.append(("str", val))
      elif ch in b"+-.0123456789":
        j = pos + 1
        while j < n and stream[j] in b".0123456789eE+-":
          j += 1
        try:
          arr.append(("num", float(stream[pos:j])))
        except ValueError:
          pass
        pos = j
      elif ch == ord("/"):
        j = pos + 1
        while j < n and stream[j] not in whitespace and stream[j] not in delimiters:
          j += 1
        arr.append(("name", stream[pos + 1 : j].decode("latin1")))
        pos = j
      else:
        pos += 1
    return arr, pos

  while i < n:
    c = stream[i]
    if c in whitespace:
      i += 1
    elif c == ord("%"):  # comment until EOL
      while i < n and stream[i] not in b"\r\n":
        i += 1
    elif c == ord("("):
      val, i = _decode_pdf_literal_string(stream, i)
      tokens.append(("str", val))
    elif c == ord("<"):
      if i + 1 < n and stream[i + 1] == ord("<"):
        # dict begin (rare in content streams)
        i += 2
      else:
        val, i = _decode_pdf_hex_string(stream, i)
        tokens.append(("str", val))
    elif c == ord(">") and i + 1 < n and stream[i + 1] == ord(">"):
      i += 2
    elif c == ord("["):
      arr, i = read_array(i)
      tokens.append(("arr", arr))
    elif c == ord("/"):
      j = i + 1
      while j < n and stream[j] not in whitespace and stream[j] not in delimiters:
        j += 1
      tokens.append(("name", stream[i + 1 : j].decode("latin1")))
      i = j
    elif c in b"+-.0123456789":
      j = i + 1
      while j < n and stream[j] in b".0123456789eE+-":
        j += 1
      word = stream[i:j]
      try:
        tokens.append(("num", float(word)))
      except ValueError:
        tokens.append(("op", word.decode("latin1")))
      i = j
    else:
      j = i + 1
      while j < n and stream[j] not in whitespace and stream[j] not in delimiters:
        j += 1
      op = stream[i:j].decode("latin1")
      tokens.append(("op", op))
      i = j

  return tokens


def _mat_mul(m1: tuple[float, ...], m2: tuple[float, ...]) -> tuple[float, ...]:
  """Multiply 2D affine matrices (a, b, c, d, e, f)."""
  a1, b1, c1, d1, e1, f1 = m1
  a2, b2, c2, d2, e2, f2 = m2
  return (
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  )


def _mat_apply(m: tuple[float, ...], x: float, y: float) -> tuple[float, float]:
  a, b, c, d, e, f = m
  return a * x + c * y + e, b * x + d * y + f


class PurePythonPDF:
  """Minimal PDF reader handling indirect objects, /Pages tree, fonts, and FlateDecode streams."""

  def __init__(self, pdf_path: str | Path) -> None:
    self.raw = Path(pdf_path).read_bytes()
    if not self.raw.startswith(b"%PDF-"):
      raise ValueError(f"Not a valid PDF file: {pdf_path}")
    self.objects: dict[int, bytes] = {}
    self._index_objects()
    self.page_ids: list[int] = self._collect_page_ids()

  def _index_objects(self) -> None:
    for m in re.finditer(
      rb"(?<!\d)(\d+)\s+(\d+)\s+obj\b(.*?)endobj", self.raw, re.DOTALL
    ):
      oid = int(m.group(1))
      self.objects[oid] = m.group(3)

  def _collect_page_ids(self) -> list[int]:
    pages: list[int] = []

    def walk(oid: int) -> None:
      body = self.objects.get(oid, b"")
      if re.search(rb"/Type\s*/Pages\b", body):
        km = re.search(rb"/Kids\s*\[([^\]]+)\]", body)
        if km:
          for k in re.findall(rb"(\d+)\s+\d+\s+R", km.group(1)):
            walk(int(k))
      elif re.search(rb"/Type\s*/Page\b", body):
        pages.append(oid)

    for oid, body in self.objects.items():
      if re.search(rb"/Type\s*/Catalog\b", body):
        pm = re.search(rb"/Pages\s+(\d+)\s+\d+\s+R", body)
        if pm:
          walk(int(pm.group(1)))
          break

    if not pages:
      for oid, body in sorted(self.objects.items()):
        if re.search(rb"/Type\s*/Page\b(?!s)", body):
          pages.append(oid)
    return pages

  def _extract_stream_bytes(self, oid: int) -> bytes:
    body = self.objects.get(oid, b"")
    m = re.search(rb"stream\r?\n(.*?)\r?\n?endstream", body, re.DOTALL)
    if not m:
      return b""
    data = m.group(1)
    header = body[: m.start()]
    if b"/FlateDecode" in header:
      try:
        return zlib.decompress(data)
      except zlib.error:
        # Try stripping trailing CR/LF
        return zlib.decompress(data.rstrip(b"\r\n"))
    return data

  def _get_page_stream(self, page_oid: int) -> bytes:
    body = self.objects.get(page_oid, b"")
    cm_arr = re.search(rb"/Contents\s*\[([^\]]+)\]", body)
    if cm_arr:
      chunks = [
        self._extract_stream_bytes(int(x))
        for x in re.findall(rb"(\d+)\s+\d+\s+R", cm_arr.group(1))
      ]
      return b"\n".join(chunks)
    cm = re.search(rb"/Contents\s+(\d+)\s+\d+\s+R", body)
    if cm:
      return self._extract_stream_bytes(int(cm.group(1)))
    return b""

  def _resolve_font_map(self, page_oid: int) -> dict[str, tuple[str, bool, bool]]:
    """Map font resource alias (e.g., 'F5') -> (base_font, is_bold, is_italic)."""
    body = self.objects.get(page_oid, b"")
    res_body = body
    rm = re.search(rb"/Resources\s+(\d+)\s+\d+\s+R", body)
    if rm:
      res_body = self.objects.get(int(rm.group(1)), b"")
    else:
      rm_inline = re.search(rb"/Resources\s*<<(.*?)>>\s*(?=/|\Z)", body, re.DOTALL)
      if rm_inline:
        res_body = rm_inline.group(1)

    fdict_bytes = b""
    fm_ref = re.search(rb"/Font\s+(\d+)\s+\d+\s+R", res_body)
    if fm_ref:
      fdict_bytes = self.objects.get(int(fm_ref.group(1)), b"")
    else:
      fm_inline = re.search(rb"/Font\s*<<([^>]*)>>", res_body, re.DOTALL)
      if fm_inline:
        fdict_bytes = fm_inline.group(1)

    font_map: dict[str, tuple[str, bool, bool]] = {}
    for m in re.finditer(rb"/([^\s/<>]+)\s+(\d+)\s+\d+\s+R", fdict_bytes):
      alias = m.group(1).decode("latin1")
      fobj = self.objects.get(int(m.group(2)), b"")
      bfm = re.search(rb"/BaseFont\s*/([^\s/\]]+)", fobj)
      base_font = bfm.group(1).decode("latin1") if bfm else "Unknown"
      low = base_font.lower()
      is_bold = "bold" in low or "black" in low or "heavy" in low
      is_italic = "italic" in low or "oblique" in low
      font_map[alias] = (base_font, is_bold, is_italic)
    return font_map

  def parse_page(self, page_index: int) -> ParsedPage:
    page_oid = self.page_ids[page_index]
    font_map = self._resolve_font_map(page_oid)
    stream = self._get_page_stream(page_oid)
    tokens = _tokenize_content_stream(stream)

    spans: list[TextSpan] = []
    rects: list[RectRule] = []
    operands: list[tuple[str, Any]] = []

    ctm: tuple[float, ...] = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    ctm_stack: list[tuple[float, ...]] = []

    # Text state
    in_text = False
    tm: tuple[float, ...] = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    tlm: tuple[float, ...] = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    font_alias = ""
    font_scale = 12.0
    leading = 0.0
    char_space = 0.0
    word_space = 0.0
    h_scale = 100.0

    def current_font_info() -> tuple[str, bool, bool]:
      return font_map.get(font_alias, ("Helvetica", False, False))

    def effective_font_size() -> float:
      # Magnitude of the vertical text matrix axis combined with font_scale
      t = _mat_mul(tm, ctm)
      return font_scale * (t[2] ** 2 + t[3] ** 2) ** 0.5

    def emit_span(text: str, start_x: float, start_y: float, fsize: float) -> None:
      if not text or not text.strip():
        return
      bf, is_bold, is_italic = current_font_info()
      # Keep original leading/trailing trim clean
      spans.append(
        TextSpan(
          x=start_x,
          y=start_y,
          text=text.strip(),
          font_name=bf,
          font_size=fsize,
          is_bold=is_bold,
          is_italic=is_italic,
        )
      )

    def handle_text_string(raw_bytes: bytes) -> None:
      nonlocal tm
      text = _decode_winansi(raw_bytes)
      _, is_bold, _ = current_font_info()
      fsize = effective_font_size()
      x, y = _mat_apply(_mat_mul(tm, ctm), 0.0, 0.0)
      emit_span(text, x, y, fsize)
      dx = _approx_text_width(
        text, font_scale, char_space, word_space, h_scale, is_bold
      )
      tm = _mat_mul((1.0, 0.0, 0.0, 1.0, dx, 0.0), tm)

    def handle_tj_array(items: list[tuple[str, Any]]) -> None:
      nonlocal tm
      _, is_bold, _ = current_font_info()
      fsize = effective_font_size()

      buf_text = ""
      buf_x: float | None = None
      buf_y: float = 0.0

      def flush() -> None:
        nonlocal buf_text, buf_x
        if buf_text and buf_x is not None:
          emit_span(buf_text, buf_x, buf_y, fsize)
        buf_text = ""
        buf_x = None

      for kind, val in items:
        if kind == "str":
          chunk = _decode_winansi(val)
          if buf_x is None:
            buf_x, buf_y = _mat_apply(_mat_mul(tm, ctm), 0.0, 0.0)
          buf_text += chunk
          dx = _approx_text_width(
            chunk, font_scale, char_space, word_space, h_scale, is_bold
          )
          tm = _mat_mul((1.0, 0.0, 0.0, 1.0, dx, 0.0), tm)
        elif kind == "num":
          # Negative number shifts right (in thousandths of an em)
          tx = -(val / 1000.0) * font_scale * (h_scale / 100.0)
          # Column/tab gap jump -> split span (in this PDF, word spaces are literal " ")
          if val < -250.0:
            flush()
          elif val < -160.0 and buf_text and not buf_text.endswith(" "):
            buf_text += " "
          tm = _mat_mul((1.0, 0.0, 0.0, 1.0, tx, 0.0), tm)
      flush()

    for kind, val in tokens:
      if kind != "op":
        operands.append((kind, val))
        continue

      op = val
      if op == "q":
        ctm_stack.append(ctm)
      elif op == "Q":
        if ctm_stack:
          ctm = ctm_stack.pop()
      elif op == "cm" and len(operands) >= 6:
        vals = tuple(x[1] for x in operands[-6:])
        ctm = _mat_mul(vals, ctm)
      elif op == "re" and len(operands) >= 4:
        x, y, w, h = (o[1] for o in operands[-4:])
        p0 = _mat_apply(ctm, x, y)
        p1 = _mat_apply(ctm, x + w, y + h)
        rects.append(
          RectRule(
            x0=min(p0[0], p1[0]),
            y0=min(p0[1], p1[1]),
            x1=max(p0[0], p1[0]),
            y1=max(p0[1], p1[1]),
          )
        )
      elif op == "BT":
        in_text = True
        tm = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
        tlm = tm
      elif op == "ET":
        in_text = False
      elif op == "Tf" and len(operands) >= 2:
        font_alias = str(operands[-2][1])
        font_scale = float(operands[-1][1])
      elif op == "TL" and len(operands) >= 1:
        leading = float(operands[-1][1])
      elif op == "Tc" and len(operands) >= 1:
        char_space = float(operands[-1][1])
      elif op == "Tw" and len(operands) >= 1:
        word_space = float(operands[-1][1])
      elif op == "Tz" and len(operands) >= 1:
        h_scale = float(operands[-1][1])
      elif op == "Tm" and len(operands) >= 6:
        vals = tuple(float(o[1]) for o in operands[-6:])
        tm = vals
        tlm = vals
      elif op == "Td" and len(operands) >= 2:
        tx, ty = float(operands[-2][1]), float(operands[-1][1])
        tlm = _mat_mul((1.0, 0.0, 0.0, 1.0, tx, ty), tlm)
        tm = tlm
      elif op == "TD" and len(operands) >= 2:
        tx, ty = float(operands[-2][1]), float(operands[-1][1])
        leading = -ty
        tlm = _mat_mul((1.0, 0.0, 0.0, 1.0, tx, ty), tlm)
        tm = tlm
      elif op == "T*":
        tlm = _mat_mul((1.0, 0.0, 0.0, 1.0, 0.0, -leading), tlm)
        tm = tlm
      elif op == "Tj" and in_text and operands and operands[-1][0] == "str":
        handle_text_string(operands[-1][1])
      elif op == "TJ" and in_text and operands and operands[-1][0] == "arr":
        handle_tj_array(operands[-1][1])
      elif op == "'" and in_text and operands and operands[-1][0] == "str":
        tlm = _mat_mul((1.0, 0.0, 0.0, 1.0, 0.0, -leading), tlm)
        tm = tlm
        handle_text_string(operands[-1][1])
      elif op == '"' and in_text and len(operands) >= 3 and operands[-1][0] == "str":
        word_space = float(operands[-3][1])
        char_space = float(operands[-2][1])
        tlm = _mat_mul((1.0, 0.0, 0.0, 1.0, 0.0, -leading), tlm)
        tm = tlm
        handle_text_string(operands[-1][1])

      operands.clear()

    return ParsedPage(page_number=page_index + 1, spans=spans, rects=rects)

  def parse_all_pages(self) -> list[ParsedPage]:
    return [self.parse_page(i) for i in range(len(self.page_ids))]


# ---------------------------------------------------------------------------
# Text normalization (Sentence case preserving acronyms & designators)
# ---------------------------------------------------------------------------

_BASE_ACRONYMS = {
  "ASW",
  "AAW",
  "POL",
  "VSTOL",
  "STOL",
  "VTOL",
  "ICRC",
  "R&D",
  "USN",
  "NATO",
  "RO/RO",
  "LASH",
  "TBD",
  "TU",
  "MCM",
  "MCMV",
  "MCMVS",
  "LCM",
  "LCU",
  "LCP",
  "CATAS",
  "DTAS",
  "PDMS",
  "SSM",
  "SAM",
  "USM",
  "SUM",
  "US",
  "UK",
  "ID",
  "NM",
  "EEZ",
  "SAR",
  "NBC",
  "EW",
  "SIGINT",
  "ELINT",
  "COMINT",
  "C2",
  "C3",
  "C4I",
  "HQ",
  "GPS",
  "VLF",
  "HF",
  "VHF",
  "UHF",
  "AA",
  "DDR",
  "FFR",
  "PPR",
  "STANAG",
  "AAP",
  "ADATP",
  "MAS",
  "NSA",
  "FFIRN",
  "MSM",
  "SEABEE",
}

_UNIT_TOKENS_LOWER = {"MM", "CM", "NM", "KM"}

# Common English words that collide with 2-letter STANAG designators (e.g. AN, AS, AT, AA).
# Only keep them uppercase when immediately preceded by "for" (e.g. "As for AN") or in parens.
_ENGLISH_DESIGNATOR_COLLISIONS = {
  "AN",
  "AS",
  "AT",
  "AA",
  "DE",
  "NO",
  "IN",
  "ON",
  "IT",
  "IS",
  "TO",
  "BY",
  "OF",
  "OR",
  "HE",
  "BE",
  "LV",
  "LS",
  "SS",
  "PC",
  "PB",
}


def _clean_whitespace(text: str) -> str:
  text = re.sub(r"\s+", " ", text).strip()
  # Fix accidental space before comma/period/colon/semicolon produced by span joins
  text = re.sub(r"\s+([,;:])", r"\1", text)
  text = re.sub(r",\s*,", ",", text)
  text = re.sub(r"\(\s+", "(", text)
  text = re.sub(r"\s+\)", ")", text)
  # Normalize "FRIGATE ,GENERAL" -> "FRIGATE, GENERAL"
  text = re.sub(r"\s*,\s*", ", ", text)
  # Fix missing space before '(' only after full words/acronyms (keeps w/drone(s) intact)
  text = re.sub(r"\b(ICRC|SHIP|SHIPS)\(", r"\1 (", text, flags=re.IGNORECASE)
  # Fix wrapped prefix hyphenation like "RE- SUPPLY" -> "RE-SUPPLY"
  text = re.sub(
    r"\b(RE|ANTI|NON|SELF|PRE|CO)-\s+([A-Za-z])", r"\1-\2", text, flags=re.IGNORECASE
  )
  return text.strip()


def _should_preserve_upper(
  core: str,
  designators: set[str],
  prev_word_upper: str = "",
  next_word_upper: str = "",
  in_parens: bool = False,
  is_title: bool = False,
) -> bool:
  """Return True if a token should remain uppercase in sentence-case output."""
  if not core:
    return False
  if core in _BASE_ACRONYMS:
    return True
  if not is_title and core in designators:
    # Don't turn normal English words (e.g. 'dhow', 'sloop', 'cutter', 'an', 'as', 'at') uppercase
    # unless used as an actual designator cross-reference.
    if len(core) >= 5 and core.isalpha():
      return prev_word_upper in ("FOR", "TYPED", "DESIGNATED") or in_parens
    if core in (
      "AN",
      "AS",
      "AT",
      "AA",
      "DE",
      "NO",
      "IN",
      "ON",
      "IT",
      "IS",
      "TO",
      "BY",
      "OF",
      "OR",
      "HE",
      "BE",
    ):
      if in_parens:
        return True
      return prev_word_upper == "FOR" and next_word_upper in (
        "",
        "BUT",
        "AND",
        "OR",
        "WITH",
      )
    if core in _ENGLISH_DESIGNATOR_COLLISIONS:
      return prev_word_upper in ("FOR", "TYPED", "FROM", "AS", "THAN") or in_parens
    return True
  # Pluralized acronym or designator like MCMVs, PGs, DDs
  if (
    core.endswith("S")
    and core[:-1] in (_BASE_ACRONYMS | designators)
    and len(core) >= 3
  ):
    return core[:-1] not in _ENGLISH_DESIGNATOR_COLLISIONS
  # Hyphenated tokens like LCM-6
  if "-" in core:
    parts = core.split("-")
    if all(
      p.isdigit()
      or p in _BASE_ACRONYMS
      or (p in designators and p not in _ENGLISH_DESIGNATOR_COLLISIONS)
      for p in parts
    ):
      return True
  # Slash compounds like RO/RO, R&D
  if "/" in core:
    parts = core.split("/")
    if len(parts) == 2 and all(p in _BASE_ACRONYMS for p in parts):
      return True
  return False


def to_sentence_case(text: str, designators: set[str], is_title: bool = False) -> str:
  """
  Convert ALL-CAPS PDF text to sentence case matching the sample JSON style
  while preserving NATO acronyms, ship designators, and sentence boundaries.
  """
  text = _clean_whitespace(text)
  if not text:
    return ""

  # Tokenize keeping whitespace and punctuation attached carefully
  result: list[str] = []
  cap_next = True

  # Split into whitespace-separated words and transform each
  tokens = text.split(" ")
  for idx, raw_tok in enumerate(tokens):
    # Match leading punctuation, core word, trailing punctuation
    m = re.match(r"^([(\[\"'`]*)(.*?)([)\]\"'`.,;:!?]*)$", raw_tok)
    if not m:
      result.append(raw_tok)
      continue
    lead, core, trail = m.groups()
    upper_core = core.upper()

    # Numeric or symbol-only token (e.g., "1.", "2.", "76MM", "12-200NM")
    if not re.search(r"[A-Za-z]", core):
      result.append(raw_tok)
      if (
        "." in trail
        and idx == 0
        or (re.fullmatch(r"\d+", core) and trail == ".")
        or any(p in trail for p in ".!?")
      ):
        cap_next = True
      continue

    # Handle attached units like 76MM, 12-200NM
    unit_m = re.fullmatch(r"(\d+(?:[.,–-]\d+)?)([A-Z]{2})", upper_core)
    if unit_m and unit_m.group(2) in _UNIT_TOKENS_LOWER:
      result.append(f"{lead}{unit_m.group(1)}{unit_m.group(2).lower()}{trail}")
      cap_next = any(p in trail for p in ".!?")
      continue

    # Handle "MCMVS" special case nicely
    prev_upper = re.sub(r"[^A-Za-z]", "", tokens[idx - 1]).upper() if idx > 0 else ""
    next_upper = (
      re.sub(r"[^A-Za-z]", "", tokens[idx + 1]).upper() if idx + 1 < len(tokens) else ""
    )
    in_parens = "(" in lead and ")" in trail

    if upper_core == "MCMVS":
      out_core = "MCMVs"
    elif upper_core == "I.E." or upper_core == "I.E":
      out_core = "i.e."
    elif upper_core == "E.G." or upper_core == "E.G":
      out_core = "e.g."
    elif upper_core == "AS" and idx == 0 and is_title:
      out_core = "As"
    elif _should_preserve_upper(
      upper_core, designators, prev_upper, next_upper, in_parens, is_title=is_title
    ):
      out_core = upper_core
    elif upper_core == "W/DRONE" or upper_core == "W/DRONE(S)":
      out_core = upper_core.lower()
    elif "/" in core:
      # Handle slashes like "AIRCRAFT/HELICOPTER", "ICRC/RED", "RED CROSS/RED CRESCENT"
      sub_parts = core.split("/")
      converted_subs = []
      for s_idx, sp in enumerate(sub_parts):
        sp_u = sp.upper()
        if _should_preserve_upper(
          sp_u, designators, prev_upper, next_upper, in_parens, is_title=is_title
        ):
          converted_subs.append(sp_u)
        elif (
          not is_title
          and sp_u == "RED"
          and idx + 1 < len(tokens)
          and "CRESCENT" in tokens[idx + 1].upper()
        ):
          converted_subs.append("Red")
        elif (
          not is_title
          and sp_u == "CROSS"
          and s_idx == 0
          and len(sub_parts) > 1
          and sub_parts[1].upper() == "RED"
        ):
          converted_subs.append("Cross")
        else:
          converted_subs.append(
            sp.lower().capitalize() if (cap_next and s_idx == 0) else sp.lower()
          )
      out_core = "/".join(converted_subs)
    elif "-" in core:
      sub_parts = core.split("-")
      converted_subs = []
      for s_idx, sp in enumerate(sub_parts):
        sp_u = sp.upper()
        if _should_preserve_upper(
          sp_u, designators, prev_upper, next_upper, in_parens, is_title=is_title
        ):
          converted_subs.append(sp_u)
        else:
          w_low = sp.lower()
          if cap_next and s_idx == 0 and w_low:
            w_low = w_low[0].upper() + w_low[1:]
          converted_subs.append(w_low)
      out_core = "-".join(converted_subs)
    else:
      # Normal word: keep lowercase unless sentence start
      if core.upper() == "A" and cap_next:
        out_core = "A"
      elif cap_next:
        w_low = core.lower()
        out_core = w_low[0].upper() + w_low[1:] if w_low else w_low
      else:
        out_core = core.lower()

    # Check proper nouns in PDF prose (Red Cross/Red Crescent, Committee, China, Middle Eastern)
    if not is_title and out_core in (
      "committee",
      "red",
      "cross",
      "crescent",
      "china",
      "middle",
      "eastern",
      "north",
      "atlantic",
    ):
      if (
        out_core == "red"
        and idx + 1 < len(tokens)
        and any(k in tokens[idx + 1].upper() for k in ("CROSS", "CRESCENT"))
      ):
        out_core = "Red"
      elif out_core in ("cross", "crescent", "committee", "china", "middle", "eastern"):
        out_core = out_core.capitalize()

    # Keep "Int." capitalized in "Int. Committee"
    if not is_title and upper_core == "INT" and "." in trail:
      out_core = "Int"

    result.append(f"{lead}{out_core}{trail}")

    # Decide whether next token starts a new sentence
    if any(p in trail for p in ".!?"):
      # Don't capitalize after abbreviations like "e.g.", "i.e.", "eg.", "int.", "approx.", "desig."
      if upper_core in (
        "EG",
        "E.G",
        "IE",
        "I.E",
        "INT",
        "NO",
        "APPROX",
        "ETC",
        "DESIG",
      ):
        cap_next = False
      else:
        cap_next = True
    else:
      cap_next = False

  return " ".join(result)


# ---------------------------------------------------------------------------
# Line clustering helpers
# ---------------------------------------------------------------------------


def _group_spans_into_lines(
  spans: list[TextSpan], y_tol: float = 3.2
) -> list[list[TextSpan]]:
  """Group text spans sharing roughly the same baseline y into sorted left-to-right lines."""
  if not spans:
    return []
  ordered = sorted(spans, key=lambda s: (-s.y, s.x))
  lines: list[list[TextSpan]] = [[ordered[0]]]
  for sp in ordered[1:]:
    if abs(sp.y - lines[-1][0].y) <= y_tol:
      lines[-1].append(sp)
    else:
      lines.append([sp])
  for line in lines:
    line.sort(key=lambda s: s.x)
  return lines


def _cluster_coords(values: list[float], tol: float = 3.0) -> list[float]:
  if not values:
    return []
  vals = sorted(values)
  clusters: list[list[float]] = [[vals[0]]]
  for v in vals[1:]:
    if abs(v - clusters[-1][-1]) <= tol:
      clusters[-1].append(v)
    else:
      clusters.append([v])
  return [sum(c) / len(c) for c in clusters]


def _is_header_or_footer(line_text: str, y: float) -> bool:
  up = line_text.upper().strip()
  if y > 755 or y < 60:
    return True
  if up in ("NATO UNCLASSIFIED",):
    return True
  if re.fullmatch(r"[AB]\s*-\s*\d+", up):
    return True
  if re.fullmatch(r"-\s*\d+\s*-", up):
    return True
  if up.startswith("1126E-"):
    return True
  if up in ("ANNEX A TO", "ANNEX B TO", "STANAG 1166", "(EDITION 6)"):
    return True
  return False


# ---------------------------------------------------------------------------
# Annex A parser -> watercraft_functions
# ---------------------------------------------------------------------------


def _parse_annex_a(pages: list[ParsedPage]) -> list[dict[str, str]]:
  """
  Parse Annex A 'DEFINITIONS AND GROUPINGS' verbatim from the PDF.
  Returns entries in the exact schema:
    - top-level: {"name", "short_name", "description"}
    - nested:    {"parent", "name", "short_name", "description"}
  """
  annex_a_lines: list[tuple[float, str, list[TextSpan]]] = []
  started = False
  stopped = False

  for page in pages:
    if stopped:
      break
    lines = _group_spans_into_lines(page.spans)
    for line in lines:
      text = _clean_whitespace(" ".join(sp.text for sp in line))
      if not text or _is_header_or_footer(text, line[0].y):
        continue
      up = text.upper()
      if "DEFINITIONS AND GROUPINGS" in up:
        started = True
        continue
      if not started:
        continue
      if (
        "PREFIXES AND SUFFIXES" in up
        or "ANNEX B TO" in up
        or "STANDARD SHIP DESIGNATORS BY TYPE" in up
      ):
        stopped = True
        break
      annex_a_lines.append((line[0].x, text, line))

  functions: list[dict[str, str]] = []
  current_top_name: str | None = None
  current_item: dict[str, str] | None = None
  description_parts: list[str] = []

  def flush_current() -> None:
    nonlocal current_item, description_parts
    if current_item is not None:
      desc = _clean_whitespace(" ".join(description_parts))
      # Drop wrapped intro sentence preceding the numbered groupings list
      desc = re.sub(
        r"\s*The general rationale\b.*$", "", desc, flags=re.IGNORECASE
      ).strip()
      current_item["description"] = desc
      functions.append(current_item)
      current_item = None
      description_parts = []

  for x, text, _spans in annex_a_lines:
    # Skip intro paragraph "3. For clarity and simplicity..."
    if re.match(r"^3\.\s+For clarity", text):
      continue

    # Top-level item: "a. Combatants. ..." or "b. Non-combatants. ..."
    m_top = re.match(r"^[a-z]\.\s+([A-Za-z][A-Za-z\- ]+?)\.\s*(.*)$", text)
    if m_top and x < 120:
      flush_current()
      name = m_top.group(1).strip()
      rest = m_top.group(2).strip()
      # Drop trailing "The general rationale behind the groupings..."
      rest = re.split(r"\s+The general rationale\b", rest)[0].strip()
      current_top_name = name
      current_item = {
        "name": name,
        "short_name": "",
        "description": "",
      }
      if rest:
        description_parts = [rest]
      continue

    # Numbered sub-item: "(1) Submarines. All self-propelled..."
    m_sub = re.match(r"^\(\d+\)\s+([A-Za-z][A-Za-z0-9/\-\s]+?)\.\s*(.*)$", text)
    if m_sub and current_top_name:
      flush_current()
      name = m_sub.group(1).strip()
      rest = m_sub.group(2).strip()
      current_item = {
        "parent": current_top_name,
        "name": name,
        "short_name": "",
        "description": "",
      }
      if rest:
        description_parts = [rest]
      continue

    # Continuation lines for current item
    if current_item is not None and text:
      description_parts.append(text)

  flush_current()
  return functions


# ---------------------------------------------------------------------------
# Annex B parser -> watercraft_roles + section headings
# ---------------------------------------------------------------------------


def _detect_annex_b_grid(page: ParsedPage) -> tuple[list[float], list[float]] | None:
  """Detect (column_x_lines, row_y_lines_desc) from thin PDF border rectangles."""
  v_xs = [
    (r.x0 + r.x1) / 2.0
    for r in page.rects
    if r.width < 3.5 and r.height > 15.0 and r.y0 > 55.0 and r.y1 < 765.0
  ]
  cols = _cluster_coords(v_xs, tol=4.0)
  if len(cols) < 4:
    return None
  x_left = cols[0]
  # Table horizontal borders are drawn per cell (anchored at x_left, width >= 50).
  h_ys = [
    (r.y0 + r.y1) / 2.0
    for r in page.rects
    if r.height < 3.5
    and r.width > 50.0
    and r.x0 < x_left + 10.0
    and r.y0 > 55.0
    and r.y1 < 765.0
  ]
  rows = sorted(_cluster_coords(h_ys, tol=2.5), reverse=True)
  if len(rows) < 2:
    return None
  return cols, rows


def _parse_annex_b_raw(
  pages: list[ParsedPage],
) -> tuple[list[dict[str, str]], list[str]]:
  """
  Parse every Annex B table page verbatim into raw uppercase rows:
    {"section_top": str, "section_heading": str, "designator": str, "title": str, "description": str}
  Also returns the ordered list of unique Annex B section headings encountered.
  """
  rows_out: list[dict[str, str]] = []
  seen_headings: list[str] = []

  current_top = "COMBATANTS"
  current_heading = ""
  in_annex_b = False

  for page in pages:
    # Detect start of Annex B
    full_up = " ".join(sp.text for sp in page.spans).upper()
    if "STANDARD SHIP DESIGNATORS BY TYPE" in full_up or (
      in_annex_b and "CATEGORY/" in full_up and "DESIGNATOR" in full_up
    ):
      in_annex_b = True
    if not in_annex_b:
      continue

    grid = _detect_annex_b_grid(page)
    if not grid:
      continue
    cols, h_lines = grid
    x_left, x_col1, x_col2, x_right = cols[0], cols[1], cols[2], cols[-1]

    for r_idx in range(len(h_lines) - 1):
      y_top = h_lines[r_idx]
      y_bot = h_lines[r_idx + 1]
      if y_top - y_bot < 8.0:
        continue

      band_spans = [
        sp
        for sp in page.spans
        if (y_bot - 1.5) <= sp.y <= (y_top + 1.5)
        and (x_left - 2.0) <= sp.x <= (x_right + 2.0)
      ]
      if not band_spans:
        continue

      # Check if this band contains the repeated column header row.
      # On some pages (e.g., B-16 APCT), the horizontal rule below the header is omitted,
      # so strip only the header lines and continue parsing any data row below them.
      all_text = _clean_whitespace(" ".join(sp.text for sp in band_spans))
      all_up = all_text.upper()
      if (
        "CATEGORY/" in all_up
        and "REPORTING TITLE" in all_up
        and "DESCRIPTION" in all_up
      ):
        header_ys = [
          sp.y
          for sp in band_spans
          if any(
            k in sp.text.upper()
            for k in ("CATEGORY/", "DESIGNATOR", "REPORTING TITLE", "DESCRIPTION")
          )
          and sp.is_bold
        ]
        if header_ys:
          cutoff_y = min(header_ys) - 4.0
          band_spans = [sp for sp in band_spans if sp.y < cutoff_y]
          if not band_spans:
            continue
          all_text = _clean_whitespace(" ".join(sp.text for sp in band_spans))
          all_up = all_text.upper()
        else:
          continue

      # Check for top-level banner rows
      if "COMBATANT TYPE DESIGNATORS" in all_up and "NON-COMBATANT" not in all_up:
        current_top = "COMBATANTS"
        continue
      if "NON-COMBATANT TYPE DESIGNATORS" in all_up:
        current_top = "NON-COMBATANTS"
        continue

      # Partition spans into the 3 table columns
      col_spans: list[list[TextSpan]] = [[], [], []]
      for sp in band_spans:
        if sp.x < x_col1 - 1.0:
          col_spans[0].append(sp)
        elif sp.x < x_col2 - 1.0:
          col_spans[1].append(sp)
        else:
          col_spans[2].append(sp)

      def join_col(spans_list: list[TextSpan]) -> str:
        if not spans_list:
          return ""
        lines = _group_spans_into_lines(spans_list, y_tol=3.2)
        return _clean_whitespace(" ".join(" ".join(s.text for s in ln) for ln in lines))

      c0 = join_col(col_spans[0])
      c1 = join_col(col_spans[1])
      c2 = join_col(col_spans[2])

      # Skip NOTE banner rows (e.g., "NOTE: ANY COASTAL PATROL TYPE...")
      if c0.upper().startswith("NOTE:") or all_up.startswith("NOTE:"):
        continue

      # Detect sub-category heading rows (bold text spanning col0 and/or col1 with empty col2)
      # Example: "NAVAL SUBMARINES", "AMPHIBIOUS WARFARE SHIP TYPES", "MISCELLANEOUS TYPES"
      is_heading_row = False
      if c2 == "":
        # In the PDF, headings start near the left edge or span col0+col1 with all bold spans
        heading_spans = col_spans[0] + col_spans[1]
        if heading_spans and all(sp.is_bold for sp in heading_spans):
          is_heading_row = True

      if is_heading_row:
        heading_text = _clean_whitespace(f"{c0} {c1}")
        if heading_text:
          current_heading = heading_text
          if heading_text not in seen_headings:
            seen_headings.append(heading_text)
        continue

      # Normal data row
      if not c0:
        continue

      rows_out.append(
        {
          "section_top": current_top,
          "section_heading": current_heading,
          "designator": c0,
          "title": c1,
          "description": c2,
        }
      )

  return rows_out, seen_headings


def _map_heading_to_kind(
  heading: str,
  section_top: str,
  functions: list[dict[str, str]],
) -> tuple[str, dict[str, str] | None]:
  """
  Map an Annex B table heading (e.g. 'NAVAL SUBMARINES') to the matching
  verbatim Annex A kind name. If the heading has no Annex A definition
  (e.g. 'LANDING CRAFT', 'FISHING VESSEL TYPES', 'HOVERCRAFT', 'SUBMERSIBLES',
  'PLEASURE CRAFT TYPES', 'MISCELLANEOUS TYPES'), return a new kind entry
  to insert into watercraft_functions with empty short_name and description.
  """
  norm_heading = heading.upper().strip()
  by_norm = {f["name"].upper(): f["name"] for f in functions}

  def find_function(*candidates: str) -> str | None:
    for cand in candidates:
      cu = cand.upper()
      if cu in by_norm:
        return by_norm[cu]
      for f_up, f_name in by_norm.items():
        if cu in f_up or f_up in cu:
          return f_name
    return None

  # Direct matches to Annex A definitions (using verbatim Annex A names)
  mapping_rules: list[tuple[str, tuple[str, ...]]] = [
    ("SUBMARINE", ("Submarines",)),
    ("PRINCIPAL SURFACE COMBATANT", ("Principal Surface Combatants",)),
    ("COASTAL PATROL", ("Patrol Vessels",)),
    ("MINEWARFARE", ("Mine Warfare Vessels",)),
    ("AMPHIBIOUS WARFARE", ("Amphibious Warfare Vessels",)),
    ("GOVERNMENT-OWNED", ("Government-owned",)),
    ("AUXILIARY", ("Auxiliary Vessels",)),
    ("SERVICE CRAFT", ("Service and Support Vessels",)),
    ("MERCHANT", ("Merchant",)),
  ]

  for key, cands in mapping_rules:
    if key in norm_heading:
      matched = find_function(*cands)
      if matched:
        return matched, None

  # Annex B structural headings without standalone Annex A prose entries
  top_parent = find_function(
    "Combatants" if section_top == "COMBATANTS" else "Non-combatants"
  ) or ("Combatants" if section_top == "COMBATANTS" else "Non-combatants")
  if "LANDING CRAFT" in norm_heading:
    parent_name = find_function("Amphibious Warfare Vessels") or top_parent
    label = "Landing craft"
  elif "FISHING" in norm_heading:
    parent_name = find_function("Merchant") or top_parent
    label = "Fishing vessel types"
  elif "HOVERCRAFT" in norm_heading:
    parent_name = top_parent
    label = "Hovercraft"
  elif "SUBMERSIBLE" in norm_heading:
    parent_name = top_parent
    label = "Submersibles"
  elif "PLEASURE CRAFT" in norm_heading:
    parent_name = top_parent
    label = "Pleasure craft types"
  elif "MISCELLANEOUS" in norm_heading:
    parent_name = top_parent
    label = "Miscellaneous types"
  else:
    parent_name = top_parent
    label = heading.title()

  if label.upper() in by_norm:
    return by_norm[label.upper()], None

  new_kind = {
    "parent": parent_name,
    "name": label,
    "short_name": "",
    "description": "",
  }
  return label, new_kind


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def parse_stanag_1166_pdf(
  pdf_path: str | Path,
  output_dir: str | Path | None = None,
  raw_case: bool = False,
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
  """
  Parse a NATO STANAG 1166 (Edition 6) PDF using only the Python standard library.

  Args:
      pdf_path: Path to the STANAG 1166 PDF file.
      output_dir: Optional directory where 'watercraft_functions.json' and
          'watercraft_roles.json' will be written.
      raw_case: If True, keep original PDF uppercase text verbatim.
          If False (default), normalize prose to sentence case while
          preserving NATO acronyms and ship designators.

  Returns:
      A tuple (watercraft_functions, watercraft_roles), each matching the
      exact JSON schema requested.
  """
  pdf = PurePythonPDF(pdf_path)
  pages = pdf.parse_all_pages()

  functions = _parse_annex_a(pages)
  raw_rows, headings = _parse_annex_b_raw(pages)

  # Collect all ship designator codes dynamically so cross-references stay uppercase.
  # Exclude designators identical to their own reporting title (e.g. YAWL, DHOW, SLOOP)
  # so normal English nouns in prose stay lowercase.
  designators: set[str] = set()
  for row in raw_rows:
    code = row["designator"].split()[0].strip().upper()
    title_up = row["title"].strip().upper()
    if code.isalpha() and len(code) <= 8 and code != title_up:
      designators.add(code)

  # Map Annex B headings to kind entries, inserting missing structural headings
  # directly after their logical parent for tidy ordering.
  heading_to_parent: dict[str, str] = {}
  for h in headings:
    # Determine section_top for this heading from first row using it
    sec_top = next(
      (r["section_top"] for r in raw_rows if r["section_heading"] == h),
      "NON-COMBATANTS",
    )
    parent_name, new_function = _map_heading_to_kind(h, sec_top, functions)
    heading_to_parent[h] = parent_name
    if new_function is not None:
      # Insert right after its parent if possible
      insert_at = len(functions)
      for i, f in enumerate(functions):
        if f["name"] == new_function["parent"]:
          insert_at = i + 1
          break
      functions.insert(insert_at, new_function)

  # Normalize functions casing (preserving verbatim PDF wording)
  if not raw_case:
    for f in functions:
      # Only sentence-case descriptions; keep verbatim Annex A grouping names
      # (with natural sentence casing for multi-word capitalized terms if needed)
      f["description"] = (
        to_sentence_case(f["description"], designators, is_title=False)
        if f["description"]
        else ""
      )
      # Normalize Annex A names like "Principal Surface Combatants" -> "Principal surface combatants"
      if f["name"] not in ("Combatants", "Non-combatants", "Coastguard"):
        words = f["name"].split(" ")
        norm_words = []
        for wi, w in enumerate(words):
          if "/" in w:
            parts = w.split("/")
            norm_words.append(
              "/".join(
                p.lower().capitalize() if wi == 0 and pi == 0 else p.lower()
                for pi, p in enumerate(parts)
              )
            )
          elif w.upper() in _BASE_ACRONYMS:
            norm_words.append(w.upper())
          else:
            lw = w.lower()
            norm_words.append(lw[0].upper() + lw[1:] if wi == 0 and lw else lw)
        new_name = " ".join(norm_words)
        old_name = f["name"]
        f["name"] = new_name
        # Update references in other functions and heading_to_parent
        for other in functions:
          if other.get("parent") == old_name:
            other["parent"] = new_name
        for hk, hv in list(heading_to_parent.items()):
          if hv == old_name:
            heading_to_parent[hk] = new_name

  # Build watercraft_roles strictly matching {parent, name, designator, description}
  roles: list[dict[str, str]] = []
  for row in raw_rows:
    parent_name = heading_to_parent.get(row["section_heading"], row["section_heading"])
    title = (
      row["title"]
      if raw_case
      else to_sentence_case(row["title"], designators, is_title=True)
    )
    desc = (
      row["description"]
      if raw_case
      else to_sentence_case(row["description"], designators, is_title=False)
    )
    roles.append(
      {
        "parent": parent_name,
        "name": title,
        "designator": row["designator"],
        "description": desc,
      }
    )

  if output_dir is not None:
    out_path = Path(output_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    (out_path / "watercraft_functions.json").write_text(
      json.dumps(functions, indent=2, ensure_ascii=False) + "\n",
      encoding="utf-8",
    )
    (out_path / "watercraft_roles.json").write_text(
      json.dumps(roles, indent=2, ensure_ascii=False) + "\n",
      encoding="utf-8",
    )

  return functions, roles


def main() -> None:
  parser = argparse.ArgumentParser(
    description="Parse NATO STANAG 1166 (Edition 6) PDF into watercraft_functions.json and watercraft_roles.json (stdlib only)."
  )
  parser.add_argument("pdf_path", help="Path to the STANAG 1166 PDF file")
  parser.add_argument(
    "-o",
    "--output-dir",
    default=".",
    help="Directory to write watercraft_functions.json and watercraft_roles.json (default: current directory)",
  )
  parser.add_argument(
    "--raw-case",
    action="store_true",
    help="Preserve original uppercase PDF text instead of converting to sentence case",
  )
  args = parser.parse_args()

  functions, roles = parse_stanag_1166_pdf(
    args.pdf_path, output_dir=args.output_dir, raw_case=args.raw_case
  )
  out = Path(args.output_dir)
  print(
    f"Parsed {len(functions)} watercraft functions -> {out / 'watercraft_functions.json'}"
  )
  print(f"Parsed {len(roles)} watercraft roles -> {out / 'watercraft_roles.json'}")


if __name__ == "__main__":
  main()
