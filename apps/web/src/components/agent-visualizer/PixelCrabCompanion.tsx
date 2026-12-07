/** @jsxRuntime automatic */
import type {
  AgentExecutionPhase,
  AgentMessageReasoningEffort,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import {
  computeContextUsagePercent,
  getContextPressureLevel,
  type ContextPressureLevel,
} from "./execution-state";

export type PixelCrabPose =
  | "thinking"
  | "reading"
  | "searching"
  | "executing"
  | "subagent"
  | "drafting"
  | "completed"
  | "failed"
  | "cancelled";

export interface PixelCrabCompanionProps {
  phase: AgentExecutionPhase;
  live: boolean;
  effort?: AgentMessageReasoningEffort;
  modelLabel?: string;
  usedTokens?: number;
  contextWindow?: number;
  elapsedLabel?: string;
  compact?: boolean;
}

export function resolvePixelCrabPose(
  phase: AgentExecutionPhase,
  live: boolean,
): PixelCrabPose {
  if (phase === "idle") return live ? "thinking" : "completed";
  return phase;
}

function getCrabPalette(pressure: ContextPressureLevel): {
  body: string;
  highlight: string;
  shade: string;
} {
  if (pressure === "critical") {
    return { body: "#EF4444", highlight: "#FCA5A5", shade: "#B91C1C" };
  }
  if (pressure === "sweat") {
    return { body: "#F2645A", highlight: "#FDA4AF", shade: "#BE3B33" };
  }
  return { body: "#E08B6B", highlight: "#F0A689", shade: "#B9694B" };
}

function crabActionHeadline(
  pose: PixelCrabPose,
  isCosmicNebula: boolean,
  pressure: ContextPressureLevel,
  contextPct: number | null,
  t: (zh: string, en: string) => string,
): string {
  if (pressure === "critical" && contextPct !== null) {
    return t(
      `⚠️ 上下文 ${contextPct}% 告警！建议精简对话`,
      `⚠️ Context at ${contextPct}%! Consider compacting`,
    );
  }

  let base: string;
  switch (pose) {
    case "thinking":
      base = isCosmicNebula
        ? t("🌌 星云算力全开 · 深度推演中…", "🌌 Cosmic effort · deep reasoning…")
        : t("💭 头顶冒泡泡 · 深度思考中…", "💭 Thought bubbles · reasoning…");
      break;
    case "reading":
      base = t("📄 捧读上下文与材料扫视中…", "📄 Scanning context & documents…");
      break;
    case "searching":
      base = t("📡 雷达扫描检索关键证据中…", "📡 Sweeping radar for evidence…");
      break;
    case "executing":
      base = t("⌨️ 双钳飞速敲键 · 执行工具中…", "⌨️ Dual-claw typing · running tool…");
      break;
    case "subagent":
      base = t("🦀 召唤小螃蟹并行协同处理中…", "🦀 Subagent crabs working in parallel…");
      break;
    case "drafting":
      base = t("✒️ 挥毫起草结构化回复中…", "✒️ Drafting structured response…");
      break;
    case "completed":
      base = t("🎉 干完活举钳庆祝！", "🎉 Claws up — all done!");
      break;
    case "failed":
      base = t("⏸ 执行遇到异常，已安静停驻", "⏸ Paused after execution error");
      break;
    case "cancelled":
      base = t("⏸ 已按指令平缓停驻", "⏸ Calmly paused on cancel");
      break;
  }

  if (pressure === "sweat" && contextPct !== null) {
    const stripped = base.replace(/^[^\s]+\s*/, "");
    return t(
      `💧 水位 ${contextPct}% 冒汗 · ${stripped}`,
      `💧 ${contextPct}% context sweat · ${stripped}`,
    );
  }
  return base;
}

export function PixelCrabCompanion({
  phase,
  live,
  effort,
  modelLabel,
  usedTokens,
  contextWindow,
  elapsedLabel,
  compact = false,
}: PixelCrabCompanionProps) {
  const { t } = useUiPreferences();
  const pose = resolvePixelCrabPose(phase, live);
  const contextPct = computeContextUsagePercent(usedTokens, contextWindow);
  const pressure = getContextPressureLevel(contextPct);
  const palette = getCrabPalette(pressure);
  const isCosmicNebula = effort === "xhigh" || effort === "max";
  const isNebulaStage = isCosmicNebula && (pose === "thinking" || live);
  const isPausedPose = pose === "failed" || pose === "cancelled";

  const bodyMotionClass =
    pressure === "critical"
      ? "bm-crab-danger-flash"
      : isPausedPose
        ? "bm-crab-paused"
        : pose === "completed"
          ? "bm-crab-celebrate"
          : "bm-crab-bob";

  const eyeScanClass =
    pose === "reading" || pose === "searching" ? "bm-crab-scan-eyes" : "";

  const headline = crabActionHeadline(pose, isCosmicNebula, pressure, contextPct, t);
  const effortTag = effort === "xhigh" ? "extra" : effort;

  return (
    <div
      className={`bm-pixel-crab-stage ${isNebulaStage ? "is-nebula-stage" : ""} ${
        compact ? "is-compact" : ""
      } pressure-${pressure}`}
      data-testid="pixel-crab-companion"
      data-crab-pose={pose}
      data-stage-theme={isNebulaStage ? "nebula" : "warm-dot"}
      data-context-pressure={pressure}
      data-context-pct={contextPct !== null ? String(contextPct) : ""}
    >
      <div className="bm-pixel-crab-layout">
        <div className="bm-pixel-crab-theater" aria-hidden="true">
          <svg
            width={compact ? 94 : 104}
            height={compact ? 64 : 71}
            viewBox="0 0 32 22"
            className="bm-pixel-svg"
            shapeRendering="crispEdges"
          >
            {/* Ground Pixel Shadow */}
            <rect x="9" y="19" width="14" height="1.5" fill="#000000" opacity="0.42" />

            {/* Subagent Mini Baby Crabs (`step_30`: spawns 2 tiny baby crabs bobbing beside it) */}
            {pose === "subagent" && (
              <g className="bm-crab-bob" data-testid="pixel-baby-crabs">
                <rect x="2" y="13" width="5" height="3" fill={palette.body} />
                <rect x="3" y="14" width="1" height="1" fill="#181414" />
                <rect x="5" y="14" width="1" height="1" fill="#181414" />
                <rect x="2" y="16" width="1" height="2" fill={palette.shade} />
                <rect x="6" y="16" width="1" height="2" fill={palette.shade} />

                <rect x="25" y="13" width="5" height="3" fill={palette.body} />
                <rect x="26" y="14" width="1" height="1" fill="#181414" />
                <rect x="28" y="14" width="1" height="1" fill="#181414" />
                <rect x="25" y="16" width="1" height="2" fill={palette.shade} />
                <rect x="29" y="16" width="1" height="2" fill={palette.shade} />
              </g>
            )}

            <g className={bodyMotionClass}>
              {/* 4 Stubby Legs (2 left, belly gap, 2 right — exact step_22 & step_30!) */}
              <rect x="11" y="15" width="1.6" height="3" fill={palette.shade} />
              <rect x="13.4" y="15" width="1.6" height="3" fill={palette.shade} />
              <rect x="17" y="15" width="1.6" height="3" fill={palette.shade} />
              <rect x="19.4" y="15" width="1.6" height="3" fill={palette.shade} />

              {/* Main 12x8 Blocky Terracotta Body */}
              <rect x="10" y="7" width="12" height="8" fill={palette.body} />
              <rect x="10" y="7" width="12" height="1" fill={palette.highlight} />
              <rect x="10" y="14" width="12" height="1" fill={palette.shade} />

              {/* Symmetric Vertical Pixel Eyes (calm half-closed in paused state) */}
              <g className={eyeScanClass}>
                {isPausedPose ? (
                  <>
                    <rect x="12.6" y="10.6" width="2" height="1.1" fill="#181414" />
                    <rect x="17.4" y="10.6" width="2" height="1.1" fill="#181414" />
                  </>
                ) : (
                  <>
                    <rect x="12.8" y="9.2" width="1.7" height="2.8" fill="#181414" />
                    <rect x="17.5" y="9.2" width="1.7" height="2.8" fill="#181414" />
                  </>
                )}
              </g>

              {/* Pose-Specific Claws & Pixel Props */}
              {pose === "thinking" && (
                <g data-testid="pixel-prop-thinking">
                  <rect x="8" y="10" width="2" height="2" fill={palette.body} />
                  <rect x="22" y="10" width="2" height="2" fill={palette.body} />
                  <rect x="23" y="6" width="1" height="1" fill="#94a3b8" />
                  <rect x="25" y="4" width="2" height="2" fill="#cbd5e1" />
                  <rect
                    x="28"
                    y="1"
                    width="3"
                    height="3"
                    fill={isCosmicNebula ? "#e879f9" : "#7dd3fc"}
                  />
                  {isCosmicNebula && (
                    <>
                      <rect x="4" y="3" width="2" height="2" fill="#facc15" />
                      <rect x="7" y="1" width="1" height="1" fill="#c084fc" />
                    </>
                  )}
                </g>
              )}

              {pose === "reading" && (
                <g data-testid="pixel-prop-reading">
                  <rect x="8" y="11" width="3" height="2" fill={palette.body} />
                  <rect x="21" y="11" width="3" height="2" fill={palette.body} />
                  <rect x="12" y="12" width="8" height="6" fill="#f8fafc" />
                  <rect x="13" y="13" width="5" height="1" fill="#38bdf8" />
                  <rect x="13" y="15" width="6" height="1" fill="#94a3b8" />
                  <rect x="13" y="16.5" width="4" height="1" fill="#94a3b8" />
                </g>
              )}

              {pose === "searching" && (
                <g data-testid="pixel-prop-searching">
                  <rect x="8" y="10" width="2" height="2" fill={palette.body} />
                  <rect x="22" y="9" width="2" height="2" fill={palette.body} />
                  <rect x="24" y="7" width="1.5" height="3" fill="#94a3b8" />
                  <rect x="24.5" y="5" width="3" height="2.5" fill="#38bdf8" />
                  <g className="bm-crab-radar-ping">
                    <rect x="28" y="3.5" width="1" height="4" fill="#7dd3fc" />
                    <rect x="29.5" y="2.5" width="1" height="6" fill="#38bdf8" />
                  </g>
                </g>
              )}

              {pose === "executing" && (
                <g data-testid="pixel-prop-executing">
                  <g className="bm-crab-claw-tap-l">
                    <rect x="7" y="11" width="3" height="2" fill={palette.body} />
                    <rect x="7" y="13" width="2" height="2" fill="#facc15" />
                  </g>
                  <g className="bm-crab-claw-tap-r">
                    <rect x="22" y="11" width="3" height="2" fill={palette.body} />
                    <rect x="23" y="13" width="2" height="2" fill="#facc15" />
                  </g>
                  <rect x="8" y="18" width="16" height="2" fill="#334155" />
                  <rect x="9" y="17" width="2" height="1" fill="#cbd5e1" />
                  <rect x="12" y="17" width="2" height="1" fill="#38bdf8" />
                  <rect x="15" y="17" width="3" height="1" fill="#cbd5e1" />
                  <rect x="19" y="17" width="2" height="1" fill="#facc15" />
                </g>
              )}

              {pose === "subagent" && (
                <g data-testid="pixel-prop-subagent">
                  <rect x="7" y="9" width="3" height="2" fill={palette.body} />
                  <rect x="22" y="9" width="3" height="2" fill={palette.body} />
                  <rect x="15" y="4" width="2" height="2" fill="#38bdf8" />
                </g>
              )}

              {pose === "drafting" && (
                <g data-testid="pixel-prop-drafting">
                  <rect x="8" y="11" width="2" height="2" fill={palette.body} />
                  <g className="bm-crab-quill-write">
                    <rect x="22" y="10" width="2.5" height="2" fill={palette.body} />
                    <rect x="24" y="7" width="1.5" height="4" fill="#facc15" />
                    <rect x="25" y="5.5" width="1.5" height="2" fill="#fef08a" />
                  </g>
                  <rect x="11" y="17.5" width="9" height="1.2" fill="#38bdf8" />
                  <rect x="21" y="17.5" width="2" height="1.2" fill="#facc15" />
                </g>
              )}

              {pose === "completed" && (
                <g data-testid="pixel-prop-completed">
                  <rect x="6" y="7" width="2" height="4" fill={palette.body} />
                  <rect x="8" y="9" width="2" height="2" fill={palette.body} />
                  <rect x="8" y="6" width="2" height="2" fill="#facc15" />

                  <rect x="24" y="7" width="2" height="4" fill={palette.body} />
                  <rect x="22" y="9" width="2" height="2" fill={palette.body} />
                  <rect x="22" y="6" width="2" height="2" fill="#facc15" />

                  <rect x="4" y="3" width="1" height="1" fill="#34d399" />
                  <rect x="27" y="4" width="1.5" height="1.5" fill="#facc15" />
                  <rect x="25" y="15" width="1.5" height="1.5" fill="#facc15" />
                </g>
              )}

              {isPausedPose && (
                <g data-testid="pixel-prop-paused">
                  <rect x="8" y="12" width="2" height="2" fill={palette.body} />
                  <rect x="22" y="12" width="2" height="2" fill={palette.body} />
                  <rect x="24" y="4" width="1.2" height="3.5" fill="#94a3b8" />
                  <rect x="26.2" y="4" width="1.2" height="3.5" fill="#94a3b8" />
                </g>
              )}

              {/* Context Watermark Sweat Drops (>= 80%) */}
              {(pressure === "sweat" || pressure === "critical") && (
                <g className="bm-crab-sweat-drop" data-testid="pixel-crab-sweat">
                  <rect x="23" y="6" width="1.5" height="2.5" fill="#38bdf8" />
                  <rect x="8" y="7" width="1.5" height="2" fill="#38bdf8" />
                </g>
              )}

              {/* Context Watermark Warning Badge (>= 95%) */}
              {pressure === "critical" && (
                <g data-testid="pixel-crab-warning">
                  <rect x="14" y="1" width="4" height="4" fill="#facc15" />
                  <rect x="15.5" y="1.8" width="1" height="1.5" fill="#181414" />
                  <rect x="15.5" y="3.8" width="1" height="0.8" fill="#181414" />
                </g>
              )}
            </g>
          </svg>
        </div>

        <div className="bm-pixel-crab-hud">
          <div className="bm-pixel-crab-hud-top">
            <span className="bm-pixel-crab-headline" title={headline}>
              {headline}
            </span>
            {elapsedLabel && (
              <span className="bm-pixel-crab-elapsed">{elapsedLabel}</span>
            )}
          </div>

          {(effortTag || modelLabel) && (
            <div className="bm-pixel-crab-tags">
              <span className="bm-pixel-crab-model-tag">
                {effortTag
                  ? modelLabel
                    ? `/effort ${effortTag} · ${modelLabel}`
                    : `/effort ${effortTag}`
                  : modelLabel}
              </span>
            </div>
          )}

          <div className="bm-pixel-crab-ctx">
            <div className="bm-pixel-crab-ctx-row">
              <span className="bm-pixel-crab-ctx-label">
                {contextPct !== null
                  ? t(`CTX 水位 ${contextPct}%`, `CTX ${contextPct}%`)
                  : t("CTX 水位 待同步", "CTX standby")}
              </span>
              <span
                className={`bm-pixel-crab-ctx-hint pressure-${pressure}`}
                data-testid="pixel-crab-ctx-hint"
              >
                {pressure === "critical"
                  ? t(`${contextPct}% 告警⚠️`, `${contextPct}% Alert⚠️`)
                  : pressure === "sweat"
                    ? t(`${contextPct}% 冒汗💧`, `${contextPct}% Sweat💧`)
                    : contextPct !== null
                      ? t("余量充沛", "Healthy")
                      : t("实时就绪", "Ready")}
              </span>
            </div>
            <div className="bm-pixel-crab-ctx-track" aria-hidden="true">
              <div
                className={`bm-pixel-crab-ctx-fill pressure-${pressure}`}
                style={{ width: `${contextPct ?? 12}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
