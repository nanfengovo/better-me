import { memo, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import {
  Activity,
  Bluetooth,
  Bot,
  ChevronRight,
  Compass,
  Database,
  FileText,
  GraduationCap,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Moon,
  Radar,
  Search,
  Smartphone,
  Sun,
  Wifi,
  Zap,
} from "lucide-react";
import type { CommandItem } from "../../design-system";
import { preloadDesktopTarget } from "../../app-shell/workspace-preload";
import { DESKTOP_APP_BY_ID, desktopIcons, type DesktopPage } from "./desktop-app-registry";
import { OPEN_STATUS_EVENT, StatusDots } from "./DynamicIsland";

const MenuBarClock = memo(function MenuBarClock({ locale }: { locale: "zh" | "en" }) {
  const [now, setNow] = useState(() => new Date());
  const clockFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
        month: "short",
        day: "numeric",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    [locale],
  );

  useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNow(new Date());
    };
    const timer = setInterval(tick, 30_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNow(new Date());
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <time dateTime={now.toISOString()}>{clockFormatter.format(now)}</time>;
});

type MenuBarPerfState = {
  status: "good" | "warn" | "bad";
  alertCount: number;
};

function readInitialMenuBarPerfState(): MenuBarPerfState {
  if (typeof window === "undefined") return { status: "good", alertCount: 0 };
  try {
    const api = (
      window as Window & {
        __BETTERME_PERF__?: {
          getSnapshot?: () => {
            status?: unknown;
            alertCount?: unknown;
            guardrails?: { status?: unknown; alertCount?: unknown };
          };
        };
      }
    ).__BETTERME_PERF__;
    const snap = api?.getSnapshot?.();
    const rawStatus = snap?.status ?? snap?.guardrails?.status;
    const rawCount = snap?.alertCount ?? snap?.guardrails?.alertCount;
    const status = rawStatus === "warn" || rawStatus === "bad" ? rawStatus : "good";
    const alertCount =
      typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
    return { status, alertCount };
  } catch {
    return { status: "good", alertCount: 0 };
  }
}

const MenuBarPerfButton = memo(function MenuBarPerfButton({
  t,
}: {
  t: (zh: string, en: string) => string;
}) {
  const [perfState, setPerfState] = useState<MenuBarPerfState>(readInitialMenuBarPerfState);

  useEffect(() => {
    const syncFromEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: unknown; alertCount?: unknown }>).detail;
      if (!detail || typeof detail !== "object") return;
      const nextStatus: MenuBarPerfState["status"] =
        detail.status === "warn" || detail.status === "bad" ? detail.status : "good";
      const nextCount =
        typeof detail.alertCount === "number" && Number.isFinite(detail.alertCount) && detail.alertCount > 0
          ? Math.floor(detail.alertCount)
          : 0;
      setPerfState((prev) =>
        prev.status === nextStatus && prev.alertCount === nextCount ? prev : { status: nextStatus, alertCount: nextCount },
      );
    };
    setPerfState((prev) => {
      const current = readInitialMenuBarPerfState();
      return prev.status === current.status && prev.alertCount === current.alertCount ? prev : current;
    });
    window.addEventListener("betterme:perf-status", syncFromEvent);
    return () => window.removeEventListener("betterme:perf-status", syncFromEvent);
  }, []);

  const ariaLabel =
    perfState.alertCount > 0
      ? t(`性能监测（${perfState.alertCount} 项预算提醒）`, `Performance monitor (${perfState.alertCount} budget alerts)`)
      : t("性能监测", "Performance monitor");
  const titleText =
    perfState.alertCount > 0
      ? t(`性能监测 · ${perfState.alertCount} 项告警 (Alt+Shift+P)`, `Performance Monitor · ${perfState.alertCount} alerts (Alt+Shift+P)`)
      : t("性能监测 (Alt+Shift+P)", "Performance Monitor (Alt+Shift+P)");

  return (
    <button
      type="button"
      className="os-sysicon-btn os-menubar-perf-trigger"
      data-testid="menubar-perf-trigger"
      data-perf-status={perfState.status}
      aria-label={ariaLabel}
      title={titleText}
      onClick={() => {
        const Ctor = window.CustomEvent ?? CustomEvent;
        window.dispatchEvent(new Ctor("betterme:toggle-perf-monitor"));
      }}
    >
      <Activity size={12.5} strokeWidth={2.1} />
      <span className="os-menubar-perf-dot" data-perf-status={perfState.status} aria-hidden="true" />
      {perfState.alertCount > 0 && (
        <span className="os-menubar-perf-badge" aria-hidden="true">
          {perfState.alertCount > 9 ? "9+" : perfState.alertCount}
        </span>
      )}
    </button>
  );
});

const PALETTE_ICONS: Record<DesktopPage, ReactNode> = {
  home: <LayoutDashboard size={15} />,
  resume: <FileText size={15} />,
  opportunities: <Radar size={15} />,
  atlas: <Compass size={15} />,
  agent: <Bot size={15} />,
  growth: <GraduationCap size={15} />,
  resources: <Database size={15} />,
  autopilot: <Zap size={15} />,
};

const PALETTE_PAGE_ORDER: readonly DesktopPage[] = [
  "home",
  "resume",
  "opportunities",
  "atlas",
  "agent",
  "growth",
  "resources",
  "autopilot",
];

export function buildFallbackLaunchpadItems({
  open,
  iphoneMirrorOpen,
  theme,
  stageRailOpen,
  t,
  onNavigate,
  onOpenWindowedLaunchpad,
  onToggleIphoneMirror,
  onToggleTheme,
  onToggleStageRail,
}: {
  open: boolean;
  iphoneMirrorOpen: boolean;
  theme: "light" | "dark";
  stageRailOpen: boolean;
  t: (zh: string, en: string) => string;
  onNavigate: (page: DesktopPage) => void;
  onOpenWindowedLaunchpad: () => void;
  onToggleIphoneMirror: () => void;
  onToggleTheme: () => void;
  onToggleStageRail: () => void;
}): CommandItem[] {
  if (!open) return [];
  const workspaceGroup = t("工作台", "Workspaces");
  const shellGroup = t("快捷控制", "Shell Controls");
  const navItems: CommandItem[] = PALETTE_PAGE_ORDER.map((pageId) => {
    const manifest = DESKTOP_APP_BY_ID[pageId];
    const lbl = manifest.paletteLabel ?? manifest.windowTitle;
    return {
      id: `nav-${pageId}`,
      group: workspaceGroup,
      label: t(lbl.zh, lbl.en),
      icon: PALETTE_ICONS[pageId],
      onSelect: () => onNavigate(pageId),
    };
  });

  return [
    ...navItems,
    {
      id: "shell-windowed-launchpad",
      group: shellGroup,
      label: t("❐ 切换到窗口化毛玻璃启动台", "❐ Switch to Windowed Glass Launchpad"),
      icon: <LayoutGrid size={14} />,
      onSelect: onOpenWindowedLaunchpad,
    },
    {
      id: "shell-iphone-mirror",
      group: shellGroup,
      label: iphoneMirrorOpen ? t("关闭 iPhone 16 Pro 镜像", "Close iPhone 16 Pro Mirror") : t("打开 iPhone 16 Pro 镜像", "Open iPhone 16 Pro Mirror"),
      icon: <Smartphone size={14} />,
      onSelect: onToggleIphoneMirror,
    },
    {
      id: "shell-theme",
      group: shellGroup,
      label: theme === "dark" ? t("切换到冰晶日光外观", "Switch to Daylight Ice-Crystal") : t("切换到黑曜石深色外观", "Switch to Deep Obsidian-Slate"),
      icon: theme === "dark" ? <Sun size={14} /> : <Moon size={14} />,
      onSelect: onToggleTheme,
    },
    {
      id: "shell-stage",
      group: shellGroup,
      label: stageRailOpen ? t("收起台前调度侧栏", "Hide Stage Manager Rail") : t("开启台前调度侧栏", "Show Stage Manager Rail"),
      icon: <Layers size={14} />,
      onSelect: onToggleStageRail,
    },
  ];
}

export interface DesktopMenuBarStatusClusterProps {
  page: DesktopPage;
  mainHidden: boolean;
  settingsOpen: boolean;
  iphoneMirrorOpen: boolean;
  windowedLaunchpadOpen: boolean;
  ccOpen: boolean;
  trayExpanded: boolean;
  theme: "light" | "dark";
  locale: "zh" | "en";
  jobWatchControls?: ReactNode;
  ccTriggerRef: RefObject<HTMLButtonElement | null>;
  t: (zh: string, en: string) => string;
  onNavigate: (page: DesktopPage) => void;
  onOpenSettings: () => void;
  onToggleTrayExpanded: () => void;
  onToggleIphoneMirror: () => void;
  onToggleWindowedLaunchpad: () => void;
  onNetwork: () => void;
  onToggleControlCenter: () => void;
  onToggleTheme: () => void;
  onOpenLaunchpad: () => void;
}

export const DesktopMenuBarStatusCluster = memo(function DesktopMenuBarStatusCluster({
  page,
  mainHidden,
  settingsOpen,
  iphoneMirrorOpen,
  windowedLaunchpadOpen,
  ccOpen,
  trayExpanded,
  theme,
  locale,
  jobWatchControls,
  ccTriggerRef,
  t,
  onNavigate,
  onOpenSettings,
  onToggleTrayExpanded,
  onToggleIphoneMirror,
  onToggleWindowedLaunchpad,
  onNetwork,
  onToggleControlCenter,
  onToggleTheme,
  onOpenLaunchpad,
}: DesktopMenuBarStatusClusterProps) {
  return (
    <div className="os-menubar-glass os-menubar-status">
      <StatusDots />
      <div className="os-menu-shortcuts">
        {jobWatchControls}

        <div className="os-menubar-tray" role="group" aria-label={t("应用快捷托盘", "Application status tray")}>
          <div className="os-tray-overflow" data-expanded={trayExpanded ? "true" : undefined}>
            <div className="os-tray-overflow-inner">
              {(
                [
                  ["growth", t("成长工坊快捷入口", "Quick open Growth Studio"), t("成长工坊", "Growth Studio")],
                  ["resources", t("资料库快捷入口", "Quick open Evidence Hub"), t("知识与资料库", "Knowledge & Evidence Hub")],
                  ["autopilot", t("自动化工坊快捷入口", "Quick open Autopilot"), t("自动化工坊", "Autopilot Studio")],
                ] as const
              ).map(([appId, ariaLbl, titleTxt]) => (
                <button
                  key={appId}
                  type="button"
                  className="os-tray-btn"
                  tabIndex={trayExpanded ? 0 : -1}
                  aria-pressed={page === appId && !mainHidden}
                  aria-label={ariaLbl}
                  title={titleTxt}
                  onPointerEnter={() => preloadDesktopTarget(appId)}
                  onPointerDown={() => preloadDesktopTarget(appId)}
                  onClick={() => onNavigate(appId)}
                >
                  <img className="os-tray-app-img" src={desktopIcons[appId]} width={16} height={16} alt="" draggable={false} />
                </button>
              ))}
              <button
                type="button"
                className="os-tray-btn"
                tabIndex={trayExpanded ? 0 : -1}
                aria-pressed={iphoneMirrorOpen}
                aria-label={t("切换 iPhone 16 Pro 镜像", "Toggle iPhone 16 Pro Mirror")}
                title={t("iPhone 16 Pro · 无线/USB 镜像 (F8)", "iPhone 16 Pro Mirroring (F8)")}
                onPointerEnter={() => preloadDesktopTarget("mirror")}
                onPointerDown={() => preloadDesktopTarget("mirror")}
                onClick={onToggleIphoneMirror}
              >
                <img className="os-tray-app-img" src={desktopIcons.mirror} width={16} height={16} alt="" draggable={false} />
              </button>
            </div>
          </div>

          {(
            [
              ["home", "os-tray-btn os-tray-secondary", undefined, t("今日中枢快捷入口", "Quick open Today Hub"), t("今日与目标", "Today & goals")],
              ["resume", "os-tray-btn", undefined, t("简历工作室快捷入口", "Quick open Resume Studio"), t("简历工作室", "Resume Studio")],
              ["agent", "os-tray-btn", undefined, t("AI 顾问快捷入口", "Quick open AI Workspace"), t("AI 顾问", "AI Workspace")],
              ["opportunities", "os-tray-btn os-tray-secondary", undefined, t("机会与投递快捷入口", "Quick open Opportunities"), t("机会与投递", "Opportunities")],
              ["atlas", "os-tray-btn", "atlas", t("岗位地图快捷入口", "Quick open Opportunity Atlas"), t("岗位地图", "Opportunity Atlas")],
            ] as const
          ).map(([appId, cls, onboarding, ariaLbl, titleTxt]) => (
            <button
              key={appId}
              type="button"
              className={cls}
              data-onboarding={onboarding}
              aria-pressed={page === appId && !mainHidden}
              aria-label={ariaLbl}
              title={titleTxt}
              onPointerEnter={() => preloadDesktopTarget(appId)}
              onPointerDown={() => preloadDesktopTarget(appId)}
              onClick={() => onNavigate(appId)}
            >
              <img className="os-tray-app-img" src={desktopIcons[appId]} width={16} height={16} alt="" draggable={false} />
            </button>
          ))}

          <button
            type="button"
            className="os-tray-chevron-btn"
            aria-label={t("展开或折叠托盘图标", "Toggle hidden tray icons")}
            aria-expanded={trayExpanded}
            title={trayExpanded ? t("折叠隐藏图标", "Collapse tray") : t("展开更多应用图标", "Expand hidden tray icons")}
            onClick={onToggleTrayExpanded}
          >
            <ChevronRight size={10} strokeWidth={2.6} />
          </button>

          <button
            type="button"
            className="os-tray-btn"
            aria-pressed={settingsOpen}
            onPointerEnter={() => preloadDesktopTarget("settings")}
            onPointerDown={() => preloadDesktopTarget("settings")}
            onClick={onOpenSettings}
            aria-label={t("打开系统设置", "Open system settings")}
            title={t("打开系统设置", "Open system settings")}
          >
            <img className="os-tray-app-img" src={desktopIcons.settings} width={16} height={16} alt="" draggable={false} />
          </button>
        </div>

        <div className="os-menubar-sysicons" role="group" aria-label={t("系统状态栏图标", "System status icons")}>
          <button
            type="button"
            className="os-sysicon-btn"
            aria-pressed={windowedLaunchpadOpen}
            aria-label={t("打开窗口化启动台", "Open Windowed Launchpad")}
            title={t("窗口化毛玻璃启动台", "Windowed Glass Launchpad")}
            onClick={onToggleWindowedLaunchpad}
          >
            <LayoutGrid size={12.5} strokeWidth={2.1} />
          </button>
          <button
            type="button"
            className="os-sysicon-btn os-sysicon-optional"
            aria-label={t("Wi-Fi 与网络连接状态", "Wi-Fi & network status")}
            title={t("网络直连 / 代理状态", "Wi-Fi / Proxy Status")}
            onClick={onNetwork}
          >
            <Wifi size={12.5} strokeWidth={2.1} />
          </button>
          <button
            type="button"
            className="os-sysicon-btn os-sysicon-optional"
            aria-label={t("蓝牙与外设控制", "Bluetooth & devices")}
            title={t("蓝牙与设备连接", "Bluetooth")}
            onClick={onToggleControlCenter}
          >
            <Bluetooth size={12} strokeWidth={2.1} />
          </button>
          <button
            type="button"
            className="os-sysicon-btn"
            aria-label={t("切换日间与深色冰晶外观", "Toggle daylight & dark appearance")}
            title={theme === "dark" ? t("切换到冰晶日光", "Switch to Daylight") : t("切换到黑曜石深色", "Switch to Dark")}
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <Moon size={12.5} strokeWidth={2.1} /> : <Sun size={12.5} strokeWidth={2.1} />}
          </button>
          <button
            type="button"
            className="os-sysicon-btn os-menubar-battery os-sysicon-optional"
            aria-label={t("电量与系统遥测状态 88%", "Battery & system telemetry 88%")}
            title={t("打开 AI 额度与引擎状态", "Open AI Quota & System Telemetry")}
            onClick={() => window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT))}
          >
            <svg width="20" height="10" viewBox="0 0 20 10" fill="none" aria-hidden="true">
              <rect x="0.75" y="0.75" width="16.5" height="8.5" rx="2.4" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.2" />
              <rect x="2.3" y="2.2" width="12.2" height="5.6" rx="1.2" fill="currentColor" />
              <path d="M18.4 3.2C19.1 3.2 19.6 3.7 19.6 4.4V5.6C19.6 6.3 19.1 6.8 18.4 6.8V3.2Z" fill="currentColor" fillOpacity="0.72" />
            </svg>
          </button>
          <button
            type="button"
            className="os-sysicon-btn"
            aria-label={t("全局聚焦搜索 (⌘K)", "Spotlight search (⌘K)")}
            title={t("全局命令与搜索 (⌘K)", "Spotlight & Command Palette (⌘K)")}
            onClick={onOpenLaunchpad}
          >
            <Search size={12} strokeWidth={2.2} />
          </button>

          <MenuBarPerfButton t={t} />

          <button
            ref={ccTriggerRef}
            type="button"
            className="os-cc-trigger"
            aria-label={t("打开控制中心", "Open Control Center")}
            aria-expanded={ccOpen}
            aria-haspopup="dialog"
            title={t("冰晶控制中心", "Ice-Crystal Control Center")}
            onClick={onToggleControlCenter}
          >
            <svg width="15" height="12" viewBox="0 0 15 12" fill="none" aria-hidden="true">
              <rect x="0.6" y="0.7" width="13.8" height="4.4" rx="2.2" stroke="currentColor" strokeWidth="1.15" />
              <circle cx="11.7" cy="2.9" r="1.55" fill="currentColor" />
              <rect x="0.6" y="6.9" width="13.8" height="4.4" rx="2.2" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.15" />
              <circle cx="3.3" cy="9.1" r="1.55" fill="currentColor" />
            </svg>
          </button>
        </div>
      </div>
      <MenuBarClock locale={locale} />
    </div>
  );
});
