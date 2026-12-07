/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { formatReasoningSummaryLine } from "./execution-state";

export interface ReasoningTracePanelProps {
  thoughtText: string;
  thoughtNodes: readonly string[];
  thoughtNodeCount: number;
  thoughtSummary?: string;
  thoughtDurationMs?: number;
  thoughtTokens?: number;
  isThinkingActive: boolean;
  live: boolean;
}

export function ReasoningTracePanel({
  thoughtText,
  thoughtNodes,
  thoughtNodeCount,
  thoughtSummary,
  thoughtDurationMs,
  thoughtTokens,
  isThinkingActive,
  live,
}: ReasoningTracePanelProps) {
  const { locale, t } = useUiPreferences();
  const activelyStreaming = live && isThinkingActive;
  const [expanded, setExpanded] = useState<boolean>(() => activelyStreaming);
  const wasStreamingRef = useRef<boolean>(activelyStreaming);
  const manualOverrideRef = useRef<boolean>(false);

  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = activelyStreaming;

    if (!wasStreaming && activelyStreaming && !manualOverrideRef.current) {
      setExpanded(true);
    } else if (wasStreaming && !activelyStreaming) {
      // Auto-collapse into the crisp 1-line summary as soon as drafting/tool-call/completion starts!
      setExpanded(false);
      manualOverrideRef.current = false;
    }
  }, [activelyStreaming]);

  const effectiveNodeCount = Math.max(thoughtNodeCount, thoughtNodes.length);
  const hasAnyThought =
    thoughtText.trim().length > 0 ||
    effectiveNodeCount > 0 ||
    (thoughtTokens ?? 0) > 0 ||
    Boolean(thoughtSummary);

  if (!hasAnyThought) return null;

  const summaryText = activelyStreaming
    ? t(
        `正在深度思考 · 第 ${Math.max(1, effectiveNodeCount)} 个推理节点…`,
        `Thinking deeply · node ${Math.max(1, effectiveNodeCount)}…`,
      )
    : thoughtSummary && !thoughtDurationMs && effectiveNodeCount <= 1 && !thoughtTokens
      ? thoughtSummary
      : formatReasoningSummaryLine(
          {
            thoughtDurationMs,
            thoughtNodeCount: effectiveNodeCount,
            thoughtTokens,
          },
          locale === "en" ? "en" : "zh",
        );

  const displayNodes =
    thoughtNodes.length > 0
      ? thoughtNodes
      : thoughtText.trim()
        ? [thoughtText.trim()]
        : thoughtSummary
          ? [thoughtSummary]
          : [];

  return (
    <div
      className={`bm-reasoning-panel ${activelyStreaming ? "is-streaming" : "is-settled"} ${
        expanded ? "is-expanded" : "is-collapsed"
      }`}
      data-testid="reasoning-trace-panel"
      data-streaming={String(activelyStreaming)}
    >
      <button
        type="button"
        className="bm-reasoning-toggle"
        data-testid="reasoning-trace-toggle"
        aria-expanded={expanded}
        onClick={() => {
          manualOverrideRef.current = true;
          setExpanded((current) => !current);
        }}
      >
        <span className="bm-reasoning-summary-wrap">
          <span className="bm-reasoning-icon" aria-hidden="true">
            🧠
          </span>
          <span className="bm-reasoning-summary-text">{summaryText}</span>
        </span>
        <span className="bm-reasoning-meta">
          {activelyStreaming && thoughtTokens !== undefined && thoughtTokens > 0 && (
            <span className="bm-reasoning-tok">{thoughtTokens} tok</span>
          )}
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`bm-reasoning-chevron ${expanded ? "is-open" : ""}`}
          />
        </span>
      </button>

      {expanded && displayNodes.length > 0 && (
        <div
          className={`bm-reasoning-body ${activelyStreaming ? "has-bottom-fade" : ""}`}
          data-testid="reasoning-trace-body"
        >
          <ol className="bm-reasoning-list">
            {displayNodes.map((node, index) => (
              <li key={`thought-node-${index}`} className="bm-reasoning-node">
                <span className="bm-reasoning-node-idx" aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="bm-reasoning-node-copy">{node}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
