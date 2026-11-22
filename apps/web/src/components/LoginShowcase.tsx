import { useEffect, useState } from "react";
import { LoginGlobe } from "./LoginGlobe";
import { useUiPreferences } from "../lib/ui-preferences";
import {
  ArrowUpRight,
  BriefcaseBusiness,
  Check,
  FileText,
  Pause,
  Play,
  Sparkles,
} from "lucide-react";
import { ProductMark } from "./ProductMark";

type Beat = 0 | 1 | 2 | 3;

const scenes = [
  {
    title: "让经历，成为你的优势。",
    subtitle: "梳理真实经历，打磨每一次表达。",
    icon: FileText,
    label: "简历创作",
    card: "从经历，到有说服力的表达",
    detail: "内容梳理 · 版式设计 · 版本管理",
    step: "整理经历",
    windowUrl: "betterme.studio/resume/rcs-platform",
    actionIdle: "AI 量化打磨",
    actionDone: "已采纳量化",
    primaryRow: "半导体 RCS 机器人调度平台 · C# / .NET 8",
    payoffRow: "新设备接入周期缩短 30% · 核心逻辑复用 40%",
    metricLabel: "ATS 说服力指数",
    metricBefore: "78",
    metricAfter: "94",
    metricUnit: "分",
    bars: [68, 46],
  },
  {
    title: "让下一步，更有方向。",
    subtitle: "把岗位、要求与自己的优势放在一起看。",
    icon: BriefcaseBusiness,
    label: "发现机会",
    card: "找到与你同频的下一站",
    detail: "岗位收藏 · 要求对照 · 求职记录",
    step: "对照岗位",
    windowUrl: "betterme.studio/atlas/shanghai-hub",
    actionIdle: "对照岗位要求",
    actionDone: "96% 核心同频",
    primaryRow: "智能制造软件架构师 · 上海 / 全球远程",
    payoffRow: "已对齐：分布式调度 · OpenIddict · S7/Modbus",
    metricLabel: "全球高匹配岗位",
    metricBefore: "08",
    metricAfter: "15",
    metricUnit: "个",
    bars: [74, 52],
  },
  {
    title: "你的目标，有一个搭档。",
    subtitle: "与 Agent 一起拆解任务，让每一步清晰可见。",
    icon: Sparkles,
    label: "Agent 协作",
    card: "你决定方向，Agent 协助推进",
    detail: "明确需求 · 工具协作 · 由你确认",
    step: "协作推进",
    windowUrl: "betterme.studio/agent/copilot-plan",
    actionIdle: "拆解推进计划",
    actionDone: "3 步已就绪",
    primaryRow: "目标：定位半导体自动化核心岗位并定制履历",
    payoffRow: "✓ 提炼项目量化证据 → ✓ 对齐 JD → ✓ 生成双语版",
    metricLabel: "多 Agent 协同耗时",
    metricBefore: "2.4",
    metricAfter: "1.1",
    metricUnit: "s",
    bars: [62, 48],
  },
];

const englishScenes = [
  {
    title: "Turn experience into your advantage.",
    subtitle: "Shape your real experience into a compelling story.",
    label: "Resume",
    card: "Experience, expressed with impact",
    detail: "Content · Layout · Versions",
    step: "Organize experience",
    windowUrl: "betterme.studio/resume/rcs-platform",
    actionIdle: "Quantify Impact",
    actionDone: "Impact Applied",
    primaryRow: "Semiconductor RCS Dispatch Platform · C# / .NET 8",
    payoffRow: "Onboarding cycle -30% · Core logic reuse +40%",
    metricLabel: "ATS Impact Score",
    metricBefore: "78",
    metricAfter: "94",
    metricUnit: "pt",
  },
  {
    title: "Give your next step direction.",
    subtitle: "Explore roles alongside your strengths and goals.",
    label: "Opportunities",
    card: "Find your next meaningful opportunity",
    detail: "Save roles · Compare requirements · Track progress",
    step: "Compare roles",
    windowUrl: "betterme.studio/atlas/global-hub",
    actionIdle: "Match Requirements",
    actionDone: "96% Aligned",
    primaryRow: "Robotics Systems Architect · Shanghai / Global",
    payoffRow: "Matched: Distributed RCS · OpenIddict · Modbus",
    metricLabel: "High-Fit Global Roles",
    metricBefore: "08",
    metricAfter: "15",
    metricUnit: "",
  },
  {
    title: "A partner for your ambitions.",
    subtitle: "Break down tasks together. Stay in control.",
    label: "Agent",
    card: "You lead. Your Agent supports.",
    detail: "Define goals · Use tools · Review decisions",
    step: "Work together",
    windowUrl: "betterme.studio/agent/copilot-plan",
    actionIdle: "Run Agent Plan",
    actionDone: "3 Steps Ready",
    primaryRow: "Goal: Tailor evidence & JD alignment for target role",
    payoffRow: "✓ Extract metrics → ✓ Align JD → ✓ Bilingual draft",
    metricLabel: "Agent Latency",
    metricBefore: "2.4",
    metricAfter: "1.1",
    metricUnit: "s",
  },
];

export function LoginShowcase() {
  const { t, locale } = useUiPreferences();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Stageshow 4-beat choreography clock:
  // Beat 0: finished still frame, cursor resting in margin
  // Beat 1: cursor travels to action pill (off label ink), hover highlight
  // Beat 2 (POSTER): click press + single-pill status morph + Collapse drop-in payoff + rolling Count + Connector to 3D satellite
  // Beat 3: payoff hold before smooth reset
  const [beat, setBeat] = useState<Beat>(2);

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (paused || reduced) {
      setBeat(2);
      return;
    }

    let cancelled = false;
    const timings: { beat: Beat; ms: number }[] = [
      { beat: 0, ms: 1100 },
      { beat: 1, ms: 950 },
      { beat: 2, ms: 2800 },
      { beat: 3, ms: 950 },
    ];
    let stepIdx = 0;
    let timer: ReturnType<typeof setTimeout>;

    const tick = () => {
      if (cancelled) return;
      const current = timings[stepIdx]!;
      setBeat(current.beat);
      stepIdx = (stepIdx + 1) % timings.length;
      timer = setTimeout(tick, current.ms);
    };

    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [paused, index]);

  const scene = { ...scenes[index]!, ...(locale === "en" ? englishScenes[index] : {}) };
  const Icon = scene.icon;
  const isPayoff = beat === 2 || beat === 3;
  const isHovering = beat === 1;

  return (
    <aside
      className={`login-showcase${paused ? " is-paused" : ""}`}
      aria-label={t("BetterMe 产品展示", "BetterMe product showcase")}
    >
      <div className="login-showcase-top">
        <span className="login-brand">
          <ProductMark size={30} /> BetterMe
          <span className="login-brand-tag">{t("工作室", "STUDIO")}</span>
        </span>
      </div>

      <div className="login-story">
        <div className="login-eyebrow">
          <span /> {t("立足全球 · 连接你的下一站", "GLOBAL REACH · YOUR NEXT CHAPTER")}
        </div>
        <h2>
          {t("世界很大，", "A world of possibility.")}
          <br />
          <span>{t("你的未来不设限。", "Your future, unbounded.")}</span>
        </h2>
        <p>
          {t(
            "以全球视野，发现属于你的职业可能。",
            "Discover your next career opportunity with a global perspective.",
          )}
        </p>
      </div>

      <LoginGlobe paused={paused} />

      {/* Stageshow 3D Choreographed Miniature Product Stage + Satellite */}
      <div className="login-scene ss-login-stage" key={index} data-beat={beat}>
        {/* Animated SVG Leader Connector between main stage window and 3D satellite chip */}
        <svg className="ss-stage-connector" viewBox="0 0 520 220" fill="none" aria-hidden="true">
          <path
            className="ss-connector-track"
            d="M 288 86 C 345 86, 355 34, 412 34"
            stroke="rgba(110, 231, 183, 0.2)"
            strokeWidth="1.2"
            strokeDasharray="3 4"
          />
          <path
            className="ss-connector-draw"
            data-active={isPayoff || undefined}
            d="M 288 86 C 345 86, 355 34, 412 34"
            stroke="#6ee7b7"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle
            className="ss-connector-dot"
            data-active={isPayoff || undefined}
            cx="412"
            cy="34"
            r="3.2"
            fill="#6ee7b7"
          />
        </svg>

        {/* 3D Satellite Pill (straddling the upper-right orbit edge, lifted in Z on payoff) */}
        <div className="login-scene-chip ss-satellite-chip" data-active={isPayoff || undefined}>
          <span className="login-tool-icon">
            <Icon size={15} />
          </span>
          <span>{scene.step}</span>
          <span className="ss-mark-cell" data-ready={isPayoff || undefined}>
            <i className="ss-mini-spinner" />
            <Check size={13} />
          </span>
        </div>

        {/* Main 3D Stageshow Product Window Card */}
        <button
          type="button"
          className={`login-floating-card ss-window-card${detailsOpen ? " is-open" : ""}`}
          onClick={() => setDetailsOpen((value) => !value)}
          aria-expanded={detailsOpen}
          data-beat={beat}
        >
          {/* Stageshow Window Chrome Header */}
          <div className="ss-window-chrome" aria-hidden="true">
            <div className="ss-traffic-dots">
              <i />
              <i />
              <i />
            </div>
            <div className="ss-window-url">{scene.windowUrl}</div>
            <span className="ss-window-live-dot" />
          </div>

          <div className="login-card-top">
            <span>
              <Icon size={15} /> {scene.label}
            </span>
            <ArrowUpRight size={15} />
          </div>

          <h3>{scene.card}</h3>
          <p>{scene.detail}</p>

          {/* Stageshow Live Interactive Workbench Body (replaces static wireframe lines) */}
          <div className="ss-workbench" aria-hidden="true">
            <div className="ss-workbench-row ss-workbench-row--primary">
              <span className="ss-row-title">{scene.primaryRow}</span>
              {/* Single-pill morphing action/status badge (examples/dark-hero pattern) */}
              <span
                className="ss-action-pill"
                data-hover={isHovering || undefined}
                data-ready={isPayoff || undefined}
              >
                <span className="ss-pill-mark" data-ready={isPayoff || undefined}>
                  <i className="ss-mini-spinner" />
                  <i className="ss-ready-dot" />
                </span>
                <span className="ss-pill-words">
                  <span className="ss-pill-word" data-on={!isPayoff || undefined}>
                    {scene.actionIdle}
                  </span>
                  <span className="ss-pill-word" data-on={isPayoff || undefined}>
                    {scene.actionDone}
                  </span>
                </span>
              </span>
            </div>

            {/* Smooth Collapse Drop-In Payoff Row */}
            <div className="ss-collapse" data-open={isPayoff || undefined}>
              <div className="ss-collapse-inner">
                <div className="ss-payoff-row">
                  <span className="ss-payoff-badge">AI</span>
                  <span className="ss-payoff-text">{scene.payoffRow}</span>
                </div>
              </div>
            </div>

            {/* Metric Roll Row + Varied Placeholder Filler Bars (per stageshow craft.md Restraint) */}
            <div className="ss-metric-footer">
              <div className="ss-filler-col">
                <i style={{ width: `${scene.bars[0]}%` }} />
                <i style={{ width: `${scene.bars[1]}%` }} />
              </div>
              <div className="ss-metric-box">
                <span className="ss-metric-label">{scene.metricLabel}</span>
                <span className="ss-metric-value">
                  <span className="ss-digit-reel" data-rolled={isPayoff || undefined}>
                    <span>{scene.metricBefore}</span>
                    <span>{scene.metricAfter}</span>
                  </span>
                  {scene.metricUnit && <small>{scene.metricUnit}</small>}
                </span>
              </div>
            </div>
          </div>

          {detailsOpen && (
            <div className="login-card-detail">
              <span className="login-detail-pulse" />{" "}
              {t("登录后，与 Agent 一起探索下一步", "Sign in to explore your next step with your Agent")}
            </div>
          )}

          {/* Stageshow Choreographed macOS Pointer Cursor (aims inside target but off label ink) */}
          <div className="ss-stage-cursor" data-beat={beat} aria-hidden="true">
            <span className="ss-cursor-ripple" />
            <svg width="18" height="22" viewBox="0 0 18 22" fill="none">
              <path
                d="M2.2 1.8L15.6 11.4L9.4 12.6L12.8 19.4L10.1 20.6L6.7 13.8L2.2 17.6V1.8Z"
                fill="#0b151e"
                stroke="#e6fff8"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </button>
      </div>

      <div className="login-showcase-bottom">
        <div className="login-scene-copy" aria-live="polite">
          <strong>{scene.title}</strong>
          <p>{scene.subtitle}</p>
        </div>
        <div className="login-scene-controls">
          <div className="login-scene-tabs" role="group" aria-label={t("切换产品场景", "Switch product scene")}>
            {scenes.map((item, i) => (
              <button
                key={item.label}
                type="button"
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
              >
                {t(item.label, englishScenes[i]!.label)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="login-motion-button"
            aria-label={
              paused
                ? t("播放展示动效", "Play showcase motion")
                : t("暂停展示动效", "Pause showcase motion")
            }
            aria-pressed={paused}
            onClick={() => setPaused((value) => !value)}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
        </div>
      </div>
    </aside>
  );
}
