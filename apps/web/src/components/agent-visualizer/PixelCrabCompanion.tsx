/** @jsxRuntime automatic */
import type {
  AgentExecutionPhase,
  AgentMessageReasoningEffort,
} from "@better-me/agent-contracts";
import { modelFamily, type AgentArtPose, type AgentPetCharacterId } from "../../lib/agent-pet-characters";
import { useUiPreferences } from "../../lib/ui-preferences";
import { AgentPetCharacter } from "../AgentPetCharacter";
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

export type CompanionPersona =
  | "antigravity"
  | "orchestrator"
  | "gemini"
  | "claude"
  | "codex"
  | "local";

export interface PixelCrabCompanionProps {
  phase: AgentExecutionPhase;
  live: boolean;
  effort?: AgentMessageReasoningEffort;
  provider?: string;
  providerLabel?: string;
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

export function resolveCompanionPersona(input: {
  provider?: string;
  providerLabel?: string;
  modelLabel?: string;
}): CompanionPersona {
  const haystack = [input.provider, input.providerLabel, input.modelLabel]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (input.provider === "claude-code" || /\b(claude|opus|sonnet|haiku|fable)\b|claude-/.test(haystack)) {
    return "claude";
  }
  if (/orchestrator/.test(haystack)) {
    return "orchestrator";
  }
  if (
    input.provider === "antigravity"
    || /antigravity|gemini-4-(neon|carbon|hydrogen|argon)|\b4[-\s]?(neon|carbon|hydrogen|argon)\b/.test(haystack)
  ) {
    return "antigravity";
  }
  if (input.provider === "gemini" || input.provider === "gemini-cli" || /gemini/.test(haystack)) {
    return "gemini";
  }
  if (
    input.provider === "chatgpt"
    || input.provider === "codex"
    || /chatgpt|codex|\bgpt[-_\d]|\bo[134]\b/.test(haystack)
  ) {
    return "codex";
  }
  if (
    input.provider === "ollama"
    || /ollama|lmstudio|opencode|gemma|qwen|llama|mistral|deepseek|nemotron|mimo|\blocal\b/.test(haystack)
  ) {
    return "local";
  }
  return "claude";
}

function resolveRunningCharacter(sourceLabel: string | undefined, modelLabel: string | undefined, persona: CompanionPersona): AgentPetCharacterId | undefined {
  const source = sourceLabel?.split(" · ", 1)[0]?.trim() ?? "";
  if (/^antigravity(?:$|\s*\()/i.test(source)) return "antigravity";
  if (/^betterme(?: agent)?$/i.test(source)) return "betterme";
  const family = modelFamily(modelLabel);
  if (family) return family;
  if (/^(?:ollama|lm\s*studio|local(?: model)?)$/i.test(source)) return "local";
  if (persona === "local" || persona === "codex" || persona === "gemini" || persona === "antigravity") return persona;
  if (/^claude(?:[ -]code)?$/i.test(source)) return "claude";
  if (source || modelLabel) return "betterme";
}

export function companionPersonaGlyph(persona: CompanionPersona): string {
  switch (persona) {
    case "antigravity":
      return "🛸";
    case "orchestrator":
      return "🪐";
    case "gemini":
      return "✦";
    case "claude":
      return "🦀";
    case "codex":
      return "⚡";
    case "local":
      return "🧠";
  }
}

export function companionPersonaToggleCopy(
  persona: CompanionPersona,
  t: (zh: string, en: string) => string,
): { aria: string; showTitle: string; hideTitle: string } {
  switch (persona) {
    case "antigravity":
      return {
        aria: t("切换 Antigravity 反重力陪伴动画", "Toggle Antigravity companion"),
        hideTitle: t("隐藏反重力引擎剧场", "Hide Antigravity companion"),
        showTitle: t("展开反重力引擎剧场", "Show Antigravity companion"),
      };
    case "orchestrator":
      return {
        aria: t("切换 Orchestrator 星群编排动画", "Toggle Orchestrator companion"),
        hideTitle: t("隐藏星群编排剧场", "Hide Orchestrator companion"),
        showTitle: t("展开星群编排剧场", "Show Orchestrator companion"),
      };
    case "gemini":
      return {
        aria: t("切换 Gemini 星芒陪伴动画", "Toggle Gemini starlight companion"),
        hideTitle: t("隐藏星芒剧场", "Hide Gemini companion"),
        showTitle: t("展开星芒剧场", "Show Gemini companion"),
      };
    case "codex":
      return {
        aria: t("切换 Codex 矩阵核心动画", "Toggle Codex matrix companion"),
        hideTitle: t("隐藏矩阵核心剧场", "Hide Codex companion"),
        showTitle: t("展开矩阵核心剧场", "Show Codex companion"),
      };
    case "local":
      return {
        aria: t("切换本机神经核心动画", "Toggle local neural companion"),
        hideTitle: t("隐藏本机算力剧场", "Hide local companion"),
        showTitle: t("展开本机算力剧场", "Show local companion"),
      };
    case "claude":
      return {
        aria: t("切换像素小螃蟹陪伴精灵", "Toggle pixel crab companion"),
        hideTitle: t("隐藏像素小螃蟹剧场", "Hide pixel crab companion"),
        showTitle: t("展开像素小螃蟹剧场", "Show pixel crab companion"),
      };
  }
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

function companionActionHeadline(
  persona: CompanionPersona,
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
  if (persona === "claude") {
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
  } else if (persona === "antigravity") {
    switch (pose) {
      case "thinking":
        base = isCosmicNebula
          ? t("🛸 超频反重力场 · 深度轨道推演中…", "🛸 Overclocked zero-G · deep orbital reasoning…")
          : t("🛸 反重力场悬浮推演中…", "🛸 Levitating in zero-G reasoning…");
        break;
      case "reading":
        base = t("🔮 全息扫描上下文与文档结构…", "🔮 Holographic scan of context…");
        break;
      case "searching":
        base = t("📡 星轨雷达检索关键证据中…", "📡 Sweeping orbital radar for evidence…");
        break;
      case "executing":
        base = t("⚙️ 离子推进器点火 · 调用工具中…", "⚙️ Ion thrusters engaged · running tool…");
        break;
      case "subagent":
        base = t("🛰️ 双翼无人机伴飞协同执行中…", "🛰️ Escort wing drones operating in parallel…");
        break;
      case "drafting":
        base = t("✨ 反重力光束稳定输出成稿中…", "✨ Beaming structured response…");
        break;
      case "completed":
        base = t("✨ 反重力推理完成，平稳着陆！", "✨ Zero-G pass complete — smooth landing!");
        break;
      case "failed":
        base = t("⏸ 反重力场遇到异常，已安全悬停", "⏸ Hovering safely after error");
        break;
      case "cancelled":
        base = t("⏸ 已按指令平稳脱离轨道", "⏸ Disengaged cleanly on cancel");
        break;
    }
  } else if (persona === "orchestrator") {
    switch (pose) {
      case "thinking":
        base = t("🪐 Planner 规划主脑推演编排中…", "🪐 Planner core orchestrating steps…");
        break;
      case "reading":
        base = t("📐 解析全局上下文与任务边界中…", "📐 Parsing workspace context & scope…");
        break;
      case "searching":
        base = t("🔭 多节点星群检索核查信号中…", "🔭 Constellation nodes scanning signals…");
        break;
      case "executing":
        base = t("🛰️ 分发并发指令至执行节点中…", "🛰️ Dispatching tools to worker nodes…");
        break;
      case "subagent":
        base = t("🪐 多智能体星群并行协同中…", "🪐 Multi-agent constellation in parallel…");
        break;
      case "drafting":
        base = t("🧩 汇聚各节点结论整合成稿中…", "🧩 Synthesizing multi-node findings…");
        break;
      case "completed":
        base = t("✨ 多模型星群编排收敛完毕！", "✨ Orchestration swarm converged!");
        break;
      case "failed":
        base = t("⏸ 星群节点遇到异常，已保底停驻", "⏸ Swarm paused after node error");
        break;
      case "cancelled":
        base = t("⏸ 已停止分发后续编排节点", "⏸ Swarm dispatch cancelled");
        break;
    }
  } else if (persona === "gemini") {
    switch (pose) {
      case "thinking":
        base = t("✦ 双子星光谱折射 · 深度推理中…", "✦ Twin-star refraction · reasoning…");
        break;
      case "reading":
        base = t("📄 光谱透视读取长上下文中…", "📄 Spectral scan of context…");
        break;
      case "searching":
        base = t("📡 星芒探测检索依据信号中…", "📡 Probing evidence signals…");
        break;
      case "executing":
        base = t("⚙️ 星芒聚能调用工具执行中…", "⚙️ Channeling tools…");
        break;
      case "subagent":
        base = t("✦ 伴星阵列协同处理任务中…", "✦ Companion stars working in parallel…");
        break;
      case "drafting":
        base = t("✒️ 光束流式输出回答中…", "✒️ Streaming response…");
        break;
      case "completed":
        base = t("✨ 双子星推理完成，晶格锁定！", "✨ Gemini pass complete!");
        break;
      case "failed":
        base = t("⏸ 星芒响应中断，已静默保留现场", "⏸ Interrupted cleanly");
        break;
      case "cancelled":
        base = t("⏸ 已停止本次双子星推演", "⏸ Stopped on cancel");
        break;
    }
  } else if (persona === "codex") {
    switch (pose) {
      case "thinking":
        base = t("⚡ 六边形矩阵推理引擎推演中…", "⚡ Hex-matrix reasoning engaged…");
        break;
      case "reading":
        base = t("🧾 矩阵解析上下文结构中…", "🧾 Indexing context & specs…");
        break;
      case "searching":
        base = t("📡 向量矩阵检索事实线索中…", "📡 Scanning matrix for facts…");
        break;
      case "executing":
        base = t("⌨️ 沙箱命令行执行校验中…", "⌨️ Running sandboxed command…");
        break;
      case "subagent":
        base = t("⚡ 双线程沙箱并发处理中…", "⚡ Parallel worker threads active…");
        break;
      case "drafting":
        base = t("📐 矩阵收敛输出严谨成稿中…", "📐 Composing final output…");
        break;
      case "completed":
        base = t("⚡ 矩阵推理执行完毕，精准交付！", "⚡ Codex matrix run complete!");
        break;
      case "failed":
        base = t("⏸ 执行触及保护边界，已暂停", "⏸ Paused on guard boundary");
        break;
      case "cancelled":
        base = t("⏸ 已安全中止矩阵执行", "⏸ Matrix execution cancelled");
        break;
    }
  } else {
    switch (pose) {
      case "thinking":
        base = t("🧠 本机芯片算力局部推演中…", "🧠 On-device silicon reasoning…");
        break;
      case "reading":
        base = t("🔒 本地闭环解析上下文中（不出机）…", "🔒 Reading locally (zero cloud egress)…");
        break;
      case "searching":
        base = t("📡 本地索引检索依据中…", "📡 Searching local index…");
        break;
      case "executing":
        base = t("⚙️ 本机工作流调用执行中…", "⚙️ Running local workflow tool…");
        break;
      case "subagent":
        base = t("🧠 多核本地神经单元协同中…", "🧠 Multi-core local units active…");
        break;
      case "drafting":
        base = t("💚 本机免计费推理流式生成中…", "💚 Streaming local free generation…");
        break;
      case "completed":
        base = t("💚 本机算力推理完成（$0 云端消耗）！", "💚 Local inference complete ($0 cloud)!");
        break;
      case "failed":
        base = t("⏸ 本机模型响应中断", "⏸ Local model paused");
        break;
      case "cancelled":
        base = t("⏸ 已中断本机推理流", "⏸ Local inference cancelled");
        break;
    }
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

function renderPressureOverlays(pressure: ContextPressureLevel) {
  return (
    <>
      {(pressure === "sweat" || pressure === "critical") && (
        <g className="bm-crab-sweat-drop" data-testid="pixel-crab-sweat">
          <rect x="23" y="6" width="1.5" height="2.5" fill="#38bdf8" />
          <rect x="8" y="7" width="1.5" height="2" fill="#38bdf8" />
        </g>
      )}
      {pressure === "critical" && (
        <g data-testid="pixel-crab-warning">
          <rect x="14" y="1" width="4" height="4" fill="#facc15" />
          <rect x="15.5" y="1.8" width="1" height="1.5" fill="#181414" />
          <rect x="15.5" y="3.8" width="1" height="0.8" fill="#181414" />
        </g>
      )}
    </>
  );
}

function renderPhaseProps(pose: PixelCrabPose, accent: string, altAccent: string, isCosmicNebula: boolean) {
  return (
    <>
      {pose === "thinking" && (
        <g data-testid="pixel-prop-thinking">
          <circle cx="24" cy="5.5" r="0.9" fill={accent} className="bm-companion-twinkle" />
          <circle cx="27" cy="3.2" r="1.4" fill={isCosmicNebula ? "#e879f9" : altAccent} />
          <circle cx="5.2" cy="4.2" r="1" fill="#fde047" />
        </g>
      )}
      {pose === "reading" && (
        <g data-testid="pixel-prop-reading">
          <rect x="12" y="13.5" width="8" height="4.5" rx="0.8" fill="#0f172a" opacity="0.85" />
          <line x1="13.2" y1="15" x2="18.5" y2="15" stroke={accent} strokeWidth="0.9" />
          <line x1="13.2" y1="16.6" x2="17" y2="16.6" stroke={altAccent} strokeWidth="0.9" />
        </g>
      )}
      {pose === "searching" && (
        <g data-testid="pixel-prop-searching" className="bm-crab-radar-ping">
          <path d="M23.5 6.5 A4 4 0 0 1 27.5 10.5" fill="none" stroke={accent} strokeWidth="1.2" strokeLinecap="round" />
          <path d="M25.5 4.5 A6 6 0 0 1 29.5 11" fill="none" stroke={altAccent} strokeWidth="1" strokeLinecap="round" />
        </g>
      )}
      {pose === "executing" && (
        <g data-testid="pixel-prop-executing">
          <rect x="11" y="17.5" width="10" height="1.8" rx="0.8" fill={accent} className="bm-companion-pulse-opacity" />
          <circle cx="8" cy="11" r="1" fill="#facc15" className="bm-crab-claw-tap-l" />
          <circle cx="24" cy="11" r="1" fill={altAccent} className="bm-crab-claw-tap-r" />
        </g>
      )}
      {pose === "subagent" && (
        <g data-testid="pixel-prop-subagent">
          <circle cx="16" cy="2.6" r="1.1" fill={accent} />
        </g>
      )}
      {pose === "drafting" && (
        <g data-testid="pixel-prop-drafting" className="bm-crab-quill-write">
          <line x1="10.5" y1="18" x2="19.5" y2="18" stroke={accent} strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="21.5" cy="18" r="1" fill="#facc15" />
        </g>
      )}
      {pose === "completed" && (
        <g data-testid="pixel-prop-completed">
          <circle cx="6.5" cy="5.5" r="1.1" fill="#34d399" />
          <circle cx="26" cy="5" r="1.2" fill="#facc15" />
          <circle cx="25" cy="15.5" r="1" fill={accent} />
        </g>
      )}
      {(pose === "failed" || pose === "cancelled") && (
        <g data-testid="pixel-prop-paused">
          <rect x="24" y="4" width="1.2" height="3.5" fill="#94a3b8" />
          <rect x="26.2" y="4" width="1.2" height="3.5" fill="#94a3b8" />
        </g>
      )}
    </>
  );
}

export function PixelCrabCompanion({
  phase,
  live,
  effort,
  provider,
  providerLabel,
  modelLabel,
  usedTokens,
  contextWindow,
  elapsedLabel,
  compact = false,
}: PixelCrabCompanionProps) {
  const { t } = useUiPreferences();
  const pose = resolvePixelCrabPose(phase, live);
  const persona = resolveCompanionPersona({ provider, providerLabel, modelLabel });
  const contextPct = computeContextUsagePercent(usedTokens, contextWindow);
  const pressure = getContextPressureLevel(contextPct);
  const palette = getCrabPalette(pressure);
  const isCosmicNebula = effort === "xhigh" || effort === "max";
  const isNebulaStage = (isCosmicNebula || persona === "orchestrator") && (pose === "thinking" || live);
  const isPausedPose = pose === "failed" || pose === "cancelled";
  // The observed provider takes precedence over the model name or the picker label.
  const runningCharacter = live ? resolveRunningCharacter(providerLabel || provider || modelLabel, modelLabel, persona) : undefined;
  const characterPose: AgentArtPose = pose === "thinking" ? "think"
    : pose === "completed" ? "cheer"
    : isPausedPose ? "wait"
    : "focus";

  const bodyMotionClass =
    pressure === "critical"
      ? "bm-crab-danger-flash"
      : isPausedPose
        ? "bm-crab-paused"
        : pose === "completed"
          ? "bm-crab-celebrate"
          : persona === "claude"
            ? "bm-crab-bob"
            : "bm-companion-float";

  const eyeScanClass =
    pose === "reading" || pose === "searching" ? "bm-crab-scan-eyes" : "";

  const headline = companionActionHeadline(persona, pose, isCosmicNebula, pressure, contextPct, t);
  const effortTag = effort === "xhigh" ? "extra" : effort;

  return (
    <div
      className={`bm-pixel-crab-stage persona-${persona} ${isNebulaStage ? "is-nebula-stage" : ""} ${
        compact ? "is-compact" : ""
      } pressure-${pressure}`}
      data-testid="pixel-crab-companion"
      data-companion-persona={persona}
      data-crab-pose={pose}
      data-stage-theme={isNebulaStage ? "nebula" : "warm-dot"}
      data-context-pressure={pressure}
      data-context-pct={contextPct !== null ? String(contextPct) : ""}
    >
      <div className="bm-pixel-crab-layout">
        <div className="bm-pixel-crab-theater" aria-hidden="true">
          {runningCharacter ? (
            <AgentPetCharacter
              character={runningCharacter}
              pose={characterPose}
              effortForm={effort === "max" ? "xhigh" : effort ?? "default"}
            />
          ) : persona === "claude" ? (
            <svg
              width={compact ? 94 : 104}
              height={compact ? 64 : 71}
              viewBox="0 0 32 22"
              className="bm-pixel-svg"
              shapeRendering="crispEdges"
            >
              <rect x="9" y="19" width="14" height="1.5" fill="#000000" opacity="0.42" />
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
                <rect x="11" y="15" width="1.6" height="3" fill={palette.shade} />
                <rect x="13.4" y="15" width="1.6" height="3" fill={palette.shade} />
                <rect x="17" y="15" width="1.6" height="3" fill={palette.shade} />
                <rect x="19.4" y="15" width="1.6" height="3" fill={palette.shade} />
                <rect x="10" y="7" width="12" height="8" fill={palette.body} />
                <rect x="10" y="7" width="12" height="1" fill={palette.highlight} />
                <rect x="10" y="14" width="12" height="1" fill={palette.shade} />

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

                {pose === "thinking" && (
                  <g data-testid="pixel-prop-thinking">
                    <rect x="8" y="10" width="2" height="2" fill={palette.body} />
                    <rect x="22" y="10" width="2" height="2" fill={palette.body} />
                    <rect x="23" y="6" width="1" height="1" fill="#94a3b8" />
                    <rect x="25" y="4" width="2" height="2" fill="#cbd5e1" />
                    <rect x="28" y="1" width="3" height="3" fill={isCosmicNebula ? "#e879f9" : "#7dd3fc"} />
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

                {renderPressureOverlays(pressure)}
              </g>
            </svg>
          ) : persona === "antigravity" ? (
            <svg width={compact ? 94 : 104} height={compact ? 64 : 71} viewBox="0 0 32 22" className="bm-companion-svg">
              <ellipse cx="16" cy="18.6" rx="7.5" ry="1.4" fill="#38bdf8" opacity="0.28" />
              <ellipse cx="16" cy="18.6" rx="4.5" ry="0.8" fill="#a78bfa" opacity="0.55" className="bm-companion-pulse-opacity" />
              {pose === "subagent" && (
                <g className="bm-companion-float" data-testid="pixel-baby-crabs">
                  <path d="M5 13 L8 11 L7 14 Z" fill="#38bdf8" />
                  <path d="M27 13 L24 11 L25 14 Z" fill="#a78bfa" />
                </g>
              )}
              <g className={bodyMotionClass}>
                {/* Sleek Antigravity Zero-G Arch Wing */}
                <path
                  d="M16 4.2 L23.5 15.2 L19.6 15.2 L16 10.1 L12.4 15.2 L8.5 15.2 Z"
                  fill={pressure === "critical" ? "#fb7185" : "#38bdf8"}
                />
                <path d="M16 6.4 L19.8 14.4 L16 12.2 L12.2 14.4 Z" fill="#c084fc" opacity="0.88" />
                <circle cx="16" cy="11.2" r="1.4" fill="#f8fafc" className={eyeScanClass} />
                {renderPhaseProps(pose, "#38bdf8", "#a78bfa", isCosmicNebula)}
                {renderPressureOverlays(pressure)}
              </g>
            </svg>
          ) : persona === "orchestrator" ? (
            <svg width={compact ? 94 : 104} height={compact ? 64 : 71} viewBox="0 0 32 22" className="bm-companion-svg">
              <ellipse cx="16" cy="11" rx="11" ry="4.4" fill="none" stroke="#818cf8" strokeWidth="0.9" opacity="0.48" />
              {pose === "subagent" && (
                <g className="bm-companion-float" data-testid="pixel-baby-crabs">
                  <circle cx="5" cy="11" r="2.2" fill="#38bdf8" />
                  <circle cx="27" cy="11" r="2.2" fill="#f472b6" />
                </g>
              )}
              <g className={bodyMotionClass}>
                <polygon
                  points="16,4.5 21.5,11 16,17.5 10.5,11"
                  fill={pressure === "critical" ? "#fb7185" : "#818cf8"}
                />
                <circle cx="16" cy="11" r="2.2" fill="#fde047" className={eyeScanClass} />
                <g className="bm-companion-orbit">
                  <circle cx="9.5" cy="7.5" r="1.3" fill="#38bdf8" />
                  <circle cx="22.5" cy="14.5" r="1.3" fill="#f472b6" />
                </g>
                {renderPhaseProps(pose, "#a78bfa", "#facc15", isCosmicNebula)}
                {renderPressureOverlays(pressure)}
              </g>
            </svg>
          ) : persona === "gemini" ? (
            <svg width={compact ? 94 : 104} height={compact ? 64 : 71} viewBox="0 0 32 22" className="bm-companion-svg">
              <ellipse cx="16" cy="19" rx="6.5" ry="1.1" fill="#000" opacity="0.36" />
              {pose === "subagent" && (
                <g className="bm-companion-float" data-testid="pixel-baby-crabs">
                  <path d="M5.5 9.5 L6.4 11.4 L8.3 12.2 L6.4 13 L5.5 14.9 L4.6 13 L2.7 12.2 L4.6 11.4 Z" fill="#60a5fa" />
                  <path d="M26.5 9.5 L27.4 11.4 L29.3 12.2 L27.4 13 L26.5 14.9 L25.6 13 L23.7 12.2 L25.6 11.4 Z" fill="#f472b6" />
                </g>
              )}
              <g className={bodyMotionClass}>
                <path
                  d="M16 3.5 C16.7 8.4 18.6 10.3 23.5 11 C18.6 11.7 16.7 13.6 16 18.5 C15.3 13.6 13.4 11.7 8.5 11 C13.4 10.3 15.3 8.4 16 3.5 Z"
                  fill={pressure === "critical" ? "#fb7185" : "#60a5fa"}
                />
                <circle cx="16" cy="11" r="1.5" fill="#ffffff" className={eyeScanClass} />
                <circle cx="22.5" cy="5.5" r="1.2" fill="#f472b6" className="bm-companion-twinkle" />
                {renderPhaseProps(pose, "#60a5fa", "#f472b6", isCosmicNebula)}
                {renderPressureOverlays(pressure)}
              </g>
            </svg>
          ) : persona === "codex" ? (
            <svg width={compact ? 94 : 104} height={compact ? 64 : 71} viewBox="0 0 32 22" className="bm-companion-svg">
              <ellipse cx="16" cy="19" rx="7" ry="1.1" fill="#000" opacity="0.38" />
              {pose === "subagent" && (
                <g className="bm-companion-float" data-testid="pixel-baby-crabs">
                  <rect x="3" y="10" width="3.5" height="3.5" rx="0.8" fill="#38bdf8" />
                  <rect x="25.5" y="10" width="3.5" height="3.5" rx="0.8" fill="#34d399" />
                </g>
              )}
              <g className={bodyMotionClass}>
                <polygon
                  points="16,4 22,7.5 22,14.5 16,18 10,14.5 10,7.5"
                  fill="#0f172a"
                  stroke={pressure === "critical" ? "#fb7185" : "#34d399"}
                  strokeWidth="1.5"
                />
                <path d="M16.5 6.8 L13.4 11.5 L16 11.5 L15.2 15.2 L18.8 10.3 L16.2 10.3 Z" fill="#38bdf8" className={eyeScanClass} />
                {renderPhaseProps(pose, "#34d399", "#38bdf8", isCosmicNebula)}
                {renderPressureOverlays(pressure)}
              </g>
            </svg>
          ) : (
            <svg width={compact ? 94 : 104} height={compact ? 64 : 71} viewBox="0 0 32 22" className="bm-companion-svg">
              <ellipse cx="16" cy="19" rx="7" ry="1.1" fill="#000" opacity="0.38" />
              {pose === "subagent" && (
                <g className="bm-companion-float" data-testid="pixel-baby-crabs">
                  <circle cx="5.5" cy="11.5" r="1.8" fill="#34d399" />
                  <circle cx="26.5" cy="11.5" r="1.8" fill="#34d399" />
                </g>
              )}
              <g className={bodyMotionClass}>
                <rect x="10.5" y="5.5" width="11" height="11" rx="2.5" fill="#064e3b" stroke={pressure === "critical" ? "#fb7185" : "#34d399"} strokeWidth="1.3" />
                <rect x="13" y="8" width="6" height="6" rx="1.2" fill="#34d399" className={eyeScanClass} />
                <line x1="8.5" y1="8.5" x2="10.5" y2="8.5" stroke="#6ee7b7" strokeWidth="1" />
                <line x1="8.5" y1="13.5" x2="10.5" y2="13.5" stroke="#6ee7b7" strokeWidth="1" />
                <line x1="21.5" y1="8.5" x2="23.5" y2="8.5" stroke="#6ee7b7" strokeWidth="1" />
                <line x1="21.5" y1="13.5" x2="23.5" y2="13.5" stroke="#6ee7b7" strokeWidth="1" />
                {renderPhaseProps(pose, "#34d399", "#6ee7b7", isCosmicNebula)}
                {renderPressureOverlays(pressure)}
              </g>
            </svg>
          )}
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
              <span
                className="bm-pixel-crab-model-tag"
                title={
                  effortTag
                    ? modelLabel
                      ? `${effortTag} · ${modelLabel}`
                      : effortTag
                    : modelLabel
                }
              >
                {effortTag
                  ? modelLabel
                    ? compact
                      ? `${effortTag} · ${modelLabel}`
                      : `/effort ${effortTag} · ${modelLabel}`
                    : compact
                      ? effortTag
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
