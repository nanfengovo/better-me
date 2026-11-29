import { useEffect, useRef, type CSSProperties, type RefObject } from "react";
import {
  AppWindow,
  Cpu,
  Eye,
  Layers,
  LayoutGrid,
  Maximize2,
  Moon,
  PanelTop,
  Search,
  Settings2,
  Smartphone,
  Sparkles,
  Sun,
} from "lucide-react";
import { useAgentSidebar } from "../AgentSidebar";
import { useUiPreferences } from "../../lib/ui-preferences";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { OPEN_STATUS_EVENT } from "./DynamicIsland";

export function DesktopControlCenter({
  open,
  onClose,
  pageTitle,
  focused,
  onToggleFocus,
  windowFloating,
  onToggleWindowFloat,
  onOpenLaunchpad,
  onOpenSettings,
  desktopWidgetsOpen = true,
  onToggleDesktopWidgets,
  iphoneMirrorOpen = false,
  onToggleIphoneMirror,
  triggerRef,
}: {
  open: boolean;
  onClose: () => void;
  pageTitle: string;
  focused: boolean;
  onToggleFocus?: () => void;
  windowFloating: boolean;
  onToggleWindowFloat: () => void;
  onOpenLaunchpad: () => void;
  onOpenSettings: () => void;
  desktopWidgetsOpen?: boolean;
  onToggleDesktopWidgets?: () => void;
  iphoneMirrorOpen?: boolean;
  onToggleIphoneMirror?: () => void;
  triggerRef: RefObject<HTMLElement | null>;
}) {
  const sidebar = useAgentSidebar();
  const {
    t,
    theme,
    setTheme,
    stageRailOpen = false,
    menuBarAutoHide = false,
    reduceMotion = false,
    windowOpacity = 0.92,
    windowBlur = 24,
    setDesktopPreferences,
  } = useUiPreferences();
  const panelRef = useRef<HTMLDivElement>(null);
  const presence = useAnimatedPresence(open, 150);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const raw = event.target;
      const target =
        raw && typeof Element !== "undefined" && raw instanceof Element
          ? raw
          : (raw as { parentElement?: Element | null } | null)?.parentElement ?? null;
      if (target && (panelRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, triggerRef]);

  if (!presence.mounted) return null;

  const opacityPct = Math.round(((windowOpacity - 0.35) / 0.65) * 100);
  const blurPct = Math.round((windowBlur / 36) * 100);
  const opacityClamped = Math.max(6, Math.min(100, opacityPct));
  const blurClamped = Math.max(4, Math.min(100, blurPct));

  return (
    <div
      ref={panelRef}
      className="os-control-center bm-prism-rim no-print"
      role="dialog"
      aria-modal="false"
      data-state={presence.phase}
      aria-hidden={presence.phase === "closing" ? "true" : undefined}
      onAnimationEnd={presence.onAnimationEnd}
      aria-label={t("冰晶控制中心", "Ice-Crystal Control Center")}
    >
      {/* Tier 1: 2-Column Bento Top Strip */}
      <div className="os-cc-bento-top">
        <div className="os-cc-tile os-cc-tile-switches os-cc-tile-status">
          <button
            type="button"
            className="os-cc-switch-row"
            data-active="true"
            data-tone="blue"
            aria-label={t("控制中心：打开系统状态与 AI 额度管家", "Control Center: Open AI quota & telemetry")}
            onClick={() => {
              onClose();
              window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT));
            }}
          >
            <span className="os-cc-switch-disc" aria-hidden="true">
              <Cpu size={13} />
            </span>
            <span className="os-cc-switch-copy">
              <strong>{t("AI 引擎", "AI Engine")}</strong>
              <small>{t("额度与遥测", "Telemetry")}</small>
            </span>
          </button>

          <button
            type="button"
            className="os-cc-switch-row"
            data-active={stageRailOpen ? "true" : undefined}
            data-tone="green"
            aria-pressed={stageRailOpen}
            aria-label={t("控制中心：切换台前调度侧栏", "Control Center: Toggle Stage Manager rail")}
            onClick={() => setDesktopPreferences({ stageRailOpen: !stageRailOpen })}
          >
            <span className="os-cc-switch-disc" aria-hidden="true">
              <Layers size={13} />
            </span>
            <span className="os-cc-switch-copy">
              <strong>{t("台前调度", "Stage Rail")}</strong>
              <small>{stageRailOpen ? t("已开启", "Active") : t("已收起", "Off")}</small>
            </span>
          </button>

          <button
            type="button"
            className="os-cc-switch-row"
            data-active={menuBarAutoHide ? "true" : undefined}
            data-tone="blue"
            aria-pressed={menuBarAutoHide}
            aria-label={t("控制中心：切换顶栏自动隐藏", "Control Center: Toggle menu bar auto-hide")}
            onClick={() => setDesktopPreferences({ menuBarAutoHide: !menuBarAutoHide })}
          >
            <span className="os-cc-switch-disc" aria-hidden="true">
              <PanelTop size={13} />
            </span>
            <span className="os-cc-switch-copy">
              <strong>{t("沉浸顶栏", "Menu Bar")}</strong>
              <small>{menuBarAutoHide ? t("自动呼吸", "Auto-hide") : t("常驻锁定", "Pinned")}</small>
            </span>
          </button>
        </div>

        <div className="os-cc-tile os-cc-tile-hub">
          <div className="os-cc-hub-head">
            <span className="os-cc-hub-glyph" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <div className="os-cc-hub-copy">
              <strong>BetterMe OS</strong>
              <small>{pageTitle}</small>
            </div>
          </div>

          <div className="os-cc-hub-actions">
            {onToggleDesktopWidgets ? (
              <button
                type="button"
                className="os-cc-mini-pill"
                aria-pressed={desktopWidgetsOpen}
                aria-label={t("控制中心：切换桌面小组件", "Control Center: Toggle desktop widgets")}
                onClick={onToggleDesktopWidgets}
              >
                <LayoutGrid size={12} />
                <span>{t("桌面小组件", "Widgets")}</span>
              </button>
            ) : (
              <button
                type="button"
                className="os-cc-mini-pill"
                aria-label={t("控制中心：唤起启动台", "Control Center: Open Launchpad")}
                onClick={() => {
                  onClose();
                  onOpenLaunchpad();
                }}
              >
                <Search size={12} />
                <span>{t("⌘K 启动台", "⌘K Launch")}</span>
              </button>
            )}
            {onToggleIphoneMirror ? (
              <button
                type="button"
                className="os-cc-mini-pill os-cc-mini-pill-half"
                aria-pressed={iphoneMirrorOpen}
                aria-label={t("控制中心：切换 iPhone 16 Pro 镜像", "Control Center: Toggle iPhone 16 Pro Mirror")}
                onClick={onToggleIphoneMirror}
              >
                <Smartphone size={12} />
                <span>{t("镜像", "Mirror")}</span>
              </button>
            ) : (
              <button
                type="button"
                className="os-cc-mini-pill os-cc-mini-pill-half"
                aria-pressed={Boolean(sidebar?.open)}
                aria-label={t("控制中心：切换伴写侧栏", "Control Center: Toggle Agent sidebar")}
                onClick={() => {
                  if (sidebar?.open) sidebar.hide();
                  else sidebar?.show("conversation", "writing");
                }}
              >
                <Sparkles size={12} />
                <span>{t("伴写栏", "Copilot")}</span>
              </button>
            )}
            <button
              type="button"
              className="os-cc-mini-pill os-cc-mini-pill-half"
              aria-label={t("控制中心：前往全部系统设置", "Control Center: Open all settings")}
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
            >
              <Settings2 size={12} />
              <span>{t("设置", "Settings")}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Tier 2: 4 Circular Tinted Refractive Glass Orbs */}
      <div className="os-cc-orbs" role="group" aria-label={t("快捷材质与视图开关", "Quick material & view toggles")}>
        <button
          type="button"
          className="os-cc-orb-item"
          data-orb="amber"
          data-active={theme === "dark" ? "true" : undefined}
          aria-pressed={theme === "dark"}
          aria-label={t("控制中心：切换深浅冰晶外观", "Control Center: Toggle light/dark polarity")}
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          <span className="os-cc-orb" aria-hidden="true">
            {theme === "dark" ? <Moon size={19} /> : <Sun size={19} />}
          </span>
          <span className="os-cc-orb-label">{theme === "dark" ? t("黑曜石夜览", "Obsidian") : t("冰晶日光", "Daylight")}</span>
        </button>

        <button
          type="button"
          className="os-cc-orb-item"
          data-orb="indigo"
          data-active={focused ? "true" : undefined}
          aria-pressed={focused}
          aria-label={t("控制中心：切换专注模式", "Control Center: Toggle focus mode")}
          onClick={() => {
            if (onToggleFocus) onToggleFocus();
            else setDesktopPreferences({ menuBarAutoHide: !menuBarAutoHide, dockAutoHide: true });
          }}
        >
          <span className="os-cc-orb" aria-hidden="true">
            <Maximize2 size={18} />
          </span>
          <span className="os-cc-orb-label">{t("专注视图", "Focus")}</span>
        </button>

        <button
          type="button"
          className="os-cc-orb-item"
          data-orb="blue"
          data-active={windowFloating ? "true" : undefined}
          aria-pressed={windowFloating}
          aria-label={t("控制中心：切换浮动与铺满窗口", "Control Center: Toggle floating window")}
          onClick={onToggleWindowFloat}
        >
          <span className="os-cc-orb" aria-hidden="true">
            <AppWindow size={18} />
          </span>
          <span className="os-cc-orb-label">{windowFloating ? t("浮动视窗", "Windowed") : t("铺满工作区", "Full Stage")}</span>
        </button>

        <button
          type="button"
          className="os-cc-orb-item"
          data-orb="emerald"
          data-active={reduceMotion ? "true" : undefined}
          aria-pressed={reduceMotion}
          aria-label={t("控制中心：切换减弱动态效果", "Control Center: Toggle reduced motion")}
          onClick={() => setDesktopPreferences({ reduceMotion: !reduceMotion })}
        >
          <span className="os-cc-orb" aria-hidden="true">
            <Eye size={18} />
          </span>
          <span className="os-cc-orb-label">{t("减弱动效", "Calm Motion")}</span>
        </button>
      </div>

      {/* Tier 3: 2 Live Gradient Capsule Sliders */}
      <div className="os-cc-sliders">
        <label
          className="os-cc-slider-card"
          data-tone="cyan"
          style={
            {
              "--cc-fill": `${opacityClamped}%`,
              "--cc-scale": String(opacityClamped / 100),
            } as CSSProperties
          }
        >
          <span className="os-cc-slider-head">
            <span>{t("窗口冰晶通透度", "Window Ice Opacity")}</span>
            <b>{Math.round(windowOpacity * 100)}%</b>
          </span>
          <span className="os-cc-slider-track">
            <span className="os-cc-slider-fill" aria-hidden="true" />
            <input
              type="range"
              min="0.35"
              max="1"
              step="0.01"
              value={windowOpacity}
              aria-label={t("控制中心：窗口冰晶通透度", "Control Center: Window opacity")}
              onChange={(event) => {
                const next = Number.parseFloat(event.target.value);
                setDesktopPreferences({ windowOpacity: next, menuOpacity: Math.min(next, 0.95) });
              }}
            />
          </span>
        </label>

        <label
          className="os-cc-slider-card"
          data-tone="emerald"
          style={
            {
              "--cc-fill": `${blurClamped}%`,
              "--cc-scale": String(blurClamped / 100),
            } as CSSProperties
          }
        >
          <span className="os-cc-slider-head">
            <span>{t("背景景深柔焦", "Backdrop Refraction Blur")}</span>
            <b>{windowBlur}px</b>
          </span>
          <span className="os-cc-slider-track">
            <span className="os-cc-slider-fill" aria-hidden="true" />
            <input
              type="range"
              min="0"
              max="36"
              step="1"
              value={windowBlur}
              aria-label={t("控制中心：背景景深柔焦", "Control Center: Window blur")}
              onChange={(event) => {
                setDesktopPreferences({ windowBlur: Number.parseInt(event.target.value, 10) });
              }}
            />
          </span>
        </label>
      </div>
    </div>
  );
}
