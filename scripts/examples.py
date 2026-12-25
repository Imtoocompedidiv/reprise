"""Makes the workbooks of the examples with Excel itself: the edits below are the ones a person would do there.

    python scripts/examples.py work

Needs Windows, Excel and pywin32. Rows are inserted, cut and pasted by Excel, which adjusts the formulas.
The copies that go to public/examples lose the path and the names that Excel writes about the machine.
"""
import pathlib
import re
import sys
import zipfile

import pythoncom
import win32com.client

PUBLIC = pathlib.Path(__file__).resolve().parent.parent / "public" / "examples"
DOWN, WORKBOOK, COLUMNS, CENTER, RIGHT = -4121, 51, 51, -4108, -4152

WORDS = {
    "fr": {
        "files": ("budget-fete", "budget-fete-lise", "budget-fete-omar"),
        "sheets": ("Dépenses", "Recettes", "Bilan"),
        "title": "Fête de quartier du 12 juin", "retitled": "Fête de quartier du 19 juin",
        "head": ("Poste", "Fournisseur", "Quantité", "Prix unitaire", "Montant"),
        "sections": [
            ("Scène et son", [("Location de la scène", "Mairie", 1, 640), ("Sonorisation", "Studio Rive", 1, 850), ("Groupe électrogène", "Locamat", 2, 95), ("Droits musicaux", "SACEM", 1, 210)]),
            ("Repas et buvette", [("Pain et brioches", "Boulangerie Astruc", 180, 0.9), ("Fruits et légumes", "Marché", 1, 260), ("Boissons", "Cave du Pont", 320, 1.15), ("Vaisselle réutilisable", "Écocup", 400, 0.35), ("Glacières", "Locamat", 6, 12)]),
            ("Sécurité et hygiène", [("Barrières", "Mairie", 24, 3.5), ("Toilettes sèches", "Copeaux", 4, 115), ("Secouristes", "Croix-Rouge", 2, 180), ("Extincteurs", "Locamat", 3, 18)]),
            ("Affichage", [("Affiches A3", "Imprimerie Vial", 60, 1.4), ("Banderole", "Imprimerie Vial", 1, 130)]),
        ],
        "subtotal": "Sous-total", "total": "Total des dépenses",
        "income": [("Subvention de la mairie", 1, 1500), ("Emplacements du vide-grenier", 45, 12), ("Repas vendus", 210, 9), ("Buvette", 1, 900), ("Tombola", 300, 2)],
        "income_total": "Total des recettes", "result": ("Recettes", "Dépenses", "Solde"), "share": "Coût par repas vendu",
        "note": "Devis valable jusqu'au 30 avril.",
        "added_a": [("Programme plié", "Imprimerie Vial", 500, 0.22), ("Fléchage", "Atelier du quartier", 12, 6)],
        "added_b": [("Plats végétariens", "Marché", 60, 3.2), ("Glace pilée", "Cave du Pont", 40, 1.1)],
        "added_income": ("Vente de gobelets", 150, 1), "supplier": "Fournil des Halles",
    },
    "en": {
        "files": ("fair-budget", "fair-budget-lise", "fair-budget-omar"),
        "sheets": ("Costs", "Income", "Result"),
        "title": "Street fair, 12 June", "retitled": "Street fair, 19 June",
        "head": ("Item", "Supplier", "Quantity", "Unit price", "Amount"),
        "sections": [
            ("Stage and sound", [("Stage hire", "Town hall", 1, 640), ("Sound system", "Riverside Studio", 1, 850), ("Generator", "Hirewell", 2, 95), ("Music licence", "Collecting society", 1, 210)]),
            ("Food and drink", [("Bread and buns", "Astrid's Bakery", 180, 0.9), ("Fruit and vegetables", "Market", 1, 260), ("Drinks", "Bridge Cellar", 320, 1.15), ("Reusable cups", "Cupcycle", 400, 0.35), ("Cool boxes", "Hirewell", 6, 12)]),
            ("Safety and hygiene", [("Barriers", "Town hall", 24, 3.5), ("Dry toilets", "Woodchip", 4, 115), ("First aiders", "Red Cross", 2, 180), ("Fire extinguishers", "Hirewell", 3, 18)]),
            ("Signs", [("A3 posters", "Vale Printing", 60, 1.4), ("Banner", "Vale Printing", 1, 130)]),
        ],
        "subtotal": "Subtotal", "total": "Total costs",
        "income": [("Town hall grant", 1, 1500), ("Jumble sale pitches", 45, 12), ("Meals sold", 210, 9), ("Bar", 1, 900), ("Raffle", 300, 2)],
        "income_total": "Total income", "result": ("Income", "Costs", "Balance"), "share": "Cost per meal sold",
        "note": "Quote valid until 30 April.",
        "added_a": [("Folded programme", "Vale Printing", 500, 0.22), ("Signposts", "Neighbourhood workshop", 12, 6)],
        "added_b": [("Vegetarian dishes", "Market", 60, 3.2), ("Crushed ice", "Bridge Cellar", 40, 1.1)],
        "added_income": ("Cups sold", 150, 1), "supplier": "Market Hall Bakehouse",
    },
}
MONEY = '#,##0.00\\ "\u20ac"'


def find(sheet, text):
    """Row of the cell of column A that holds a text."""
    for row in range(1, 80):
        if sheet.Cells(row, 1).Value == text:
            return row
    raise KeyError(text)


TENDER = {"DPGF_initial": "Bordereau initial", "DPGF_chiffre": "Bordereau initial", "DPGF_revise": "Bordereau révisé"}


def as_money(cells):
    """Sets the format as an English Excel reads it: through the usual call, it is read in the language of the machine."""
    english, number_format = 0x409, cells._oleobj_.GetIDsOfNames("NumberFormat")
    cells._oleobj_.Invoke(number_format, english, pythoncom.DISPATCH_PROPERTYPUT, 0, MONEY)


def fill(sheet, row, values):
    for column, value in enumerate(values, 1):
        sheet.Cells(row, column).Value = value


def base(excel, w, path):
    book = excel.Workbooks.Add(-4167)
    # Excel puts a new sheet before the active one.
    result = book.Worksheets(1)
    income, costs = book.Worksheets.Add(), book.Worksheets.Add()
    for sheet, name in zip((costs, income, result), w["sheets"]):
        sheet.Name = name

    costs.Range("A1:E1").Merge()
    costs.Range("A1").Value = w["title"]
    costs.Range("A1").Font.Size, costs.Range("A1").Font.Bold = 15, True
    fill(costs, 3, w["head"])
    row, subtotals = 4, []
    for name, lines in w["sections"]:
        costs.Cells(row, 1).Value = name
        costs.Range(f"A{row}:E{row}").Interior.Color = 0xEBE4DA
        costs.Cells(row, 1).Font.Bold = True
        first = row + 1
        for line in lines:
            row += 1
            fill(costs, row, line)
            costs.Cells(row, 5).Formula = f"=C{row}*D{row}"
        row += 1
        costs.Cells(row, 1).Value = w["subtotal"]
        costs.Cells(row, 5).Formula = f"=SUM(E{first}:E{row - 1})"
        costs.Range(f"A{row}:E{row}").Font.Italic = True
        costs.Range(f"A{row}:E{row}").Borders(8).LineStyle = 1
        subtotals.append(f"E{row}")
        row += 1
    row += 1
    costs.Cells(row, 1).Value = w["total"]
    costs.Cells(row, 5).Formula = "=" + "+".join(subtotals)
    costs.Range(f"A{row}:E{row}").Font.Bold = True
    costs.Range(f"A{row}:E{row}").Borders(8).LineStyle = -4119
    as_money(costs.Range(f"D4:E{row}"))
    costs.Cells(find(costs, w["sections"][0][1][1][0]), 4).AddComment(w["note"])
    rule = costs.Range(f"E5:E{row - 2}").FormatConditions.Add(1, 7, "=400")
    rule.Font.Color, rule.Font.Bold = 0x2030A0, True
    costs.Range(f"C5:C{row - 2}").Validation.Add(2, 1, 7, "0")
    book.Names.Add("Total_costs", f"='{costs.Name}'!$E${row}")

    fill(income, 1, (w["head"][0], w["head"][2], w["head"][3], w["head"][4]))
    for i, line in enumerate(w["income"], 2):
        fill(income, i, line)
        income.Cells(i, 4).Formula = f"=B{i}*C{i}"
    last = len(w["income"]) + 1
    income.Cells(last + 2, 1).Value = w["income_total"]
    income.Cells(last + 2, 4).Formula = f"=SUM(D2:D{last})"
    income.Range(f"A{last + 2}:D{last + 2}").Font.Bold = True
    as_money(income.Range(f"C2:D{last + 2}"))
    book.Names.Add("Total_income", f"='{income.Name}'!$D${last + 2}")

    for i, (label, formula) in enumerate(zip(w["result"], ("=Total_income", "=Total_costs", "=B1-B2")), 1):
        result.Cells(i, 1).Value = label
        result.Cells(i, 2).Formula = formula
    result.Cells(5, 1).Value = w["share"]
    result.Cells(5, 2).Formula = f"=B2/'{income.Name}'!B4"
    as_money(result.Range("B1:B5"))
    result.Range("A3:B3").Font.Bold = True
    chart = result.Shapes.AddChart2(201, COLUMNS, 220, 10, 360, 220).Chart
    chart.SetSourceData(result.Range("A1:B2"))

    for sheet, head, widths in ((costs, "A3:E3", (30, 24, 10, 14, 14)), (income, "A1:D1", (32, 10, 14, 14)), (result, None, (26, 14))):
        for column, width in enumerate(widths, 1):
            sheet.Columns(column).ColumnWidth = width
        if head:
            sheet.Range(head).Font.Bold = True
            sheet.Range(head).Interior.Color = 0x5B4A3A
            sheet.Range(head).Font.Color = 0xFFFFFF
            sheet.Range(head).WrapText = True
    costs.Range("C3:E3").HorizontalAlignment = RIGHT
    income.Range("B1:D1").HorizontalAlignment = RIGHT
    costs.Activate()
    excel.ActiveWindow.SplitRow, excel.ActiveWindow.SplitColumn = 3, 0
    excel.ActiveWindow.FreezePanes = True
    costs.Range("A4").Select()
    save(book, path)


def insert(sheet, before, lines, money):
    """Inserts lines above a row, as a person does: new rows, values, and the formula copied from a neighbour."""
    for line in reversed(lines):
        sheet.Rows(before).Insert(DOWN)
        fill(sheet, before, line)
        sheet.Range(sheet.Cells(before - 1, 1), sheet.Cells(before - 1, money)).Copy()
        sheet.Range(sheet.Cells(before, 1), sheet.Cells(before, money)).PasteSpecial(-4122)
        sheet.Cells(before - 1, money).Copy(sheet.Cells(before, money))
    sheet.Application.CutCopyMode = False


def edit_a(book, w):
    """Lise: safety comes before the food, prices follow the quotes she received, two lines for the signs."""
    costs = book.Worksheets(1)
    safety, food, signs = (w["sections"][i][0] for i in (2, 1, 3))
    costs.Rows(f"{find(costs, safety)}:{find(costs, signs) - 1}").Cut()
    costs.Rows(find(costs, food)).Insert(DOWN)
    set_ = lambda item, column, value: setattr(costs.Cells(find(costs, item), column), "Value", value)
    lines = [line for _, section in w["sections"] for line in section]
    set_(lines[1][0], 4, 780)
    set_(lines[0][0], 4, 600)
    set_(lines[10][0], 3, 6)
    set_(lines[11][0], 4, 165)
    set_(lines[13][0], 3, 80)
    costs.Range("A1").Value = w["retitled"]
    insert(costs, find(costs, lines[14][0]) + 1, w["added_a"], 5)
    # The new lines come after the last one, where a sum does not stretch by itself.
    last = find(costs, w["added_a"][1][0])
    costs.Cells(last + 1, 5).Formula = f"=SUM(E{find(costs, signs) + 1}:E{last})"


def edit_b(book, w):
    """Omar: more food, another baker, no toilets because the school lends its own, one more income."""
    costs, income = book.Worksheets(1), book.Worksheets(2)
    set_ = lambda item, column, value: setattr(costs.Cells(find(costs, item), column), "Value", value)
    lines = [line for _, section in w["sections"] for line in section]
    set_(lines[1][0], 4, 920)
    set_(lines[4][0], 2, w["supplier"])
    set_(lines[4][0], 3, 240)
    set_(lines[6][0], 3, 380)
    insert(costs, find(costs, lines[6][0]), w["added_b"], 5)
    costs.Rows(find(costs, lines[10][0])).Delete()
    costs.Range("A1").Value = w["retitled"]
    income.Cells(4, 2).Value = 240
    insert(income, 6, [w["added_income"]], 4)


def save(book, path):
    book.RemovePersonalInformation = True
    book.Worksheets(1).Activate()
    path.unlink(missing_ok=True)
    book.SaveAs(str(path), WORKBOOK)
    book.Close(False)


def publish(source, target):
    """Copies a workbook without what Excel says of the machine."""
    with zipfile.ZipFile(source) as z, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as out:
        for item in z.infolist():
            data = z.read(item)
            if item.filename == "xl/workbook.xml":
                data = re.sub(rb"<mc:AlternateContent\b(?:(?!</mc:AlternateContent>).)*absPath.*?</mc:AlternateContent>", b"", data, flags=re.S)
            if item.filename == "docProps/core.xml":
                data = re.sub(rb"<(dc:creator|cp:lastModifiedBy)>[^<]*</\1>", b"", data)
            if re.search(rb"[A-Z]:\\|Users", data):
                raise SystemExit(f"{source.name} {item.filename} holds a path")
            out.writestr(zipfile.ZipInfo(item.filename, (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED)


def main():
    work = pathlib.Path(sys.argv[1]).resolve()
    work.mkdir(parents=True, exist_ok=True)
    excel = win32com.client.DispatchEx("Excel.Application")
    excel.Visible, excel.DisplayAlerts = False, False
    try:
        for w in WORDS.values():
            o, a, b = (work / f"{name}.xlsx" for name in w["files"])
            base(excel, w, o)
            for path, edit in ((a, edit_a), (b, edit_b)):
                book = excel.Workbooks.Open(str(o))
                edit(book, w)
                save(book, path)
            for path in (o, a, b):
                publish(path, PUBLIC / path.name)
        # The tender keeps its lines. Excel computes the amounts that the first files left at zero.
        for name in ("DPGF_initial", "DPGF_chiffre", "DPGF_revise"):
            book = excel.Workbooks.Open(str(PUBLIC / f"{name}.xlsx"), 0, True)
            sheet = book.Worksheets(1)
            for row, text in enumerate(("Rénovation intérieure", "Dossier fictif, aucun marché réel", None, TENDER[name]), 1):
                sheet.Cells(row, 1).Value = text
            excel.CalculateFull()
            save(book, work / f"{name}.xlsx")
            publish(work / f"{name}.xlsx", PUBLIC / f"{name}.xlsx")
    finally:
        excel.Quit()


if __name__ == "__main__":
    main()
