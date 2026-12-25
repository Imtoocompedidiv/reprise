/** Everything the page says, in both languages. */
import type { Counts } from "../engine/merge.ts";
import type { Notice } from "../engine/plan.ts";
import type { Locale } from "./protocol.ts";

const number = (locale: Locale) => (n: number) => new Intl.NumberFormat(locale === "fr" ? "fr-FR" : "en-GB").format(n);
type Kind = "rows" | "columns";

const SIGNS: Record<string, string> = { equal: "=", notEqual: "≠", lessThan: "<", lessThanOrEqual: "≤", greaterThan: ">", greaterThanOrEqual: "≥" };
/** Says a validation in words, from the names that the file gives to its kind and to its comparison. */
const rules = (names: Record<string, string>) => (text: string) => text.split(" ").map((word, i) => (i < 2 ? (names[word] ?? SIGNS[word] ?? word) : word)).join(" ");

const n = number("en");
const some = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
const en = {
  title: "Reprise: three-way merge for spreadsheets",
  intro: "Reprise merges two versions of a workbook that started from the same file. It keeps what each side changed and asks only where the two disagree. The files stay on your device.",
  examples: "Examples",
  fair: "Street fair budget",
  fairStory: "Lise and Omar each took a copy of the budget. Lise moved the safety block and entered the quotes she received. Omar added supplies and removed the toilets, whose number Lise was raising.",
  tender: "Prices in a revised tender",
  tenderStory: "A contractor priced a tender. The client then sent another version, with new lines and another order. Each price follows its line, and the new lines are waiting for theirs.",
  own: "Open my workbooks",
  base: "Base",
  sideRole: { base: "where both started", a: "first version", b: "second version" },
  undo: "Undo",
  redo: "Redo",
  download: "Download the workbook",
  downloadShort: "Download",
  language: "Language",
  help: "Rules and keys",
  formulas: "Show formulas",
  loading: "Reading and comparing the three workbooks",
  saving: "Writing the workbook",
  grid: "Merged sheet",
  sheets: "Sheets",
  cellDetails: "Selected cell",
  overview: "Changes along the sheet",

  left: (count: number) => (count ? `${some(count, "conflict")} left` : "Nothing left to settle"),
  settled: (count: number) => (count ? `${some(count, "conflict")} settled` : "The two sides never disagree"),
  previous: "Previous conflict",
  next: "Next conflict",
  previousKey: "Shift N",
  nextKey: "N",
  gaps: (count: number) => `${some(count, "cell")} to fill`,
  conflictRank: (i: number, count: number) => `Conflict ${i} of ${count}`,

  counts(c: Counts): string {
    const lines = (one: string, list: [number, string][]) => list.filter(([k]) => k).map(([k, what], i) => `${i ? n(k) : some(k, one)} ${what}`);
    const parts = [
      ...(c.cells ? [some(c.cells, "cell")] : []), ...lines("row", [[c.rowsAdded, "added"], [c.rowsRemoved, "removed"], [c.rowsMoved, "moved"]]),
      ...lines("column", [[c.columnsAdded, "added"], [c.columnsRemoved, "removed"], [c.columnsMoved, "moved"]]),
    ];
    if (!c.cells && c.formats) parts.push(`${some(c.formats, "format")} changed`);
    return parts.length ? parts.join(", ") : "no change";
  },

  unchanged: "Unchanged",
  followed: "Unchanged: its references followed the rows and columns",
  changedBy: (side: string) => `Changed by ${side}`,
  changedAlike: "Same change on both sides",
  stretched: "Range extended by both sides",
  disagree: "A and B each wrote something else here",
  formatBy: (side: string, facets: string) => `Format changed by ${side}: ${facets}`,
  facets: ["number format", "font", "fill", "border", "alignment", "protection", "cell style"],
  line: { rows: "Row", columns: "Column" } as Record<Kind, string>,
  added: (kind: Kind, side: string) => `${kind === "rows" ? "Row" : "Column"} added by ${side}`,
  removed: (kind: Kind, side: string) => `${kind === "rows" ? "Row" : "Column"} removed by ${side}`,
  moved: (kind: Kind, side: string) => `${kind === "rows" ? "Row" : "Column"} moved by ${side}`,
  folded: (kind: Kind, count: number, side: string) => `${some(count, kind === "rows" ? "row" : "column")} removed by ${side}`,
  hidden: "hidden in the workbook",
  bothSides: "A and B",
  toFill: (side: string, other: string) => `To fill: ${side} added this row, ${other} filled this column in the others`,
  chosen: { a: "You kept what A says", b: "You kept what B says", o: "You kept the base" },
  typed: "You typed this value",
  removedAndUsed(kind: Kind | "sheet", by: string, other: string, count: number, edited: boolean): string {
    if (kind === "sheet") return `${by} removed this sheet, ${other} changed it`;
    const what = count > 1 ? `these ${n(count)} ${kind}` : kind === "rows" ? "this row" : "this column", them = count > 1 ? "them" : "it";
    return `${by} removed ${what}, ${edited ? `${other} changed ${them}` : `a formula of ${other} uses ${them}`}`;
  },
  keepLine: (kind: Kind | "sheet"): string => (kind === "sheet" ? "Keep the sheet" : kind === "rows" ? "Keep the row" : "Keep the column"),
  dropLine: (kind: Kind | "sheet"): string => (kind === "sheet" ? "Remove the sheet" : kind === "rows" ? "Remove the row" : "Remove the column"),
  orderQuestion: (kind: Kind, count: number) => `A and B moved ${count > 1 ? `these ${n(count)} ${kind}` : kind === "rows" ? "this row" : "this column"} to different places`,
  orderOf: { o: "Order of the base", a: "Order of A", b: "Order of B" },
  formatQuestion: (count: number) => (count > 1 ? `A and B formatted these ${n(count)} cells differently` : "A and B formatted this cell differently"),
  nameQuestion: "A and B renamed this sheet differently",
  feature: { merge: "A and B merged overlapping cells", validation: "A and B set different validations here", link: "A and B set different links here", note: "A and B wrote different notes here", name: "A and B defined this name differently" } as Record<string, string>,
  rule: rules({
    list: "list", whole: "whole number", decimal: "number", date: "date", time: "time", textLength: "length of the text", custom: "formula", between: "between", notBetween: "outside",
  }),
  nothing: "nothing",
  notThere: "not there",
  note: "Note",
  colon: ": ",
  result: "Result",
  otherHint: "Choose, or type",
  kept: "kept",
  same: "same as the base",
  empty: "empty",

  files: "Open three workbooks",
  filesIntro: "Reprise needs the file both versions started from: without it, nothing tells an addition from a removal.",
  slots: { base: ["Base", "The file before anyone changed it"], a: ["Version A", "The result starts from a copy of this file"], b: ["Version B", "Its changes are added to it"] },
  choose: "Choose a file",
  drop: "Files can also be dropped here. Three dropped together are sorted by date, the oldest as the base.",
  swap: "Swap A and B",
  merge: "Merge",
  missing: "Three .xlsx or .xlsm files are needed.",
  cancel: "Close",
  local: "The page reads the files itself. Nothing is sent.",

  saved: (name: string) => `${name} is ready`,
  savedParts: (kept: number, changed: number) => `${some(kept, "part")} of the file copied from A byte for byte, ${n(changed)} rewritten.`,
  savedConflicts: (count: number) => `${some(count, "conflict")} left. A cell in conflict holds what the base had, and a row that one side removed is still there.`,
  savedUnknown: (count: number) => `${some(count, "formula")} will get their value when the workbook is opened.`,
  savedNotices: "To check in this file",
  notice({ code, about, place }: Notice, sheet: string): string {
    const what = PARTS_EN[about] ?? about, where = sheet ? `${sheet}: ` : "";
    switch (code) {
      case "kept-a": return `${where}${what} changed on both sides, the version of A is kept.`;
      case "not-carried": return `${where}${what} of B not carried over.`;
      case "covered": return `${where}${about} holds a value hidden under the merged cells of ${place}.`;
      case "thread": return `${where}threaded comments of B are carried over as notes.`;
    }
  },
  errors: {
    "not-zip": "is not an .xlsx file.",
    "old-or-encrypted": "is protected by a password or in the old .xls format. Save it as .xlsx without a password.",
    "zip": "is damaged or packed in a way this page does not read. Open it in your spreadsheet and save it again.",
    "too-big": "is larger than this page accepts once unpacked.",
    "xml": "has a damaged part. Open it in your spreadsheet and save it again.",
    "structure": "is an archive without a complete workbook inside.",
    "binary": "is a binary workbook (.xlsb). Save it as .xlsx.",
    "dates": "The three workbooks do not count dates from the same year (1900 or 1904). Change the option in one of them, then merge again.",
    "limits": "The result would be larger than a sheet can be.",
    "unexpected": "The merge stopped on a case this page does not handle. The files are untouched.",
  } as Record<string, string>,
  offline: "The example could not be loaded. Check the connection, or open your own workbooks.",
  mergedSuffix: "merged",

  rules: "What Reprise decides alone, and what it asks",
  ruleList: [
    "A cell is compared with the base through its row and its column, wherever they went. If one side changed it, that change is kept. If both made the same change, it is kept once.",
    "A formula whose references only followed inserted, removed or moved rows has not changed.",
    "Rows and columns added by either side are kept. Those that one side removed go, unless the other side changed them or a new formula of the other side uses them: that is a conflict.",
    "Formats are merged by aspect: one side can put a cell in bold while the other gives it a border.",
    "Names, merged cells, validations, conditional formats, links, notes and tables are merged the same way. Settings of the page and of the printer that both sides changed stay as in A, and the download says so.",
    "Swapping A and B gives the same cells.",
  ],
  marks: "Marks in the grid",
  markList: { a: "changed by A", b: "changed by B", both: "same change on both sides", open: "conflict to settle", done: "settled by you" },
  keys: "Keys, when the grid is selected",
  keyList: [
    ["N", "next conflict"], ["Shift N", "previous conflict"], ["C", "next change"], ["Shift C", "previous change"], ["A", "keep what A says"], ["B", "keep what B says"], ["0", "keep the base"],
    ["Enter", "type something else"], ["Ctrl Z", "undo"], ["Ctrl Y", "redo"],
  ] as [string, string][],
  coloursNote: "The colours of the workbook are not shown here, where colour says who changed what. They are in the file.",
  source: "Source code and tests",
};
const PARTS_EN: Record<string, string> = {
  theme: "theme", vbaProject: "macros", workbookProtection: "protection of the workbook", sheetPr: "sheet properties", sheetViews: "frozen panes and view settings", sheetFormatPr: "default sizes",
  sheetProtection: "protection of the sheet", protectedRanges: "protected ranges", autoFilter: "filter", sortState: "sort", printOptions: "print options", pageMargins: "margins", pageSetup: "page setup",
  headerFooter: "header and footer", rowBreaks: "page breaks", colBreaks: "page breaks", pivotTable: "pivot table", slicer: "slicer", timeline: "timeline", queryTable: "query", ctrlProp: "form control",
  oleObject: "embedded object", control: "control", controls: "controls", threadedComment: "threaded comments", phoneticPr: "phonetic settings",
};

const f = number("fr");
const quelques = (count: number, one: string, many = `${one}s`) => `${f(count)} ${count < 2 ? one : many}`;
const accord = (count: number, word: string) => (count < 2 ? word : `${word}s`);
const fr: typeof en = {
  title: "Reprise : fusion à trois voies pour tableurs",
  intro: "Reprise fusionne deux versions d’un classeur parties du même fichier. Il garde ce que chaque côté a changé et ne pose de question que là où les deux se contredisent. Les fichiers restent sur votre appareil.",
  examples: "Exemples",
  fair: "Budget d’une fête de quartier",
  fairStory: "Lise et Omar ont chacun pris une copie du budget. Lise a déplacé le bloc de la sécurité et reporté les devis reçus. Omar a ajouté des fournitures et supprimé les toilettes, dont Lise augmentait le nombre.",
  tender: "Prix d’un bordereau révisé",
  tenderStory: "Une entreprise a chiffré un bordereau. Le client a ensuite envoyé une autre version, avec de nouvelles lignes et un autre ordre. Chaque prix suit sa ligne, et les nouvelles lignes attendent le leur.",
  own: "Ouvrir mes classeurs",
  base: "Base",
  sideRole: { base: "le point de départ commun", a: "première version", b: "seconde version" },
  undo: "Annuler",
  redo: "Rétablir",
  download: "Télécharger le classeur",
  downloadShort: "Télécharger",
  language: "Langue",
  help: "Règles et touches",
  formulas: "Voir les formules",
  loading: "Lecture et comparaison des trois classeurs",
  saving: "Écriture du classeur",
  grid: "Feuille fusionnée",
  sheets: "Feuilles",
  cellDetails: "Cellule sélectionnée",
  overview: "Changements au fil de la feuille",

  left: (count) => (count ? `${quelques(count, "conflit")} à trancher` : "Plus rien à trancher"),
  settled: (count) => (count ? `${quelques(count, "conflit")} ${accord(count, "tranché")}` : "Les deux côtés ne se contredisent jamais"),
  previous: "Conflit précédent",
  next: "Conflit suivant",
  previousKey: "Maj N",
  nextKey: "N",
  gaps: (count) => `${quelques(count, "cellule")} à remplir`,
  conflictRank: (i, count) => `Conflit ${i} sur ${count}`,

  counts(c) {
    const lignes = (one: string, list: [number, string][]) => list.filter(([k]) => k).map(([k, what], i) => `${i ? f(k) : quelques(k, one)} ${accord(k, what)}`);
    const parts = [
      ...(c.cells ? [quelques(c.cells, "cellule")] : []), ...lignes("ligne", [[c.rowsAdded, "ajoutée"], [c.rowsRemoved, "supprimée"], [c.rowsMoved, "déplacée"]]),
      ...lignes("colonne", [[c.columnsAdded, "ajoutée"], [c.columnsRemoved, "supprimée"], [c.columnsMoved, "déplacée"]]),
    ];
    if (!c.cells && c.formats) parts.push(`${quelques(c.formats, "format")} ${accord(c.formats, "changé")}`);
    return parts.length ? parts.join(", ") : "aucun changement";
  },

  unchanged: "Inchangée",
  followed: "Inchangée : ses références ont suivi les lignes et les colonnes",
  changedBy: (side) => `Changée par ${side}`,
  changedAlike: "Même changement des deux côtés",
  stretched: "Plage étendue des deux côtés",
  disagree: "A et B ont écrit chacun autre chose ici",
  formatBy: (side, facets) => `Format changé par ${side} : ${facets}`,
  facets: ["format de nombre", "police", "remplissage", "bordure", "alignement", "protection", "style de cellule"],
  line: { rows: "Ligne", columns: "Colonne" },
  added: (kind, side) => `${kind === "rows" ? "Ligne" : "Colonne"} ajoutée par ${side}`,
  removed: (kind, side) => `${kind === "rows" ? "Ligne" : "Colonne"} supprimée par ${side}`,
  moved: (kind, side) => `${kind === "rows" ? "Ligne" : "Colonne"} déplacée par ${side}`,
  folded: (kind, count, side) => `${quelques(count, kind === "rows" ? "ligne" : "colonne")} ${accord(count, "supprimée")} par ${side}`,
  hidden: "masquée dans le classeur",
  bothSides: "A et B",
  toFill: (side, other) => `À remplir : ${side} a ajouté cette ligne, ${other} a rempli cette colonne dans les autres`,
  chosen: { a: "Vous avez gardé ce que dit A", b: "Vous avez gardé ce que dit B", o: "Vous avez gardé la base" },
  typed: "Vous avez saisi cette valeur",
  removedAndUsed(kind, by, other, count, edited) {
    if (kind === "sheet") return `${by} a supprimé cette feuille, ${other} l’a changée`;
    const lines = kind === "rows" ? "lignes" : "colonnes", what = count > 1 ? `ces ${f(count)} ${lines}` : kind === "rows" ? "cette ligne" : "cette colonne";
    return `${by} a supprimé ${what}, ${edited ? `${other} ${count > 1 ? "les a changées" : "l’a changée"}` : `une formule de ${other} s’en sert`}`;
  },
  keepLine: (kind) => (kind === "sheet" ? "Garder la feuille" : kind === "rows" ? "Garder la ligne" : "Garder la colonne"),
  dropLine: (kind) => (kind === "sheet" ? "Supprimer la feuille" : kind === "rows" ? "Supprimer la ligne" : "Supprimer la colonne"),
  orderQuestion: (kind, count) => `A et B ont déplacé ${count > 1 ? `ces ${f(count)} ${kind === "rows" ? "lignes" : "colonnes"}` : kind === "rows" ? "cette ligne" : "cette colonne"} à des endroits différents`,
  orderOf: { o: "Ordre de la base", a: "Ordre de A", b: "Ordre de B" },
  formatQuestion: (count) => (count > 1 ? `A et B ont donné à ces ${f(count)} cellules des formats différents` : "A et B ont donné à cette cellule des formats différents"),
  nameQuestion: "A et B ont renommé cette feuille différemment",
  feature: { merge: "A et B ont fusionné des cellules qui se chevauchent", validation: "A et B ont posé ici des validations différentes", link: "A et B ont posé ici des liens différents", note: "A et B ont écrit ici des notes différentes", name: "A et B ont défini ce nom différemment" },
  rule: rules({
    list: "liste", whole: "nombre entier", decimal: "nombre", date: "date", time: "heure", textLength: "longueur du texte", custom: "formule", between: "entre", notBetween: "hors de",
  }),
  nothing: "rien",
  notThere: "absente",
  note: "Note",
  colon: "\u00a0: ",
  result: "Résultat",
  otherHint: "Choisir, ou saisir",
  kept: "gardé",
  same: "comme la base",
  empty: "vide",

  files: "Ouvrir trois classeurs",
  filesIntro: "Reprise a besoin du fichier dont les deux versions sont parties : sans lui, rien ne distingue un ajout d’une suppression.",
  slots: { base: ["Base", "Le fichier avant toute modification"], a: ["Version A", "Le résultat part d’une copie de ce fichier"], b: ["Version B", "Ses changements y sont ajoutés"] },
  choose: "Choisir un fichier",
  drop: "Les fichiers peuvent aussi être déposés ici. Trois déposés ensemble sont rangés par date, le plus ancien comme base.",
  swap: "Échanger A et B",
  merge: "Fusionner",
  missing: "Il faut trois fichiers .xlsx ou .xlsm.",
  cancel: "Fermer",
  local: "La page lit elle-même les fichiers. Rien n’est envoyé.",

  saved: (name) => `${name} est prêt`,
  savedParts: (kept, changed) => `${quelques(kept, "partie")} du fichier ${kept < 2 ? "copiée" : "copiées"} de A octet pour octet, ${f(changed)} ${changed < 2 ? "réécrite" : "réécrites"}.`,
  savedConflicts: (count) => `${quelques(count, "conflit")} à trancher. Une cellule en conflit contient ce que disait la base, et une ligne supprimée d’un côté est encore là.`,
  savedUnknown: (count) => `${quelques(count, "formule")} ${count < 2 ? "recevra sa valeur" : "recevront leur valeur"} à l’ouverture du classeur.`,
  savedNotices: "À vérifier dans ce fichier",
  notice({ code, about, place }, sheet) {
    const what = PARTS_FR[about] ?? about, where = sheet ? `${sheet} : ` : "";
    switch (code) {
      case "kept-a": return `${where}${what}, changement des deux côtés, la version de A est gardée.`;
      case "not-carried": return `${where}${what}, venant de B, n’est pas repris.`;
      case "covered": return `${where}${about} contient une valeur cachée sous les cellules fusionnées de ${place}.`;
      case "thread": return `${where}les commentaires en fil de B deviennent des notes.`;
    }
  },
  errors: {
    "not-zip": "n’est pas un fichier .xlsx.",
    "old-or-encrypted": "est protégé par un mot de passe ou au vieux format .xls. Enregistrez-le en .xlsx sans mot de passe.",
    "zip": "est endommagé ou compressé d’une façon que cette page ne lit pas. Ouvrez-le dans votre tableur et enregistrez-le de nouveau.",
    "too-big": "est plus gros que ce que cette page accepte une fois décompressé.",
    "xml": "contient une partie endommagée. Ouvrez-le dans votre tableur et enregistrez-le de nouveau.",
    "structure": "est une archive sans classeur complet à l’intérieur.",
    "binary": "est un classeur binaire (.xlsb). Enregistrez-le en .xlsx.",
    "dates": "Les trois classeurs ne comptent pas les dates depuis la même année (1900 ou 1904). Changez l’option dans l’un d’eux, puis recommencez.",
    "limits": "Le résultat dépasserait la taille d’une feuille.",
    "unexpected": "La fusion s’est arrêtée sur un cas que cette page ne traite pas. Les fichiers sont intacts.",
  },
  offline: "L’exemple n’a pas pu être chargé. Vérifiez la connexion, ou ouvrez vos propres classeurs.",
  mergedSuffix: "fusion",

  rules: "Ce que Reprise décide seul et ce qu’il demande",
  ruleList: [
    "Une cellule est comparée à la base par sa ligne et sa colonne, où qu’elles soient passées. Si un seul côté l’a changée, ce changement est gardé. Si les deux ont fait le même, il est gardé une fois.",
    "Une formule dont les références ont seulement suivi des lignes insérées, supprimées ou déplacées n’a pas changé.",
    "Les lignes et colonnes ajoutées d’un côté ou de l’autre sont gardées. Celles qu’un côté a supprimées partent, sauf si l’autre côté les a changées ou s’en sert dans une nouvelle formule : c’est un conflit.",
    "Les formats se fusionnent aspect par aspect : un côté peut mettre une cellule en gras pendant que l’autre lui donne une bordure.",
    "Noms, cellules fusionnées, validations, formats conditionnels, liens, notes et tableaux suivent la même règle. Les réglages de page et d’impression changés des deux côtés restent ceux de A, et le téléchargement le signale.",
    "Échanger A et B donne les mêmes cellules.",
  ],
  marks: "Marques dans la grille",
  markList: { a: "changée par A", b: "changée par B", both: "même changement des deux côtés", open: "conflit à trancher", done: "tranchée par vous" },
  keys: "Touches, quand la grille est sélectionnée",
  keyList: [
    ["N", "conflit suivant"], ["Maj N", "conflit précédent"], ["C", "changement suivant"], ["Maj C", "changement précédent"], ["A", "garder ce que dit A"], ["B", "garder ce que dit B"], ["0", "garder la base"],
    ["Entrée", "saisir autre chose"], ["Ctrl Z", "annuler"], ["Ctrl Y", "rétablir"],
  ],
  coloursNote: "Les couleurs du classeur ne sont pas montrées ici, où la couleur dit qui a changé quoi. Elles sont dans le fichier.",
  source: "Code source et tests",
};
const PARTS_FR: Record<string, string> = {
  theme: "thème", vbaProject: "macros", workbookProtection: "protection du classeur", sheetPr: "propriétés de la feuille", sheetViews: "volets figés et affichage", sheetFormatPr: "tailles par défaut",
  sheetProtection: "protection de la feuille", protectedRanges: "plages protégées", autoFilter: "filtre", sortState: "tri", printOptions: "options d’impression", pageMargins: "marges", pageSetup: "mise en page",
  headerFooter: "en-tête et pied de page", rowBreaks: "sauts de page", colBreaks: "sauts de page", pivotTable: "tableau croisé", slicer: "segment", timeline: "chronologie", queryTable: "requête", ctrlProp: "contrôle de formulaire",
  oleObject: "objet incorporé", control: "contrôle", controls: "contrôles", threadedComment: "commentaires en fil", phoneticPr: "réglages phonétiques",
};

export type Words = typeof en;
export const WORDS: Record<Locale, Words> = { en, fr };
