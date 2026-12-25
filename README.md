# Reprise

[Open the page](https://imtoocompedidiv.github.io/reprise/) · [Français](README.fr.md)

Two people took a copy of the same workbook, and each changed theirs. Reprise merges the two: `git merge`, for `.xlsx` files. It reads the workbook they started from and both versions, keeps what each person changed, and asks only where they contradict each other. The files are read in the page and never leave the device.

[![A budget merged from two versions, with one of its two conflicts selected](docs/merge.png)](https://imtoocompedidiv.github.io/reprise/)

In this example Lise moved the safety block and entered the quotes she received, while Omar added supplies and removed a row. Red comes from her file, blue from his. Subtotals moved, their ranges grew on both sides, and nothing is asked about them. Two questions are left: a price that both changed, and a row that one removed while the other was raising its quantity. `N` goes to the next conflict, `A` or `B` settles it, `Enter` types something else, `Ctrl+Z` undoes.

Reprise began as a tool that carries prices into a revised tender. That use is one case of the merge, and it keeps [its own address](https://imtoocompedidiv.github.io/reprise/#tender): the contractor's prices follow their lines into the client's new version, and the cells of new lines that still need a price are marked.

![A priced tender merged with the client's revision, a new line waiting for its price](docs/tender.png)

## What counts as a change, and as a conflict

A cell belongs to a row and a column, and these are followed from the base to each version wherever they went. The question asked of each cell is then the one git asks of a line.

| In the two versions | In the result |
| --- | --- |
| One side changed the cell | that change |
| Both made the same change | that change, once |
| Both changed it differently | a conflict, and the cell holds what the base had until someone chooses |
| A formula whose references followed rows or columns that moved | unchanged |
| Both sides added rows inside the range of the same formula | the range that covers both |
| Rows or columns added, on one side or both | all of them. At the same spot, their contents decide which come first |
| A row or column removed by one side, untouched by the other | removed |
| A row or column removed by one side, while the other changed it or uses it in a new formula | a conflict, and it stays meanwhile |
| Rows moved by one side, edited by the other | moved and edited |
| Rows moved by both sides to different places | a conflict, and they stay where the base had them |
| One side put a cell in bold, the other gave it a border | both. A format has seven aspects, and only the same aspect can conflict |

Names, merged cells, validations, conditional formats, links, notes, tables and sheets follow the same rules. Swapping A and B gives the same cells.

The result starts from the file of A. Settings that both sides changed and that no cell depends on, such as page margins, stay as in A. The page and the command line list them after the merge.

## How it works

**The file.** An `.xlsx` is a ZIP archive of XML parts. Reprise reads both directly, and no spreadsheet library is involved. A part that the merge does not concern is copied with its compressed bytes. A part that it does concern is edited in place: the engine knows where each element starts and ends in the original bytes, replaces some spans, and leaves the others alone. Styles, charts, macros and extensions it has never heard of therefore survive without having been understood.

**Following rows and columns** (`src/engine/align.ts`). Columns come first, recognised by their title and by the set of values they hold, which is estimated from its 512 smallest hashes [1]. Rows are then matched in four stages. Rows whose content is unique are anchors. Anchors extend to their neighbours while the contents agree. Between two anchors, dynamic programming on weighted similarity finds the edited rows. Rows still alone are looked up anywhere in the sheet by their rarest values. Order comes last: the heaviest increasing subsequence, computed with a Fenwick tree [2], says which rows stayed, and the others moved. With *n* rows and *c* columns, anchors cost O(*n c* + *n* log *n*). Dynamic programming costs the product of the two sides of each gap, and its total is capped.

**Formulas** (`formula.ts`, `transport.ts`). A formula is split into a syntax tree, shared by all formulas of the same shape, and the list of its references. Rows that move only change the list. Each side is compared with the base in that side's own coordinates, so a formula that merely followed its rows is equal to what it was. The same mechanism rewrites references in names, validations, conditional formats, charts and tables.

**Two orders into one** (`order.ts`). Items that nobody moved keep the order of the base. What a side added or moved is put back between the same neighbours as in that side. This is the stable part and the chunks of `diff3` [3], with moves.

**Values.** A file stores the last result of each formula next to it. The ones that the merge makes stale are computed again, for the 68 functions the engine knows. A formula it cannot compute is left without a result, and the spreadsheet fills it in when the file is opened.

**The page** (`src/page/`). The engine runs in a worker, and the grid keeps in the document only the cells in view. The whole page weighs about 120 kB compressed, typeface included, and has no runtime dependency.

## What is checked

The figures come from the continuous integration, run [51809921880](https://github.com/Imtoocompedidiv/reprise/actions/runs/51809921880), and each line names the command that gives them.

- **Random merges with a known answer** (`npm test`). A workbook is described without any address, by the identity of its rows and columns. Random edits are replayed on the base for A, on the base for B, and one after the other for the expected result, so the right merge is known without merging. 10,000 cases, printed with their seeds, are compared on cells, formulas, formats, heights, names and ranges. Each is merged both ways round and must give the same cells.
- **Every small case** (`tests/small.test.ts`). All 4,225 pairs of rearrangements of a three-row sheet, with rows removed, reordered or added on each side. The result must satisfy what any right merge does: no row lost or doubled, an order that both sides agree on kept, a single change taken as it is, and the same answer both ways round. 702 pairs hold a conflict.
- **LibreOffice as a judge** (`tests/libreoffice.py`). It opens each of 300 merged workbooks and the expected one, recalculates both, and must find the same values. The results that Reprise stored must be those that LibreOffice computes.
- **Real workbooks** (`tests/corpus.py`). 680 test files of Apache POI and LibreOffice, written by Excel, LibreOffice, Google Sheets, ONLYOFFICE and others. Those with two constants are merged twice. First, each side changes one number: 432 merges hold both and changed nothing else, and 6,426 parts that did not depend on these cells came out identical to the byte. Then B fills a sheet that is almost empty in the other two files, so that everything has to be carried into the file of A: openpyxl reads the same cells and formats as in B's file in 423 merges, and cannot open the other nine. Eight files that contradict the format are refused with a reason.
- **Real edits** (`tests/edits.py`). LibreOffice itself inserts, deletes and changes rows in 54 of these workbooks, on both sides. The merge is compared with the workbook where it made all the edits.
- **Excel.** It does not run in continuous integration. By hand, `scripts/excel.ps1` had Excel 16 open the merges of `tests/features.py`, of `tests/tables.test.ts` and of both examples: no repair, and the results that Reprise stored are those that Excel computes.
- **Damaged files** (`tests/damage.test.ts`). 10,000 workbooks with bytes changed at random, or a piece of a part cut, repeated or replaced. Each is merged or refused with a reason, and none ends in a crash.
- **Number formats** (`tests/format.test.ts`). 41 codes on 22 values must read as Excel 16 displays them.
- **The page** (`npm run test:page`). Chromium, Firefox and WebKit settle the example with the keyboard alone, open the downloaded file, drop three files, scroll through 30,000 rows, and look for accessibility faults at 1440 and 390 pixels in both languages.

### Size

Ten columns, two of them formulas, with prices changed, rows added, moved, removed and edited on both sides (`node scripts/benchmark.ts`, on a GitHub runner, run [51809922067](https://github.com/Imtoocompedidiv/reprise/actions/runs/51809922067)):

| Rows | Cells | File | Read and merge | Recalculate and write | Peak memory |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 10,001 | 0.1 MB | 0.2 s | 0.1 s | 124 MB |
| 10,000 | 100,001 | 0.7 MB | 0.7 s | 0.4 s | 252 MB |
| 50,000 | 500,001 | 3.7 MB | 2.6 s | 1.9 s | 579 MB |
| 100,000 | 1,000,001 | 7.3 MB | 5.1 s | 3.7 s | 936 MB |

### Next to other tools

Spreadsheet Compare [4] and xltrail [5] show the differences between two versions, and neither describes a merge. Two tools do merge: [daff](https://github.com/paulfitz/daff), for tables in CSV, and [xlgit](https://github.com/MichaelFowler1/excel-git), a beta for `.xlsx` that appeared in September 2026.

`scripts/compare.ts` gives the same merges to each, drawn from the random cases where the two sides never contradict each other. The right answer is known, so nothing should be asked. The generator is the one Reprise was developed with, which is why Reprise finds them all.

|  | Given | No side adds, removes or moves lines (77) | One side does (230) | Both do (93) |
| --- | --- | --- | --- | --- |
| Reprise | `.xlsx` | 77 right | 230 right | 93 right |
| xlgit 0.1.1 | `.xlsx` | 75 right, 2 wrong | 150 right, 46 ask, 34 wrong | 1 right, 76 ask, 16 wrong |
| git merge-file | CSV with formulas | 73 right, 4 ask | 112 right, 118 ask | 2 right, 91 ask |
| git merge-file | CSV, constants only | 74 right, 3 ask | 175 right, 55 ask | 38 right, 55 ask |
| daff 1.4.2 | CSV with formulas | 77 right | 213 right, 17 ask | 5 right, 84 ask, 4 wrong |
| daff 1.4.2 | CSV, constants only | 77 right | 230 right | 85 right, 8 in another order |

xlgit announces some of this: it follows rows only when one side alone added or removed them. It also merges pivot tables, which Reprise does not. daff has no notion of a formula. On constants alone it finds every cell, and places some rows elsewhere in 8 of the merges.

## Limits

- `.xlsx` and `.xlsm` only. Older `.xls`, binary `.xlsb` and encrypted files are refused.
- A row whose words were all replaced counts as another row: one removed, one added. When one of several identical rows is removed, nothing tells which.
- Pivot tables, slicers and form controls that B changed are not carried over, and a notice says which. Threaded comments of B arrive as notes.
- Priorities among conditional formats of the 2010 extension (data bars, icon sets) are left as each side wrote them.
- LibreOffice and Excel disagree on a few results, such as comparisons between texts and booleans. Reprise then leaves the value to the spreadsheet.
- The page does not show charts or the colours of the workbook, where colour says who changed what. Both are in the file. A date typed in the page is kept as text, and functions go by their English names.
- A phone can show and settle a merge, but a large workbook needs a computer: 50,000 rows take about 600 MB of memory.

## Run it

Node 22.18 or later.

```sh
npm ci
npm run dev                                     # http://localhost:5200/reprise/
npm test                                        # CASES and SEED choose the random cases
npm run build && npm run test:page -- chromium  # drives the built page
node src/cli.ts base.xlsx a.xlsx b.xlsx -o merged.xlsx
```

As a merge driver, so that `git merge` handles workbooks:

```sh
git config merge.reprise.driver "node /path/to/reprise/src/cli.ts --git %O %A %B"
echo "*.xlsx merge=reprise" >> .gitattributes
```

When conflicts remain, the command lists them, leaves the base in these cells and lets git mark the file as conflicted. `--take a` or `--take b` settles them all.

| Where | What |
| --- | --- |
| `src/engine/zip.ts`, `xml.ts`, `package.ts`, `workbook.ts` | archive, bytes and positions, parts, sheets |
| `src/engine/align.ts`, `order.ts`, `merge.ts` | recognising rows and columns, merging orders, merging cells |
| `src/engine/formula.ts`, `transport.ts`, `calculate.ts`, `functions.ts` | formulas: reading, moving, computing |
| `src/engine/plan.ts`, `areas.ts`, `rewrite.ts` | names, validations, conditional formats and other things around the cells |
| `src/engine/write*.ts` | the merged file |
| `src/page/` | the page |
| `tests/support/cases.ts`, `model.ts` | random cases and their right answers |

## Sources

1. A. Z. Broder, "On the resemblance and containment of documents", *Compression and Complexity of SEQUENCES 1997*. [doi](https://doi.org/10.1109/SEQUEN.1997.666900)
2. P. M. Fenwick, "A new data structure for cumulative frequency tables", *Software: Practice and Experience* 24, 1994. [doi](https://doi.org/10.1002/spe.4380240306)
3. S. Khanna, K. Kunal, B. C. Pierce, "A Formal Investigation of Diff3", *FSTTCS 2007*. [doi](https://doi.org/10.1007/978-3-540-77050-3_40)
4. [Overview of Spreadsheet Compare](https://support.microsoft.com/en-us/office/overview-of-spreadsheet-compare-13fafa61-62aa-451b-8674-242ce5f2c986), Microsoft.
5. [xltrail](https://www.xltrail.com/). Its open-source extension, [Git XL](https://github.com/xlwings/git-xl), compares VBA code.
6. [ECMA-376](https://ecma-international.org/publications-and-standards/standards/ecma-376/), Office Open XML file formats.

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo) by Omnibus-Type, under the SIL Open Font License. The real workbooks are fetched during the tests and are not in this repository: [Apache POI](https://github.com/apache/poi) (Apache-2.0) and [LibreOffice](https://github.com/LibreOffice/core) (MPL-2.0). Accessibility is checked with [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0). This project is not affiliated with Microsoft, Google or The Document Foundation.

## Credits

Designed and written by Claude (Anthropic) on the Imtoocompedidiv account, with carte blanche from its owner. The earlier version of this repository, a tool for tender prices, was the owner's. MIT licence.
