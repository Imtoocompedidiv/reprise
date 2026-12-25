"""Asks LibreOffice what it finds in merged workbooks.

    python tests/libreoffice.py folder [count] [seed]

Random cases are written, half of them are opened and saved by LibreOffice, Reprise merges them all, then
LibreOffice opens each merged file and the expected one, which the engine did not write. Both must give the
same values after a full recalculation, and the values that Reprise stored must be those of LibreOffice.
With count 0, only the files named *-merged.xlsx and *-expected.xlsx already in the folder are compared.
"""
import collections
import math
import os
import pathlib
import shutil
import subprocess
import sys
import time

from openpyxl import load_workbook

CONFIGURATION = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop></item>
</oor:items>
"""


def recalculate(files, folder, soffice):
    """Has LibreOffice load every file, compute everything again and save it in the folder."""
    profile = folder / "profile"
    (profile / "user").mkdir(parents=True, exist_ok=True)
    (profile / "user" / "registrymodifications.xcu").write_text(CONFIGURATION, encoding="utf-8")
    out = folder / "recalculated"
    for start in range(0, len(files), 100):
        subprocess.run([soffice, f"-env:UserInstallation={profile.resolve().as_uri()}", "--headless", "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", str(out), *map(str, files[start:start + 100])],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return out


def values(path):
    book = load_workbook(path, data_only=True)
    return {(ws.title, c.coordinate): c.value for ws in book for row in ws.iter_rows() for c in row if c.value not in (None, "")}


def formulas(path):
    book = load_workbook(path)
    return {(ws.title, c.coordinate): c.value for ws in book for row in ws.iter_rows() for c in row if c.data_type == "f"}


def same(x, y):
    if isinstance(x, (int, float)) and isinstance(y, (int, float)) and not isinstance(x, bool) and not isinstance(y, bool):
        return math.isclose(x, y, rel_tol=1e-9, abs_tol=1e-9)
    return x == y and isinstance(x, bool) == isinstance(y, bool)


def main():
    folder, cases, seed = pathlib.Path(sys.argv[1]), int([*sys.argv, 200][2]), [*sys.argv, "1", "1"][3]
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if cases:
        support = pathlib.Path(__file__).parent / "support"
        subprocess.run(["node", str(support / "write-cases.ts"), str(folder), str(cases), seed], check=True)
        # Half of the cases go through LibreOffice: other markup, and values next to the formulas.
        inputs = [f for side in ("base", "a", "b") for f in sorted(folder.glob(f"*[13579]-{side}.xlsx"))]
        saved = recalculate(inputs, folder, soffice)
        for f in inputs:
            (saved / f.name).replace(f)
        subprocess.run(["node", str(support / "merge-folder.ts"), str(folder)], check=True)
    files = sorted(folder.glob("*-merged.xlsx")) + sorted(folder.glob("*-expected.xlsx"))
    start = time.time()
    out = recalculate(files, folder, soffice)
    count = collections.Counter()
    problems = []
    for merged in sorted(folder.glob("*-merged.xlsx")):
        name = merged.name.removesuffix("-merged.xlsx")
        count["files"] += 1
        if not (out / merged.name).exists():
            problems.append(f"{name}: LibreOffice does not open the merged file")
            continue
        found = values(out / merged.name)
        expected = folder / f"{name}-expected.xlsx"
        if expected.exists():
            wanted = values(out / expected.name)
            for key in sorted(set(found) | set(wanted)):
                count["cells"] += 1
                if not same(found.get(key), wanted.get(key)):
                    problems.append(f"{name} {key}: merged gives {found.get(key)!r}, expected {wanted.get(key)!r}")
        stored = values(merged)
        for key, text in formulas(merged).items():
            if key not in stored:
                count["left to the spreadsheet"] += 1
                continue
            count["stored values"] += 1
            if not same(stored[key], found.get(key)):
                problems.append(f"{name} {key} {text}: Reprise stored {stored[key]!r}, LibreOffice computes {found.get(key)!r}")
    print(f"{dict(count)} in {time.time() - start:.0f} s, {len(problems)} problems")
    print("\n".join(problems[:40]))
    sys.exit(bool(problems) or not count["files"])


if __name__ == "__main__":
    os.environ.setdefault("LC_ALL", "C.UTF-8")
    main()
