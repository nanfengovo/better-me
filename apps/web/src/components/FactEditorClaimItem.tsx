import { memo, useCallback, useMemo } from "react";
import type { Experience, FactClaim, FactClaimKind, TextStyleRange } from "@better-me/core";
import { ChevronDown, Trash2 } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import { ClaimKindSelector } from "./ClaimKindSelector";
import { ClaimOwnershipSelector } from "./ClaimOwnershipSelector";
import { TextFormattingField } from "./TextFormattingField";

export type ViewMode = "bilingual" | "zh" | "en";
export type TranslateFn = ReturnType<typeof useUiPreferences>["t"];

export interface FactClaimItemProps {
  expId: string;
  expOrgZh: string;
  expOrgEn: string | undefined;
  expOwnership: Experience["ownership"];
  claim: FactClaim;
  claimIndex: number;
  viewMode: ViewMode;
  zhRanges: TextStyleRange[] | undefined;
  enRanges: TextStyleRange[] | undefined;
  activeIssueField: IssueNavigationRequest["field"] | null;
  hasStylesSupport: boolean;
  hasAgentSupport: boolean;
  t: TranslateFn;
  onUpdateClaim: (expId: string, claimId: string, updater: (c: FactClaim) => FactClaim) => void;
  onDeleteClaim: (expId: string, claimId: string) => void;
  onStylesChange: (key: string, ranges: TextStyleRange[]) => void;
  onAskClaimAgent: (sourceLabel: string, text: string) => void;
}

export const FactClaimItem = memo(function FactClaimItem({
  expId,
  expOrgZh,
  expOrgEn,
  expOwnership,
  claim,
  claimIndex,
  viewMode,
  zhRanges,
  enRanges,
  activeIssueField,
  hasStylesSupport,
  hasAgentSupport,
  t,
  onUpdateClaim,
  onDeleteClaim,
  onStylesChange,
  onAskClaimAgent,
}: FactClaimItemProps) {
  const claimId = claim.id;
  const zhKey = `claim:${claimId}:zh`;
  const enKey = `claim:${claimId}:en`;
  const zhWritingKey = useMemo(() => JSON.stringify(["claim_text", expId, claimId, "zh"]), [expId, claimId]);
  const enWritingKey = useMemo(() => JSON.stringify(["claim_text", expId, claimId, "en"]), [expId, claimId]);

  const handleZhChange = useCallback(
    (value: string) =>
      onUpdateClaim(expId, claimId, (c) => ({
        ...c,
        text: { ...c.text, zh: value },
        ...(c.metric ? { metric: { ...c.metric, confirmed: false } } : {}),
      })),
    [expId, claimId, onUpdateClaim],
  );

  const handleEnChange = useCallback(
    (value: string) =>
      onUpdateClaim(expId, claimId, (c) => ({
        ...c,
        text: { ...c.text, en: value },
        ...(c.metric ? { metric: { ...c.metric, confirmed: false } } : {}),
      })),
    [expId, claimId, onUpdateClaim],
  );

  const handleZhStyles = useCallback(
    (ranges: TextStyleRange[]) => onStylesChange(zhKey, ranges),
    [zhKey, onStylesChange],
  );

  const handleEnStyles = useCallback(
    (ranges: TextStyleRange[]) => onStylesChange(enKey, ranges),
    [enKey, onStylesChange],
  );

  const handleZhAsk = useCallback(
    (text: string) =>
      onAskClaimAgent(
        `${expOrgZh || t("经历", "Experience")} · ${t("要点", "Claim")} ${claimIndex + 1}`,
        text,
      ),
    [expOrgZh, claimIndex, t, onAskClaimAgent],
  );

  const handleEnAsk = useCallback(
    (text: string) =>
      onAskClaimAgent(
        `${expOrgEn || expOrgZh || "Experience"} · Claim ${claimIndex + 1}`,
        text,
      ),
    [expOrgEn, expOrgZh, claimIndex, onAskClaimAgent],
  );

  const isFieldHighlighted = (field: IssueNavigationRequest["field"]) => activeIssueField === field;
  const orgFallback = expOrgZh || expOrgEn || t("新经历", "New experience");

  return (
    <div
      data-editor-anchor={`claim:${claim.id}`}
      data-issue-active={activeIssueField !== null ? "true" : undefined}
      className="rounded-lg border border-slate-200/90 bg-slate-50/40 p-3 space-y-2.5 hover:border-slate-300 transition-colors duration-150"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ClaimKindSelector
            value={claim.kind}
            onChange={(nextKind) =>
              onUpdateClaim(expId, claim.id, (c) => ({
                ...c,
                kind: nextKind as FactClaimKind,
                metric:
                  nextKind === "metric" && !c.metric
                    ? { value: Number.NaN, unit: "", confirmed: false }
                    : c.metric && Number.isFinite(c.metric.value) && c.metric.unit.trim()
                      ? c.metric
                      : undefined,
              }))
            }
            ariaLabel={t(
              `${orgFallback} · 要点 ${claimIndex + 1} · 类型`,
              `${orgFallback} · Entry ${claimIndex + 1} · Kind`,
            )}
          />

          {claim.kind === "interview" || claim.kind === "pitfall" ? (
            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
              {t("🔒 仅自己可见 · 导出自动隐藏（面试防守口径）", "🔒 Private · hidden from exports (interview script)")}
            </span>
          ) : (
            <ClaimOwnershipSelector
              mode="claim"
              value={claim.ownership}
              inheritedValue={expOwnership}
              ariaLabel={t(
                `${orgFallback} · 要点 ${claimIndex + 1} · 归属度`,
                `${orgFallback} · Entry ${claimIndex + 1} · Ownership`,
              )}
              onChange={(nextOwn) => onUpdateClaim(expId, claim.id, (c) => ({ ...c, ownership: nextOwn }))}
            />
          )}

          {claim.kind === "metric" || claim.metric ? (
            <label className="flex items-center gap-1 text-xs font-medium cursor-pointer ml-2">
              <input
                type="checkbox"
                data-issue-field="confirmation"
                className={`rounded text-[var(--color-accent)] cursor-pointer ${isFieldHighlighted("confirmation") ? "issue-field-highlight" : ""}`}
                aria-label={t(`${orgFallback} · 要点 ${claimIndex + 1} · 已核实量化`, `${orgFallback} · Entry ${claimIndex + 1} · Verified metric`)}
                aria-describedby={isFieldHighlighted("confirmation") ? "content-issue-guidance" : undefined}
                checked={claim.metric?.confirmed ?? false}
                disabled={!claim.metric || !Number.isFinite(claim.metric.value) || !claim.metric.unit.trim()}
                onChange={(e) =>
                  onUpdateClaim(expId, claim.id, (c) =>
                    c.metric && Number.isFinite(c.metric.value) && c.metric.unit.trim()
                      ? { ...c, metric: { ...c.metric, confirmed: e.target.checked } }
                      : c,
                  )
                }
              />
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                  claim.metric?.confirmed
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {claim.metric?.confirmed
                  ? t("✓ 已核实量化（将进入简历）", "✓ Metric verified (included in resume)")
                  : t("⚠ 待核实（简历将过滤此条）", "⚠ Unverified (excluded from resume)")}
              </span>
            </label>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => onDeleteClaim(expId, claim.id)}
          className="text-slate-400 hover:text-rose-600 p-1 rounded transition-colors duration-150"
          aria-label={t("删除此要点", "Delete this entry")}
          title={t("删除此要点", "Delete this entry")}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {(viewMode === "bilingual" || viewMode === "zh") && (
        <div data-issue-field="text-zh" className={isFieldHighlighted("text-zh") ? "issue-field-highlight" : undefined}>
          <TextFormattingField
            label={t(`${expOrgZh || t("新经历", "New experience")} · 中文要点 ${claimIndex + 1}`, `${expOrgZh || t("新经历", "New experience")} · Chinese entry ${claimIndex + 1}`)}
            describedBy={isFieldHighlighted("text-zh") ? "content-issue-guidance" : undefined}
            ranges={zhRanges}
            writingKey={zhWritingKey}
            onStylesChange={hasStylesSupport ? handleZhStyles : undefined}
            allowScaffolds
            fieldLocale="zh"
            onAskAgent={hasAgentSupport ? handleZhAsk : undefined}
            value={claim.text.zh}
            onChange={handleZhChange}
            rows={2}
            placeholder={t("你做了什么？用了哪些方法？取得了哪些可核实的成果？", "What did you do, how did you do it, and what verifiable results did you achieve?")}
          />
        </div>
      )}

      {(viewMode === "bilingual" || viewMode === "en") && (
        <div data-issue-field="text-en" className={isFieldHighlighted("text-en") ? "issue-field-highlight" : undefined}>
          <TextFormattingField
            label={t(`${orgFallback} · 英文要点 ${claimIndex + 1}`, `${orgFallback} · English entry ${claimIndex + 1}`)}
            describedBy={isFieldHighlighted("text-en") ? "content-issue-guidance" : undefined}
            ranges={enRanges}
            writingKey={enWritingKey}
            onStylesChange={hasStylesSupport ? handleEnStyles : undefined}
            allowScaffolds
            fieldLocale="en"
            onAskAgent={hasAgentSupport ? handleEnAsk : undefined}
            value={claim.text.en ?? ""}
            onChange={handleEnChange}
            rows={2}
            placeholder="English bullet point (Action verb + context + impact)..."
          />
        </div>
      )}

      {(claim.kind === "metric" || claim.metric) && (() => {
        const hasVal = Boolean(claim.metric && Number.isFinite(claim.metric.value));
        const valText = hasVal ? `${claim.metric!.value}${claim.metric!.unit || ""}` : "";
        const hasProof = Boolean(claim.metric?.baseline?.trim() || claim.metric?.causal?.trim());
        const isVerified = Boolean(claim.metric?.confirmed && hasVal && hasProof);
        const summaryChips = [
          valText,
          claim.metric?.baseline?.trim() ? t("含基线", "Baseline") : "",
          claim.metric?.causal?.trim() ? t("含因果", "Cause") : "",
        ].filter(Boolean);
        return (
          <details
            className="workspace-metric-details bm-metric-panel"
            data-state={isVerified ? "verified" : "pending"}
            open={activeIssueField !== null || undefined}
          >
            <summary>
              <span className="bm-metric-dot" aria-hidden="true" />
              <span className="bm-metric-title">{t("量化数值、基线与因果说明", "Metric value, baseline and attribution")}</span>
              <span className="bm-metric-meta">
                {summaryChips.length > 0 ? (
                  summaryChips.map((chip) => <span key={chip} className="bm-metric-chip">{chip}</span>)
                ) : (
                  <span className="bm-metric-chip" data-empty="true">{t("待补齐", "Incomplete")}</span>
                )}
              </span>
              <ChevronDown size={13} className="bm-metric-chevron" aria-hidden="true" />
            </summary>
            <div className="bm-metric-body grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className="bm-metric-label">{t("数值 (Value)", "Value")}</label>
                <input
                  type="number"
                  data-issue-field="value"
                  aria-label={t(`${orgFallback} · 要点 ${claimIndex + 1} · 数值`, `${orgFallback} · Entry ${claimIndex + 1} · Value`)}
                  aria-describedby={isFieldHighlighted("value") ? "content-issue-guidance" : undefined}
                  step="any"
                  value={claim.metric && Number.isFinite(claim.metric.value) ? claim.metric.value : ""}
                  onChange={(e) =>
                    onUpdateClaim(expId, claim.id, (c) => ({
                      ...c,
                      metric: {
                        value: e.target.value === "" ? Number.NaN : Number(e.target.value),
                        unit: c.metric?.unit ?? "",
                        baseline: c.metric?.baseline,
                        causal: c.metric?.causal,
                        confirmed: false,
                      },
                    }))
                  }
                  className={`bm-metric-input tabular-nums ${isFieldHighlighted("value") ? "issue-field-highlight" : ""}`}
                  placeholder={t("填写原始数值", "Enter value")}
                />
              </div>
              <div>
                <label className="bm-metric-label">{t("单位 (Unit)", "Unit")}</label>
                <input
                  type="text"
                  data-issue-field="unit"
                  aria-label={t(`${orgFallback} · 要点 ${claimIndex + 1} · 单位`, `${orgFallback} · Entry ${claimIndex + 1} · Unit`)}
                  aria-describedby={isFieldHighlighted("unit") ? "content-issue-guidance" : undefined}
                  value={claim.metric?.unit ?? ""}
                  onChange={(e) =>
                    onUpdateClaim(expId, claim.id, (c) => ({
                      ...c,
                      metric: {
                        value: c.metric?.value ?? Number.NaN,
                        unit: e.target.value,
                        baseline: c.metric?.baseline,
                        causal: c.metric?.causal,
                        confirmed: false,
                      },
                    }))
                  }
                  className={`bm-metric-input ${isFieldHighlighted("unit") ? "issue-field-highlight" : ""}`}
                  placeholder={t("%, 台, ms", "%, devices, ms")}
                />
              </div>
              <div className="col-span-2">
                <label className="bm-metric-label">{t("对比基线 (Baseline)", "Comparison baseline")}</label>
                <input
                  type="text"
                  data-issue-field="baseline"
                  aria-label={t(`${orgFallback} · 要点 ${claimIndex + 1} · 对比基线`, `${orgFallback} · Entry ${claimIndex + 1} · Comparison baseline`)}
                  aria-describedby={isFieldHighlighted("baseline") ? "content-issue-guidance" : undefined}
                  value={claim.metric?.baseline ?? ""}
                  onChange={(e) =>
                    onUpdateClaim(expId, claim.id, (c) => ({
                      ...c,
                      metric: {
                        value: c.metric?.value ?? Number.NaN,
                        unit: c.metric?.unit ?? "",
                        baseline: e.target.value,
                        causal: c.metric?.causal,
                        confirmed: false,
                      },
                    }))
                  }
                  className={`bm-metric-input ${isFieldHighlighted("baseline") ? "issue-field-highlight" : ""}`}
                  placeholder={t("写明真实原值、比较对象和统计口径", "Original value, comparison & method")}
                />
              </div>
              <div className="col-span-2 sm:col-span-4">
                <label className="bm-metric-label" htmlFor={`claim-causal-${claim.id}`}>{t("因果说明（与对比基线至少补充一项）", "Cause and action (provide this or a comparison baseline)")}</label>
                <textarea
                  id={`claim-causal-${claim.id}`}
                  aria-label={t(`${orgFallback} · 要点 ${claimIndex + 1} · 因果说明`, `${orgFallback} · Entry ${claimIndex + 1} · Cause and action`)}
                  value={claim.metric?.causal ?? ""}
                  rows={2}
                  onChange={(event) => onUpdateClaim(expId, claim.id, (current) => ({ ...current, metric: { value: current.metric?.value ?? Number.NaN, unit: current.metric?.unit ?? "", baseline: current.metric?.baseline, causal: event.target.value, confirmed: false } }))}
                  className="bm-metric-input bm-metric-textarea"
                  placeholder={t("写清实际采取的措施，以及它如何带来可核对的结果；不要推测因果关系", "Describe actions taken and how they produced a verifiable result")}
                />
              </div>
            </div>
          </details>
        );
      })()}
    </div>
  );
});
