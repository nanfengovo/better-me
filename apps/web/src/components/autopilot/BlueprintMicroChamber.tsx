import { memo } from "react";
import { Check, Minus } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { AgentKernelConfig } from "./AutopilotAgentSprites";
import type { NodeStageStatus } from "./autopilot-stage-projector";

export interface BlueprintMicroChamberProps {
  type: string;
  isSpotlight: boolean;
  code: string;
  agent: AgentKernelConfig;
  theme?: "light" | "dark";
  stageStatus?: NodeStageStatus;
  tagLabel?: string;
}

export const BlueprintMicroChamber = memo(function BlueprintMicroChamber({
  type,
  isSpotlight,
  code,
  agent,
  theme = "dark",
  stageStatus = "idle",
  tagLabel,
}: BlueprintMicroChamberProps) {
  const { t } = useUiPreferences();
  const isLight = theme === "light";
  const cPrimary = isLight ? (agent.id === "opus-5.5" ? "#B45309" : agent.primaryHex) : agent.primaryHex;
  const cSecondary = isLight ? (agent.id === "opus-5.5" ? "#0284C7" : agent.secondaryHex) : agent.secondaryHex;
  const animate = isSpotlight;

  const statusBorder =
    stageStatus === "verified"
      ? isLight
        ? "#10B981"
        : "rgba(52, 211, 153, 0.55)"
      : stageStatus === "attention"
        ? isLight
          ? "#D97706"
          : "rgba(251, 191, 36, 0.55)"
        : stageStatus === "ready" || isSpotlight
          ? cSecondary
          : "var(--ap-tone-23)";

  const statusBg =
    stageStatus === "verified"
      ? isLight
        ? "#ECFDF5"
        : "rgba(16, 185, 129, 0.16)"
      : stageStatus === "attention"
        ? isLight
          ? "#FFFBEB"
          : "rgba(245, 158, 11, 0.16)"
        : isSpotlight
          ? isLight
            ? "#E0F2FE"
            : `${cSecondary}22`
          : "var(--ap-tone-24)";

  const statusColor =
    stageStatus === "verified"
      ? isLight
        ? "#059669"
        : "#34D399"
      : stageStatus === "attention"
        ? isLight
          ? "#B45309"
          : "#FBBF24"
        : stageStatus === "ready" || isSpotlight
          ? isLight
            ? "#0284C7"
            : cSecondary
          : "var(--ap-tone-9)";

  return (
    <div
      style={{
        backgroundColor: isLight
          ? isSpotlight
            ? "#E6F1FC"
            : "#EDF3FA"
          : isSpotlight
            ? "#0E1A2C"
            : "#0D1420",
        boxShadow: isLight
          ? isSpotlight
            ? "inset 0 2px 6px -1px rgba(19, 124, 239, 0.16), 0 0 12px rgba(19, 124, 239, 0.14), 0 1px 0 rgba(255, 255, 255, 0.96)"
            : "inset 0 2px 5px -1px rgba(15, 23, 42, 0.10), inset 0 0 0 1px rgba(148, 163, 184, 0.16), 0 1px 0 rgba(255, 255, 255, 0.94)"
          : isSpotlight
            ? "inset 0 3px 10px rgba(4, 8, 18, 0.84), 0 0 14px rgba(60, 178, 217, 0.22), 0 1px 0 rgba(255, 255, 255, 0.14)"
            : "inset 0 3px 10px rgba(4, 8, 18, 0.78), inset 0 0 0 1px rgba(255, 255, 255, 0.04), 0 1px 0 rgba(255, 255, 255, 0.08)",
        border: isLight
          ? isSpotlight
            ? "1px solid rgba(19, 124, 239, 0.36)"
            : "1px solid rgba(203, 213, 225, 0.72)"
          : isSpotlight
            ? "1px solid rgba(60, 178, 217, 0.42)"
            : "1px solid rgba(255, 255, 255, 0.07)",
      }}
      className="studio-chamber relative w-full h-[50px] rounded-lg overflow-hidden flex items-center justify-between gap-1 px-2 py-1 transition-[border-color,opacity] duration-180"
    >
      {/* 蓝图点阵底纹 */}
      <div
        style={{
          backgroundImage: isLight
            ? "radial-gradient(rgba(100, 116, 139, 0.26) 0.75px, transparent 0.75px)"
            : "radial-gradient(rgba(56, 189, 248, 0.15) 0.75px, transparent 0.75px)",
          backgroundSize: "6px 6px",
        }}
        className="pointer-events-none absolute inset-0 opacity-70"
      />

      {/* 左侧独立图纸绘制区：严格与右侧标签/状态轨物理隔离，任何缩放比下绝不叠字 */}
      <div className="relative z-10 flex-1 min-w-0 h-full flex items-center overflow-hidden">
        {/* #01 hub: 中心 AGENT 编排核辐射四路总线 */}
        {type === "hub" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <line x1="54" y1="17" x2="18" y2="8" stroke={cSecondary} strokeWidth="1.1" strokeDasharray="2.5 2.5" style={animate ? { animation: "ap-dash-flow 1.5s linear infinite" } : undefined} />
            <line x1="54" y1="17" x2="18" y2="26" stroke={cSecondary} strokeWidth="1.1" strokeDasharray="2.5 2.5" style={animate ? { animation: "ap-dash-flow 1.5s linear infinite" } : undefined} />
            <line x1="54" y1="17" x2="90" y2="8" stroke={cPrimary} strokeWidth="1.1" strokeDasharray="2.5 2.5" style={animate ? { animation: "ap-dash-flow 1.5s linear infinite" } : undefined} />
            <line x1="54" y1="17" x2="90" y2="26" stroke={cSecondary} strokeWidth="1.1" strokeDasharray="2.5 2.5" style={animate ? { animation: "ap-dash-flow 1.5s linear infinite" } : undefined} />
            <rect x="4" y="4" width="18" height="8" rx="2" fill={"var(--ap-tone-1)"} stroke={cSecondary} strokeWidth="0.9" />
            <rect x="4" y="22" width="18" height="8" rx="2" fill={"var(--ap-tone-1)"} stroke={"var(--ap-tone-2)"} strokeWidth="0.9" />
            <rect x="37" y="10.5" width="34" height="13" rx="3" fill={"var(--ap-tone-3)"} stroke={cPrimary} strokeWidth="1.2" />
            <text x="54" y="19.2" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="6" fontFamily="monospace" fontWeight="bold">
              AGENT
            </text>
            <rect x="86" y="4" width="18" height="8" rx="2" fill={"var(--ap-tone-1)"} stroke={cPrimary} strokeWidth="0.9" />
            <rect x="86" y="22" width="18" height="8" rx="2" fill={"var(--ap-tone-1)"} stroke={cSecondary} strokeWidth="0.9" />
          </svg>
        )}

        {/* #02 bars: 多源公开卡片汇聚 -> SimHash 语义去重漏斗 */}
        {type === "bars" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="4" y="6" width="26" height="4.5" rx="1.5" fill={cSecondary} opacity="0.85" />
            <rect x="4" y="14.8" width="32" height="4.5" rx="1.5" fill={cPrimary} opacity="0.9" />
            <rect x="4" y="23.5" width="22" height="4.5" rx="1.5" fill={"var(--ap-tone-2)"} />
            <path d="M38 8.5L54 17M38 17H54M38 25.5L54 17" stroke={cSecondary} strokeWidth="1" strokeDasharray="2 2" style={animate ? { animation: "ap-dash-flow 1.4s linear infinite" } : undefined} />
            <polygon points="54,9 66,13 66,21 54,25" fill={"var(--ap-tone-10)"} stroke={cPrimary} strokeWidth="1" />
            <line x1="66" y1="17" x2="77" y2="17" stroke={cSecondary} strokeWidth="1.2" />
            <rect x="77" y="11" width="27" height="12" rx="2.5" fill={"var(--ap-tone-3)"} stroke={cSecondary} strokeWidth="1" />
            <text x="90.5" y="19" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="5.5" fontFamily="monospace" fontWeight="bold">
              HASH
            </text>
          </svg>
        )}

        {/* #03 & #12 bridge: 只读采集桥 (CARD->RO) / 独立复核桥 (DRAFT->AUDIT) */}
        {type === "bridge" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="4" y="10.5" width="33" height="13" rx="3" fill={"var(--ap-tone-5)"} stroke={cSecondary} strokeWidth="1" />
            <text x="20.5" y="19" textAnchor="middle" fill={"var(--ap-tone-6)"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              {code === "12" ? "DRAFT" : "CARD"}
            </text>
            <line x1="37" y1="14.5" x2="67" y2="14.5" stroke={cPrimary} strokeWidth="1" />
            <line
              x1="37"
              y1="19.5"
              x2="67"
              y2="19.5"
              stroke={cSecondary}
              strokeWidth="1.1"
              strokeDasharray="2.5 2.5"
              style={animate ? { animation: "ap-dash-flow 1.2s linear infinite" } : undefined}
            />
            <circle cx="52" cy="17" r="3.2" fill={"var(--ap-tone-1)"} stroke={cPrimary} strokeWidth="0.9" />
            <rect x="67" y="10.5" width="37" height="13" rx="3" fill={"var(--ap-tone-7)"} stroke={cPrimary} strokeWidth="1" />
            <text x="85.5" y="19" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              {code === "12" ? "AUDIT" : "R-ONLY"}
            </text>
          </svg>
        )}

        {/* #04 tree3: 官方 Careers / ATS 三路适配器直连拓扑 */}
        {type === "tree3" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="4" y="11" width="28" height="12" rx="2.5" fill={"var(--ap-tone-3)"} stroke={cPrimary} strokeWidth="1.1" />
            <text x="18" y="19" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="6" fontFamily="monospace" fontWeight="bold">
              ATS
            </text>
            <path d="M32 17H46M46 7V27M46 7H62M46 17H62M46 27H62" stroke={cSecondary} strokeWidth="1" strokeDasharray="2 1.5" style={animate ? { animation: "ap-dash-flow 1.5s linear infinite" } : undefined} />
            <rect x="62" y="3.5" width="38" height="7" rx="2" fill={"var(--ap-tone-1)"} stroke={cSecondary} strokeWidth="0.9" />
            <text x="81" y="8.8" textAnchor="middle" fill={"var(--ap-tone-6)"} fontSize="5" fontFamily="monospace">GH / LV</text>
            <rect x="62" y="13.5" width="38" height="7" rx="2" fill={"var(--ap-tone-1)"} stroke={cPrimary} strokeWidth="0.9" />
            <text x="81" y="18.8" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="5" fontFamily="monospace">SR / WD</text>
            <rect x="62" y="23.5" width="38" height="7" rx="2" fill={"var(--ap-tone-1)"} stroke={"var(--ap-tone-2)"} strokeWidth="0.9" />
            <text x="81" y="28.8" textAnchor="middle" fill={"var(--ap-tone-6)"} fontSize="5" fontFamily="monospace">CAREERS</text>
          </svg>
        )}

        {/* #05 dotmatrix: 外企研发中心与 Remote/Hybrid 矩阵 */}
        {type === "dotmatrix" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            {Array.from({ length: 21 }).map((_, i) => {
              const col = i % 7;
              const row = Math.floor(i / 7);
              const active = i === 2 || i === 8 || i === 11 || i === 18;
              return (
                <circle
                  key={i}
                  cx={10 + col * 14}
                  cy={7 + row * 10}
                  r={active ? 2.4 : 1.2}
                  fill={active ? (i % 2 === 0 ? (isLight ? "#D97706" : cPrimary) : (isLight ? "#0284C7" : cSecondary)) : ("var(--ap-tone-15)")}
                  style={active && animate ? { animation: `ap-led-ping ${1.2 + (i % 3) * 0.4}s ease-in-out infinite alternate` } : undefined}
                />
              );
            })}
            <path d="M38 7L24 17L66 17L66 27" stroke={cSecondary} strokeWidth="0.85" strokeDasharray="2 2" opacity="0.7" />
          </svg>
        )}

        {/* #06 guard: 零宽字符与隐藏注入剥离防火墙盾牌 */}
        {type === "guard" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <path d="M4 11H28M4 17H25M4 23H28" stroke="#F43F5E" strokeWidth="1.1" strokeDasharray="2 2" opacity="0.75" />
            <line x1="31" y1="5" x2="31" y2="29" stroke={cPrimary} strokeWidth="1.2" strokeDasharray="2 1.5" />
            <path
              d="M48 5L60 9.5V17.5C60 23.8 54.8 28.2 48 30C41.2 28.2 36 23.8 36 17.5V9.5L48 5Z"
              fill={isLight ? `${cPrimary}18` : `${cPrimary}26`}
              stroke={cPrimary}
              strokeWidth="1.2"
            />
            <path d="M44 17.2L46.8 20L52.5 14.2" stroke={isLight ? "#059669" : "#34D399"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            <line x1="63" y1="17" x2="77" y2="17" stroke={cSecondary} strokeWidth="1.2" style={animate ? { animation: "ap-dash-flow 1.2s linear infinite" } : undefined} strokeDasharray="3 2" />
            <rect x="77" y="11.5" width="27" height="11" rx="2.5" fill={"var(--ap-tone-10)"} stroke={cSecondary} strokeWidth="1" />
            <text x="90.5" y="18.8" textAnchor="middle" fill={isLight ? "#0284C7" : cSecondary} fontSize="5.4" fontFamily="monospace" fontWeight="bold">
              CLEAN
            </text>
          </svg>
        )}

        {/* #07 splitbars: JD 原句权重解构（硬门槛 / 核心职责 / 隐性信号） */}
        {type === "splitbars" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="4" y="9" width="20" height="16" rx="2.5" fill={"var(--ap-tone-3)"} stroke={cSecondary} strokeWidth="1" />
            <text x="14" y="19" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">JD</text>
            <path d="M24 17L36 8M24 17H36M24 17L36 26" stroke={cSecondary} strokeWidth="1" />
            <rect x="38" y="5.5" width="64" height="5" rx="1.8" fill={"var(--ap-tone-22)"} />
            <rect x="38" y="5.5" width="52" height="5" rx="1.8" fill={cPrimary} />
            <rect x="38" y="14.5" width="64" height="5" rx="1.8" fill={"var(--ap-tone-22)"} />
            <rect x="38" y="14.5" width="42" height="5" rx="1.8" fill={cSecondary} />
            <rect x="38" y="23.5" width="64" height="5" rx="1.8" fill={"var(--ap-tone-22)"} />
            <rect x="38" y="23.5" width="28" height="5" rx="1.8" fill="#10B981" />
          </svg>
        )}

        {/* #08 spectrum: JD 要求 <-> 本地 FactBase 双部图实证对齐 */}
        {type === "spectrum" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <circle cx="12" cy="8" r="3" fill={cSecondary} />
            <circle cx="12" cy="17" r="3" fill={cSecondary} />
            <circle cx="12" cy="26" r="3" fill={"var(--ap-tone-2)"} />
            <path d="M16 8C34 8 38 9 54 9" stroke={cSecondary} strokeWidth="1.1" />
            <path d="M16 17C34 17 38 17 54 17" stroke="#10B981" strokeWidth="1.2" strokeDasharray="3 2" style={animate ? { animation: "ap-dash-flow 1.3s linear infinite" } : undefined} />
            <path d="M16 26C32 26 38 25 54 25" stroke={cPrimary} strokeWidth="1" strokeDasharray="1.5 2" opacity="0.75" />
            <rect x="55" y="5" width="47" height="24" rx="3" fill={"var(--ap-tone-1)"} stroke="#10B981" strokeWidth="1" />
            <text x="78.5" y="15" textAnchor="middle" fill={isLight ? "#059669" : "#34D399"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              FACTBASE
            </text>
            <text x="78.5" y="23.5" textAnchor="middle" fill={"var(--ap-tone-6)"} fontSize="5.2" fontFamily="monospace">
              {t("实证锚定", "Grounded")}
            </text>
          </svg>
        )}

        {/* #09 tiers: 顾问回执 + 人工三级分层金字塔 */}
        {type === "tiers" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="14" y="5" width="32" height="6" rx="2" fill={cPrimary} />
            <rect x="8" y="14" width="44" height="6" rx="2" fill={cSecondary} opacity="0.9" />
            <rect x="4" y="23" width="52" height="6" rx="2" fill={"var(--ap-tone-2)"} opacity="0.75" />
            <text x="64" y="14.5" fill={"var(--ap-tone-4)"} fontSize="6" fontFamily="monospace" fontWeight="bold">
              {t("人工分层", "Triage")}
            </text>
            <text x="64" y="24" fill={"var(--ap-tone-6)"} fontSize="5.4" fontFamily="monospace">
              {t("凭回执定级", "Receipt-led")}
            </text>
          </svg>
        )}

        {/* #10 radar: 企业发布主体与原始链接五边形溯源雷达 */}
        {type === "radar" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <polygon
              points="20,3 34,12 29,29 11,29 6,12"
              fill={isLight ? `${cSecondary}14` : `${cSecondary}20`}
              stroke={cSecondary}
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <polygon
              points="20,8 29,14 26,25 14,25 11,14"
              fill={isLight ? `${cPrimary}18` : `${cPrimary}28`}
              stroke={cPrimary}
              strokeWidth="0.9"
            />
            <g style={animate ? { transformOrigin: "20px 16px", animation: "ap-radar-sweep 2.8s linear infinite" } : undefined}>
              <line x1="20" y1="16" x2="33" y2="16" stroke={"var(--ap-tone-12)"} strokeWidth="1.4" strokeLinecap="round" />
            </g>
            <circle cx="26" cy="11" r="2" fill={"var(--ap-tone-14)"} style={animate ? { animation: "ap-led-ping 1.4s ease-in-out infinite" } : undefined} />
            <text x="41" y="14.5" fill={"var(--ap-tone-6)"} fontSize="5.8" fontFamily="monospace" fontWeight="600">
              {t("来源与发布方", "Origin audit")}
            </text>
            <text x="41" y="24.5" fill={isLight ? "#0284C7" : cSecondary} fontSize="6" fontFamily="monospace" fontWeight="bold">
              {t("核对原始链接", "Verify URL")}
            </text>
          </svg>
        )}

        {/* #11 diff: old -> new 结构化简历润色对比条 */}
        {type === "diff" && (
          <div className="w-full space-y-1.5 font-mono text-[7.5px] pr-1">
            <div className="flex items-center gap-1">
              <span className={`w-5 shrink-0 ${isLight ? "text-slate-600 font-bold" : "text-slate-500"}`}>old</span>
              <div className={`h-2 w-11 rounded-xs shrink-0 ${isLight ? "bg-slate-300" : "bg-slate-700/80"}`} />
              <div className={`h-2 w-7 rounded-xs shrink-0 ${isLight ? "bg-rose-100 border border-rose-300" : "bg-rose-500/45 border border-rose-400/50"}`} />
            </div>
            <div className="flex items-center gap-1">
              <span style={{ color: cSecondary }} className="font-bold w-5 shrink-0">
                new
              </span>
              <div className="relative h-2 w-10 rounded-xs overflow-hidden shrink-0" style={{ backgroundColor: cSecondary }}>
                {animate && (
                  <div
                    className="absolute inset-0 bg-gradient-to-r from-transparent via-white/50 to-transparent"
                    style={{ animation: "ap-shimmer-slide 1.8s ease-in-out infinite" }}
                  />
                )}
              </div>
              <div className="relative h-2 w-12 rounded-xs overflow-hidden shrink-0" style={{ backgroundColor: cPrimary }}>
                {animate && (
                  <div
                    className="absolute inset-0 bg-gradient-to-r from-transparent via-white/50 to-transparent"
                    style={{ animation: "ap-shimmer-slide 1.8s ease-in-out infinite 0.4s" }}
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* #13 docscan: A4 单页激光扫描与 ATS 版式核验 */}
        {type === "docscan" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="5" y="3" width="21" height="28" rx="2" fill={"var(--ap-tone-8)"} stroke={cSecondary} strokeWidth="1.1" />
            <line x1="9" y1="8.5" x2="22" y2="8.5" stroke={cSecondary} strokeWidth="1.2" />
            <line x1="9" y1="13.5" x2="20" y2="13.5" stroke={"var(--ap-tone-9)"} strokeWidth="1" />
            <line x1="9" y1="18.5" x2="22" y2="18.5" stroke={cPrimary} strokeWidth="1.2" />
            <line x1="9" y1="23.5" x2="18" y2="23.5" stroke={"var(--ap-tone-9)"} strokeWidth="1" />
            {animate && (
              <g style={{ animation: "ap-laser-scan 2.2s ease-in-out infinite alternate" }}>
                <line x1="4" y1="5" x2="27" y2="5" stroke="#06B6D4" strokeWidth="1.4" strokeLinecap="round" />
              </g>
            )}
            <path d="M28 17H45" stroke={cSecondary} strokeWidth="1" strokeDasharray="2 2" style={animate ? { animation: "ap-dash-flow 1.2s linear infinite" } : undefined} />
            <rect x="45" y="6.5" width="58" height="21" rx="3" fill={"var(--ap-tone-10)"} stroke={cSecondary} strokeWidth="1" />
            <text x="74" y="15.2" textAnchor="middle" fill={"var(--ap-tone-11)"} fontSize="6" fontFamily="monospace">
              1 page · A4
            </text>
            <text x="74" y="23.8" textAnchor="middle" fill={isLight ? "#0284C7" : cSecondary} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              {t("ATS 版式核验", "ATS layout")}
            </text>
          </svg>
        )}

        {/* #14 stack: 所投即所存 · 不可变 Markdown 材料快照叠片 */}
        {type === "stack" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="12" y="4" width="26" height="19" rx="2.5" fill={"var(--ap-tone-1)"} stroke={"var(--ap-tone-2)"} strokeWidth="0.9" />
            <rect x="8" y="8" width="26" height="19" rx="2.5" fill={"var(--ap-tone-5)"} stroke={cSecondary} strokeWidth="0.95" />
            <rect x="4" y="12" width="26" height="19" rx="2.5" fill={"var(--ap-tone-3)"} stroke={cPrimary} strokeWidth="1.1" />
            <line x1="8" y1="17.5" x2="25" y2="17.5" stroke={cSecondary} strokeWidth="1.1" />
            <line x1="8" y1="22" x2="21" y2="22" stroke={"var(--ap-tone-9)"} strokeWidth="1" />
            <text x="45" y="15" fill={"var(--ap-tone-4)"} fontSize="6" fontFamily="monospace" fontWeight="bold">
              SNAPSHOT
            </text>
            <text x="45" y="24.5" fill={isLight ? "#0284C7" : cSecondary} fontSize="5.5" fontFamily="monospace">
              {t("不可变封存", "Immutable")}
            </text>
          </svg>
        )}

        {/* #15 handover: 最后一公里人工确认交接键帽 */}
        {type === "handover" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <line x1="4" y1="17" x2="36" y2="17" stroke={cSecondary} strokeWidth="1.2" strokeDasharray="3 2" style={animate ? { animation: "ap-dash-flow 1.3s linear infinite" } : undefined} />
            <polygon points="34,13.5 40,17 34,20.5" fill={cSecondary} />
            <rect x="43" y="8" width="59" height="18" rx="4" fill={"var(--ap-tone-7)"} stroke={cPrimary} strokeWidth="1.2" />
            <rect x="45.5" y="10" width="54" height="13.5" rx="2.5" fill={"var(--ap-tone-3)"} stroke={cPrimary} strokeWidth="0.7" opacity="0.85" />
            <text x="72.5" y="19" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              {t("本人确认投递", "HUMAN SUBMIT")}
            </text>
          </svg>
        )}

        {/* #16 wave: 收藏 -> 投递 -> 面试 -> Offer 四阶轨迹跃迁 */}
        {type === "wave" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <path d="M10 25 C 28 25, 32 19, 44 19 C 56 19, 62 12, 74 12 C 84 12, 88 7, 98 7" fill="none" stroke={cSecondary} strokeWidth="1.3" />
            <circle cx="10" cy="25" r="2.8" fill={"var(--ap-tone-2)"} />
            <circle cx="44" cy="19" r="2.8" fill={cSecondary} />
            <circle cx="74" cy="12" r="2.8" fill={cPrimary} />
            <circle cx="98" cy="7" r="3.2" fill="#10B981" style={animate ? { animation: "ap-led-ping 1.4s ease-in-out infinite" } : undefined} />
            <text x="45" y="29.5" fill={"var(--ap-tone-6)"} fontSize="5.4" fontFamily="monospace">
              S → A → I → Offer
            </text>
          </svg>
        )}

        {/* #17 qa: 深挖追问 Q? ⇄ 真实项目防守 A! */}
        {type === "qa" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="4" y="6" width="34" height="12" rx="3" fill={"var(--ap-tone-5)"} stroke={cPrimary} strokeWidth="1" />
            <text x="21" y="14" textAnchor="middle" fill={"var(--ap-tone-4)"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              Q: WHY?
            </text>
            <path d="M40 12H58L58 22H65" fill="none" stroke={cSecondary} strokeWidth="1.1" strokeDasharray="2 2" style={animate ? { animation: "ap-dash-flow 1.3s linear infinite" } : undefined} />
            <rect x="65" y="16" width="39" height="12" rx="3" fill={"var(--ap-tone-10)"} stroke="#10B981" strokeWidth="1.1" />
            <text x="84.5" y="24" textAnchor="middle" fill={isLight ? "#059669" : "#34D399"} fontSize="5.8" fontFamily="monospace" fontWeight="bold">
              A: PROOF
            </text>
          </svg>
        )}

        {/* #18 star: S-T-A-R 四节点紧凑叙事链 */}
        {type === "star" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            {["S", "T", "A", "R"].map((letter, idx) => (
              <g key={letter}>
                {idx < 3 && (
                  <line
                    x1={19 + idx * 26}
                    y1="17"
                    x2={30 + idx * 26}
                    y2="17"
                    stroke={cSecondary}
                    strokeWidth="1.1"
                    strokeDasharray="2 2"
                    style={animate ? { animation: "ap-dash-flow 1.4s linear infinite" } : undefined}
                  />
                )}
                <rect
                  x={4 + idx * 26}
                  y="9.5"
                  width="15"
                  height="15"
                  rx="3"
                  fill={"var(--ap-tone-16)"}
                  stroke={idx === 2 ? cPrimary : cSecondary}
                  strokeWidth="1.1"
                />
                <text
                  x={11.5 + idx * 26}
                  y="19.5"
                  textAnchor="middle"
                  fill={"var(--ap-tone-4)"}
                  fontSize="6.8"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  {letter}
                </text>
              </g>
            ))}
          </svg>
        )}

        {/* #19 wagebars: 税后扣租净时薪 + 7级个税柱状图 */}
        {type === "wagebars" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <rect x="4" y="18" width="7.5" height="12" rx="1.5" fill={"var(--ap-tone-2)"} />
            <rect x="14.5" y="12" width="7.5" height="18" rx="1.5" fill={isLight ? "#0284C7" : cSecondary} />
            <rect x="25" y="5" width="7.5" height="25" rx="1.5" fill={isLight ? "#D97706" : cPrimary} />
            <rect x="35.5" y="9" width="7.5" height="21" rx="1.5" fill="#10B981" />
            <text x="48" y="15" fill={isLight ? "#B45309" : cPrimary} fontSize="6.5" fontFamily="monospace" fontWeight="bold">
              {t("税后净时薪", "Net / hr")}
            </text>
            <text x="48" y="24.5" fill={"var(--ap-tone-6)"} fontSize="5.6" fontFamily="monospace" fontWeight="600">
              {t("7级个税模型", "7-tier IIT")}
            </text>
          </svg>
        )}

        {/* #20 polygon: 受控沙箱五边形 + QuickJS */}
        {type === "polygon" && (
          <svg viewBox="0 0 108 34" preserveAspectRatio="xMinYMid meet" className="w-full h-8">
            <g style={animate ? { transformOrigin: "19px 17px", animation: "ap-spin-slow 10s linear infinite" } : undefined}>
              <polygon
                points="19,4 32,11 28,28 10,28 6,11"
                fill={"var(--ap-tone-17)"}
                stroke={"var(--ap-tone-18)"}
                strokeWidth="1.2"
              />
              <circle cx="19" cy="4" r="2" fill={"var(--ap-tone-12)"} />
              <circle cx="32" cy="11" r="2" fill={"var(--ap-tone-19)"} />
            </g>
            <text x="39" y="14.5" fill={"var(--ap-tone-20)"} fontSize="6.2" fontFamily="monospace" fontWeight="bold">
              QuickJS · 2x2
            </text>
            <text x="39" y="24.5" fill={"var(--ap-tone-21)"} fontSize="5.6" fontFamily="monospace" fontWeight="600">
              {t("受审微应用舱", "Micro-apps")}
            </text>
          </svg>
        )}
      </div>

      {/* 右侧独立状态与域标签竖轨：上下分置，绝不压盖左侧蓝图 */}
      <div className="studio-chamber-rail relative z-10 shrink-0 h-full flex flex-col items-end justify-between py-[1px]">
        {tagLabel ? (
          <span
            className={`studio-chamber-tag pointer-events-none text-[6.8px] leading-none font-mono font-bold uppercase tracking-wider px-1 py-[2px] rounded whitespace-nowrap ${
              isLight
                ? "text-slate-500 bg-white/85 border border-slate-200/80"
                : "text-slate-400 bg-black/40 border border-white/8"
            }`}
          >
            {tagLabel}
          </span>
        ) : (
          <span className="studio-chamber-tag" />
        )}

        <div
          data-stage-status={stageStatus}
          style={{
            borderColor: statusBorder,
            backgroundColor: statusBg,
            color: statusColor,
            boxShadow: isSpotlight ? `0 0 10px ${cSecondary}55` : "none",
          }}
          className="studio-chamber-status w-[16px] h-[16px] rounded-[5px] flex items-center justify-center border shrink-0 transition-[border-color,opacity,transform] duration-150"
        >
          {stageStatus === "verified" ? (
            <Check className="w-2.5 h-2.5 stroke-[2.8]" />
          ) : stageStatus === "attention" ? (
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          ) : stageStatus === "ready" ? (
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
          ) : (
            <Minus className="w-2.5 h-2.5 opacity-55" />
          )}
        </div>
      </div>
    </div>
  );
});
