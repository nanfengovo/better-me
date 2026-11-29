import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { AppWindow, Search, X } from "lucide-react";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { desktopIcons, type DesktopPage } from "./DesktopDock";
import "./windowed-launchpad.css";

interface LaunchpadEntry {
  id: string;
  labelZh: string;
  labelEn: string;
  keywords: readonly string[];
  iconSrc?: string;
  kind: "page" | "mirror" | "settings";
  page?: DesktopPage;
}

const LAUNCHPAD_ENTRIES: readonly LaunchpadEntry[] = [
  {
    id: "home",
    labelZh: "今日中枢",
    labelEn: "Today Hub",
    keywords: ["jrzx", "jr", "jrymb", "jinri", "today", "home", "dashboard"],
    iconSrc: desktopIcons.home,
    kind: "page",
    page: "home",
  },
  {
    id: "resume",
    labelZh: "简历工作室",
    labelEn: "Resume Studio",
    keywords: ["jlgzs", "jl", "jianli", "resume", "cv", "studio"],
    iconSrc: desktopIcons.resume,
    kind: "page",
    page: "resume",
  },
  {
    id: "agent",
    labelZh: "AI 顾问",
    labelEn: "AI Coach",
    keywords: ["aigw", "gw", "guwen", "ai", "agent", "coach", "chatgpt", "deepseek"],
    iconSrc: desktopIcons.agent,
    kind: "page",
    page: "agent",
  },
  {
    id: "opportunities",
    labelZh: "机会与投递",
    labelEn: "Opportunities",
    keywords: ["jhytd", "jh", "td", "jihui", "toudi", "gangwei", "jobs", "opportunities"],
    iconSrc: desktopIcons.opportunities,
    kind: "page",
    page: "opportunities",
  },
  {
    id: "atlas",
    labelZh: "岗位地图",
    labelEn: "Job Atlas",
    keywords: ["gwdt", "dt", "ditu", "atlas", "map", "globe"],
    iconSrc: desktopIcons.atlas,
    kind: "page",
    page: "atlas",
  },
  {
    id: "growth",
    labelZh: "成长工坊",
    labelEn: "Growth Studio",
    keywords: ["czgf", "cz", "chengzhang", "shuati", "mianshi", "growth"],
    iconSrc: desktopIcons.growth,
    kind: "page",
    page: "growth",
  },
  {
    id: "resources",
    labelZh: "资料取证",
    labelEn: "Knowledge Hub",
    keywords: ["zlqz", "zl", "zlk", "ziliao", "quzheng", "resources", "knowledge", "docs"],
    iconSrc: desktopIcons.resources,
    kind: "page",
    page: "resources",
  },
  {
    id: "autopilot",
    labelZh: "自动化工坊",
    labelEn: "Autopilot",
    keywords: ["zdhgf", "zdh", "zidonghua", "xunhang", "autopilot", "workflow"],
    iconSrc: desktopIcons.autopilot,
    kind: "page",
    page: "autopilot",
  },
  {
    id: "mirror",
    labelZh: "iPhone 镜像",
    labelEn: "iPhone Mirror",
    keywords: ["iphonejx", "ip", "jx", "jingxiang", "shouji", "iphone", "mirror", "airplay"],
    iconSrc: desktopIcons.mirror,
    kind: "mirror",
  },
  {
    id: "settings",
    labelZh: "系统设置",
    labelEn: "System Settings",
    keywords: ["xtsz", "sz", "xitong", "shezhi", "settings", "preferences", "config"],
    iconSrc: desktopIcons.settings,
    kind: "settings",
  },
];

export function WindowedLaunchpad(props: {
  open: boolean;
  onClose: () => void;
  onNavigate: (page: DesktopPage) => void;
  onOpenMirror: () => void;
  onOpenSettings: () => void;
}): JSX.Element | null {
  const { open, onClose, onNavigate, onOpenMirror, onOpenSettings } = props;
  const { t, locale } = useUiPreferences();
  const reduceMotion = useReducedMotion();
  const presence = useAnimatedPresence(open, 150);

  const [query, setQuery] = useState("");
  const [expandedMode, setExpandedMode] = useState(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    if (!presence.mounted) {
      setQuery("");
    }
  }, [presence.mounted]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const filteredEntries = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return LAUNCHPAD_ENTRIES;
    return LAUNCHPAD_ENTRIES.filter((entry) => {
      if (entry.labelZh.toLowerCase().includes(normalized)) return true;
      if (entry.labelEn.toLowerCase().includes(normalized)) return true;
      return entry.keywords.some((kw) => kw.includes(normalized));
    });
  }, [query]);

  const activateEntry = useCallback(
    (entry: LaunchpadEntry) => {
      if (entry.kind === "page" && entry.page) {
        onNavigate(entry.page);
        onClose();
        return;
      }
      if (entry.kind === "mirror") {
        onOpenMirror();
        return;
      }
      if (entry.kind === "settings") {
        onOpenSettings();
        onClose();
      }
    },
    [onNavigate, onOpenMirror, onOpenSettings, onClose],
  );

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter" && filteredEntries.length > 0) {
        const first = filteredEntries[0];
        if (first) {
          event.preventDefault();
          activateEntry(first);
        }
      }
    },
    [filteredEntries, activateEntry],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const raw = event.target;
      const el =
        raw && typeof Element !== "undefined" && raw instanceof Element
          ? raw
          : typeof (raw as { closest?: unknown } | null)?.closest === "function"
            ? (raw as Element)
            : null;
      if (el?.closest("input, button")) return;
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origX: offset.x,
        origY: offset.y,
        moved: false,
      };
    },
    [offset.x, offset.y],
  );

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;
    if (!session.moved) {
      if (Math.hypot(dx, dy) <= 5) return;
      session.moved = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore
      }
    }
    setOffset({
      x: Math.round(Math.max(-420, Math.min(420, session.origX + dx))),
      y: Math.round(Math.max(-260, Math.min(260, session.origY + dy))),
    });
  }, []);

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (session.moved) {
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore
      }
    }
    setDragging(false);
  }, []);

  if (!presence.mounted) return null;

  return (
    <section
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      data-state={presence.phase}
      aria-hidden={presence.phase === "closing" ? "true" : undefined}
      onAnimationEnd={presence.onAnimationEnd}
      aria-label={t("窗口化毛玻璃启动台", "Windowed Liquid Glass Launchpad")}
      className="os-launchpad-window no-print"
      data-size={expandedMode ? "showcase" : "compact"}
      data-dragging={dragging ? "true" : undefined}
      data-reduced-motion={Boolean(reduceMotion)}
      style={{
        "--launchpad-dx": `${offset.x}px`,
        "--launchpad-dy": `${offset.y}px`,
      } as CSSProperties}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div className="os-launchpad-topbar">
        <label className="os-launchpad-search">
          <Search size={14} className="os-launchpad-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t("搜索全部应用 (拼音首字母秒搜)", "Search all apps (initials supported)")}
            aria-label={t("搜索全部应用与工作台", "Search all applications and workspaces")}
          />
          {query && (
            <button
              type="button"
              className="os-launchpad-clear"
              aria-label={t("清空搜索", "Clear search")}
              onClick={() => setQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </label>

        <button
          type="button"
          className="os-launchpad-mode-pill"
          aria-pressed={expandedMode}
          onClick={() => {
            setExpandedMode((v) => !v);
            setOffset({ x: 0, y: 0 });
          }}
          title={t("在 548×376 紧凑悬浮窗与 720×460 宽幅陈列窗之间切换", "Toggle between 548×376 floating window and 720×460 showcase grid")}
        >
          <AppWindow size={13} aria-hidden="true" />
          <span>{expandedMode ? t("❐ 紧凑模式", "❐ Compact") : t("❐ 窗口模式", "❐ Windowed")}</span>
        </button>

        <button
          type="button"
          className="os-launchpad-close-btn"
          aria-label={t("关闭窗口化启动台", "Close Windowed Launchpad")}
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      {filteredEntries.length > 0 ? (
        <div className="os-launchpad-grid" role="list">
          {filteredEntries.map((entry) => {
            const label = locale === "zh" ? entry.labelZh : entry.labelEn;
            return (
              <button
                key={entry.id}
                type="button"
                role="listitem"
                className="os-launchpad-item"
                onClick={() => activateEntry(entry)}
              >
                <span className="os-launchpad-squircle">
                  <img src={entry.iconSrc} width={64} height={64} alt="" draggable={false} />
                </span>
                <span className="os-launchpad-capsule">{label}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="os-launchpad-empty" role="status">
          {t("未找到匹配应用，试试输入 jl / dt / ip / ai", "No matching apps — try typing resume, atlas, or mirror")}
        </div>
      )}
    </section>
  );
}
