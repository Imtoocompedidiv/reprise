"""Merges of workbooks full of features, written and read back by openpyxl, which shares no code with Reprise.

One function builds the base, both sides and the expected merge from lists of lines. The merge made by the
command line must then be equal to the expected workbook in everything openpyxl reads.

    python tests/features.py [folder where to keep the files]
"""
import hashlib
import io
import pathlib
import re
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib

from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.drawing.image import Image
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, DataBarRule, FormulaRule
from openpyxl.styles import Font, PatternFill
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.formula import ArrayFormula
from openpyxl.worksheet.table import Table, TableStyleInfo

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIRST = 5


def png(red, green, blue):
    """A small image of one colour."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\0" + bytes([red, green, blue]) * 24 for _ in range(24))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 24, 24, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def picture(ws, place, colour):
    image = Image(io.BytesIO(png(*colour)))
    image.anchor = place
    ws.add_image(image)


def build(lines, *, notes=(), links=(), limit=1000, title="Costs", plan=False, bold=(), wide=None, hidden=(), grid=True, extra_name=False, picture_row=None):
    """Writes a workbook from (key, label, quantity, price) lines. Everything else follows from their order."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Budget"
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=16)
    ws.merge_cells("A1:E1")
    for column, text in enumerate(["Key", "Label", "Quantity", "Price", "Amount"], 1):
        ws.cell(FIRST - 1, column, text)
    place = {}
    for row, (key, label, quantity, price) in enumerate(lines, FIRST):
        place[key] = row
        ws.cell(row, 1, key)
        ws.cell(row, 2, label)
        ws.cell(row, 3, quantity)
        ws.cell(row, 4, price).number_format = "#,##0.00"
        ws.cell(row, 5, f"=C{row}*D{row}")
        if key in bold:
            ws.cell(row, 2).font = Font(bold=True, color="FF9C0006")
        if key in hidden:
            ws.row_dimensions[row].hidden = True
    last = FIRST + len(lines) - 1
    total = last + 2
    ws.cell(total, 2, "Total").font = Font(bold=True)
    ws.cell(total, 5, f"=SUM(E{FIRST}:E{last})")
    ws.cell(total, 4).value = ArrayFormula(f"D{total}", f"=SUM(C{FIRST}:C{last}*D{FIRST}:D{last})")
    table = Table(displayName="Costs", ref=f"A{FIRST - 1}:E{last}")
    table.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
    ws.add_table(table)
    for key, text in notes:
        ws.cell(place[key], 2).comment = Comment(text, "Reviewer", height=80, width=200)
    for key, target in links:
        ws.cell(place[key], 1).hyperlink = target
    ws.conditional_formatting.add(f"E{FIRST}:E{last}", CellIsRule(operator="greaterThan", formula=[str(limit)], fill=PatternFill("solid", bgColor="FFFFC7CE")))
    ws.conditional_formatting.add(f"C{FIRST}:C{last}", ColorScaleRule(start_type="min", start_color="FFFFFFFF", end_type="max", end_color="FF63BE7B"))
    ws.conditional_formatting.add(f"A{FIRST}:B{last}", FormulaRule(formula=[f"$C{FIRST}>20"], font=Font(italic=True)))
    whole = DataValidation(type="whole", operator="between", formula1="1", formula2="500", showErrorMessage=True, error="Between 1 and 500")
    whole.add(f"C{FIRST}:C{last}")
    ws.add_data_validation(whole)
    ws.freeze_panes = f"A{FIRST}"
    ws.column_dimensions["B"].width = wide or 28
    ws.print_title_rows = f"{FIRST - 1}:{FIRST - 1}"
    ws.print_area = f"A1:E{total}"
    ws.oddFooter.center.text = "Page &P of &N"
    ws.sheet_view.showGridLines = grid
    wb.defined_names["Prices"] = DefinedName("Prices", attr_text=f"Budget!$D${FIRST}:$D${last}")
    if extra_name:
        wb.defined_names["Grand_total"] = DefinedName("Grand_total", attr_text=f"Budget!$E${total}")

    chart_sheet = wb.create_sheet("Chart")
    chart_sheet["A1"] = "=Budget!E" + str(total)
    chart_sheet["A2"] = f"=VLOOKUP(\"k3\",Budget!A{FIRST}:E{last},5,FALSE)"
    chart_sheet["A3"] = "=SUM(Costs[Amount])"
    chart = BarChart()
    chart.title = "Amounts"
    chart.add_data(Reference(ws, min_col=5, min_row=FIRST - 1, max_row=last), titles_from_data=True)
    chart.set_categories(Reference(ws, min_col=2, min_row=FIRST, max_row=last))
    chart_sheet.add_chart(chart, "C3")
    picture(chart_sheet, f"A{picture_row or 6}", (20, 90, 160))

    if plan:
        extra = wb.create_sheet("Plan")
        for column, text in enumerate(["Week", "Task"], 1):
            extra.cell(1, column, text)
        for row, task in enumerate(["Order", "Deliver", "Fit"], 2):
            extra.cell(row, 1, row - 1).number_format = "00"
            extra.cell(row, 2, task).font = Font(italic=True, color="FF1F4E78")
        extra["D1"] = f"=Budget!E{total}/2"
        extra["B2"].comment = Comment("Ask for a date", "Reviewer")
        extra["B3"].hyperlink = "https://example.org/delivery"
        extra.add_table(Table(displayName="Weeks", ref="A1:B4"))
        extra.conditional_formatting.add("A2:A4", DataBarRule(start_type="min", end_type="max", color="FF638EC6"))
        line = BarChart()
        line.add_data(Reference(ws, min_col=5, min_row=FIRST - 1, max_row=last), titles_from_data=True)
        extra.add_chart(line, "F2")
        picture(extra, "F20", (180, 40, 30))
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def describe(data):
    """Everything openpyxl reads, as plain values."""
    wb = load_workbook(io.BytesIO(data), rich_text=True)
    said = {"sheets": wb.sheetnames, "names": {n: d.attr_text for n, d in wb.defined_names.items()}}
    for ws in wb:
        s = said[ws.title] = {}
        s["cells"] = {}
        for row in ws.iter_rows():
            for c in row:
                value = (c.value.ref, c.value.text) if isinstance(c.value, ArrayFormula) else c.value
                look = (c.number_format, c.font.b, c.font.i, c.font.color.rgb if c.font.color else None, c.font.sz, c.fill.fill_type, c.fill.fgColor.rgb)
                link = c.hyperlink and (c.hyperlink.target, c.hyperlink.location)
                note = c.comment and (c.comment.text, c.comment.author)
                if value is not None or c.has_style or link or note:
                    s["cells"][c.coordinate] = (value, look, link, note)
        s["merged"] = sorted(map(str, ws.merged_cells.ranges))
        s["tables"] = {t.name: (t.ref, t.autoFilter.ref if t.autoFilter else None, [c.name for c in t.tableColumns]) for t in ws.tables.values()}
        s["validations"] = sorted((str(d.sqref), d.type, d.operator, d.formula1, d.formula2) for d in ws.data_validations.dataValidation)
        s["formats"] = sorted((str(f.sqref), r.type, r.operator, tuple(r.formula), repr(r.dxf), repr(r.colorScale), repr(r.dataBar)) for f in ws.conditional_formatting for r in f.rules)
        s["frozen"], s["grid"] = ws.freeze_panes, ws.sheet_view.showGridLines
        s["print"] = (ws.print_area, ws.print_title_rows, ws.oddFooter.center.text)
        s["widths"] = {k: d.width for k, d in ws.column_dimensions.items() if d.customWidth}
        s["hidden"] = [r for r, d in ws.row_dimensions.items() if d.hidden]
        s["charts"] = [([(r.val.numRef.f, r.tx.strRef.f, r.cat.strRef.f if r.cat and r.cat.strRef else r.cat and r.cat.numRef.f) for r in c.series], (c.anchor._from.row, c.anchor._from.col)) for c in ws._charts]
        s["pictures"] = [(hashlib.sha256(i._data()).hexdigest()[:12], i.anchor._from.row, i.anchor._from.col) for i in ws._images]
    return said


def differences(got, wanted, path=""):
    if isinstance(got, dict) and isinstance(wanted, dict):
        for key in sorted(set(got) | set(wanted), key=str):
            yield from differences(got.get(key), wanted.get(key), f"{path}/{key}")
    elif got != wanted:
        yield f"{path}: got {got!r}, expected {wanted!r}"


def same_parts(before, after):
    """Names of the parts whose compressed bytes are the same in both files."""
    def raw(data):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            assert z.testzip() is None
            return {i.filename: z.read(i) for i in z.infolist()}
    x, y = raw(before), raw(after)
    return {n for n in x if x[n] == y.get(n)}, set(x) - set(y), set(y) - set(x)


def merge(folder, name, base, a, b, *options):
    paths = []
    for side, data in (("base", base), ("a", a), ("b", b)):
        paths.append(folder / f"{name}-{side}.xlsx")
        paths[-1].write_bytes(data)
    out = folder / f"{name}-merged.xlsx"
    run = subprocess.run(["node", str(ROOT / "src/cli.ts"), *map(str, paths), "-o", str(out), *options], capture_output=True, text=True, encoding="utf-8")
    if run.returncode == 2 or not out.exists():
        raise SystemExit(f"{name}: {run.stderr}")
    return out.read_bytes(), run


LINES = [(f"k{i}", label, 4 * i, 10.5 * i) for i, label in enumerate(["Masonry", "Framing", "Roofing", "Windows", "Plumbing", "Wiring", "Painting", "Flooring"], 1)]


def edited(lines, **changes):
    return [(k, *changes.get(k, rest)) for k, *rest in lines]


def cases():
    """Name, base, a, b, expected, parts of A that must come out untouched."""
    base = build(LINES)
    new = [("n1", "Scaffolding", 1, 900.0), ("n2", "Cleaning", 2, 80.0)]
    a_lines = edited(LINES[:2] + new + LINES[2:], k5=("Plumbing", 20, 99.0))
    b_lines = edited([*LINES[1:4], LINES[0], *LINES[4:5], *LINES[6:], ("n3", "Garden", 3, 700.0)], k7=("Painting, two coats", 28, 73.5))
    merged = [LINES[1], *new, LINES[2], LINES[3], LINES[0], ("k5", "Plumbing", 20, 99.0), ("k7", "Painting, two coats", 28, 73.5), LINES[7], ("n3", "Garden", 3, 700.0)]
    yield ("lines", base, build(a_lines, notes=[("k4", "Double glazing?")]), build(b_lines, notes=[("k8", "Oak")], links=[("k3", "https://example.org/roof")]),
           build(merged, notes=[("k4", "Double glazing?"), ("k8", "Oak")], links=[("k3", "https://example.org/roof")]), {"xl/theme/theme1.xml"})
    yield ("sheet", base, build(a_lines), build(LINES, plan=True), build(a_lines, plan=True), {"xl/theme/theme1.xml"})
    yield ("looks", base, build(LINES, bold=["k2"], wide=40, grid=False), build(b_lines, bold=["k3"], hidden=["k4"], limit=2000, extra_name=True, title="Costs, second reading"),
           build(b_lines, bold=["k2", "k3"], hidden=["k4"], limit=2000, wide=40, grid=False, extra_name=True, title="Costs, second reading"), {"xl/theme/theme1.xml"})
    noted = build(LINES, notes=[("k1", "Check"), ("k6", "Old")], links=[("k2", "https://example.org/a")])
    yield ("notes", noted, build(LINES[1:], notes=[("k6", "Old")], links=[("k2", "https://example.org/a")]), build(LINES, notes=[("k1", "Check"), ("k6", "New wiring"), ("k7", "Colour?")], links=[("k5", "https://example.org/b")]),
           build(LINES[1:], notes=[("k6", "New wiring"), ("k7", "Colour?")], links=[("k5", "https://example.org/b")]), {"xl/theme/theme1.xml"})
    yield ("drawing", base, build(a_lines), build(LINES, picture_row=30), build(a_lines, picture_row=30), {"xl/theme/theme1.xml"})
    yield ("only-a", base, build(a_lines, plan=True), base, build(a_lines, plan=True), None)
    yield ("only-b", base, base, build(b_lines, plan=True), build(b_lines, plan=True), None)


def main():
    keep = sys.argv[1] if len(sys.argv) > 1 else None
    failures = 0
    with tempfile.TemporaryDirectory() as temporary:
        folder = pathlib.Path(keep or temporary)
        folder.mkdir(parents=True, exist_ok=True)
        for name, base, a, b, expected, untouched in cases():
            (folder / f"{name}-expected.xlsx").write_bytes(expected)
            wanted = describe(expected)
            for label, x, y in (("", a, b), ("-swapped", b, a)):
                out, run = merge(folder, name + label, base, x, y)
                found = list(differences(describe(out), wanted))
                same, gone, added = same_parts(x, out)
                if untouched is None:
                    side = a if name == "only-a" else b
                    if out != side:
                        found.append("the only changed file should come out as it is")
                elif untouched - same:
                    found.append(f"parts changed without need: {untouched - same}")
                if run.returncode:
                    found.append(run.stderr)
                failures += bool(found)
                print(f"{'FAIL' if found else 'ok  '} {name + label}: {len(same)} parts untouched, removed {sorted(gone)}, added {sorted(added)}")
                for line in found[:12]:
                    print("     " + re.sub(r"\s+", " ", line)[:600])
    sys.exit(bool(failures))


main()
