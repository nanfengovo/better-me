import { useUiPreferences } from "../lib/ui-preferences";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ClaimIssue, FactBase } from "@better-me/core";
import { ShieldAlert, ChevronDown, ChevronRight, Info, X } from "lucide-react";
import { getIssueGuidance } from "../lib/issue-guidance";
import { createIssueNavigation } from "../lib/issue-navigation";
import { useAnimatedPresence } from "../lib/useAnimatedPresence";

type Props = {
  issues: ClaimIssue[];
  factBase: FactBase;
  onNavigate: (issue: ClaimIssue) => void;
  onConfirmMetric?: (experienceId: string, claimId: string) => void;
  onConfirmAllMetrics?: () => void;
  activeIssue?: ClaimIssue;
  compact?: boolean;
};

type PopoverCoords = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  originX: number;
};

function summarize(text: string): string {
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  return characters.length > 90 ? `${characters.slice(0, 90).join("")}…` : characters.join("");
}

export function IssuesPanel({ issues, factBase, onNavigate, onConfirmMetric, onConfirmAllMetrics, activeIssue, compact = false }: Props) {
  const { t, locale } = useUiPreferences();

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const detailsId = useId();
  const portalPresence = useAnimatedPresence(compact && open && issues.length > 0, 140);
  const unconfirmedCount = issues.filter(item => item.code === "metric_unconfirmed").length;
  const navigateToIssue = (issue: ClaimIssue) => {
    setOpen(false);
    onNavigate(issue);
  };

  useLayoutEffect(() => {
    if (!compact || !open || issues.length === 0) return;
    const place = (event?: Event) => {
      if (event?.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      const width = Math.min(416, Math.max(260, vw - 24));
      const left = Math.max(12, Math.min(rect.left, vw - width - 12));
      const top = Math.max(12, rect.bottom + 8);
      const maxHeight = Math.max(220, vh - top - 16);
      const triggerCenterX = rect.left + rect.width / 2;
      const originX = Math.max(16, Math.min(width - 16, Math.round(triggerCenterX - left)));
      setCoords((prev) =>
        prev && prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight && prev.originX === originX
          ? prev
          : { top, left, width, maxHeight, originX },
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [compact, open, issues.length]);

  useEffect(() => {
    if (!compact || !open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (!target || triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [compact, open]);

  if (issues.length === 0) {
    return null;
  }

  const renderIssueList = (listClassName: string) => (
    <ul className={listClassName}>
      {issues.map((issue) => {
        const guidance = getIssueGuidance(issue.code, locale);
        const experience = factBase.experiences.find((item) => item.id === issue.experienceId);
        const claim = experience?.claims.find((item) => item.id === issue.claimId);
        const organization = experience?.org.zh.trim() || experience?.org.en?.trim() || t("单位待填写", "Organization not entered");
        const context = experience?.projectName?.zh.trim() || experience?.projectName?.en?.trim() || experience?.title.zh.trim() || experience?.title.en?.trim();
        const field = createIssueNavigation(factBase, issue, 0)?.field;
        const englishText = claim?.text.en?.trim();
        const showEnglish = field === "text-en" && !!englishText;
        const text = (showEnglish ? englishText : claim?.text.zh.trim()) || englishText || t("要点已删除或暂不可用，请核对当前文档。", "This entry was deleted or is unavailable. Check the current document.");
        const isActive = activeIssue?.experienceId === issue.experienceId && activeIssue.claimId === issue.claimId && activeIssue.code === issue.code;
        return (
          <li
            key={`${issue.experienceId}-${issue.claimId}-${issue.code}`}
            onDoubleClick={() => navigateToIssue(issue)}
            aria-current={isActive ? "true" : undefined}
            className={`studio-issue-card flex flex-col items-start gap-2 rounded-xl border p-3 text-[var(--ui-text)] transition-colors duration-150 sm:flex-row sm:justify-between ${isActive ? "border-[var(--ui-warning)] bg-[var(--ui-warning-soft)]" : "border-[var(--ui-border)] bg-[var(--ui-surface-raised)] hover:border-[var(--ui-border-strong)]"}`}
          >
            <div className="min-w-0 flex-1 space-y-1 break-words">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="studio-issue-severity-pill">{guidance.title}</span>
                {isActive && <span className="rounded-full bg-[var(--ui-warning-soft)] border border-[var(--ui-warning-border)] px-2 py-0.5 text-[10px] font-medium text-[var(--ui-warning)]">{t("当前定位", "Selected issue")}</span>}
              </div>
              <p className="text-[11px] text-[var(--ui-text-muted)]">{organization}{context ? ` · ${context}` : ""}</p>
              <p title={text} className="font-medium text-[var(--ui-text)]">{showEnglish && <span className="mr-1.5 rounded bg-[var(--ui-surface-soft)] px-1.5 py-0.5 text-[10px] text-[var(--ui-text-secondary)]">{t("英文", "English")}</span>}<span lang={showEnglish ? "en" : undefined}>{summarize(text)}</span></p>
              <p className="text-[11px] leading-relaxed text-[var(--ui-text-secondary)]">{guidance.description}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {issue.code === "metric_unconfirmed" && onConfirmMetric && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onConfirmMetric(issue.experienceId, issue.claimId);
                  }}
                  className="shrink-0 rounded-full border border-[var(--ui-border-strong)] bg-[var(--ui-accent-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ui-accent)] transition-opacity duration-150 hover:opacity-90"
                >
                  {t("✓ 核实并展示", "✓ Confirm")}
                </button>
              )}
              <button
                type="button"
                aria-label={t(`定位并修改：${organization}，${guidance.title}`, `Locate and edit: ${organization}, ${guidance.title}`)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.detail <= 1) navigateToIssue(issue);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                className="shrink-0 rounded-full border border-[var(--ui-warning-border)] bg-[var(--ui-warning-soft)] px-3 py-1.5 font-semibold text-[var(--ui-warning)] transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus)]"
              >
                {t("定位并修改", "Locate and edit")}</button>
            </div>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div
      className={compact ? "studio-issues-popover no-print" : "no-print rounded-2xl border border-[var(--ui-warning-border)] bg-[var(--ui-warning-soft)] shadow-xs overflow-hidden"}
      onKeyDown={event => {
        if (compact && event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <div className="issues-summary flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="issues-summary-copy flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-[var(--ui-warning)]" />
          <span className="text-xs font-bold text-[var(--ui-warning)]">
            {t("内容检查：", "Content review:")}</span>
          <span className="text-xs text-[var(--ui-warning)] opacity-90">
            <strong>{issues.length}</strong> {t("项待检查 · 未核实的量化内容暂不展示", "items to review · unverified metrics are excluded")}</span>
        </div>

        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls={detailsId}
          aria-haspopup={compact ? "dialog" : undefined}
          className="flex items-center gap-1 text-xs font-semibold text-[var(--ui-warning)] hover:opacity-85 transition-opacity duration-150"
        >
          <span>{compact ? t(`${issues.length} 项待检查`, `${issues.length} to review`) : open ? t("收起明细", "Hide details") : t("查看明细", "Show details")}</span>
          {compact ? (
            <ChevronDown className="issues-trigger-chevron h-3.5 w-3.5" aria-hidden="true" />
          ) : open ? (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {!compact && open && (
        <div id={detailsId} className="border-t border-[var(--ui-border)] bg-[var(--ui-surface)] px-4 py-3 text-xs space-y-2 text-[var(--ui-text)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[var(--ui-text-secondary)] flex items-center gap-1.5 text-[11px] flex-1 min-w-[200px]">
              <Info className="h-3.5 w-3.5 text-[var(--ui-warning)] shrink-0" />
              <span>
                {t("双击问题条目，或点“定位并修改”，即可跳到编辑区查看修改指导。量化数字必须由你核对后勾选“已核实”；比较基线或因果说明也只能填写有依据的内容。", "Double-click an issue or choose Locate and edit to open guidance in the editor. Verify metrics yourself before confirming them. Use supported facts for baselines and causes.")}</span>
            </p>
            {unconfirmedCount > 0 && onConfirmAllMetrics && (
              <button
                type="button"
                onClick={() => onConfirmAllMetrics()}
                className="shrink-0 rounded-full border border-[var(--ui-border-strong)] bg-[var(--ui-accent-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--ui-accent)] hover:opacity-90 transition-opacity duration-150"
              >
                {t(`✓ 全部核实并展示量化成果（${unconfirmedCount} 项）`, `✓ Confirm & show all metrics (${unconfirmedCount})`)}
              </button>
            )}
          </div>
          {renderIssueList("max-h-[min(40dvh,22rem)] overflow-y-auto space-y-1.5 pt-1")}
        </div>
      )}

      {compact &&
        portalPresence.mounted &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            id={detailsId}
            role="dialog"
            aria-label={t("内容检查明细", "Content review details")}
            className="studio-issues-portal-popover no-print"
            data-state={portalPresence.phase}
            aria-hidden={portalPresence.phase === "closing" ? "true" : undefined}
            onAnimationEnd={portalPresence.onAnimationEnd}
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              transformOrigin: `${coords.originX}px top`,
            }}
          >
            <div className="studio-issues-portal-head">
              <div className="studio-issues-portal-title">
                <ShieldAlert className="h-4 w-4 text-[var(--ui-warning)] shrink-0" aria-hidden="true" />
                <strong>{t("内容检查", "Content review")}</strong>
                <span className="studio-issues-portal-count">{t(`${issues.length} 项`, `${issues.length}`)}</span>
              </div>
              <button
                type="button"
                className="studio-issues-portal-close"
                aria-label={t("关闭内容检查", "Close content review")}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <div className="studio-issues-portal-body">
              <div className="studio-issues-portal-intro">
                <p className="text-[var(--ui-text-secondary)] flex items-start gap-1.5 text-[11px] leading-relaxed">
                  <Info className="h-3.5 w-3.5 text-[var(--ui-warning)] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {t("双击问题条目，或点“定位并修改”，即可跳到编辑区查看修改指导。量化数字必须由你核对后勾选“已核实”；比较基线或因果说明也只能填写有依据的内容。", "Double-click an issue or choose Locate and edit to open guidance in the editor. Verify metrics yourself before confirming them. Use supported facts for baselines and causes.")}
                  </span>
                </p>
                {unconfirmedCount > 0 && onConfirmAllMetrics && (
                  <button
                    type="button"
                    onClick={() => onConfirmAllMetrics()}
                    className="studio-issues-confirm-all shrink-0 rounded-full border border-[var(--ui-border-strong)] bg-[var(--ui-accent-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--ui-accent)] hover:opacity-90 transition-opacity duration-150"
                  >
                    {t(`✓ 全部核实并展示量化成果（${unconfirmedCount} 项）`, `✓ Confirm & show all metrics (${unconfirmedCount})`)}
                  </button>
                )}
              </div>
              {renderIssueList("studio-issues-portal-list space-y-2")}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
