import { useMemo, useRef, type WheelEvent } from "react";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import { useUiPreferences } from "../../lib/ui-preferences";
import { desktopIcons, type DesktopPage } from "./DesktopDock";

const DEFAULT_STAGE_FALLBACKS: readonly DesktopPage[] = ["home", "resume", "agent", "opportunities"];
const VALID_STAGE_PAGES = new Set<DesktopPage>([
  "home",
  "resume",
  "agent",
  "opportunities",
  "growth",
  "resources",
  "atlas",
  "autopilot",
]);

type TranslateFn = (zh: string, en: string) => string;

export function getStageWindowTitle(
  page: DesktopPage,
  t: TranslateFn,
  telemetry?: DesktopLiveTelemetry,
): string {
  switch (page) {
    case "home":
      return telemetry?.displayName
        ? t(`今日中枢 — ${telemetry.displayName}`, `Today Hub — ${telemetry.displayName}`)
        : t("今日中枢 — 目标与连续性", "Today Hub — Continuity");
    case "resume":
      return telemetry?.resumeName
        ? t(`简历工作室 — ${telemetry.resumeName}`, `Resume Studio — ${telemetry.resumeName}`)
        : t("简历工作室 — A4 · ATS 精排", "Resume Studio — A4 · ATS");
    case "agent":
      return telemetry?.targetRole
        ? t(`AI 顾问 — ${telemetry.targetRole}`, `AI Coach — ${telemetry.targetRole}`)
        : t("AI 顾问 — 模拟面试与策略", "AI Coach — Mock Interview");
    case "growth":
      return t("成长工坊 — 隔时复测与训练", "Growth Studio — Retest & Drills");
    case "opportunities":
      return telemetry && telemetry.opportunityCount > 0
        ? t(`机会与投递 — ${telemetry.opportunityCount} 个岗位`, `Opportunities — ${telemetry.opportunityCount} Jobs`)
        : t("机会与投递 — 岗位匹配漏斗", "Opportunities — Funnel");
    case "atlas":
      return t("岗位地图 — 城市空间探索", "Job Atlas — Spatial Map");
    case "autopilot":
      return telemetry
        ? t(`自动化工坊 — FactBase ${telemetry.factBulletCount}`, `Autopilot — FactBase ${telemetry.factBulletCount}`)
        : t("自动化工坊 — 20-Node 编排", "Autopilot — 20-Node DAG");
    case "resources":
    default:
      return t("资料与取证 — 个人证据库", "Evidence Hub — Personal Sources");
  }
}

function StageMiniCanvas({
  page,
  theme,
  telemetry,
}: {
  page: DesktopPage;
  theme: "light" | "dark";
  telemetry?: DesktopLiveTelemetry;
}) {
  const { t } = useUiPreferences();

  switch (page) {
    case "home": {
      const displayName = telemetry?.displayName || t("今日中枢", "Today Hub");
      const scoreText = telemetry ? `${telemetry.readinessScore}` : "—";
      const kpis = [
        { val: telemetry ? `${telemetry.experienceCount}` : "—", label: t("经历", "Exp"), tone: "cyan" },
        { val: telemetry ? `${telemetry.verifiedRatio}%` : "—", label: t("核验", "Ver"), tone: "emerald" },
        { val: telemetry ? `${telemetry.opportunityCount}` : "—", label: t("岗位", "Jobs"), tone: "indigo" },
        { val: telemetry ? `${telemetry.pendingCount}` : "—", label: t("待办", "Due"), tone: "amber" },
      ] as const;
      return (
        <div className="os-stage-mini-canvas is-home">
          <div className="os-stage-home-hero">
            <div className="os-stage-home-copy">
              <span className="os-stage-mini-title is-on-dark">{displayName}</span>
              <span className="os-stage-mini-sub is-on-dark">
                {telemetry?.targetRole || t("目标与连续性状态", "Continuity readiness")}
              </span>
            </div>
            <span className="os-stage-readiness-ring">
              <span>{scoreText}</span>
            </span>
          </div>
          <div className="os-stage-home-kpis">
            {kpis.map((item) => (
              <div key={item.label} className={`os-stage-kpi-tile is-${item.tone}`}>
                <strong className="os-stage-kpi-val">{item.val}</strong>
                <span className="os-stage-kpi-lbl">{item.label}</span>
              </div>
            ))}
          </div>
          <div className="os-stage-queue-bar">
            <i className="os-stage-queue-dot" />
            <span className="os-stage-mini-text">
              {telemetry && telemetry.pendingCount > 0
                ? t(`待续接队列 · ${telemetry.pendingCount} 项`, `Queue · ${telemetry.pendingCount} pending`)
                : t("今日队列已同步", "Daily queue synced")}
            </span>
          </div>
        </div>
      );
    }

    case "resume": {
      const resumeName = telemetry?.resumeName || t("我的简历", "My resume");
      const topCompany = telemetry?.topCompany || t("核心工作经历", "Primary experience");
      const expSummary = telemetry
        ? t(`${telemetry.experienceCount} 段经历 · ${telemetry.factBulletCount} 要点`, `${telemetry.experienceCount} exp · ${telemetry.factBulletCount} facts`)
        : t("事实底稿编辑", "FactBase editor");
      return (
        <div className="os-stage-mini-canvas is-resume">
          <div className="os-stage-resume-editor">
            <div className="os-stage-resume-ed-head">
              <span className="os-stage-mini-title">{resumeName}</span>
              <span className="os-stage-mini-chip">ATS</span>
            </div>
            <div className="os-stage-resume-ed-card">
              <span className="os-stage-mini-text">{topCompany}</span>
              <span className="os-stage-mini-sub">{expSummary}</span>
              <span className="os-stage-mini-bar" style={{ width: "86%" }} />
              <span className="os-stage-mini-bar is-muted" style={{ width: "68%" }} />
            </div>
            <div className="os-stage-resume-ed-card is-compact">
              <span className="os-stage-mini-bar" style={{ width: "74%" }} />
              <span className="os-stage-mini-bar is-muted" style={{ width: "54%" }} />
            </div>
          </div>
          <div className="os-stage-resume-paper-col">
            <div className="os-stage-a4-sheet">
              <div className="os-stage-a4-head">
                <div className="os-stage-a4-id">
                  <span className="os-stage-a4-name-txt">{telemetry?.displayName || resumeName}</span>
                  <span className="os-stage-a4-role" />
                </div>
                <span className="os-stage-a4-score" />
              </div>
              <span className="os-stage-a4-divider" />
              <div className="os-stage-a4-sec">
                <span className="os-stage-a4-sec-title" />
                <span className="os-stage-a4-line" style={{ width: "94%" }} />
                <span className="os-stage-a4-line" style={{ width: "80%" }} />
              </div>
              <div className="os-stage-a4-sec">
                <span className="os-stage-a4-sec-title is-short" />
                <span className="os-stage-a4-line" style={{ width: "88%" }} />
                <span className="os-stage-a4-line" style={{ width: "68%" }} />
              </div>
            </div>
            <div className="os-stage-resume-pillbar">
              <i />
              <i className="is-accent" />
              <i />
            </div>
          </div>
        </div>
      );
    }

    case "agent": {
      const modelTag = telemetry?.configuredModel || telemetry?.configuredProvider || t("模型就绪", "Model ready");
      const roleNote = telemetry?.targetRole || t("模拟面试与岗位策略", "Mock interview & strategy");
      return (
        <div className="os-stage-mini-canvas is-agent">
          <div className="os-stage-tab-strip">
            <span className="os-stage-tab is-active">{t("模拟面试", "Interview")}</span>
            <span className="os-stage-tab">{t("AI 顾问", "Advisor")}</span>
            <span className="os-stage-tab">{t("岗位拆解", "JD Fit")}</span>
          </div>
          <div className="os-stage-agent-split">
            <div className="os-stage-agent-main">
              <span className="os-stage-mini-title">{t("模拟面试 · AI 顾问", "Mock Interview · Coach")}</span>
              <span className="os-stage-mini-sub">{roleNote}</span>
              <div className="os-stage-chat-bubble is-assistant">
                <span className="os-stage-mini-bar" style={{ width: "88%" }} />
                <span className="os-stage-mini-bar is-muted" style={{ width: "64%" }} />
              </div>
              <div className="os-stage-chat-bubble is-user">
                <span className="os-stage-mini-bar is-accent" style={{ width: "72%" }} />
              </div>
            </div>
            <div className="os-stage-agent-rail">
              <div className="os-stage-rail-box">
                <span className="os-stage-rail-label">{t("目标与资料", "Target & Docs")}</span>
                <span className="os-stage-mini-bar is-muted" style={{ width: "82%" }} />
              </div>
              <div className="os-stage-rail-box">
                <span className="os-stage-rail-label">{t("模型与记忆授权", "Model & Memory")}</span>
                <span className="os-stage-mini-sub">{modelTag}</span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    case "growth": {
      return (
        <div className="os-stage-mini-canvas is-growth">
          <div className="os-stage-seg-tabs">
            <span className="os-stage-seg is-active">{t("资料与隔时复测", "Retest & Docs")}</span>
            <span className="os-stage-seg">{t("按需训练工坊", "Drills")}</span>
            <span className="os-stage-seg">{t("记录", "Log")}</span>
          </div>
          <div className="os-stage-growth-hero">
            <span className="os-stage-mini-title">{t("能力进化与间隔复测", "Spaced Growth & Retest")}</span>
          </div>
          <div className="os-stage-growth-goal">
            <span className="os-stage-mini-text">{t("先定一个小目标", "Set a small goal")}</span>
            <span className="os-stage-growth-btn" />
          </div>
          <div className="os-stage-growth-card">
            <span className="os-stage-mini-text">{t("资料库", "Library")}</span>
            <span className="os-stage-mini-bar is-muted" style={{ width: "76%" }} />
          </div>
        </div>
      );
    }

    case "opportunities": {
      const oppCount = telemetry ? `${telemetry.opportunityCount}` : "—";
      const interviewCount = telemetry ? `${telemetry.interviewCount}` : "—";
      const pendingCount = telemetry ? `${telemetry.pendingCount}` : "—";
      const verifiedRatio = telemetry ? `${telemetry.verifiedRatio}%` : "—";
      return (
        <div className="os-stage-mini-canvas is-opp">
          <div className="os-stage-mini-header">
            <span className="os-stage-mini-title">{t("机会与投递", "Opportunities")}</span>
            <span className="os-stage-mini-chip">{oppCount}</span>
          </div>
          <div className="os-stage-kpi-strip">
            <div className="os-stage-kpi-tile is-highlighted is-cyan">
              <strong className="os-stage-kpi-val">{oppCount}</strong>
              <span className="os-stage-kpi-lbl">{t("已收藏", "Saved")}</span>
            </div>
            <div className="os-stage-kpi-tile is-emerald">
              <strong className="os-stage-kpi-val">{interviewCount}</strong>
              <span className="os-stage-kpi-lbl">{t("面试", "Intv")}</span>
            </div>
            <div className="os-stage-kpi-tile is-amber">
              <strong className="os-stage-kpi-val">{pendingCount}</strong>
              <span className="os-stage-kpi-lbl">{t("跟进", "Next")}</span>
            </div>
            <div className="os-stage-kpi-tile is-indigo">
              <strong className="os-stage-kpi-val">{verifiedRatio}</strong>
              <span className="os-stage-kpi-lbl">{t("核验", "Ver")}</span>
            </div>
          </div>
          <div className="os-stage-discovery-strip">
            <i />
            <span className="os-stage-mini-sub">{t("岗位发现与匹配工作区", "Discovery & match pipeline")}</span>
          </div>
          <div className="os-stage-job-stack">
            <div className="os-stage-job-row">
              <span className="os-stage-job-main" style={{ width: "62%" }} />
              <i className="os-stage-job-pill is-emerald" />
            </div>
            <div className="os-stage-job-row">
              <span className="os-stage-job-main" style={{ width: "54%" }} />
              <i className="os-stage-job-pill is-cyan" />
            </div>
          </div>
        </div>
      );
    }

    case "atlas": {
      return (
        <div className="os-stage-mini-canvas is-atlas" data-theme={theme}>
          <div className="os-stage-atlas-search">
            <i className="os-stage-search-dot" />
            <span className="os-stage-mini-sub">{telemetry?.targetRole || t("搜索城市与岗位…", "Search cities & roles…")}</span>
          </div>
          <div className="os-stage-atlas-split">
            <div className="os-stage-atlas-globe">
              <span className="os-stage-atlas-ring is-outer" />
              <span className="os-stage-atlas-ring is-inner" />
              <span className="os-stage-atlas-pin is-cyan" style={{ left: "30%", top: "36%" }} />
              <span className="os-stage-atlas-pin is-emerald" style={{ left: "62%", top: "30%" }} />
              <span className="os-stage-atlas-pin is-amber" style={{ left: "48%", top: "64%" }} />
            </div>
            <div className="os-stage-atlas-list">
              <div className="os-stage-atlas-job">
                <b style={{ width: "76%" }} />
                <small style={{ width: "52%" }} />
              </div>
              <div className="os-stage-atlas-job">
                <b style={{ width: "68%" }} />
                <small style={{ width: "44%" }} />
              </div>
              <div className="os-stage-atlas-job">
                <b style={{ width: "80%" }} />
                <small style={{ width: "58%" }} />
              </div>
            </div>
          </div>
        </div>
      );
    }

    case "autopilot": {
      const factLabel = telemetry
        ? `FactBase: ${telemetry.factBulletCount}`
        : t("FactBase 就绪", "FactBase Ready");
      const taskLabel = telemetry
        ? t(`${telemetry.totalTasksCount} 任务`, `${telemetry.totalTasksCount} tasks`)
        : "20-Node DAG";
      return (
        <div className="os-stage-mini-canvas is-autopilot" data-theme={theme}>
          <div className="os-stage-dag-topbar">
            <span className="os-stage-mini-title">20-Node DAG</span>
            <span className="os-stage-mini-chip">{taskLabel}</span>
          </div>
          <div className="os-stage-dag-arena">
            <div className="os-stage-dag-ring is-top">
              <i className="is-cyan" />
              <i className="is-indigo" />
              <i className="is-emerald" />
              <i className="is-amber" />
              <i className="is-cyan" />
            </div>
            <div className="os-stage-dag-mid">
              <div className="os-stage-dag-side">
                <i className="is-indigo" />
                <i className="is-cyan" />
              </div>
              <div className="os-stage-dag-console">
                <span className="os-stage-dag-console-title">{factLabel}</span>
                <span className="os-stage-dag-bar" />
              </div>
              <div className="os-stage-dag-side">
                <i className="is-emerald" />
                <i className="is-amber" />
              </div>
            </div>
            <div className="os-stage-dag-ring is-bottom">
              <i className="is-emerald" />
              <i className="is-cyan" />
              <i className="is-indigo" />
              <i className="is-amber" />
              <i className="is-emerald" />
            </div>
          </div>
          <div className="os-stage-dag-dock">
            <i />
            <i className="is-accent" />
            <i />
          </div>
        </div>
      );
    }

    case "resources":
    default: {
      const expCount = telemetry ? `${telemetry.experienceCount}` : "—";
      const bulletCount = telemetry ? `${telemetry.factBulletCount}` : "—";
      const verified = telemetry ? `${telemetry.verifiedRatio}%` : "—";
      return (
        <div className="os-stage-mini-canvas is-resources">
          <div className="os-stage-mini-header">
            <span className="os-stage-mini-title">{t("资料与取证", "Evidence Hub")}</span>
            <span className="os-stage-mini-chip">{verified}</span>
          </div>
          <div className="os-stage-res-kpis">
            <div className="os-stage-kpi-tile is-indigo">
              <strong className="os-stage-kpi-val">{expCount}</strong>
              <span className="os-stage-kpi-lbl">{t("经历", "Exp")}</span>
            </div>
            <div className="os-stage-kpi-tile is-cyan">
              <strong className="os-stage-kpi-val">{bulletCount}</strong>
              <span className="os-stage-kpi-lbl">{t("要点", "Facts")}</span>
            </div>
            <div className="os-stage-kpi-tile is-emerald">
              <strong className="os-stage-kpi-val">{verified}</strong>
              <span className="os-stage-kpi-lbl">{t("核验", "Ver")}</span>
            </div>
          </div>
          <div className="os-stage-res-source">
            <span className="os-stage-mini-text">
              {telemetry?.topCompany
                ? t(`个人证据源 · ${telemetry.topCompany}`, `Evidence · ${telemetry.topCompany}`)
                : t("个人事实证据源", "Personal evidence source")}
            </span>
            <span className="os-stage-mini-bar is-muted" style={{ width: "74%" }} />
          </div>
        </div>
      );
    }
  }
}

export function StageWindowMiniPreview({
  page,
  windowTitle,
  theme = "dark",
  telemetry,
}: {
  page: DesktopPage;
  windowTitle: string;
  theme?: "light" | "dark";
  telemetry?: DesktopLiveTelemetry;
}) {
  return (
    <div className="os-stage-card-window" data-theme={theme} aria-hidden="true">
      <div className="os-stage-card-chrome">
        <span className="os-stage-card-lights">
          <i />
          <i />
          <i />
        </span>
        <span className="os-stage-card-title">{windowTitle}</span>
      </div>
      <div className="os-stage-card-body">
        <StageMiniCanvas page={page} theme={theme} telemetry={telemetry} />
      </div>
    </div>
  );
}

export function DesktopStageRail({
  open,
  page,
  theme = "dark",
  telemetry,
  recentPages,
  recentPage,
  onNavigate,
}: {
  open: boolean;
  page: DesktopPage;
  theme?: "light" | "dark";
  telemetry?: DesktopLiveTelemetry;
  recentPages?: readonly DesktopPage[];
  recentPage?: DesktopPage | null;
  onNavigate: (page: DesktopPage) => void;
}) {
  const { t } = useUiPreferences();
  const wheelAccumRef = useRef(0);
  const lastWheelAtRef = useRef(0);

  const labels: Record<DesktopPage, { title: string; windowTitle: string }> = useMemo(
    () => ({
      agent: {
        title: t("AI 顾问", "AI Coach"),
        windowTitle: getStageWindowTitle("agent", t, telemetry),
      },
      resume: {
        title: t("简历工作室", "Resume Studio"),
        windowTitle: getStageWindowTitle("resume", t, telemetry),
      },
      growth: {
        title: t("成长工坊", "Growth Studio"),
        windowTitle: getStageWindowTitle("growth", t, telemetry),
      },
      opportunities: {
        title: t("机会空间", "Opportunities"),
        windowTitle: getStageWindowTitle("opportunities", t, telemetry),
      },
      home: {
        title: t("今日中枢", "Today Hub"),
        windowTitle: getStageWindowTitle("home", t, telemetry),
      },
      resources: {
        title: t("资料与取证", "Evidence Hub"),
        windowTitle: getStageWindowTitle("resources", t, telemetry),
      },
      atlas: {
        title: t("岗位地图", "Job Atlas"),
        windowTitle: getStageWindowTitle("atlas", t, telemetry),
      },
      autopilot: {
        title: t("自动化工坊", "Autopilot"),
        windowTitle: getStageWindowTitle("autopilot", t, telemetry),
      },
    }),
    [t, telemetry],
  );

  const stageItems = useMemo(() => {
    const ordered: DesktopPage[] = [];
    const pushUnique = (id: DesktopPage | null | undefined) => {
      if (id && VALID_STAGE_PAGES.has(id) && !ordered.includes(id) && ordered.length < 4) {
        ordered.push(id);
      }
    };
    pushUnique(page);
    if (recentPages) {
      for (const visited of recentPages) pushUnique(visited);
    }
    pushUnique(recentPage);
    for (const fallback of DEFAULT_STAGE_FALLBACKS) pushUnique(fallback);
    return ordered;
  }, [page, recentPages, recentPage]);

  if (!open) return null;

  const handleWheel = (event: WheelEvent<HTMLElement>) => {
    if (!stageItems.length) return;
    wheelAccumRef.current += event.deltaY;
    const now = performance.now();
    if (Math.abs(wheelAccumRef.current) >= 22 && now - lastWheelAtRef.current >= 240) {
      const dir = wheelAccumRef.current > 0 ? 1 : -1;
      wheelAccumRef.current = 0;
      lastWheelAtRef.current = now;
      const curIdx = Math.max(0, stageItems.indexOf(page));
      const nextIdx = (curIdx + dir + stageItems.length) % stageItems.length;
      const target = stageItems[nextIdx];
      if (target && target !== page) {
        onNavigate(target);
      }
    }
  };

  return (
    <aside
      className="os-stage-rail no-print"
      data-theme={theme}
      aria-label={t("台前调度工作区切换栏", "Stage Manager workspace rail")}
      onWheel={handleWheel}
    >
      <div className="os-stage-rail-track">
        {stageItems.map((id) => {
          const info = labels[id];
          const active = id === page;
          return (
            <button
              key={id}
              type="button"
              className="os-stage-card"
              data-stage-page={id}
              data-active={active ? "true" : undefined}
              aria-current={active ? "page" : undefined}
              aria-label={t(`台前调度切换至${info.title}`, `Stage switch to ${info.title}`)}
              onClick={() => onNavigate(id)}
            >
              <StageWindowMiniPreview page={id} windowTitle={info.windowTitle} theme={theme} telemetry={telemetry} />
              <span className="os-stage-card-badge" aria-hidden="true">
                <span className="os-stage-card-app-icon">
                  <img src={desktopIcons[id]} alt="" draggable={false} />
                </span>
                <span className="os-stage-card-label">{info.title}</span>
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
