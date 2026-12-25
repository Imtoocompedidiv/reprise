"""Merges real workbooks, written by Excel, LibreOffice, Google Sheets and others.

    python tests/corpus.py fetch corpus          downloads the test files of Apache POI and LibreOffice
    python tests/corpus.py check corpus work     merges each of them and checks the result

Each workbook gets two edits, made here on the text of the part and not by the engine: A changes one cell and
B another one. The merge must hold both, keep every other cell, formula and setting, and leave the parts that
do not depend on these cells as they were, to the byte.

Then the fullest sheet of each workbook loses all its cells but the first text or number of each row, for the
base and for A. B is the workbook as it is: all it holds has to be written into the file of A, which has none
of its texts, and openpyxl must read the same cells and the same formats in both.
"""
import collections
import hashlib
import io
import json
import pathlib
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

from openpyxl import load_workbook
from openpyxl.cell import Cell
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.styles import Side
from openpyxl.styles.cell_style import StyleArray

# Pinned: a commit names its contents.
SOURCES = {
    "poi": ("https://github.com/apache/poi", "4d758475a9c63935eebb7f3bc45cb5fa44441f52", "test-data/spreadsheet", "Apache-2.0"),
    "libreoffice": ("https://github.com/LibreOffice/core", "9c5400208b328bde9ae0a756b3aab13ff5568c7b", "sc/qa/unit/data/xlsx", "MPL-2.0"),
}
MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
CELL = re.compile(r"<((?:\w+:)?)c\b([^>]*?)(?:/>|>(.*?)</\1c>)", re.S)
LIMIT = 6_000_000
# Files made to be refused. Any other refusal is a defect.
REFUSED = {
    "poi/54764.xlsx": "document type declaration, with entities that expand into gigabytes",
    "poi/54764-2.xlsx": "the same",
    "poi/invalid_cell_reference.xlsx": "a cell whose address is B",
    "poi/poc-shared-strings.xlsx": "two rows numbered 0",
    "poi/sample-beta.xlsx": "a text that is not in the table of texts",
    "poi/xlsx-corrupted.xlsx": "a part without any element",
    "libreoffice/tdf122336.xlsx": "a cell whose address is 1_1",
    "libreoffice/too-many-cols-rows.xlsx": "a column after the last one",
}


def fetch(folder):
    for name, (url, commit, path, _) in SOURCES.items():
        clone = folder / name
        clone.mkdir(parents=True, exist_ok=True)
        git = lambda *args: subprocess.run(["git", "-C", str(clone), *args], check=True, stdout=subprocess.DEVNULL)
        git("init", "-q")
        git("sparse-checkout", "set", "--no-cone", f"/{path}/*.xlsx", f"/{path}/*.xlsm")
        git("fetch", "-q", "--depth", "1", "--filter=blob:none", url, commit)
        git("-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD")
        print(name, commit[:10], sum(1 for _ in clone.glob(f"{path}/*.xls[xm]")), "files")


def read(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {i.filename: z.read(i) for i in z.infolist() if not i.is_dir()}


def write(parts, method=zipfile.ZIP_DEFLATED):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", method) as z:
        for name, data in parts.items():
            z.writestr(name, data)
    return out.getvalue()


def position(cell):
    """Row and column of an address, zeros when it is not one."""
    letters, digits = re.match(r"([A-Z]*)(\d*)", cell.upper()).groups()
    column = 0
    for c in letters:
        column = column * 26 + ord(c) - 64
    return int(digits or 0), column


def constants(text):
    """Cells of a sheet that hold a constant, and not one of the results of an array formula."""
    arrays = [[position(x) for x in (ref.split(":") * 2)[:2]] for tag in re.findall(r"<(?:\w+:)?f\b[^>]*\bt=\"(?:array|dataTable)\"[^>]*>", text) for ref in re.findall(r'\bref="([A-Z\d:]+)"', tag)]
    for m in CELL.finditer(text):
        row, column = position(address(m).group(1)) if address(m) else (0, 0)
        if any(first[0] <= row <= last[0] and first[1] <= column <= last[1] for first, last in arrays):
            continue
        inner = m.group(3) or ""
        if re.search(r"<(?:\w+:)?(v|is)\b", inner) and not re.search(r"<(?:\w+:)?f\b", inner):
            yield m


def change(text, cell, value):
    """The same part with another number in one cell."""
    prefix, attributes = cell.group(1), re.sub(r"""\s(?:t|cm|vm)=("[^"]*"|'[^']*')""", "", cell.group(2))
    return text[:cell.start()] + f"<{prefix}c{attributes}><{prefix}v>{value}</{prefix}v></{prefix}c>" + text[cell.end():]


def address(cell):
    return re.search(r"""\br=["'](\w+)["']""", cell.group(2))


def variants(data):
    """A, B, the expected parts and the sheet concerned. None when no sheet has two constants."""
    parts = read(data)
    # The titles of a table are texts, for Excel. A number is not a change that somebody could make there.
    titles = {position(a)[0] for n in parts if re.match(r"xl/tables/", n) for a in re.findall(r'<(?:\w+:)?table\b[^>]*\bref="(\w+)', parts[n].decode("utf-8", "replace"))}
    for name in sorted(parts):
        if not re.fullmatch(r"xl/worksheets/[^/]+\.xml", name, re.I) or not parts[name][:200].isascii():
            continue
        try:
            text = parts[name].decode("utf-8")
        except UnicodeDecodeError:
            continue
        found = [m for m in constants(text) if address(m) and position(address(m).group(1))[0] not in titles]
        if len(found) < 2:
            continue
        first, last = found[len(found) // 3], found[-1]
        a = {**parts, name: change(text, first, 987654).encode()}
        b = {**parts, name: change(text, last, 123456).encode()}
        both = {**parts, name: change(change(text, last, 123456), first, 987654).encode()}
        return a, b, both, name, (address(first).group(1), address(last).group(1))
    return None


def thinned(parts):
    """The workbook before anybody filled its fullest sheet: rows only keep their first constant."""
    texts = {n: d.decode("utf-8", "replace") for n, d in parts.items() if re.fullmatch(r"xl/worksheets/[^/]+\.xml", n, re.I)}
    name = max(texts, key=lambda n: len(CELL.findall(texts[n])))

    def first(row):
        cells = [c for c in CELL.finditer(row.group(2)) if re.search(r"<(?:\w+:)?(v|is)\b", c.group(3) or "") and not re.search(r"<(?:\w+:)?f\b", c.group(3))]
        return row.group(1) + "".join(c.group(0) for c in cells[:1]) + row.group(3)

    texts[name] = re.sub(r"(<((?:\w+:)?)row\b[^>]*(?<!/)>)(.*?)(</\2row>)", lambda m: first(re.match(r"(<[^>]*>)(.*)(</[^>]*>)$", m.group(0), re.S)), texts[name], flags=re.S)
    before = {**parts, name: texts[name].encode()}
    # Texts are numbered: those that nobody uses any more leave an empty place.
    used = {int(i) for t in texts.values() for c in CELL.finditer(t) if ' t="s"' in c.group(2) for i in re.findall(r"<(?:\w+:)?v>(\d+)<", c.group(3) or "")}
    for shared in [n for n in parts if n.lower() == "xl/sharedstrings.xml"]:
        number = iter(range(10**9))
        blank = lambda m: m.group(0) if next(number) in used else f"<{m.group(1)}si><{m.group(1)}t/></{m.group(1)}si>"
        before[shared] = re.sub(r"<((?:\w+:)?)si\b[^>]*?(?:/>|>.*?</\1si>)", blank, parts[shared].decode("utf-8", "replace"), flags=re.S).encode()
    return before


def look(style):
    """What a format shows. Left out: what is empty or false, a border without a line, the hints that only serve to replace a font."""
    if not hasattr(style, "__attrs__"):
        return style
    if isinstance(style, Side) and not style.style:
        return {}
    return {k: look(v) for k in (*style.__attrs__, *style.__elements__) if (v := getattr(style, k, None)) and look(v) and k not in ("family", "charset", "scheme")}


def all_cells(book):
    """All cells of a workbook that hold something or have a format, as openpyxl reads them."""
    out, looks = {}, {}

    def look_of(cell):
        style = tuple(cell._style or [0] * 9)
        if style not in looks:
            cell._style = StyleArray(style)
            looks[style] = [cell.number_format, *map(look, (cell.font, cell.fill, cell.border, cell.alignment, cell.protection))]
        return looks[style]

    for ws in book:
        plain = look_of(Cell(ws, 1, 1))
        for (row, column), c in getattr(ws, "_cells", {}).items():
            v = getattr(c.value, "text", c.value)
            if isinstance(v, CellRichText):
                v = [(str(x), look(x.font) if isinstance(x, TextBlock) else {}) for x in v]
                v = "".join(text for text, _ in v) if not any(font for _, font in v) else v
            if isinstance(v, str):
                v = re.sub(r"_x000d_", "\r", v, flags=re.I) if v[:1] != "=" else re.sub(r"\s+", "", v)
            if v is not None or look_of(c) != plain:
                out[ws.title, row, column] = (v, look_of(c))
    return out


def formats(parts):
    """Number of the first format that says the same as each one. The "apply" marks only tell how it was made."""
    data = next((parts[n] for n in parts if n.lower() == "xl/styles.xml"), None)
    seen, out = {}, []
    for group in ET.fromstring(data) if data else []:
        if local(group) == "cellXfs":
            for xf in group:
                for name in [n for n in xf.attrib if n.startswith("apply")]:
                    del xf.attrib[name]
                out.append(seen.setdefault(ET.canonicalize(ET.tostring(xf), strip_text=True), len(out)))
    return out


def local(e):
    return e.tag.rsplit("}", 1)[-1]


def view(parts, name):
    """A sheet as values: what each cell holds, without the results of formulas, and all that surrounds the cells."""
    styles = formats(parts)
    shared = next((parts[n] for n in parts if n.lower() == "xl/sharedstrings.xml"), None)
    strings = [[ET.canonicalize(ET.tostring(x), strip_text=False) for x in si] for si in ET.fromstring(shared)] if shared else []
    root = ET.fromstring(parts[name])
    cells, arrays, row, column = {}, [], 0, 0
    for c in root.iter():
        if local(c) == "row":
            row, column = int(c.get("r", row + 1)), 0
        if local(c) != "c":
            continue
        # The address may be left out: the cell is then the next one.
        row, column = position(c.get("r")) if c.get("r") else (row, column + 1)
        kind = c.get("t", "n")
        inner = {local(x): x for x in c}
        value = None
        if "f" in inner:
            value = ("formula", inner["f"].text, tuple(sorted(inner["f"].attrib.items())))
        elif "v" in inner:
            value = ("text", strings[int(inner["v"].text)]) if kind == "s" and inner["v"].text else (kind, inner["v"].text)
        elif "is" in inner:
            value = ("text", [ET.canonicalize(ET.tostring(x)) for x in inner["is"]])
        style = int(c.get("s", "0"))
        if value and value[0] == "formula" and inner["f"].get("t") in ("array", "dataTable"):
            arrays.append([position(x) for x in (inner["f"].get("ref", "A1").split(":") * 2)[:2]])
        elif any(first[0] <= row <= last[0] and first[1] <= column <= last[1] for first, last in arrays):
            value = "result of an array formula"
        cells[row, column] = (value, styles[style] if style < len(styles) else style)
    around = [ET.canonicalize(ET.tostring(e)) for e in root if local(e) not in ("sheetData", "dimension")]
    return cells, around


def check(corpus, work, only=""):
    work.mkdir(parents=True, exist_ok=True)
    count, makers, expected, filled, problems = collections.Counter(), collections.Counter(), {}, {}, []
    for source, (_, _, path, _) in SOURCES.items():
        for file in sorted((corpus / source / path).glob("*.xls[xm]")):
            if only not in file.name:
                continue
            data = file.read_bytes()
            count["files"] += 1
            if len(data) > LIMIT:
                count["larger than 6 MB"] += 1
                continue
            try:
                found = variants(data)
            except (zipfile.BadZipFile, NotImplementedError, OSError, RuntimeError, ValueError):
                count["encrypted or damaged"] += 1
                continue
            if not found:
                count["fewer than two constants in every sheet"] += 1
                continue
            a, b, both, sheet, cells = found
            name = hashlib.sha256(f"{source}/{file.name}".encode()).hexdigest()[:12]
            expected[name] = (f"{source}/{file.name}", a, both, sheet, cells)
            whole = read(data)
            for side, parts in (("base", whole), ("a", a), ("b", b)):
                (work / f"{name}-{side}.xlsx").write_bytes(write(parts))
            # A only differs from the base by its compression: otherwise the answer would be B, without any merge.
            thin = write(thinned(whole)), write(thinned(whole), zipfile.ZIP_STORED), write(whole)
            filled[f"{name}-filled"] = f"{source}/{file.name}"
            for side, content in zip(("base", "a", "b"), thin):
                (work / f"{name}-filled-{side}.xlsx").write_bytes(content)
    subprocess.run(["node", str(pathlib.Path(__file__).parent / "support" / "merge-folder.ts"), str(work)], check=True)
    report = json.loads((work / "merges.json").read_text(encoding="utf-8"))
    for name, (label, a, both, sheet, cells) in expected.items():
        result = report[name]
        if "error" in result:
            count["refused"] += 1
            if label not in REFUSED:
                problems.append(f"{label}: {result['error'][:400]}")
            continue
        app = next((v for k, v in a.items() if k.lower() == "docprops/app.xml"), b"")
        maker = re.search(rb"<(?:\w+:)?Application>([^<]*)", app)
        google = not app and b'state="visible"' in a.get("xl/workbook.xml", b"")
        makers["Google Sheets" if google else re.split(r"[/$]|\s\d", maker.group(1).decode())[0].strip() if maker else "no name"] += 1
        merged = read((work / f"{name}-merged.xlsx").read_bytes())
        if result["conflicts"]:
            problems.append(f"{label}: conflicts {result['conflicts'][:3]}")
            continue
        (got, around), (wanted, before) = view(merged, sheet), view(both, sheet)
        for key in got.keys() | wanted.keys():
            if got.get(key) != wanted.get(key):
                problems.append(f"{label} {sheet} {key}: {str(got.get(key))[:150]} instead of {str(wanted.get(key))[:150]}")
        if around != before:
            problems.append(f"{label} {sheet}: something around the cells changed: {[x[:200] for x in around if x not in before][:2]} instead of {[x[:200] for x in before if x not in around][:2]}")
        # Other parts: the same bytes, except where a value depends on the edited cells.
        for part in a.keys() | merged.keys():
            if part == sheet or merged.get(part) == a.get(part):
                count["parts untouched"] += part != sheet
                continue
            nameless = lambda data: re.sub(rb' name="[^"]*"', b"", data or b"")
            if part.lower() in ("xl/workbook.xml", "xl/sharedstrings.xml"):
                count["parts edited"] += 1
            elif re.match(r"xl/tables/", part) and nameless(merged.get(part)) == nameless(a.get(part)):
                count["parts edited"] += 1  # One of the two cells is the title of a column, which the table repeats.
            elif re.match(r"xl/worksheets/", part) and part in merged and part in a:
                count["parts edited"] += 1
                if view(merged, part) != view(a, part):
                    problems.append(f"{label} {part}: more than the values of formulas changed")
            else:
                problems.append(f"{label}: {part} {'disappeared' if part not in merged else 'appeared' if part not in a else 'changed'}")
        count["merged as expected"] += 1
    for name, label in filled.items():
        result = report[name]
        if "error" in result:
            problems += [f"{label}, filled: {result['error'][:400]}"] * (label not in REFUSED)
            continue
        try:
            book = load_workbook(work / f"{name}-b.xlsx", rich_text=True)
        except Exception:  # Many of these files are odd in some way.
            count["filled, not read by openpyxl"] += 1
            continue
        wanted, got = all_cells(book), all_cells(load_workbook(work / f"{name}-merged.xlsx", rich_text=True))
        wrong = [f"{key}: {str(got.get(key))[:200]} instead of {str(wanted.get(key))[:200]}" for key in wanted.keys() | got.keys() if got.get(key) != wanted.get(key)]
        count["filled as expected"] += not (wrong or result["conflicts"])
        if wrong or result["conflicts"]:
            problems.append(f"{label}, filled: {result['conflicts'][:3]} {len(wrong)} differences, {sorted(wrong)[:2]}")
    print(dict(count))
    print("written by:", dict(makers.most_common()))
    print(f"{len(problems)} problems")
    print("\n".join(problems[:60]))
    sys.exit(bool(problems) or not count["merged as expected"])


if __name__ == "__main__":
    if sys.argv[1] == "fetch":
        fetch(pathlib.Path(sys.argv[2]))
    else:
        check(pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), *sys.argv[4:])
