"""Independent interoperability check using openpyxl, not the Reprise XML parser.
Usage: python scripts/verify_excel.py template.xlsx output.xlsx report.json
Requires: openpyxl>=3.1
"""
import hashlib
import json
import sys
from decimal import Decimal
from pathlib import Path
import openpyxl

template, output, report_path = map(Path, sys.argv[1:4])
report = json.loads(report_path.read_text(encoding="utf-8"))
assert hashlib.sha256(template.read_bytes()).hexdigest() == report["sources"]["target"]["hash"]
assert hashlib.sha256(output.read_bytes()).hexdigest() == report["outputHash"]
before = openpyxl.load_workbook(template)
after = openpyxl.load_workbook(output)
writes = {(w["sheet"], w["ref"]): w for w in report["writes"]}
assert before.sheetnames == after.sheetnames
formulas = 0
for sheet in before:
    assert str(sheet.merged_cells) == str(after[sheet.title].merged_cells)
    for row in sheet:
        for cell in row:
            other = after[sheet.title][cell.coordinate]
            assert cell._style == other._style, f"Style changed: {cell.coordinate}"
            if (sheet.title, cell.coordinate) in writes:
                expected = writes[(sheet.title, cell.coordinate)]["after"]
                assert Decimal(str(other.value)) == Decimal(expected), cell.coordinate
            else:
                assert cell.value == other.value, f"Value changed: {cell.coordinate}"
            if cell.data_type == "f":
                formulas += 1
assert after.calculation.fullCalcOnLoad
assert after.calculation.forceFullCalc
print(f"Independent openpyxl check passed: {len(writes)} prices; {formulas} formulas preserved; all other values, styles and merges intact.")
