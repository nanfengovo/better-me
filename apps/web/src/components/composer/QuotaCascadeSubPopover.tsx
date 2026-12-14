import { useMemo } from "react";
import { ArrowUpRight, ChevronRight, Gauge } from "lucide-react";
import type { AntigravityAcpState, AntigravityProfile } from "@better-me/agent-contracts";
import { formatTokens, type UsageSnapshot } from "../../services/system-status-client";
import { computeQuotaSummary, inferProviderKey } from "../desktop/dynamic-island-analytics";
import { QuotaProgressRing } from "./ProviderBrandMarks";
import type { PickerProviderTab } from "./modelPickerTypesAndHelpers";

export interface QuotaCascadeSubPopoverProps {
  activeTab: PickerProviderTab;
  locale: "zh" | "en";
  t: (zh: string, en: string) => string;
  usageSnap: UsageSnapshot | null;
  quotaPopoverSide: "right" | "left" | "inline";
  acpState?: AntigravityAcpState;
  activeAcpProfile: AntigravityProfile;
  chatGptConnected: boolean;
  chatGptLimitReached: boolean;
  chatGptProfilesCount: number;
  onOpenGlobalOverview: () => void;
  onOpenSettings: () => void;
}

export function QuotaCascadeSubPopover({
  activeTab,
  locale,
  t,
  usageSnap,
  quotaPopoverSide,
  acpState,
  activeAcpProfile,
  chatGptConnected,
  chatGptLimitReached,
  chatGptProfilesCount,
  onOpenGlobalOverview,
  onOpenSettings,
}: QuotaCascadeSubPopoverProps) {
  const quotaMetrics = useMemo(() => {
    const models = usageSnap?.models ?? [];
    let geminiCalls = 0;
    let geminiTokens = 0;
    let claudeGptCalls = 0;
    let claudeGptTokens = 0;
    let totalCalls = 0;
    for (const m of models) {
      totalCalls += m.calls;
      const key = inferProviderKey(m.label, m.source);
      if (key === "gemini" || key === "antigravity") {
        geminiCalls += m.calls;
        if (m.metered) geminiTokens += m.inputTokens + m.outputTokens;
      } else if (key === "claude-code" || key === "chatgpt" || key === "codex") {
        claudeGptCalls += m.calls;
        if (m.metered) claudeGptTokens += m.inputTokens + m.outputTokens;
      }
    }
    const localQuota = computeQuotaSummary(usageSnap?.budget, totalCalls, new Date(), locale);
    return { geminiCalls, geminiTokens, claudeGptCalls, claudeGptTokens, localQuota };
  }, [usageSnap, locale]);

  const prioritizeClaudeGpt = activeTab === "chatgpt" || activeTab === "claude";
  const hasDisconnectedChatGptProfile = chatGptProfilesCount > 0 && !chatGptConnected;
  const acpSlotAuthed = activeAcpProfile.authenticated;

  const geminiGroup = (
    <div className="bm-quota-group">
      <div className="bm-quota-group-title">{t("Gemini 模型", "Gemini Models")}</div>
      <div className="bm-quota-row">
        <div className="bm-quota-row-copy">
          <span>{t("ACP 订阅通道", "ACP Subscription")}</span>
          <small>
            {acpSlotAuthed
              ? (activeAcpProfile.tier?.name ?? acpState?.tier?.name ?? t("已连接本机官方会话", "Connected local session"))
              : t("待完成 Google 账号授权", "Sign in required")}
          </small>
        </div>
        <div className="bm-quota-row-right">
          <span className="bm-quota-pct" data-tone={acpSlotAuthed ? "emerald" : "muted"}>
            {acpSlotAuthed ? t("已就绪", "Ready") : t("未连接", "Offline")}
          </span>
          <QuotaProgressRing pct={acpSlotAuthed ? 100 : 0} tone={acpSlotAuthed ? "emerald" : "muted"} />
        </div>
      </div>
      <div className="bm-quota-row">
        <div className="bm-quota-row-copy">
          <span>{t("今日已观测调用", "Observed today")}</span>
          {quotaMetrics.geminiTokens > 0 && (
            <small>{`${formatTokens(quotaMetrics.geminiTokens)} tokens`}</small>
          )}
        </div>
        <div className="bm-quota-row-right">
          <span className="bm-quota-pct">
            {t(`${quotaMetrics.geminiCalls} 次`, `${quotaMetrics.geminiCalls} calls`)}
          </span>
          <QuotaProgressRing pct={quotaMetrics.geminiCalls > 0 ? 100 : 25} tone="emerald" />
        </div>
      </div>
    </div>
  );

  const claudeGptGroup = (
    <div className="bm-quota-group">
      <div className="bm-quota-group-title">{t("Claude 与 GPT 模型", "Claude & GPT Models")}</div>
      {hasDisconnectedChatGptProfile && (
        <div className="bm-quota-row">
          <div className="bm-quota-row-copy">
            <span>{t("ChatGPT 套餐直连", "ChatGPT Plan Direct")}</span>
            <small>{t("会话已到期 · 重新登录后恢复", "Session expired · sign in to restore")}</small>
          </div>
          <div className="bm-quota-row-right">
            <span className="bm-quota-pct" data-tone="amber">
              {t("待重连", "Expired")}
            </span>
            <QuotaProgressRing pct={0} tone="amber" />
          </div>
        </div>
      )}
      <div className="bm-quota-row">
        <div className="bm-quota-row-copy">
          <span>{t("套餐与通道状态", "Plan & channel")}</span>
          <small>
            {chatGptLimitReached
              ? t("已触及窗口限额 · 等待重置", "Window limit reached")
              : chatGptConnected
                ? t("ChatGPT 套餐共享已开启", "ChatGPT plan active")
                : acpSlotAuthed
                  ? t("通过 Antigravity / CLI 调度", "Via Antigravity / CLI")
                  : t("按需接入套餐或 API", "Connect plan or API")}
          </small>
        </div>
        <div className="bm-quota-row-right">
          <span
            className="bm-quota-pct"
            data-tone={chatGptLimitReached ? "amber" : (chatGptConnected || acpSlotAuthed) ? "emerald" : "muted"}
          >
            {chatGptLimitReached
              ? "0% left"
              : (chatGptConnected || acpSlotAuthed)
                ? t("可用", "Active")
                : t("待接入", "Standby")}
          </span>
          <QuotaProgressRing
            pct={chatGptLimitReached ? 0 : (chatGptConnected || acpSlotAuthed) ? 100 : 0}
            tone={chatGptLimitReached ? "amber" : (chatGptConnected || acpSlotAuthed) ? "emerald" : "muted"}
          />
        </div>
      </div>
      <div className="bm-quota-row">
        <div className="bm-quota-row-copy">
          <span>{t("本机每日调度限额", "Local daily cap")}</span>
          <small>{quotaMetrics.localQuota.resetLabel}</small>
        </div>
        <div className="bm-quota-row-right">
          <span className="bm-quota-pct" data-tone={quotaMetrics.localQuota.tone}>
            {quotaMetrics.localQuota.mode === "budgeted"
              ? `${quotaMetrics.localQuota.remainingPct}% left`
              : `∞ ${t("无上限", "Unlimited")}`}
          </span>
          <QuotaProgressRing pct={quotaMetrics.localQuota.remainingPct} tone={quotaMetrics.localQuota.tone} />
        </div>
      </div>
    </div>
  );

  return (
    <div
      className={`bm-quota-subpopover is-${quotaPopoverSide}`}
      data-testid="bm-quota-popover"
      role="region"
      aria-label={t("模型用量与配额明细", "Model usage & quota details")}
    >
      <div className="bm-quota-head">
        <span className="bm-quota-title">{t("用量", "Usage")}</span>
        <button type="button" className="bm-quota-overview-link" onClick={onOpenGlobalOverview}>
          <span>{t("全局概览", "Overview")}</span>
          <ArrowUpRight size={11} aria-hidden="true" />
        </button>
      </div>

      {prioritizeClaudeGpt ? (
        <>
          {claudeGptGroup}
          {geminiGroup}
        </>
      ) : (
        <>
          {geminiGroup}
          {claudeGptGroup}
        </>
      )}

      <div className="bm-quota-footer">
        <div className="bm-quota-footer-copy">
          <strong>
            {prioritizeClaudeGpt
              ? (chatGptConnected ? "ChatGPT Plan" : "OpenAI & Claude Channels")
              : (acpSlotAuthed ? (activeAcpProfile.tier?.name || acpState?.tier?.name || "BetterMe Local OS") : "BetterMe Local OS")}
          </strong>
          <small>{t("零静默付费回退 · 本机计量", "Zero silent fallback · local meter")}</small>
        </div>
        <button type="button" className="bm-quota-upgrade-pill" onClick={onOpenSettings}>
          {t("管理配额", "Manage")}
        </button>
      </div>
    </div>
  );
}

export function QuotaTriggerControl({
  quotaOpen,
  onToggleQuota,
  t,
  inlinePopover,
}: {
  quotaOpen: boolean;
  onToggleQuota: () => void;
  t: (zh: string, en: string) => string;
  inlinePopover: React.ReactNode;
}) {
  return (
    <div className="bm-picker-quota-anchor">
      <button
        type="button"
        aria-expanded={quotaOpen}
        data-testid="bm-picker-quota-trigger"
        className={`bm-picker-quota-trigger ${quotaOpen ? "is-open" : ""}`}
        onClick={onToggleQuota}
      >
        <span className="bm-picker-quota-trigger-left">
          <Gauge size={14} aria-hidden="true" />
          <span>{t("查看用量明细", "View usage details")}</span>
        </span>
        <ChevronRight size={14} className={`bm-picker-quota-chevron ${quotaOpen ? "is-open" : ""}`} aria-hidden="true" />
      </button>
      {inlinePopover}
    </div>
  );
}
