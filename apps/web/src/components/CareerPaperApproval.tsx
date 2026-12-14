import { useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, LocateFixed } from "lucide-react";
import type { CareerTaskPatch } from "@better-me/agent-contracts";
import { useReducedMotion, useUiPreferences } from "../lib/ui-preferences";
import { careerWordDiff } from "../lib/career-word-diff";
import { showResumePreview } from "../lib/agent-navigation";
import { useCareerReviewSlot } from "./CareerReviewSurface";
import "./career-paper-approval.css";

type Props = {
  taskId: string;
  resumeId: string;
  patch: CareerTaskPatch;
  number: number;
  sourceLabel: string;
  checked: boolean;
  disabled: boolean;
  needsCheck: boolean;
  onApprove: (value: boolean) => void;
};

export function CareerWordDiff({ patch, side }: { patch: CareerTaskPatch; side?: "before" | "after" }) {
  const changes = useMemo(() => careerWordDiff(patch.originalText, patch.proposedText), [patch.originalText, patch.proposedText]);
  return <span className="career-word-diff">{changes.map(({ kind, text }, index) => {
    if (kind === "remove") return side === "after" ? null : <del key={index}>{text}</del>;
    if (kind === "insert") return side === "before" ? null : <ins key={index}>{text}</ins>;
    return text;
  })}</span>;
}

// The portal keeps the sidebar's approval state, evidence and save path. It
// never mutates a claim, the projected document, or a template used for export.
export function CareerPaperApproval({ taskId, resumeId, patch, number, sourceLabel, checked, disabled, needsCheck, onApprove }: Props) {
  const { t } = useUiPreferences();
  const reduceMotion = useReducedMotion();
  const slot = useCareerReviewSlot(taskId, resumeId, patch.targetRef, patch.originalText);
  const locateRef = useRef<HTMLButtonElement>(null);
  const paperRef = useRef<HTMLSpanElement>(null);
  if (!slot) return null;

  function reveal(target: HTMLElement | null) {
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center", behavior: reduceMotion ? "instant" : "smooth" });
    if (!reduceMotion) target.animate?.([
      { boxShadow: "0 0 0 3px rgb(19 151 126 / 28%)" },
      { boxShadow: "0 0 0 6px rgb(19 151 126 / 0%)" },
    ], { duration: 750, easing: "ease-out" });
  }
  function showEvidence() {
    const card = locateRef.current?.closest<HTMLElement>("[data-review-card]");
    const evidence = card?.querySelector<HTMLDetailsElement>("[data-review-evidence]");
    if (evidence) evidence.open = true;
    reveal(evidence?.querySelector("summary") ?? card ?? null);
  }

  return <>
    <button type="button" ref={locateRef} className="ct-inline-btn career-paper-locate"
      onClick={() => {
        showResumePreview();
        if (slot.closest("[hidden]")) window.requestAnimationFrame(() => reveal(paperRef.current));
        else reveal(paperRef.current);
      }} aria-label={t(`在简历中查看第 ${number} 条`, `Show item ${number} on resume`)}>
      <LocateFixed size={13} aria-hidden />{t("定位到简历", "Show on resume")}
    </button>
    {createPortal(
      <span className="career-paper-review no-print" ref={paperRef} data-paper-patch={patch.id}
        data-checked={checked} data-needs-check={needsCheck} role="group" tabIndex={-1}
        aria-label={t(`简历改写 · 第 ${number} 条`, `Resume rewrite · Item ${number}`)}>
        <CareerWordDiff patch={patch} />
        <span className="career-paper-actions">
          <label>
            <input type="checkbox" checked={checked} disabled={disabled}
              aria-label={t(`在简历中批准第 ${number} 条`, `Approve item ${number} on resume`)}
              onChange={event => onApprove(event.target.checked)} />
            {needsCheck ? t("待核对", "Check first") : checked ? t("已批准", "Approved") : t("批准", "Approve")}
          </label>
          <button type="button" onClick={showEvidence} className="career-paper-source" title={sourceLabel}
            aria-label={t(`查看第 ${number} 条依据 · ${sourceLabel}`, `Review evidence for item ${number} · ${sourceLabel}`)}>
            <span>{sourceLabel}</span>{patch.evidenceIds.length > 1 && <span>+{patch.evidenceIds.length - 1}</span>}
            <ArrowUpRight size={13} aria-hidden />
          </button>
        </span>
      </span>, slot)}
  </>;
}
