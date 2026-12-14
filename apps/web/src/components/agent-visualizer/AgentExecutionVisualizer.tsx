/** @jsxRuntime automatic */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type {
  AgentExecutionPhase,
  AgentExecutionSummary,
  AgentMessageReasoningEffort,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import {
  createInitialExecutionState,
  executionStateFromSummary,
  formatCompactDuration,
  type AgentExecutionState,
} from "./execution-state";
import {
  PixelCrabCompanion,
  companionPersonaGlyph,
  companionPersonaToggleCopy,
  resolveCompanionPersona,
} from "./PixelCrabCompanion";
import { ReasoningTracePanel } from "./ReasoningTracePanel";
import { ToolCallTimeline } from "./ToolCallTimeline";
import "./agent-execution-visualizer.css";

const CRAB_COMPANION_STORAGE_KEY = "betterme.visualizer.crabCompanion";
let sessionCrabCompanionEnabled: boolean | null = null;

function readInitialCrabPreference(): boolean {
  if (sessionCrabCompanionEnabled !== null) return sessionCrabCompanionEnabled;
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage?.getItem(CRAB_COMPANION_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {
    // Ignore storage access errors in sandboxed/private contexts.
  }
  return true;
}

export interface AgentExecutionVisualizerProps {
  state?: AgentExecutionState;
  summary?: AgentExecutionSummary;
  variant?: "compact" | "wide";
  live: boolean;
  isDark?: boolean;
  provider?: string;
  providerLabel?: string;
  modelLabel?: string;
  effort?: AgentMessageReasoningEffort;
  fallbackStatusText?: string;
  defaultPostRunExpanded?: boolean;
}

function formatEffortDisplay(effort: AgentMessageReasoningEffort | undefined): string | null {
  if (!effort) return null;
  if (effort === "low") return "Low";
  if (effort === "medium") return "Medium";
  if (effort === "high") return "High";
  if (effort === "xhigh") return "Extra High";
  return "Max";
}

function phaseStatusLabel(
  phase: AgentExecutionPhase,
  detail: string | undefined,
  fallbackStatusText: string | undefined,
  t: (zh: string, en: string) => string,
): string {
  if (detail && detail.trim()) return detail.trim();
  switch (phase) {
    case "idle":
    case "thinking":
      return fallbackStatusText ?? t("正在深度思考…", "Reasoning deeply…");
    case "reading":
      return t("正在读取上下文与简历材料…", "Reading resume & context…");
    case "searching":
      return t("正在检索证据与关键信号…", "Searching evidence & signals…");
    case "executing":
      return t("正在执行工具与校验…", "Running tools & checks…");
    case "subagent":
      return t("正在调度子代理并行协同…", "Coordinating parallel subagents…");
    case "drafting":
      return t("正在组织并生成回复…", "Drafting response…");
    case "completed":
      return t("执行完成", "Execution complete");
    case "failed":
      return t("执行遇到异常", "Execution failed");
    case "cancelled":
      return t("已停止执行", "Execution cancelled");
  }
}

function buildPostRunSummaryText(
  state: AgentExecutionState,
  t: (zh: string, en: string) => string,
): string {
  const parts: string[] = [t("执行轨迹", "Execution trace")];
  const nodeCount = Math.max(state.thoughtNodeCount, state.thoughtNodes.length);
  const hasThought =
    state.thoughtText.trim().length > 0 ||
    nodeCount > 0 ||
    (state.thoughtTokens ?? 0) > 0 ||
    Boolean(state.thoughtSummary);

  if (hasThought) {
    if (state.thoughtDurationMs !== undefined && state.thoughtDurationMs > 0) {
      const sec = (state.thoughtDurationMs / 1000).toFixed(1);
      parts.push(t(`思考 ${sec}s`, `Thought ${sec}s`));
    } else if (nodeCount > 0) {
      parts.push(t(`${nodeCount} 个推理节点`, `${nodeCount} thought nodes`));
    } else {
      parts.push(t("含深度思考", "With reasoning"));
    }
  }

  if (state.toolCalls.length > 0) {
    parts.push(
      t(
        `${state.toolCalls.length} 步工具调用`,
        `${state.toolCalls.length} tool ${state.toolCalls.length === 1 ? "step" : "steps"}`,
      ),
    );
  }

  return parts.join(" · ");
}

const ExecutionElapsedBadge = memo(function ExecutionElapsedBadge({
  live,
  startedAtMs,
  durationMs,
}: {
  live: boolean;
  startedAtMs?: number;
  durationMs?: number;
}) {
  const mountTimestampRef = useRef<number>(startedAtMs ?? Date.now());
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!live) return;
    mountTimestampRef.current = startedAtMs ?? Date.now();
    let timer: number | undefined;

    const sync = () => setLiveNowMs(Date.now());
    const startTimer = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (timer === undefined) {
        sync();
        timer = window.setInterval(sync, 100);
      }
    };
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stopTimer();
      } else {
        startTimer();
      }
    };

    sync();
    startTimer();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      stopTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [live, startedAtMs]);

  const label = useMemo(() => {
    if (live) {
      const origin = startedAtMs ?? mountTimestampRef.current;
      const elapsedSec = Math.max(0, (liveNowMs - origin) / 1000);
      return `${elapsedSec.toFixed(1).padStart(4, "0")}s`;
    }
    return formatCompactDuration(durationMs) ?? undefined;
  }, [live, liveNowMs, startedAtMs, durationMs]);

  if (!label) return null;
  return (
    <span className="bm-exec-elapsed" data-testid="execution-elapsed-timer">
      {label}
    </span>
  );
});

export function AgentExecutionVisualizer({
  state,
  summary,
  variant = "compact",
  live,
  isDark = false,
  provider,
  providerLabel,
  modelLabel,
  effort,
  fallbackStatusText,
  defaultPostRunExpanded = false,
}: AgentExecutionVisualizerProps) {
  const { t } = useUiPreferences();
  const effectiveState = useMemo<AgentExecutionState>(() => {
    if (state) return state;
    if (summary) return executionStateFromSummary(summary);
    return createInitialExecutionState({ phase: live ? "thinking" : "completed" });
  }, [state, summary, live]);

  // Never write to localStorage on mount! Only persist when user clicks toggle.
  const [crabEnabled, setCrabEnabled] = useState<boolean>(() => readInitialCrabPreference());
  const [postRunExpanded, setPostRunExpanded] = useState<boolean>(defaultPostRunExpanded);

  const resolvedEffort = live
    ? effectiveState.appliedEffort ?? undefined
    : effectiveState.effort ?? effort;
  const visibleModel = effectiveState.model ?? modelLabel;
  const resolvedModel = live
    ? visibleModel?.replace(/ · (Default|Low|Medium|High|Extra(?: High)?|Max)$/i, "")
    : visibleModel;
  const resolvedProviderLabel = effectiveState.providerLabel ?? providerLabel;
  const persona = resolveCompanionPersona({
    provider,
    providerLabel: resolvedProviderLabel,
    modelLabel: resolvedModel,
  });
  const personaGlyph = companionPersonaGlyph(persona);
  const toggleCopy = companionPersonaToggleCopy(persona, t);
  const effortBadgeText = formatEffortDisplay(resolvedEffort);
  const modelPillText = useMemo(() => {
    if (resolvedModel && effortBadgeText) return `${resolvedModel} · ${effortBadgeText}`;
    return resolvedModel || effortBadgeText || null;
  }, [resolvedModel, effortBadgeText]);

  const postRunElapsedLabel = useMemo(
    () => (live ? undefined : formatCompactDuration(effectiveState.durationMs) ?? undefined),
    [live, effectiveState.durationMs],
  );

  const isTerminal =
    !live ||
    effectiveState.phase === "completed" ||
    effectiveState.phase === "failed" ||
    effectiveState.phase === "cancelled";

  const pulseTone =
    effectiveState.phase === "failed"
      ? "tone-danger"
      : effectiveState.phase === "cancelled"
        ? "tone-warning"
        : !live || effectiveState.phase === "completed"
          ? "tone-success"
          : "tone-active";

  const statusText = live
    ? phaseStatusLabel(
        effectiveState.phase,
        effectiveState.phaseDetail,
        fallbackStatusText,
        t,
      )
    : buildPostRunSummaryText(effectiveState, t);

  const handleToggleCrab = () => {
    const next = !crabEnabled;
    sessionCrabCompanionEnabled = next;
    setCrabEnabled(next);
    if (!live && next && !postRunExpanded) {
      setPostRunExpanded(true);
    }
    try {
      window.localStorage?.setItem(CRAB_COMPANION_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage write errors.
    }
  };

  const showDetails = live || postRunExpanded;
  const isCompact = variant === "compact";
  const isCosmic = resolvedEffort === "xhigh" || resolvedEffort === "max";

  return (
    <section
      className={`bm-exec-visualizer ${isCompact ? "is-compact" : "is-wide"} ${
        live ? "is-live" : "is-postrun"
      } ${isDark ? "is-dark" : ""}`}
      data-testid="agent-execution-visualizer"
      data-variant={variant}
      data-live={String(live)}
      data-phase={effectiveState.phase}
      aria-label={
        live
          ? t("Agent 实时执行状态", "Live Agent execution status")
          : t("Agent 执行轨迹摘要", "Agent execution trace summary")
      }
    >
      <div className="bm-exec-phase-bar" data-testid="execution-phase-bar">
        {live ? (
          <div className="bm-exec-phase-main">
            <span
              className={`bm-exec-pulse-wrap ${!isTerminal ? "is-pulsing" : ""} ${pulseTone}`}
              aria-hidden="true"
            >
              <span className="bm-exec-pulse-halo" />
              <span className="bm-exec-pulse-core" />
            </span>
            <span className="bm-exec-phase-label" title={statusText}>
              {statusText}
            </span>
          </div>
        ) : (
          <button
            type="button"
            className="bm-exec-postrun-trigger"
            data-testid="execution-postrun-toggle"
            aria-expanded={postRunExpanded}
            onClick={() => setPostRunExpanded((cur) => !cur)}
          >
            <span className={`bm-exec-pulse-wrap ${pulseTone}`} aria-hidden="true">
              <span className="bm-exec-pulse-core" />
            </span>
            <span className="bm-exec-phase-label" title={statusText}>
              {statusText}
            </span>
            <ChevronDown
              size={13}
              aria-hidden="true"
              className={`bm-exec-postrun-chevron ${postRunExpanded ? "is-open" : ""}`}
            />
          </button>
        )}

        <div className="bm-exec-phase-actions">
          <ExecutionElapsedBadge
            live={live}
            startedAtMs={effectiveState.startedAtMs}
            durationMs={effectiveState.durationMs}
          />
          {modelPillText && (!isCompact || live) && (
            <span
              className={`bm-exec-model-pill ${isCosmic ? "is-cosmic" : ""}`}
              title={modelPillText}
            >
              {modelPillText}
            </span>
          )}
          <button
            type="button"
            className="bm-exec-crab-toggle"
            data-testid="pixel-crab-toggle"
            data-companion-persona={persona}
            aria-pressed={crabEnabled}
            aria-label={toggleCopy.aria}
            title={crabEnabled ? toggleCopy.hideTitle : toggleCopy.showTitle}
            onClick={handleToggleCrab}
          >
            <span aria-hidden="true">{personaGlyph}</span>
            <span>
              {isCompact
                ? crabEnabled
                  ? t("开", "On")
                  : t("关", "Off")
                : crabEnabled
                  ? t("陪伴精灵: 开", "Companion: On")
                  : t("陪伴精灵: 关", "Companion: Off")}
            </span>
          </button>
        </div>
      </div>

      {showDetails && (
        <>
          {crabEnabled && (
            <PixelCrabCompanion
              phase={effectiveState.phase}
              live={live}
              effort={resolvedEffort}
              provider={provider}
              providerLabel={resolvedProviderLabel}
              modelLabel={resolvedModel}
              usedTokens={effectiveState.usedTokens}
              contextWindow={effectiveState.contextWindow}
              elapsedLabel={postRunElapsedLabel}
              compact={isCompact}
            />
          )}

          <ReasoningTracePanel
            thoughtText={effectiveState.thoughtText}
            thoughtNodes={effectiveState.thoughtNodes}
            thoughtNodeCount={effectiveState.thoughtNodeCount}
            thoughtSummary={effectiveState.thoughtSummary}
            thoughtDurationMs={effectiveState.thoughtDurationMs}
            thoughtTokens={effectiveState.thoughtTokens}
            isThinkingActive={effectiveState.isThinkingActive}
            live={live}
          />

          <ToolCallTimeline
            toolCalls={effectiveState.toolCalls}
            variant={variant}
          />
        </>
      )}
    </section>
  );
}

/** Test-only helper to reset in-memory companion toggle preference between unit tests. */
export function resetCrabCompanionPreferenceForTests(): void {
  sessionCrabCompanionEnabled = null;
}
