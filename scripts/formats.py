"""Writes tests/support/formats.json: what Excel displays for many values in many number formats.

    python -P scripts/formats.py

Needs Windows and Excel. A hidden Excel of its own is started and stopped. The machine
speaks French: a comma for the decimals, a space between the thousands. The codes avoid those that Excel
adapts to the machine, such as "$" or its own format 37.
"""
import json
import pathlib

import pythoncom
import win32com.client

CODES = [
    "General", "0", "0.00", "#,##0", "#,##0.00", '#,##0.00\\ "\u20ac"', "[$$-409]#,##0.00;[Red]-[$$-409]#,##0.00", "0%", "0.0%", "0.00E+00", "##0.0E+0", "#", "#.##", "0.0##", "000", "0,", "#,##0.0,,",
    "# ##0.00", '0.0" kg"', '0;-0;"zero"', '0;(0);"-"', '#,##0" u"_);(#,##0" u")', '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-', '[>=1000]#,##0" k";0', "00-00", "dd/mm/yyyy", "d/m/yy", "yyyy-mm-dd",
    "dd/mm/yyyy hh:mm", "h:mm:ss;@", "h:mm AM/PM", "[h]:mm", "[mm]:ss", "mmm yyyy", "d mmmm yyyy", "dddd d mmmm", "hh:mm:ss.0", "yy", "@", '"Lot "0', "0.00\\%",
]
VALUES = [0, 1, -1, 0.5, 1.005, 2.675, 12, 1234.5, -1234.567, 1234567.891, 0.035, 0.00012, 45000, 45291.75, 59, 60, 61, 0.999988, 99.995, 1e12, 123456789012345, -0.004]


def main():
    excel = win32com.client.DispatchEx("Excel.Application")
    excel.Visible, excel.DisplayAlerts = False, False
    try:
        sheet = excel.Workbooks.Add().Worksheets(1)
        decimal, group = excel.International[2:4]
        if decimal != ",":
            raise SystemExit("This Excel does not speak French")
        sheet.Range("A:AZ").ColumnWidth = 60
        out = []
        for column, code in enumerate(CODES, 1):
            cells = sheet.Range(sheet.Cells(1, column), sheet.Cells(len(VALUES), column))
            cells._oleobj_.Invoke(cells._oleobj_.GetIDsOfNames("NumberFormat"), 0x409, pythoncom.DISPATCH_PROPERTYPUT, 0, code)
            cells.Value = [[v] for v in VALUES]
            out.append([code, [sheet.Cells(row, column).Text.replace(group, " ").replace("\u00a0", " ") for row in range(1, len(VALUES) + 1)]])
    finally:
        excel.DisplayAlerts = False
        for book in list(excel.Workbooks):
            book.Close(False)
        excel.Quit()
    target = pathlib.Path(__file__).parent.parent / "tests" / "support" / "formats.json"
    lines = ",\n".join(f"  {json.dumps(line, ensure_ascii=False)}" for line in out)
    target.write_text(f'{{"values": {json.dumps(VALUES)},\n"formats": [\n{lines}\n]}}\n', encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
