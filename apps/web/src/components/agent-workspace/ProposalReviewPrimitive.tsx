/** @jsxRuntime automatic */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Edit3, Lightbulb } from "lucide-react";

export type ProposalReviewStatus = "saving" | "approved" | "rejected" | "conflict" | "error";

export interface ProposalReviewState {
  status: ProposalReviewStatus;
  message?: string;
}

export type ProposalReviewStateMap = Record<string, ProposalReviewState>;

export interface ProposalApplyResult {
  ok: boolean;
  message?: string;
}

export interface UseProposalReviewOptions<TPayload> {
  /** Optional pre-flight verification returning an error message to block writeback, or null when valid. */
  verify?: (payload: TPayload) => string | null;
  /** Performs the actual writeback after explicit user approval. */
  onApply: (payload: TPayload) => Promise<ProposalApplyResult>;
  /** Optional post-apply hook triggered only when `onApply` returns `{ ok: true }`. */
  onApplied?: (payload: TPayload) => void;
  rejectedMessage: string;
  approvedMessage: string | ((payload: TPayload) => string);
  conflictMessage: string;
  errorMessage: string;
}

/**
 * Shared, domain-agnostic human-in-the-loop proposal review state machine.
 * Enforces explicit pre-flight verification, atomic saving transitions, try/catch
 * error recovery (never leaves UI stuck in `saving`), and conflict/reject tracking.
 */
export function useProposalReview<TPayload>(options: UseProposalReviewOptions<TPayload>) {
  const [states, setStates] = useState<ProposalReviewStateMap>({});
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const decide = useCallback(async (key: string, payload: TPayload, approve: boolean): Promise<void> => {
    const opts = optionsRef.current;
    if (!approve) {
      setStates((prev) => ({
        ...prev,
        [key]: { status: "rejected", message: opts.rejectedMessage },
      }));
      return;
    }

    const verificationError = opts.verify?.(payload) ?? null;
    if (verificationError) {
      setStates((prev) => ({
        ...prev,
        [key]: { status: "error", message: verificationError },
      }));
      return;
    }

    setStates((prev) => ({ ...prev, [key]: { status: "saving" } }));
    try {
      const result = await opts.onApply(payload);
      const okMessage =
        typeof opts.approvedMessage === "function" ? opts.approvedMessage(payload) : opts.approvedMessage;
      setStates((prev) => ({
        ...prev,
        [key]: result.ok
          ? { status: "approved", message: result.message ?? okMessage }
          : { status: "conflict", message: result.message ?? opts.conflictMessage },
      }));
      if (result.ok) {
        opts.onApplied?.(payload);
      }
    } catch (error) {
      setStates((prev) => ({
        ...prev,
        [key]: {
          status: "error",
          message: error instanceof Error && error.message ? error.message : opts.errorMessage,
        },
      }));
    }
  }, []);

  const reset = useCallback(() => {
    setStates({});
  }, []);

  return { states, decide, reset };
}

export interface ProposalReviewCardProps {
  title: string;
  verified: boolean;
  verifiedLabel: string;
  unverifiedLabel: string;
  originalLabel: string;
  proposedLabel: string;
  originalText?: string;
  proposedText: string;
  unverifiedWarning?: string;
  unverifiedNotice?: string;
  rationale?: string;
  extras?: ReactNode;
  decision?: ProposalReviewState;
  approveLabel: string;
  rejectLabel: string;
  savingLabel: string;
  secondaryActions?: ReactNode;
  isDark: boolean;
  onApprove: () => void;
  onReject: () => void;
}

/**
 * Shared, domain-agnostic proposal diff & approval card primitive.
 * Renders source-verified side-by-side diffs or read-only fallbacks with explicit HITL controls.
 */
export function ProposalReviewCard({
  title,
  verified,
  verifiedLabel,
  unverifiedLabel,
  originalLabel,
  proposedLabel,
  originalText,
  proposedText,
  unverifiedWarning,
  unverifiedNotice,
  rationale,
  extras,
  decision,
  approveLabel,
  rejectLabel,
  savingLabel,
  secondaryActions,
  isDark,
  onApprove,
  onReject,
}: ProposalReviewCardProps) {
  return (
    <>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className={`font-bold flex min-w-0 items-center gap-1.5 ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
          <Edit3 size={13} className={isDark ? "text-teal-400" : "text-teal-600"} />
          <span className="truncate">{title}</span>
        </span>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-semibold ${
            verified
              ? isDark
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-emerald-200 bg-emerald-50 text-emerald-800"
              : isDark
                ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                : "border-amber-200 bg-amber-50 text-amber-800"
          }`}
        >
          {verified ? verifiedLabel : unverifiedLabel}
        </span>
      </div>

      {verified && originalText ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className={`min-w-0 rounded-xl border p-3 ${isDark ? "border-[var(--ui-border,#484b58)] bg-black/15" : "border-slate-200 bg-slate-50"}`}>
            <div className={`mb-1.5 text-[10px] font-semibold ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
              {originalLabel}
            </div>
            <p className={`whitespace-pre-wrap break-words text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-700"}`}>
              {originalText}
            </p>
          </div>
          <div className={`min-w-0 rounded-xl border p-3 ${isDark ? "border-teal-500/30 bg-teal-500/5" : "border-teal-200 bg-teal-50/60"}`}>
            <div className={`mb-1.5 text-[10px] font-semibold ${isDark ? "text-teal-300" : "text-teal-800"}`}>
              {proposedLabel}
            </div>
            <p className={`whitespace-pre-wrap break-words text-xs leading-relaxed ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-800"}`}>
              {proposedText}
            </p>
          </div>
        </div>
      ) : (
        <div className={`rounded-xl border p-3 text-xs leading-relaxed ${isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-input,#22232a)] text-[var(--ui-text,#edeef4)]" : "border-slate-200 bg-slate-50 text-slate-800"}`}>
          <p>{proposedText}</p>
          {unverifiedWarning && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-600 dark:text-amber-300">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              {unverifiedWarning}
            </p>
          )}
          {unverifiedNotice && (
            <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-300">{unverifiedNotice}</p>
          )}
        </div>
      )}

      {rationale && (
        <p className={`text-[11px] leading-relaxed flex items-center gap-1.5 ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
          <Lightbulb size={13} className="text-amber-500 shrink-0" />
          <span>{rationale}</span>
        </p>
      )}

      {extras}

      <div className="space-y-2 pt-1">
        {decision?.message && (
          <p
            role="status"
            className={`text-[11px] ${
              decision.status === "conflict" || decision.status === "error"
                ? "text-rose-500"
                : decision.status === "approved"
                  ? "text-emerald-500"
                  : isDark
                    ? "text-[var(--ui-text-muted,#a7adbd)]"
                    : "text-slate-500"
            }`}
          >
            {decision.message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {secondaryActions}
          {verified && !decision && (
            <>
              <button
                type="button"
                onClick={onReject}
                className={`agent-btn-press inline-flex h-8 items-center rounded-xl border px-3 text-xs font-semibold transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                  isDark ? "border-rose-500/30 text-rose-200 hover:bg-rose-500/10" : "border-rose-200 text-rose-700 hover:bg-rose-50"
                }`}
              >
                {rejectLabel}
              </button>
              <button
                type="button"
                onClick={onApprove}
                className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-teal-600 px-3 text-xs font-bold text-white shadow-xs transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-teal-500"
              >
                <Check size={12} />
                <span>{approveLabel}</span>
              </button>
            </>
          )}
          {decision?.status === "saving" && (
            <span className="text-[11px] text-slate-400">{savingLabel}</span>
          )}
        </div>
      </div>
    </>
  );
}
