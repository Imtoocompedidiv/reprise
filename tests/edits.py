"""Real workbooks edited by LibreOffice on both sides, merged by Reprise, compared with both edits made by LibreOffice.

    python tests/corpus.py fetch corpus
    python tests/edits.py corpus work [count]

LibreOffice inserts and deletes rows and rewrites the formulas, the names and the areas that depend on them.
The merge has to find by itself which rows were inserted and deleted, and to end up with the same workbook.
Needs LibreOffice and its Python bridge (python3-uno).
"""
import collections
import contextlib
import hashlib
import os
import pathlib
import random
import re
import shutil
import signal
import subprocess
import sys
import threading
import time

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.table.CellContentType import TEXT, VALUE
from openpyxl import load_workbook
from openpyxl.worksheet.formula import ArrayFormula, DataTableFormula

from corpus import SOURCES
from libreoffice import CONFIGURATION, same


class Office:
    """LibreOffice with a profile of its own, answering on a pipe. A few files of these corpora keep it busy
    for ever: it is then stopped, and another one is started for the next file."""

    def __init__(self, folder):
        self.profile = folder / "profile"
        (self.profile / "user").mkdir(parents=True, exist_ok=True)
        (self.profile / "user" / "registrymodifications.xcu").write_text(CONFIGURATION, encoding="utf-8")
        self.process = None

    def start(self):
        soffice = shutil.which("soffice") or shutil.which("libreoffice")
        self.process = subprocess.Popen([soffice, f"-env:UserInstallation={self.profile.resolve().as_uri()}", "--headless", "--norestore", "--accept=pipe,name=reprise;urp;"],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
        for _ in range(120):
            try:
                context = resolver.resolve("uno:pipe,name=reprise;urp;StarOffice.ComponentContext")
                self.desktop = context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
                return
            except Exception:  # Not listening yet.
                time.sleep(0.5)
        raise SystemExit("LibreOffice does not answer")

    def stop(self):
        if self.process and self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
            self.process.wait()

    @contextlib.contextmanager
    def working(self, seconds):
        if not self.process or self.process.poll() is not None:
            self.start()
        watch = threading.Timer(seconds, self.stop)
        watch.start()
        try:
            yield self.desktop
        finally:
            watch.cancel()


def options(**values):
    out = []
    for name, value in values.items():
        p = PropertyValue()
        p.Name, p.Value = name, value
        out.append(p)
    return tuple(out)


def load(desktop, path):
    document = desktop.loadComponentFromURL(path.resolve().as_uri(), "_blank", 0, options(Hidden=True, MacroExecutionMode=0, UpdateDocMode=0))
    if document is None:
        raise ValueError("not opened")
    return document


def save(document, path):
    document.calculateAll()
    document.storeToURL(path.resolve().as_uri(), options(FilterName="Calc MS Excel 2007 XML"))


def longest(document):
    """The sheet with the most filled rows, its width and these rows."""
    best = None
    for sheet in document.Sheets:
        cursor = sheet.createCursor()
        cursor.gotoEndOfUsedArea(False)
        rows, columns = cursor.RangeAddress.EndRow + 1, min(cursor.RangeAddress.EndColumn + 1, 60)
        if rows > 3000 or sheet.isProtected():
            continue
        data = sheet.getCellRangeByPosition(0, 0, columns - 1, rows - 1).getFormulaArray()
        filled = [r for r, line in enumerate(data) if any(line)]
        if best is None or len(filled) > len(best[2]):
            best = (sheet, columns, filled)
    return best


def plan(sheet, columns, filled, rng):
    """Three edits for each side, on rows that do not touch. Rows are those of the base, counted from 0."""
    # Among rows that say the same, nobody can tell which one was deleted.
    lines = sheet.getCellRangeByPosition(0, 0, columns - 1, filled[-1]).getDataArray()
    known = collections.Counter(lines)
    chosen = []
    for r in rng.sample(filled[2:-1], len(filled) - 3):
        if known[lines[r]] == 1 and all(abs(r - c) > 2 for c in chosen):
            chosen.append(r)
    if len(chosen) < 6:
        return None

    def constant(row):
        for c in range(columns):
            cell = sheet.getCellByPosition(c, row)
            if cell.Type in (VALUE, TEXT) and not cell.IsMerged:
                return c

    columns_set = [constant(r) for r in chosen[:2]]
    if None in columns_set or any(sheet.getCellRangeByPosition(0, r, columns - 1, r).IsMerged for r in (chosen[3], chosen[5])):
        return None
    return ([("set", chosen[0], columns_set[0], 98765), ("insert", chosen[2], "A"), ("delete", chosen[3])],
            [("set", chosen[1], columns_set[1], 43210), ("insert", chosen[4], "B"), ("delete", chosen[5])])


def apply(document, name, edits):
    """
    Makes the edits, from the bottom up so that those that remain keep their place. Rows are deleted last:
    when a row is inserted after another was deleted, LibreOffice brings back references to the deleted one.
    """
    sheet = document.Sheets.getByName(name)
    of = lambda kind: sorted((e[1:] for e in edits if e[0] == kind), key=lambda e: -e[0])
    for row, column, value in of("set"):
        sheet.getCellByPosition(column, row).Value = value
    for row, side in of("insert"):
        sheet.Rows.insertByIndex(row, 1)
        sheet.getCellByPosition(0, row).String = f"Row added by {side}"
        sheet.getCellByPosition(1, row).Value = 7 if side == "A" else 8
    for row, in of("delete"):
        sheet.Rows.removeByIndex(row + sum(at <= row for at, _ in of("insert")), 1)


def cells(path, values):
    out = {}
    for ws in load_workbook(path, data_only=values):
        if not hasattr(ws, "iter_rows"):
            continue
        for row in ws.iter_rows():
            for c in row:
                v = c.value
                if isinstance(v, ArrayFormula):
                    v = f"{{{v.text}}}"
                elif isinstance(v, DataTableFormula):
                    v = "table"
                if v not in (None, ""):
                    out[ws.title, c.coordinate] = v
    return out


def around(path):
    """Names, merged cells, validations and conditional formats."""
    book = load_workbook(path)
    out = {"names": sorted((n, d.attr_text) for n, d in book.defined_names.items())}
    ranges = lambda sqref: " ".join(sorted(str(sqref).split()))
    for ws in book:
        if hasattr(ws, "merged_cells"):
            out[ws.title, "merged"] = sorted(map(str, ws.merged_cells.ranges))
            out[ws.title, "validations"] = sorted(str((ranges(d.sqref), d.type, d.formula1)) for d in ws.data_validations.dataValidation)
            out[ws.title, "formats"] = sorted(str((ranges(f.sqref), r.type, r.formula)) for f in ws.conditional_formatting for r in f.rules)
    return out


def prepare(desktop, file, name, work, count):
    """Writes the base, both sides and the expected result, all by LibreOffice."""
    document = load(desktop, file)
    try:
        if not hasattr(document, "Sheets"):
            return None
        # LibreOffice refreshes them when it saves, which is not an edit that a merge could guess.
        if any(sheet.getDataPilotTables().Count for sheet in document.Sheets):
            count["pivot tables"] += 1
            return None
        found = longest(document)
        if not found or len(found[2]) < 20:
            count["fewer than 20 rows"] += 1
            return None
        edits = plan(*found, random.Random(name))
        if not edits:
            count["no room for the edits"] += 1
            return None
        title, base = found[0].Name, work / f"{name}-base.xlsx"
        save(document, base)
    finally:
        document.close(True)
    # From here on everybody starts from the same file, as LibreOffice wrote it.
    for side, wanted in (("a", edits[0]), ("b", edits[1]), ("expected", edits[0] + edits[1])):
        document = load(desktop, base)
        try:
            apply(document, title, wanted)
            save(document, work / f"{name}-{side}.xlsx")
        finally:
            document.close(True)
    return title, edits


def main():
    corpus, work, wanted = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), int([*sys.argv, 200][3])
    work.mkdir(parents=True, exist_ok=True)
    count, labels, problems = collections.Counter(), {}, []
    office = Office(work)
    try:
        for source, (_, _, path, _) in SOURCES.items():
            for file in sorted((corpus / source / path).glob("*.xls[xm]")):
                if len(labels) >= wanted or file.stat().st_size > 400_000:
                    continue
                name = hashlib.sha256(f"{source}/{file.name}".encode()).hexdigest()[:12]
                try:
                    with office.working(60) as desktop:
                        made = prepare(desktop, file, name, work, count)
                    if made:
                        labels[name] = (f"{source}/{file.name}", *made)
                except Exception as problem:  # Damaged files are part of these corpora.
                    count["not edited by LibreOffice"] += 1
                    print(f"left out {source}/{file.name}: {str(problem)[:120]}", flush=True)
                    for side in ("base", "a", "b", "expected"):
                        (work / f"{name}-{side}.xlsx").unlink(missing_ok=True)
        subprocess.run(["node", str(pathlib.Path(__file__).parent / "support" / "merge-folder.ts"), str(work)], check=True)
        # Both files to compare are opened and saved once more, so that what LibreOffice alters on the way
        # in or out, it alters in both.
        for name, (label, *_) in labels.items():
            merged = work / f"{name}-merged.xlsx"
            if not merged.exists():
                problems.append(f"{label}: not merged")
                continue
            try:
                with office.working(180) as desktop:
                    for before, after in ((merged, "again"), (work / f"{name}-expected.xlsx", "wanted")):
                        document = load(desktop, before)
                        save(document, work / f"{name}-{after}.xlsx")
                        document.close(True)
            except Exception as problem:
                problems.append(f"{label}: LibreOffice does not open the merged file: {str(problem)[:100]}")
    finally:
        office.stop()

    for name, (label, title, edits) in labels.items():
        again, expected = work / f"{name}-again.xlsx", work / f"{name}-wanted.xlsx"
        if not expected.exists():
            continue
        wrong = []
        for what, values in (("formula", False), ("value", True)):
            x, y = cells(again, values), cells(expected, values)
            count["values" if values else "formulas"] += len(y) if values else sum(1 for v in y.values() if isinstance(v, str) and v[:1] in "={")
            wrong += [f"{what} {k}: {x.get(k)!r} instead of {y.get(k)!r}" for k in sorted(x.keys() | y.keys(), key=str) if not same(x.get(k), y.get(k))]
        x, y = around(again), around(expected)
        wrong += [f"{k}: {str(x.get(k))[:200]} instead of {str(y.get(k))[:200]}" for k in sorted(x.keys() | y.keys(), key=str) if x.get(k) != y.get(k)]
        count["as expected" if not wrong else "different"] += 1
        if wrong:
            problems.append(f"{name} {label} [{title}] {edits}: {len(wrong)} differences\n      " + "\n      ".join(re.sub(r"\s+", " ", w)[:260] for w in wrong[:5]))
    print(f"{len(labels)} workbooks edited on both sides, {dict(count)}, {len(problems)} problems")
    print("\n".join(problems[:60]))
    sys.exit(bool(problems) or not labels)


if __name__ == "__main__":
    os.environ.setdefault("LC_ALL", "C.UTF-8")
    main()
