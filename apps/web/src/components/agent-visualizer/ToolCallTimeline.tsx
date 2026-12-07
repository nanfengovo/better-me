/** @jsxRuntime automatic */
import { useEffect, useState } from "react";
import type {
  AgentToolCallRecord,
  AgentToolKind,
  AgentToolStatus,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { formatCompactDuration } from "./execution-state";

export interface ToolCallTimelineProps {
  toolCalls: readonly AgentToolCallRecord[];
  variant?: "compact" | "wide";
}

function kindLabel(kind: AgentToolKind, t: (zh: string, en: string) => string): string {
  switch (kind) {
    case "read":
      return t("读取", "Read");
    case "search":
      return t("检索", "Search");
    case "fetch":
      return t("抓取", "Fetch");
    case "edit":
      return t("编辑", "Edit");
    case "execute":
      return t("执行", "Exec");
    case "audit":
      return t("核验", "Audit");
    case "subagent":
      return t("子代理", "Subagent");
    case "think":
      return t("规划", "Plan");
    case "other":
      return t("工具", "Tool");
  }
}

function renderStatusBadge(
  status: AgentToolStatus,
  durationMs: number | undefined,
  t: (zh: string, en: string) => string,
) {
  const latency = formatCompactDuration(durationMs);
  if (status === "completed") {
    return (
      <span className="bm-tool-status is-completed" data-status="completed">
        ✓ {latency ?? t("完成", "Done")}
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="bm-tool-status is-running" data-status="in_progress">
        ⏳ {t("运行中…", "Running…")}
      </span>
    );
  }
  if (status === "pending") {
    return (
      <span className="bm-tool-status is-pending" data-status="pending">
        ⏳ {t("排队", "Queued")}
      </span>
    );
  }
  if (status === "denied") {
    return (
      <span className="bm-tool-status is-warning" data-status="denied">
        ⚠ {t("已拦截", "Denied")}
      </span>
    );
  }
  return (
    <span className="bm-tool-status is-failed" data-status="failed">
      ⚠ {latency ? `${t("失败", "Failed")} · ${latency}` : t("失败", "Failed")}
    </span>
  );
}

function formatLocation(loc: { path: string; line?: number }): string {
  const base = loc.path.split("/").filter(Boolean).slice(-2).join("/") || loc.path;
  return loc.line ? `${base}:${loc.line}` : base;
}

export function ToolCallTimeline({
  toolCalls,
  variant = "compact",
}: ToolCallTimelineProps) {
  const { t } = useUiPreferences();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [selectedIndex, setSelectedIndex] = useState<number>(0);

  useEffect(() => {
    if (toolCalls.length === 0) return;
    const runningIdx = toolCalls.findIndex((c) => c.status === "in_progress");
    if (runningIdx >= 0) {
      setSelectedIndex(runningIdx);
    } else {
      setSelectedIndex((prev) =>
        prev >= 0 && prev < toolCalls.length ? prev : toolCalls.length - 1,
      );
    }
  }, [toolCalls]);

  if (toolCalls.length === 0) return null;

  const isWide = variant === "wide";
  const inspectedStep =
    toolCalls[Math.min(selectedIndex, toolCalls.length - 1)] ?? toolCalls[0]!;

  const toggleCompactAccordion = (toolCallId: string, index: number) => {
    setSelectedIndex(index);
    if (!isWide) {
      setExpandedIds((prev) => ({
        ...prev,
        [toolCallId]: !prev[toolCallId],
      }));
    }
  };

  return (
    <div
      className={`bm-tool-timeline-wrap ${isWide ? "is-wide" : "is-compact"}`}
      data-testid="tool-call-timeline"
      data-variant={variant}
    >
      <div className="bm-tool-timeline-main">
        <div className="bm-tool-timeline-head">
          <span className="bm-tool-timeline-title">
            {t("工具执行链", "Tool Call Timeline")}
          </span>
          <span className="bm-tool-timeline-count">
            {toolCalls.length} {toolCalls.length === 1 ? "step" : "steps"}
          </span>
        </div>

        <div
          className="bm-tool-timeline-list"
          onKeyDown={(event) => {
            if (!isWide || toolCalls.length <= 1) return;
            if (event.key === "ArrowDown" || event.key === "j") {
              event.preventDefault();
              setSelectedIndex((cur) => Math.min(toolCalls.length - 1, cur + 1));
            } else if (event.key === "ArrowUp" || event.key === "k") {
              event.preventDefault();
              setSelectedIndex((cur) => Math.max(0, cur - 1));
            }
          }}
        >
          {toolCalls.map((tool, index) => {
            const isRunning = tool.status === "in_progress";
            const isExpanded = !isWide && Boolean(expandedIds[tool.toolCallId]);
            const isSelected = isWide && index === selectedIndex;
            const hasDetails = Boolean(
              tool.inputPreview ||
                tool.outputPreview ||
                (tool.locations && tool.locations.length > 0),
            );

            return (
              <div
                key={tool.toolCallId}
                className={`bm-tool-card ${isRunning ? "is-running" : ""} ${
                  isSelected ? "is-selected" : ""
                } status-${tool.status}`}
                data-testid={`tool-card-${tool.toolCallId}`}
                data-tool-kind={tool.kind}
                data-tool-status={tool.status}
              >
                <button
                  type="button"
                  className="bm-tool-card-btn"
                  aria-expanded={isWide ? isSelected : isExpanded}
                  onClick={() => toggleCompactAccordion(tool.toolCallId, index)}
                >
                  <span className="bm-tool-card-left">
                    <span className={`bm-tool-kind-pill kind-${tool.kind}`}>
                      {kindLabel(tool.kind, t)}
                    </span>
                    <span className="bm-tool-card-title" title={tool.title}>
                      {tool.title}
                    </span>
                  </span>
                  <span className="bm-tool-card-right">
                    {renderStatusBadge(tool.status, tool.durationMs, t)}
                  </span>
                </button>

                {isExpanded && (
                  <div
                    className="bm-tool-io-accordion"
                    data-testid={`tool-io-${tool.toolCallId}`}
                  >
                    {tool.locations && tool.locations.length > 0 && (
                      <div className="bm-tool-locations">
                        {tool.locations.map((loc, locIdx) => (
                          <span
                            key={`${tool.toolCallId}-loc-${locIdx}`}
                            className="bm-tool-loc-chip"
                            title={loc.line ? `${loc.path}:${loc.line}` : loc.path}
                          >
                            {formatLocation(loc)}
                          </span>
                        ))}
                      </div>
                    )}
                    {tool.inputPreview && (
                      <pre className="bm-tool-io-input">{tool.inputPreview}</pre>
                    )}
                    {tool.outputPreview && (
                      <div className="bm-tool-io-output">{tool.outputPreview}</div>
                    )}
                    {!hasDetails && (
                      <div className="bm-tool-io-empty">
                        {isRunning
                          ? t("正在等待工具返回结果…", "Waiting for tool output…")
                          : t("该步骤无额外 I/O 载荷", "No additional I/O payload")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {isWide && inspectedStep && (
        <aside
          className="bm-tool-step-inspector"
          data-testid="tool-step-inspector"
          aria-label={t("工具步骤详情", "Step Inspector")}
        >
          <div className="bm-tool-inspector-head">
            <div>
              <span className="bm-tool-inspector-kicker">Step Inspector</span>
              <h4 className="bm-tool-inspector-name">
                {inspectedStep.name} · #{selectedIndex + 1}
              </h4>
            </div>
            <span className="bm-tool-inspector-kbd" aria-hidden="true">
              J / K
            </span>
          </div>

          <div className="bm-tool-inspector-body">
            {inspectedStep.locations && inspectedStep.locations.length > 0 && (
              <div className="bm-tool-locations">
                {inspectedStep.locations.map((loc, idx) => (
                  <span
                    key={`insp-loc-${idx}`}
                    className="bm-tool-loc-chip"
                    title={loc.line ? `${loc.path}:${loc.line}` : loc.path}
                  >
                    {formatLocation(loc)}
                  </span>
                ))}
              </div>
            )}

            <div className="bm-tool-inspector-block">
              <span className="bm-tool-inspector-label">
                {t("输入参数", "Input Payload")}
              </span>
              <pre className="bm-tool-io-input">
                {inspectedStep.inputPreview || t("无输入参数", "No input payload")}
              </pre>
            </div>

            <div className="bm-tool-inspector-block">
              <span className="bm-tool-inspector-label">
                {t("执行结果", "Output Preview")}
              </span>
              <div className="bm-tool-io-output">
                {inspectedStep.outputPreview ||
                  (inspectedStep.status === "in_progress"
                    ? t("正在运行中…", "In progress…")
                    : t("无输出摘要", "No output preview"))}
              </div>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
