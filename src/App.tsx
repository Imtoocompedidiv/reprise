import { Pill, Modal } from "./components/primitives";
import { Inspector } from "./components/Inspector";
import { Preview } from "./components/Preview";
import { Stat } from "./components/Stat";
import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  FileCheck2,
  FileSpreadsheet,
  FolderOpen,
  Info,
  LockKeyhole,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import { Engine, download } from "./client";
import { decimal, money } from "./core/decimal";
import { guessMapping } from "./core/mapping";
import { columnName } from "./core/coordinates";
import {
  ROLES,
  type Analysis,
  type Decision,
  type Decisions,
  type ExportReport,
  type Mapping,
  type Proposal,
  type Role,
  type WorkbookView,
} from "./core/types";

const labels: Record<Role, string> = {
  base: "Ancien modèle",
  offer: "Offre chiffrée",
  target: "Nouveau modèle",
};
const descriptions: Record<Role, string> = {
  base: "Le bordereau reçu avant la modification.",
  offer: "Ce même bordereau avec vos prix saisis.",
  target: "La dernière version envoyée par le client.",
};
const exampleFiles: Record<Role, string> = {
  base: "DPGF_initial.xlsx",
  offer: "DPGF_chiffre.xlsx",
  target: "DPGF_revise.xlsx",
};
const fields = [
  ["code", "Référence"],
  ["description", "Désignation"],
  ["unit", "Unité"],
  ["quantity", "Quantité"],
  ["price", "Prix à reprendre"],
] as const;
type View = "dossier" | "matches" | "export";
type Output = { bytes: Uint8Array; report: ExportReport };
const validDecision = (p: Proposal, ds: Decisions) =>
  ds[p.id]?.fingerprint === p.fingerprint ? ds[p.id] : undefined;
export function App() {
  const engine = useRef<Engine | null>(null);
  const [books, setBooks] = useState<Partial<Record<Role, WorkbookView>>>({});
  const [mappings, setMappings] = useState<Partial<Record<Role, Mapping>>>({});
  const [analysis, setAnalysis] = useState<Analysis>();
  const [decisions, setDecisions] = useState<Decisions>({});
  const [history, setHistory] = useState<Decisions[]>([]);
  const [output, setOutput] = useState<Output>();
  const [view, setView] = useState<View>("dossier");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [example, setExample] = useState(false);
  const [guide, setGuide] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<Role>("base");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const restoreInput = useRef<HTMLInputElement>(null);
  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Le traitement a échoué.");
    } finally {
      setBusy("");
    }
  };
  const api = <T,>(request: Parameters<Engine["request"]>[0]) =>
    engine.current!.request<T>(request);
  useEffect(() => {
    engine.current = new Engine();
    void loadExample();
    return () => engine.current?.close();
    // One initial example, loaded from the three shipped XLSX files.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!example && (Object.keys(decisions).length || Object.keys(books).length))
        event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [decisions, books, example]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 6500);
    return () => clearTimeout(timer);
  }, [notice]);
  function invalidate() {
    setAnalysis(undefined);
    setDecisions({});
    setHistory([]);
    setOutput(undefined);
  }
  function selectProposal(id: string) {
    setSelected(id);
    if (window.matchMedia("(max-width: 680px)").matches) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(".inspector")?.scrollIntoView({
          block: "start",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "instant"
            : "smooth",
        });
      });
    }
  }
  function reset() {
    engine.current?.close();
    engine.current = new Engine();
    setBooks({});
    setMappings({});
    invalidate();
    setView("dossier");
    setExample(false);
    setConfirmReset(false);
    setError("");
    setNotice("");
    setSelected("");
    setSearch("");
    setFilter("all");
    setPage(0);
    setBusy("");
  }
  async function loadExample() {
    await run("Lecture des trois classeurs d’exemple…", async () => {
      const nextBooks = {} as Record<Role, WorkbookView>,
        nextMaps = {} as Record<Role, Mapping>;
      for (const role of ROLES) {
        const response = await fetch(`${import.meta.env.BASE_URL}examples/${exampleFiles[role]}`);
        if (!response.ok)
          throw new Error(
            "Les exemples n’ont pas pu être chargés. Importez vos fichiers ou réessayez.",
          );
        nextBooks[role] = await api<WorkbookView>({
          type: "parse",
          role,
          bytes: new Uint8Array(await response.arrayBuffer()),
          name: exampleFiles[role],
        });
        nextMaps[role] = guessMapping(nextBooks[role]);
      }
      const a = await api<Analysis>({ type: "analyze", mappings: nextMaps, overrides: {} });
      setBooks(nextBooks);
      setMappings(nextMaps);
      setAnalysis(a);
      setDecisions({});
      setHistory([]);
      setOutput(undefined);
      setSelected(a.proposals[1]?.id ?? a.proposals[0].id);
      setExample(true);
      setView("matches");
      setFilter("all");
      setPage(0);
      setSearch("");
    });
  }
  async function importFile(role: Role, file: File) {
    await run(`Lecture de ${file.name}…`, async () => {
      const book = await api<WorkbookView>({
        type: "parse",
        role,
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
      setBooks((previous) => ({ ...previous, [role]: book }));
      setMappings((previous) => ({ ...previous, [role]: guessMapping(book) }));
      invalidate();
      setExample(false);
      setPreview(role);
    });
  }
  function changeMapping(role: Role, change: Partial<Mapping>) {
    setMappings((previous) => ({ ...previous, [role]: { ...previous[role]!, ...change } }));
    invalidate();
  }
  async function analyzeFiles(overrides: Record<string, string | null> = {}) {
    await run("Rapprochement des postes…", async () => {
      const a = await api<Analysis>({
        type: "analyze",
        mappings: mappings as Record<Role, Mapping>,
        overrides,
      });
      setAnalysis(a);
      setDecisions((old) =>
        Object.fromEntries(
          a.proposals.filter((p) => validDecision(p, old)).map((p) => [p.id, old[p.id]]),
        ),
      );
      setHistory([]);
      setOutput(undefined);
      setView("matches");
      if (!a.proposals.some((p) => p.id === selected)) setSelected(a.proposals[0].id);
      setPage(0);
    });
  }
  function applyDecisions(next: Decisions, message = "Décision enregistrée dans ce dossier.") {
    setHistory((old) => [...old.slice(-49), decisions]);
    setDecisions(next);
    setOutput(undefined);
    setNotice(message);
  }
  function decide(p: Proposal, mode: Decision["mode"], value?: string) {
    try {
      const normalized = mode === "custom" ? decimal(value ?? "") : undefined;
      applyDecisions({
        ...decisions,
        [p.id]: { fingerprint: p.fingerprint, mode, value: normalized },
      });
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function bulk(mode: "ready" | "skip") {
    if (!analysis) return;
    const next = { ...decisions };
    let count = 0;
    for (const p of analysis.proposals)
      if (!validDecision(p, decisions) && (mode === "skip" || p.status === "ready")) {
        next[p.id] = { fingerprint: p.fingerprint, mode: mode === "ready" ? "reuse" : "skip" };
        count++;
      }
    applyDecisions(
      next,
      mode === "ready"
        ? `${count} reprises directes validées.`
        : `${count} cellules conservées telles quelles dans le nouveau modèle.`,
    );
  }
  async function save() {
    if (!analysis) return;
    await run("Sauvegarde du dossier…", async () => {
      const bytes = await api<Uint8Array>({ type: "save", analysis, decisions });
      download(bytes, "Dossier.reprise");
      setNotice("Dossier sauvegardé : les trois classeurs et vos arbitrages sont inclus.");
    });
  }
  async function restore(file: File) {
    await run("Restauration et vérification du dossier…", async () => {
      const restored = await api<{
        books: Record<Role, WorkbookView>;
        analysis: Analysis;
        decisions: Decisions;
      }>({ type: "restore", bytes: new Uint8Array(await file.arrayBuffer()) });
      setBooks(restored.books);
      setMappings(restored.analysis.mappings);
      setAnalysis(restored.analysis);
      setDecisions(restored.decisions);
      setHistory([]);
      setOutput(undefined);
      setSelected(restored.analysis.proposals[0].id);
      setView("matches");
      setExample(false);
      setPage(0);
      setFilter("all");
      setSearch("");
      setNotice("Dossier restauré. Les empreintes des trois fichiers ont été vérifiées.");
    });
  }
  async function prepare() {
    if (!analysis) return;
    setView("export");
    await run("Écriture du classeur et vérification structurelle…", async () => {
      setOutput(await api<Output>({ type: "export", analysis, decisions }));
    });
  }
  const resolved = analysis?.proposals.filter((p) => validDecision(p, decisions)).length ?? 0;
  const pending = (analysis?.proposals.length ?? 0) - resolved;
  const ready =
    analysis?.proposals.filter((p) => p.status === "ready" && !validDecision(p, decisions))
      .length ?? 0;
  const chosen = analysis?.proposals.find((p) => p.id === selected) ?? analysis?.proposals[0];
  const filtered =
    analysis?.proposals.filter(
      (p) =>
        `${p.target.description} ${p.target.code}`
          .toLocaleLowerCase("fr")
          .includes(search.toLocaleLowerCase("fr")) &&
        (filter === "all" ||
          (filter === "review"
            ? p.status !== "ready" && !validDecision(p, decisions)
            : Boolean(validDecision(p, decisions)))),
    ) ?? [];
  const pageCount = Math.max(1, Math.ceil(filtered.length / 6)),
    currentPage = Math.min(page, pageCount - 1);
  const outputName = (books.target?.name.replace(/\.xlsx$/i, "") ?? "Bordereau") + "_repris.xlsx";
  return (
    <>
      <header className="header">
        <a className="brand" href={import.meta.env.BASE_URL} aria-label="Reprise, accueil">
          reprise<span className="brand-dot">.</span>
        </a>
        <nav aria-label="Étapes du dossier">
          {(
            [
              ["dossier", "Dossier"],
              ["matches", "Correspondances"],
              ["export", "Export"],
            ] as const
          ).map(([id, label], i) => (
            <button
              key={id}
              aria-current={view === id ? "step" : undefined}
              className={view === id ? "active" : ""}
              disabled={id !== "dossier" && !analysis}
              onClick={() => setView(id)}
            >
              <span className="step-number">0{i + 1}</span>
              {label}
            </button>
          ))}
        </nav>
        <div className="header-actions">
          <button className="text-button" onClick={() => setGuide(true)}>
            <CircleHelp size={17} />
            <span>Guide</span>
          </button>
          <button
            className="outline new-case"
            onClick={() => (Object.keys(books).length ? setConfirmReset(true) : reset())}
          >
            <Plus size={17} />
            <span>Nouveau dossier</span>
          </button>
        </div>
      </header>
      <main>
        <div className="heading">
          <div>
            <h1>
              {view === "export" ? "Votre chiffrage, vérifié." : "Reprendre votre chiffrage."}
            </h1>
            <p>
              {view === "dossier"
                ? "Importez les trois versions de votre bordereau."
                : view === "matches"
                  ? "Les bons prix. Dans le dernier bordereau."
                  : "Les cellules validées, dans le modèle de votre client."}
            </p>
          </div>
          <div className="heading-right">
            {example && (
              <span className="example-label">
                <span />
                Dossier d’exemple
              </span>
            )}
            <button className="text-button small" onClick={() => restoreInput.current?.click()}>
              <FolderOpen size={15} />
              Ouvrir un dossier .reprise
            </button>
          </div>
        </div>
        <input
          ref={restoreInput}
          type="file"
          className="sr-only"
          accept=".reprise"
          aria-label="Ouvrir un dossier sauvegardé"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void restore(file);
          }}
        />
        {error && (
          <div className="error-banner" role="alert">
            <TriangleAlert size={18} />
            <span>{error}</span>
            <button
              className="icon-button"
              aria-label="Fermer l’erreur"
              onClick={() => setError("")}
            >
              <X size={16} />
            </button>
          </div>
        )}
        {view === "dossier" ? (
          <>
            <div className="mapping-grid">
              {ROLES.map((role, i) => (
                <section className="mapping-card" key={role}>
                  <h2>
                    <span className="number-circle">{i + 1}</span>
                    {labels[role]}
                  </h2>
                  <p className="muted role-help">{descriptions[role]}</p>
                  <label className={`file-picker ${books[role] ? "filled" : ""}`}>
                    <FileSpreadsheet size={23} />
                    <span>
                      {books[role]?.name ?? "Choisir un fichier .xlsx"}
                      <small>
                        {books[role]
                          ? `${(books[role]!.size / 1024).toFixed(1)} Ko · ${books[role]!.sheets.length} feuille(s)`
                          : "20 Mo maximum · sans macros"}
                      </small>
                    </span>
                    <span className="file-action">
                      {books[role] ? "Remplacer" : <Upload size={17} />}
                    </span>
                    <input
                      type="file"
                      accept=".xlsx"
                      aria-label={`Importer : ${labels[role]}`}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void importFile(role, f);
                      }}
                    />
                  </label>
                  {books[role] && mappings[role] ? (
                    <>
                      <div className="range-fields">
                        <label>
                          Feuille
                          <select
                            value={mappings[role]!.sheet}
                            onChange={(e) =>
                              changeMapping(role, guessMapping(books[role]!, e.target.value))
                            }
                          >
                            {books[role]!.sheets.map((s) => (
                              <option key={s.name}>{s.name}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Première ligne
                          <input
                            type="number"
                            min="1"
                            aria-label={`Première ligne — ${labels[role]}`}
                            value={mappings[role]!.start}
                            onChange={(e) => changeMapping(role, { start: Number(e.target.value) })}
                          />
                        </label>
                        <label>
                          Dernière ligne
                          <input
                            type="number"
                            min="1"
                            aria-label={`Dernière ligne — ${labels[role]}`}
                            value={mappings[role]!.end}
                            onChange={(e) => changeMapping(role, { end: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                      <div className="mapping-title">Correspondance des colonnes</div>
                      <div className="column-fields">
                        {fields.map(([key, label]) => (
                          <label key={key}>
                            {label}
                            <select
                              aria-label={`${label} — ${labels[role]}`}
                              value={mappings[role]![key]}
                              onChange={(e) => changeMapping(role, { [key]: e.target.value })}
                            >
                              {!["description", "price"].includes(key) && (
                                <option value="">Aucune</option>
                              )}
                              {Array.from(
                                {
                                  length: Math.min(
                                    200,
                                    Math.max(
                                      10,
                                      books[role]!.sheets.find(
                                        (s) => s.name === mappings[role]!.sheet,
                                      )?.maxCol ?? 10,
                                    ),
                                  ),
                                },
                                (_, n) => (
                                  <option key={n}>{columnName(n + 1)}</option>
                                ),
                              )}
                            </select>
                          </label>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="empty-mapping">
                      <span>01</span>
                      <p>Le repérage des colonnes apparaîtra après l’import.</p>
                    </div>
                  )}
                </section>
              ))}
            </div>
            {books[preview] && mappings[preview] && (
              <section className="preview-panel">
                <div className="panel-title">
                  <h2>Vérifier le repérage des colonnes</h2>
                  <span className="muted">
                    <Info size={15} />
                    Seule la colonne de prix sera renseignée.
                  </span>
                </div>
                <div className="segmented">
                  {ROLES.map((r) => (
                    <button
                      key={r}
                      disabled={!books[r]}
                      className={r === preview ? "active" : ""}
                      onClick={() => setPreview(r)}
                    >
                      {labels[r]}
                    </button>
                  ))}
                </div>
                <Preview book={books[preview]!} mapping={mappings[preview]!} />
              </section>
            )}
            <div className="setup-note">
              <ShieldCheck size={18} />
              <span>
                Les colonnes sont proposées automatiquement. Vérifiez leur rôle et la plage de
                postes avant de poursuivre.
              </span>
            </div>
          </>
        ) : (
          analysis && (
            <>
              <div className={view === "matches" ? "summary-band" : ""}>
                <div className="file-strip">
                  {ROLES.map((role, i) => (
                    <button
                      className="file-summary"
                      key={role}
                      onClick={() => {
                        setView("dossier");
                        setPreview(role);
                      }}
                    >
                      <span className="number-circle small-circle">{i + 1}</span>
                      <span>
                        <small>{labels[role]}</small>
                        <strong>
                          <FileSpreadsheet size={15} />
                          {books[role]?.name}
                        </strong>
                      </span>
                      <CheckCircle2 size={16} className="file-check" />
                    </button>
                  ))}
                </div>
                {view === "matches" && (
                  <div className="stats">
                    <Stat value={analysis.proposals.length} label="postes à examiner" />
                    <Stat
                      value={analysis.proposals.filter((p) => p.status === "ready").length}
                      label="reprises directes"
                      color="teal"
                    />
                    <Stat
                      value={
                        analysis.proposals.filter((p) => ["review", "blocked"].includes(p.status))
                          .length
                      }
                      label="points à arbitrer"
                      color="amber"
                    />
                    <Stat
                      value={analysis.proposals.filter((p) => p.status === "new").length}
                      label="nouveaux postes"
                      color="blue"
                    />
                    <div className="progress-summary">
                      <span>
                        <b>{resolved}</b> / {analysis.proposals.length} arbitrés
                      </span>
                      <div className="progress-track">
                        <i style={{ width: `${(resolved / analysis.proposals.length) * 100}%` }} />
                      </div>
                    </div>
                  </div>
                )}
              </div>
              {view === "matches" ? (
                <>
                  <div className="workspace">
                    <section className="table-panel">
                      <div className="table-tools">
                        <h2>Correspondances</h2>
                        <div className="filter-tabs">
                          {[
                            ["all", "Toutes"],
                            ["review", "À arbitrer"],
                            ["done", "Arbitrées"],
                          ].map(([id, label]) => (
                            <button
                              className={filter === id ? "active" : ""}
                              key={id}
                              onClick={() => {
                                setFilter(id);
                                setPage(0);
                              }}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <label className="search-box">
                          <Search size={16} />
                          <input
                            type="search"
                            aria-label="Rechercher un poste"
                            placeholder="Rechercher un poste…"
                            value={search}
                            onChange={(e) => {
                              setSearch(e.target.value);
                              setPage(0);
                            }}
                          />
                        </label>
                      </div>
                      <div className="table-scroll">
                        <table className="matches-table">
                          <thead>
                            <tr>
                              <th>Référence / désignation</th>
                              <th>Ancienne ligne</th>
                              <th>Prix source</th>
                              <th>État</th>
                              <th>
                                <span className="sr-only">Ouvrir</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {filtered.slice(currentPage * 6, currentPage * 6 + 6).map((p) => (
                              <tr key={p.id} className={chosen?.id === p.id ? "selected" : ""}>
                                <td>
                                  <button
                                    className="row-title"
                                    onClick={() => selectProposal(p.id)}
                                    aria-pressed={chosen?.id === p.id}
                                  >
                                    <span className="code">{p.target.code || "—"}</span>
                                    <strong>{p.target.description}</strong>
                                    {p.reasons.some((r) => r.code === "quantity") && (
                                      <small className="change-hint">
                                        Quantité : {p.base?.quantity} → {p.target.quantity}
                                      </small>
                                    )}
                                  </button>
                                </td>
                                <td className="numeric">{p.base ? `L${p.base.row}` : "—"}</td>
                                <td className="numeric price">{money(p.price)}</td>
                                <td>
                                  <Pill proposal={p} decision={validDecision(p, decisions)} />
                                </td>
                                <td>
                                  <button
                                    className="icon-button"
                                    aria-label={`Examiner ${p.target.description}`}
                                    onClick={() => selectProposal(p.id)}
                                  >
                                    <ChevronRight size={16} />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {!filtered.length && (
                          <div className="empty-table">
                            <Search size={24} />
                            <p>Aucun poste dans cette sélection.</p>
                            <button
                              className="text-button"
                              onClick={() => {
                                setFilter("all");
                                setSearch("");
                              }}
                            >
                              Afficher tous les postes
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="table-footer">
                        <span>
                          {filtered.length
                            ? `${currentPage * 6 + 1}–${Math.min(currentPage * 6 + 6, filtered.length)}`
                            : "0"}{" "}
                          sur {filtered.length} postes
                        </span>
                        <div>
                          <button
                            className="icon-button"
                            aria-label="Page précédente"
                            disabled={!currentPage}
                            onClick={() => setPage(currentPage - 1)}
                          >
                            <ChevronLeft size={16} />
                          </button>
                          <span>
                            {currentPage + 1} / {pageCount}
                          </span>
                          <button
                            className="icon-button"
                            aria-label="Page suivante"
                            disabled={currentPage === pageCount - 1}
                            onClick={() => setPage(currentPage + 1)}
                          >
                            <ChevronRight size={16} />
                          </button>
                        </div>
                      </div>
                      <div className="bulk-actions">
                        <button
                          className="text-button"
                          disabled={!ready}
                          onClick={() => bulk("ready")}
                        >
                          <CheckCheck size={17} />
                          Valider les {ready} reprises directes
                        </button>
                        <button
                          className="text-button muted"
                          disabled={!history.length}
                          onClick={() => {
                            setDecisions(history.at(-1)!);
                            setHistory(history.slice(0, -1));
                            setOutput(undefined);
                          }}
                        >
                          <RotateCcw size={15} />
                          Annuler
                        </button>
                      </div>
                      {analysis.removed.length > 0 && (
                        <details className="removed">
                          <summary>
                            <ChevronDown size={14} />
                            {analysis.removed.length} ancien{analysis.removed.length > 1 ? "s" : ""}{" "}
                            poste{analysis.removed.length > 1 ? "s" : ""} sans reprise
                          </summary>
                          {analysis.removed.map((l) => (
                            <p key={l.id}>
                              <span className="code">{l.code}</span> {l.description}{" "}
                              <span className="muted">· {l.priceRef}</span>
                            </p>
                          ))}
                        </details>
                      )}
                    </section>
                    {chosen && (
                      <Inspector
                        key={`${chosen.id}:${chosen.fingerprint}`}
                        proposal={chosen}
                        decision={validDecision(chosen, decisions)}
                        analysis={analysis}
                        onDecide={(mode, value) => decide(chosen, mode, value)}
                        onAssociate={(source) =>
                          void analyzeFiles({ ...analysis.overrides, [chosen.id]: source })
                        }
                        onUndo={() => {
                          const next = { ...decisions };
                          delete next[chosen.id];
                          applyDecisions(next, "Décision retirée.");
                        }}
                      />
                    )}
                  </div>
                  {analysis.warnings.length > 0 && (
                    <div className="setup-note">
                      <Info size={16} />
                      {analysis.warnings.join(" ")}
                    </div>
                  )}
                </>
              ) : (
                <section className="export-layout">
                  <div className="export-card">
                    <div className={`export-symbol ${output ? "complete" : ""}`}>
                      {output ? <ShieldCheck size={34} /> : <FileCheck2 size={34} />}
                    </div>
                    <div className="eyebrow">
                      {output ? "CONTRÔLE STRUCTUREL TERMINÉ" : "DERNIÈRE ÉTAPE"}
                    </div>
                    <h2>
                      {output
                        ? "Le classeur est prêt."
                        : pending
                          ? `${pending} poste${pending > 1 ? "s" : ""} reste${pending > 1 ? "nt" : ""} à arbitrer.`
                          : "Tous les postes sont arbitrés."}
                    </h2>
                    <p>
                      {output
                        ? "Les prix validés ont été écrits dans le nouveau modèle. Les autres cellules et les formules ont été contrôlées après réouverture."
                        : "Une cellule conservée reste telle quelle dans le nouveau modèle, même si elle est vide. Aucun prix n’est repris sans décision."}
                    </p>
                    {pending > 0 ? (
                      <div className="export-buttons">
                        <button className="primary" onClick={() => setView("matches")}>
                          <ArrowLeft size={17} />
                          Revenir aux correspondances
                        </button>
                        <button className="outline" onClick={() => bulk("skip")}>
                          Conserver les {pending} cellules restantes
                        </button>
                      </div>
                    ) : output ? (
                      <div className="export-buttons">
                        <button
                          className="primary"
                          onClick={() =>
                            download(
                              output.bytes,
                              outputName,
                              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            )
                          }
                        >
                          <ArrowDownToLine size={18} />
                          Télécharger le classeur
                        </button>
                        <button
                          className="outline"
                          onClick={() =>
                            download(
                              JSON.stringify(output.report, null, 2),
                              "Reprise_rapport.json",
                              "application/json",
                            )
                          }
                        >
                          <ArrowDownToLine size={17} />
                          Rapport de vérification
                        </button>
                      </div>
                    ) : (
                      <button className="primary" onClick={() => void prepare()}>
                        <ShieldCheck size={18} />
                        Générer et vérifier le classeur
                      </button>
                    )}
                    <div className="recalc-note">
                      <Info size={17} />
                      <span>
                        Les formules sont conservées. Leurs résultats seront recalculés à
                        l’ouverture dans Excel ou LibreOffice. Vérifiez les totaux avant d’envoyer
                        votre offre.
                      </span>
                    </div>
                  </div>
                  <aside className="audit-card">
                    <h2>Journal de reprise</h2>
                    <div className="audit-stat">
                      <span>Prix validés</span>
                      <strong>
                        {Object.values(decisions).filter((d) => d.mode !== "skip").length}
                      </strong>
                    </div>
                    <div className="audit-stat">
                      <span>Cellules conservées</span>
                      <strong>
                        {Object.values(decisions).filter((d) => d.mode === "skip").length}
                      </strong>
                    </div>
                    <div className="audit-stat">
                      <span>Postes restants</span>
                      <strong>{pending}</strong>
                    </div>
                    {output && (
                      <>
                        <div className="audit-rule" />
                        <div className="audit-stat">
                          <span>Formules préservées</span>
                          <strong>{output.report.preservedFormulas}</strong>
                        </div>
                        <div className="audit-stat">
                          <span>Pièces internes inchangées</span>
                          <strong>{output.report.preservedParts.length}</strong>
                        </div>
                        <div className="verified-line">
                          <CheckCircle2 size={16} />
                          Valeurs écrites relues
                        </div>
                        <div className="verified-line">
                          <CheckCircle2 size={16} />
                          Styles et cellules hors prix conservés
                        </div>
                        <div className="verified-line">
                          <CheckCircle2 size={16} />
                          Structure du classeur contrôlée
                        </div>
                        <label className="hash-label">
                          Empreinte SHA-256 du résultat<code>{output.report.outputHash}</code>
                        </label>
                      </>
                    )}
                    <div className="audit-rule" />
                    <button className="text-button" onClick={() => void save()}>
                      <ArrowDownToLine size={16} />
                      Sauvegarder le dossier complet
                    </button>
                    <p className="fine-print">
                      Le fichier .reprise contient vos trois classeurs et vos arbitrages.
                      Conservez-le dans un emplacement adapté à la confidentialité de vos prix.
                    </p>
                  </aside>
                </section>
              )}
            </>
          )
        )}
      </main>
      <footer className="footer">
        <div className="local-note">
          <LockKeyhole size={18} />
          <span>
            Vos fichiers restent dans ce navigateur.
            <small>Traitement local · aucune inscription</small>
          </span>
        </div>
        <div className="footer-actions">
          {view === "dossier" ? (
            <>
              <button className="outline" onClick={() => void loadExample()}>
                <Sparkles size={16} />
                Essayer avec un exemple
              </button>
              <button
                className="primary"
                disabled={!ROLES.every((r) => books[r])}
                onClick={() => void analyzeFiles()}
              >
                Analyser les correspondances
                <ArrowRight size={18} />
              </button>
            </>
          ) : (
            <>
              <button className="outline" disabled={!analysis} onClick={() => void save()}>
                <ArrowDownToLine size={16} />
                Sauvegarder le dossier
              </button>
              <button
                className="primary"
                disabled={!analysis}
                onClick={() => {
                  setView("export");
                  if (!pending && !output) void prepare();
                }}
              >
                {output ? "Voir le résultat" : "Préparer l’export"}
                <ArrowRight size={18} />
              </button>
            </>
          )}
        </div>
      </footer>
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={18} />
          {notice}
        </div>
      )}
      {busy && (
        <div className="busy-backdrop" role="status" aria-live="polite">
          <div className="busy-box">
            <div className="spinner" />
            <h2>{busy}</h2>
            <p>Traitement sur votre appareil.</p>
            <button className="text-button" onClick={reset}>
              Annuler et vider le dossier
            </button>
          </div>
        </div>
      )}
      {confirmReset && (
        <Modal title="Ouvrir un nouveau dossier" onClose={() => setConfirmReset(false)}>
          <p>
            Le dossier actuel sera retiré de la mémoire du navigateur. Sauvegardez-le pour retrouver
            vos arbitrages.
          </p>
          <div className="modal-actions">
            {analysis && (
              <button className="outline" onClick={() => void save()}>
                Sauvegarder
              </button>
            )}
            <button className="primary" onClick={reset}>
              Créer le nouveau dossier
            </button>
          </div>
        </Modal>
      )}
      {guide && (
        <Modal title="Trois versions. Une reprise contrôlée." onClose={() => setGuide(false)}>
          <div className="guide-body">
            <p>
              Reprise aide à reporter des prix unitaires lorsque le bordereau d’un client change.
              Chaque dossier traite une feuille et une colonne de prix.
            </p>
            <ol>
              <li>
                <b>Ancien modèle :</b> le bordereau initial du client, avant votre chiffrage.
              </li>
              <li>
                <b>Offre chiffrée :</b> ce bordereau rempli avec vos prix constants.
              </li>
              <li>
                <b>Nouveau modèle :</b> la version révisée à compléter.
              </li>
            </ol>
            <h3>Vérifier, décider, exporter</h3>
            <p>
              Contrôlez les colonnes proposées. Les postes identiques peuvent être validés ensemble.
              Une unité, une quantité ou un libellé modifié appelle une vérification. Les
              associations approchées sont toujours à arbitrer.
            </p>
            <p>
              « Conserver la cellule » laisse sa valeur actuelle intacte. Un prix déjà renseigné
              n’est remplacé que si vous choisissez de le reprendre ou d’en saisir un autre. Les
              cellules calculées, fusionnées, masquées ou verrouillées sont bloquées.
            </p>
            <h3>Ce que le contrôle garantit</h3>
            <p>
              Avant le téléchargement, Reprise relit le fichier et compare les cellules, les
              formules, les styles et les pièces internes au modèle reçu. Le rapport relie les prix
              écrits aux fichiers sources par leurs empreintes. Ce rapport est un journal
              d’intégrité, sans signature d’un tiers.
            </p>
            <h3>Périmètre de cette version</h3>
            <p>
              Fichiers .xlsx standard, 20 Mo par fichier, 2 500 lignes sélectionnées. Sans macros,
              objets actifs ou connexions de données. Reprise n’évalue pas les formules Excel et ne
              vérifie pas la pertinence technique ou commerciale de vos prix.
            </p>
            <p>
              Rien n’est sauvegardé automatiquement. Le bouton « Sauvegarder le dossier » crée un
              fichier .reprise contenant vos trois classeurs et vos choix. Aucun fichier n’est
              transmis à un service d’analyse.
            </p>
            <div className="guide-links">
              <a href="https://github.com/Imtoocompedidiv/reprise" target="_blank" rel="noreferrer">
                Documentation technique <ArrowRight size={14} />
              </a>
              <a href="mailto:187574710+Imtoocompedidiv@users.noreply.github.com">Contacter JD</a>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
