import { useState } from "react";
import { ArrowRight, Check, CheckCircle2, ChevronDown, Link2, TriangleAlert } from "lucide-react";
import type { Proposal, Decision, Analysis } from "../core/types";
import { money } from "../core/decimal";
import { Pill } from "./primitives";
export function Inspector({
  proposal: p,
  decision,
  analysis,
  onDecide,
  onAssociate,
  onUndo,
}: {
  proposal: Proposal;
  decision?: Decision;
  analysis: Analysis;
  onDecide: (mode: Decision["mode"], value?: string) => void;
  onAssociate: (source: string | null) => void;
  onUndo: () => void;
}) {
  const [price, setPrice] = useState(decision?.mode === "custom" ? (decision.value ?? "") : "");
  const used = new Set(
    analysis.proposals
      .filter((other) => other.id !== p.id && other.base)
      .map((other) => other.base!.id),
  );
  const [association, setAssociation] = useState(p.base?.id ?? "");
  return (
    <aside className="inspector" aria-label="Détail du poste">
      <div className="inspector-top">
        <span className="eyebrow">DÉTAIL DU POSTE</span>
        <Pill proposal={p} decision={decision} />
      </div>
      <h2>{p.target.description}</h2>
      <div className="inspector-reference">
        <span className="code">{p.target.code || "Sans référence"}</span>
        <span>·</span>
        <span>
          {p.target.sheet} / ligne {p.target.row}
        </span>
      </div>
      <div className={`reason-box ${p.status === "ready" ? "reason-ready" : ""}`}>
        <span>
          {p.status === "ready" ? <CheckCircle2 size={17} /> : <TriangleAlert size={17} />}
        </span>
        <div>
          <strong>
            {p.reasons.find((r) => r.severity !== "info")?.label ?? p.reasons[0]?.label}
          </strong>
          <p>{p.reasons.find((r) => r.severity !== "info")?.detail ?? p.reasons[0]?.detail}</p>
          {p.reasons
            .filter((r) => r.severity !== "info")
            .slice(1)
            .map((r, i) => (
              <p key={i}>
                <b>{r.label}.</b> {r.detail}
              </p>
            ))}
        </div>
      </div>
      <div className="comparison">
        <div className="comparison-head">
          <span /> <span>Ancien modèle</span>
          <span>Nouveau modèle</span>
        </div>
        {(
          [
            ["code", "Référence"],
            ["unit", "Unité"],
            ["quantity", "Quantité"],
          ] as const
        ).map(([key, label]) => (
          <div className={p.base && p.base[key] !== p.target[key] ? "different" : ""} key={key}>
            <span>{label}</span>
            <span>{p.base?.[key] || "—"}</span>
            <span>{p.target[key] || "—"}</span>
          </div>
        ))}
        {p.base && p.base.description !== p.target.description && (
          <div className="description-diff">
            <span>Libellé</span>
            <span>{p.base.description}</span>
            <span>{p.target.description}</span>
          </div>
        )}
      </div>
      <div className="source-price">
        <div>
          <span>Prix dans l’offre initiale</span>
          <strong>{money(p.price)}</strong>
        </div>
        <span className="source-address">
          {p.offer ? `${p.offer.sheet}!${p.offer.priceRef}` : "Aucun prix constant disponible"}
        </span>
      </div>
      <div className="cell-route">
        <span>{p.offer ? `Offre · ${p.offer.priceRef}` : "Saisie manuelle"}</span>
        <ArrowRight size={16} />
        <strong>Nouveau · {p.target.priceRef}</strong>
      </div>
      {decision ? (
        <div className="decision-recap">
          <CheckCircle2 size={20} />
          <div>
            <strong>
              {decision.mode === "skip"
                ? "Cellule conservée"
                : `Prix validé : ${money(decision.mode === "custom" ? decision.value : p.price)}`}
            </strong>
            <p>
              {decision.mode === "skip"
                ? `Valeur du nouveau modèle : ${p.target.price || "cellule vide"}.`
                : "Ce prix sera écrit lors de l’export."}
            </p>
            <button className="text-button" onClick={onUndo}>
              Modifier la décision
            </button>
          </div>
        </div>
      ) : (
        <div className="decision-controls">
          {p.status !== "blocked" && (
            <>
              <button
                className="primary wide"
                disabled={p.price === undefined}
                onClick={() => onDecide("reuse")}
              >
                <Check size={17} />
                Reprendre ce prix{p.price !== undefined && <span>{money(p.price)}</span>}
              </button>
              <div className="or-divider">
                <span>ou renseigner un autre prix</span>
              </div>
              <div className="custom-price">
                <label className="sr-only" htmlFor="custom-price">
                  Prix unitaire à reporter
                </label>
                <input
                  id="custom-price"
                  inputMode="decimal"
                  placeholder="Prix unitaire HT"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && price.trim()) onDecide("custom", price);
                  }}
                />
                <span>€</span>
                <button
                  className="outline"
                  disabled={!price.trim()}
                  onClick={() => onDecide("custom", price)}
                >
                  Valider
                </button>
              </div>
            </>
          )}
          <button className="text-button preserve-button" onClick={() => onDecide("skip")}>
            Conserver la cellule du nouveau modèle
          </button>
        </div>
      )}
      <details className="manual-association">
        <summary>
          <Link2 size={15} />
          Vérifier ou changer l’association
          <ChevronDown size={14} />
        </summary>
        <label>
          Poste de l’ancien modèle
          <select value={association} onChange={(e) => setAssociation(e.target.value)}>
            <option value="">Aucune correspondance</option>
            {analysis.sourceLines.map((l) => (
              <option disabled={used.has(l.id)} key={l.id} value={l.id}>
                {l.code} · {l.description}
                {used.has(l.id) ? " (déjà associé)" : ""}
              </option>
            ))}
          </select>
        </label>
        <button className="outline wide" onClick={() => onAssociate(association || null)}>
          Appliquer l’association
        </button>
        {p.method === "assignment" && (
          <p className="fine-print">
            Similarité de texte : {Math.round(p.score * 100)} %. Ce score n’est pas une probabilité
            de justesse.
          </p>
        )}
        <p className="fine-print">
          Toute modification exige une nouvelle validation du poste concerné.
        </p>
      </details>
    </aside>
  );
}
