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

  const hasAnyThought = activelyStreaming || thoughtDurationMs!==undefined || thoughtTokens!==undefined;
  if(!hasAnyThought)return null;
  const summaryText=activelyStreaming
    ? t("正在深度思考…","Thinking…")
    : formatReasoningSummaryLine({thoughtDurationMs,thoughtNodeCount:0,thoughtTokens},locale==="en"?"en":"zh");
  const detail=t("显示已观测推理时长和用量，不展示模型的私有推理内容。","Observed reasoning timing and usage only; private reasoning content is not displayed.");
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

      {expanded && (
        <div
          className={`bm-reasoning-body ${activelyStreaming ? "has-bottom-fade" : ""}`}
          data-testid="reasoning-trace-body"
        >
          <p className="bm-reasoning-node-copy">{detail}</p>
        </div>
      )}
    </div>
  );
}
