import { useEffect, useId, useRef, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import type { Proposal, Decision } from "../core/types";
export function Pill({ proposal, decision }: { proposal: Proposal; decision?: Decision }) {
  const [kind, text] = decision
    ? decision.mode === "skip"
      ? ["neutral", "Conservé"]
      : ["done", "Validé"]
    : {
        ready: ["ready", "Directe"],
        review: ["review", "À arbitrer"],
        new: ["new", "Nouveau"],
        blocked: ["blocked", "Protégé"],
      }[proposal.status];
  return (
    <span className={`pill ${kind}`}>
      {decision?.mode !== "skip" && decision ? (
        <Check size={12} />
      ) : (
        <span className="status-dot" />
      )}
      {text}
    </span>
  );
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <div className="modal-head">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" aria-label="Fermer" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
