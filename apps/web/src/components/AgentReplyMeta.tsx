/** @jsxRuntime automatic */
import { AlertTriangle, CheckCircle2, CircleSlash2, Clock, Cloud, Cpu, HardDrive, Orbit, Radio, Sparkles, XCircle } from "lucide-react";
import type { AgentMessageReasoningEffort } from "@better-me/agent-contracts";
import type { AgentMessageMeta } from "../services/agent-client";
import { useUiPreferences } from "../lib/ui-preferences";
import { formatCompactDuration } from "./agent-visualizer/execution-state";
import "./agent-reply-meta.css";

export interface AgentReplyMetaProps {
  meta?: AgentMessageMeta;
  /** Keeps the provenance row readable inside narrow drawers. */
  compact?: boolean;
  isDark?: boolean;
}
function inferProviderTone(provider: AgentMessageMeta["provider"], providerLabel: string, model: string): string {
  if (provider === "antigravity") return "antigravity";
  if (provider === "ollama") return "ollama";
  if (provider === "gemini") return "gemini";
  if (provider === "openai-compatible") return "openai";
  const combined = `${providerLabel} ${model}`.toLowerCase();
  if (/\bantigravity\b|\bagy\b/.test(combined)) return "antigravity";
  if (/generativelanguage\.googleapis\.com|\bgemini\b/.test(combined)) return "gemini";
  if (/\bollama\b/.test(combined)) return "ollama";
  if (/api\.openai\.com|chatgpt|\bopenai\b|deepseek|openrouter|anthropic|claude/.test(combined)) return "openai";
  return "custom";
}

function formatEffortBadge(effort: AgentMessageReasoningEffort | undefined): string | null {
  if (!effort) return null;
  if (effort === "low") return "Low";
  if (effort === "medium") return "Medium";
  if (effort === "high") return "High";
  if (effort === "xhigh") return "Extra";
  return "Max";
}

const HOST_BRAND_LABELS = new Map([
  ["generativelanguage.googleapis.com", "Gemini"],
  ["api.openai.com", "OpenAI"],
  ["api.anthropic.com", "Anthropic"],
  ["api.deepseek.com", "DeepSeek"],
  ["openrouter.ai", "OpenRouter"],
  ["dashscope.aliyuncs.com", "Qwen"],
]);

function prettifyEndpointBrand(raw: string, provider: AgentMessageMeta["provider"]): string {
  try {
    const { hostname, host } = new URL(raw);
    // A loopback address may proxy any remote service. Only name Ollama
    // when the selected transport confirms it, without claiming locality.
    if (provider === "ollama") return "Ollama";
    return HOST_BRAND_LABELS.get(hostname) ?? host;
  } catch {
    return provider;
  }
}

export function normalizeReplyProvenance(meta: AgentMessageMeta): {
  providerDisplay: string;
  providerTitle: string;
  modelDisplay: string | null;
  modelTitle: string;
  tone: string;
} {
  const rawProvider = meta.providerLabel.trim() || (meta.provider === "antigravity" ? "Antigravity" : "");
  const rawModel = meta.model.trim();
  const splitPair = (value: string): [string, string] | null => {
    const idx = value.indexOf("·");
    if (idx <= 0) return null;
    const left = value.slice(0, idx).trim();
    const right = value.slice(idx + 1).trim();
    if (!left || !right) return null;
    return [left, right];
  };

  let providerDisplay = rawProvider;
  let modelDisplay: string | null = rawModel || null;

  const providerPair = splitPair(rawProvider);
  const modelPair = splitPair(rawModel);

  if (providerPair && /^https?:\/\//i.test(providerPair[0])) {
    providerDisplay = prettifyEndpointBrand(providerPair[0], meta.provider);
    if (!modelDisplay || rawModel === rawProvider || (modelPair && /^https?:\/\//i.test(modelPair[0]))) {
      modelDisplay = modelPair && /^https?:\/\//i.test(modelPair[0]) ? modelPair[1] : providerPair[1];
    }
  } else if (providerPair && rawModel && providerPair[1].toLowerCase() === rawModel.toLowerCase()) {
    providerDisplay = providerPair[0];
    modelDisplay = rawModel;
  } else if (/^https?:\/\//i.test(rawProvider)) {
    providerDisplay = prettifyEndpointBrand(rawProvider, meta.provider);
  }

  if (modelPair && /^https?:\/\//i.test(modelPair[0])) {
    modelDisplay = modelPair[1];
  } else if (rawModel && rawModel === rawProvider) {
    if (providerPair) {
      providerDisplay = /^https?:\/\//i.test(providerPair[0]) ? prettifyEndpointBrand(providerPair[0], meta.provider) : providerPair[0];
      modelDisplay = providerPair[1];
    } else {
      modelDisplay = null;
    }
  }

  if (modelDisplay && modelDisplay === providerDisplay) {
    modelDisplay = null;
  }

  return {
    providerDisplay,
    providerTitle: rawProvider,
    modelDisplay,
    modelTitle: rawModel || providerDisplay,
    tone: inferProviderTone(meta.provider, rawProvider, rawModel),
  };
}

function modelReportLabel(report: AgentMessageMeta["modelReport"], t: (zh: string, en: string) => string) {
  switch (report) {
    case "matched": return t("供应商报告一致", "Provider reported the requested model");
    case "different": return t("供应商报告了其他模型名", "Provider reported a different model name");
    case "conflicting": return t("供应商报告不一致", "Conflicting model reports");
    case "invalid": return t("供应商报告无效", "Invalid provider model report");
    case "not_reported": return t("供应商未报告模型", "No model reported");
    case "unverified": return t("仅确认请求模型", "Requested model only");
  }
}

function sourceLabel(source: AgentMessageMeta["source"], t: (zh: string, en: string) => string): string {
  return source === "agent-host"
    ? t("Agent Host", "Agent Host")
    : t("浏览器直连", "Browser direct");
}

function statusLabel(status: AgentMessageMeta["status"], t: (zh: string, en: string) => string): string {
  if (status === "ready") return t("回复完成", "Reply complete");
  if (status === "fallback") return t("已回退", "Fallback");
  if (status === "truncated") return t("回复不完整", "Incomplete reply");
  return t("失败", "Failed");
}

/**
 * A shared, non-colour-only provenance header for model replies.
 * Provider identity, model, execution source and completion state stay separate
 * so a fallback or a partial response cannot look like a successful model run.
 */
export function AgentReplyMeta({ meta, compact = false, isDark = false }: AgentReplyMetaProps) {
  const { t } = useUiPreferences();
  const safeMeta: AgentMessageMeta = meta ?? {
    provider: "custom",
    providerLabel: t("未记录 Provider", "Provider not recorded"),
    model: t("未记录模型", "Model not recorded"),
    source: "browser-direct",
    status: "error",
    observedAt: "",
    warning: t("这条回复没有可验证的模型来源信息。", "This reply has no verifiable model provenance."),
  };
  const partial = safeMeta.status === "ready" && safeMeta.completeness === "partial";

  const awaitingInput = safeMeta.status === "ready" && safeMeta.runTrace?.activity?.at(-1)?.assessment === "needs_input";
  const displayStatus=partial?"partial":awaitingInput?"awaiting":safeMeta.status;
  const statusText = partial ? t("部分交付", "Partially delivered") : awaitingInput ? t("等待你的回应", "Waiting for your input") : statusLabel(safeMeta.status, t);
  const statusIcon = partial ? <AlertTriangle aria-hidden="true" /> : awaitingInput ? <Clock aria-hidden="true" /> : safeMeta.status === "ready"
    ? <CheckCircle2 aria-hidden="true" />
    : safeMeta.status === "fallback"
      ? <CircleSlash2 aria-hidden="true" />
      : safeMeta.status === "truncated"
        ? <AlertTriangle aria-hidden="true" />
        : <XCircle aria-hidden="true" />;
  const observed = safeMeta.observedAt ? new Date(safeMeta.observedAt) : undefined;
  const observedLabel = observed && !Number.isNaN(observed.valueOf())
    ? observed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : undefined;

  const provenance = normalizeReplyProvenance(safeMeta);
  const resolvedEffort = safeMeta.effort ?? safeMeta.executionSummary?.effort;
  const effortLabel = formatEffortBadge(resolvedEffort);
  const resolvedDurationMs = safeMeta.durationMs ?? safeMeta.executionSummary?.durationMs;
  const durationLabel = formatCompactDuration(resolvedDurationMs);

  const statusBadge=(
      <span className={`agent-reply-badge agent-reply-status status-${displayStatus}`} title={safeMeta.warning || statusText}>
        {statusIcon}
        <span className="agent-reply-badge-label">{statusText}</span>
      </span>
  );
  const sourceBadge=(
      <span className="agent-reply-badge agent-reply-source" title={sourceLabel(safeMeta.source, t)}>
        {safeMeta.source === "agent-host" ? <HardDrive aria-hidden="true" /> : <Cloud aria-hidden="true" />}
        <span className="agent-reply-badge-label">{sourceLabel(safeMeta.source, t)}</span>
      </span>
  );
  const timingBadges=<>
      {effortLabel && resolvedEffort && (
        <span
          className={`agent-reply-badge agent-reply-effort effort-${resolvedEffort}`}
          title={t(`思考强度：${effortLabel} (${resolvedEffort})`, `Thinking effort: ${effortLabel} (${resolvedEffort})`)}
        >
          <Sparkles aria-hidden="true" />
          <span className="agent-reply-badge-label">{effortLabel}</span>
        </span>
      )}
      {durationLabel && (
        <span
          className="agent-reply-badge agent-reply-duration"
          title={t(`本轮耗时 ${durationLabel}`, `Duration ${durationLabel}`)}
        >
          <Clock aria-hidden="true" />
          <span className="agent-reply-badge-label">{durationLabel}</span>
        </span>
      )}
      {observedLabel && <time className="agent-reply-observed" dateTime={safeMeta.observedAt}>{observedLabel}</time>}
  </>;
  const prominent=displayStatus!=="ready"||Boolean(safeMeta.warning);
  const report = modelReportLabel(safeMeta.modelReport, t);
  const reportVisible = !compact || ["different", "conflicting", "invalid"].includes(safeMeta.modelReport ?? "");
  const reportBadge = report && <span className="agent-reply-badge agent-reply-model-report" title={report}>{report}</span>;
  return (
    <div className={`agent-reply-meta ${compact ? "is-compact" : ""} ${isDark ? "is-dark" : ""}`} aria-label={t("回复来源与状态", "Reply provenance and status")}>
      <span className={`agent-reply-badge agent-reply-provider tone-${provenance.tone}`} title={provenance.providerTitle}>
        {provenance.tone === "antigravity" ? <Orbit aria-hidden="true" /> : <Cpu aria-hidden="true" />}
        <span className="agent-reply-badge-label">{provenance.providerDisplay}</span>
      </span>
      {provenance.modelDisplay && (
        <span className="agent-reply-badge agent-reply-model" title={provenance.modelTitle}>
          {(!compact || (report && safeMeta.modelReport !== "matched")) && (
            <span className="agent-reply-badge-kicker">{report ? t("所选模型", "Selected model") : t("模型", "Model")}</span>
          )}
          <span className="agent-reply-badge-label">{provenance.modelDisplay}</span>
        </span>
      )}
      {reportVisible && reportBadge}
      {compact?<>
        {prominent&&statusBadge}
        {safeMeta.source==="browser-direct"&&sourceBadge}
        <details className="agent-reply-details"><summary>{t("执行详情","Execution details")}</summary>
          <div className="agent-reply-detail-content">{!reportVisible&&reportBadge}{!prominent&&statusBadge}{safeMeta.source==="agent-host"&&sourceBadge}{timingBadges}</div>
        </details>
      </>:<>{timingBadges}{sourceBadge}{statusBadge}</>}
      {safeMeta.warning && (
        <span className="agent-reply-warning" role="status" title={safeMeta.warning}>
          <AlertTriangle aria-hidden="true" />
          <span>{safeMeta.warning}</span>
        </span>
      )}
      <Radio className="agent-reply-live-mark" aria-hidden="true" />
    </div>
  );
}
