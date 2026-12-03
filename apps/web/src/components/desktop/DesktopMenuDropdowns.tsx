import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { emitShellEvent } from "../../lib/shell-bus";
import { desktopIcons, type DesktopPage } from "./DesktopDock";
import type { SnapMode } from "./DesktopWindow";
import { OPEN_STATUS_EVENT } from "./DynamicIsland";
import { dispatchGlassToast } from "./DesktopToastStack";
import { CLOSE_APP_MENU_EVENT, CLOSE_MENUBAR_DROPDOWNS_EVENT } from "./DesktopAppMenu";
import { preloadDesktopTarget } from "../../app-shell/workspace-preload";

type MenuBarSectionId = "desktop" | "window" | "go";

function eventElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof (target as { closest?: unknown }).closest === "function") return target as Element;
  const parent = (target as { parentElement?: unknown }).parentElement;
  if (parent && typeof Element !== "undefined" && parent instanceof Element) return parent;
  return null;
}

const SCENIC_WALLPAPER_ROTATION = [
  { url: "/wallpapers/nature-matterhorn.jpg", zh: "马特洪峰雪岭 (8K)", en: "Matterhorn Snow Peak (8K)" },
  { url: "/wallpapers/alps-lake.jpg", zh: "阿尔卑斯镜湖 (8K)", en: "Swiss Alpine Mirror Lake (8K)" },
  { url: "/wallpapers/nature-reine-norway.jpg", zh: "罗弗敦峡湾雪峰 (4K)", en: "Lofoten Fjord Peaks (4K)" },
  { url: "/wallpapers/aurora-iceland.jpg", zh: "冰岛极光雪原 (8K)", en: "Iceland Snow Aurora (8K)" },
  { url: "/wallpapers/mount-fuji.jpg", zh: "富士雪岭暮霞 (8K)", en: "Mount Fuji Dusk (8K)" },
] as const;

const MENU_ORDER: readonly MenuBarSectionId[] = ["desktop", "window", "go"];

export interface DesktopMenuDropdownsProps {
  page: DesktopPage;
  onNavigate: (page: DesktopPage) => void;
  desktopWidgetsOpen: boolean;
  onToggleDesktopWidgets: () => void;
  desktopWidgetsPinTop: boolean;
  onToggleDesktopWidgetsPinTop: () => void;
  onResetDesktopWidgets: () => void;
  windowSnapMode: SnapMode;
  onSelectWindowSnap: (mode: SnapMode) => void;
  onMinimizeWindow: (options?: { shiftKey?: boolean }) => void;
  mainHidden: boolean;
  onToggleShowDesktop: () => void;
  iphoneMirrorOpen: boolean;
  onToggleIphoneMirror: () => void;
  windowedLaunchpadOpen: boolean;
  onToggleWindowedLaunchpad: () => void;
  onOpenSettings: () => void;
}

export function DesktopMenuDropdowns({
  page,
  onNavigate,
  desktopWidgetsOpen,
  onToggleDesktopWidgets,
  desktopWidgetsPinTop,
  onToggleDesktopWidgetsPinTop,
  onResetDesktopWidgets,
  windowSnapMode,
  onSelectWindowSnap,
  onMinimizeWindow,
  mainHidden,
  onToggleShowDesktop,
  iphoneMirrorOpen,
  onToggleIphoneMirror,
  windowedLaunchpadOpen,
  onToggleWindowedLaunchpad,
  onOpenSettings,
}: DesktopMenuDropdownsProps) {
  const {
    t,
    theme,
    setTheme,
    wallpaper = "aurora",
    stageRailOpen = false,
    dockAutoHide = true,
    menuBarAutoHide = false,
    setDesktopPreferences,
  } = useUiPreferences();

  const [openMenuId, setOpenMenuId] = useState<MenuBarSectionId | null>(null);
  const [lastMenuId, setLastMenuId] = useState<MenuBarSectionId | null>(null);
  if (openMenuId !== null && openMenuId !== lastMenuId) {
    setLastMenuId(openMenuId);
  }
  const menuPresence = useAnimatedPresence(openMenuId !== null, 140);
  const renderedMenuId = openMenuId ?? (menuPresence.mounted ? lastMenuId : null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<Record<MenuBarSectionId, HTMLButtonElement | null>>({
    desktop: null,
    window: null,
    go: null,
  });
  const dropdownRef = useRef<HTMLDivElement>(null);

  const closeMenu = useCallback((restoreTrigger?: MenuBarSectionId) => {
    setOpenMenuId(null);
    if (restoreTrigger) {
      triggerRefs.current[restoreTrigger]?.focus({ preventScroll: true });
    }
  }, []);

  useEffect(() => {
    const onExternalClose = () => setOpenMenuId(null);
    window.addEventListener(CLOSE_MENUBAR_DROPDOWNS_EVENT, onExternalClose);
    return () => window.removeEventListener(CLOSE_MENUBAR_DROPDOWNS_EVENT, onExternalClose);
  }, []);

  useEffect(() => {
    if (!openMenuId) return;
    // Ensure native <details class="os-app-menu"> closes when switching to a menu bar dropdown
    const bar = rootRef.current?.closest(".os-menubar") ?? document;
    const appMenu = bar.querySelector<HTMLDetailsElement>(".os-app-menu[open]");
    if (appMenu) appMenu.open = false;
    window.dispatchEvent(new window.Event(CLOSE_APP_MENU_EVENT));

    const onPointerDown = (event: PointerEvent) => {
      const el = eventElement(event.target);
      if (!el || !rootRef.current?.contains(el)) {
        setOpenMenuId(null);
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const el = eventElement(event.target);
      if (!el || !rootRef.current?.contains(el)) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [openMenuId]);

  const cycleScenicWallpaper = useCallback(() => {
    const normalized = wallpaper.replace(/\?v=\d+$/, "");
    const currentIdx = SCENIC_WALLPAPER_ROTATION.findIndex((item) => item.url === normalized);
    const nextIdx =
      currentIdx >= 0
        ? (currentIdx + 1) % SCENIC_WALLPAPER_ROTATION.length
        : normalized === "aurora"
          ? 1
          : 0;
    const next = SCENIC_WALLPAPER_ROTATION[nextIdx]!;
    setDesktopPreferences({ wallpaper: next.url });
    dispatchGlassToast({
      id: "scenic-wallpaper-cycle",
      title: t("冰晶壁纸实时切换", "Scenic Wallpaper Switched"),
      body: t(next.zh, next.en),
      badge: t("420ms 折射过渡", "420ms Crossfade"),
      tone: "cyan",
    });
  }, [wallpaper, setDesktopPreferences, t]);

  const goWorkspaces: ReadonlyArray<{ id: DesktopPage; label: string; shortcut: string }> = useMemo(
    () => [
      { id: "home", label: t("今日与目标", "Today & Goals"), shortcut: "⌘1" },
      { id: "resume", label: t("简历工作室", "Resume Studio"), shortcut: "⌘2" },
      { id: "agent", label: t("AI 职业顾问", "AI Career Coach"), shortcut: "⌘3" },
      { id: "opportunities", label: t("机会与投递", "Opportunities"), shortcut: "⌘4" },
      { id: "atlas", label: t("岗位地图", "Opportunity Atlas"), shortcut: "⌘5" },
      { id: "growth", label: t("成长工坊", "Growth Studio"), shortcut: "⌘6" },
      { id: "resources", label: t("知识与资料库", "Knowledge & Sources"), shortcut: "⌘7" },
      { id: "autopilot", label: t("自动化工坊", "Autopilot Studio"), shortcut: "⌘8" },
    ],
    [t],
  );

  const focusDropdownItem = useCallback((index: "first" | "last" | number) => {
    window.requestAnimationFrame(() => {
      const items = Array.from(
        dropdownRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]') ?? [],
      );
      if (!items.length) return;
      const target =
        index === "first"
          ? items[0]
          : index === "last"
            ? items[items.length - 1]
            : items[((index % items.length) + items.length) % items.length];
      target?.focus({ preventScroll: true });
    });
  }, []);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!openMenuId) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(openMenuId);
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      const idx = MENU_ORDER.indexOf(openMenuId);
      const step = event.key === "ArrowRight" ? 1 : -1;
      const nextId = MENU_ORDER[(idx + step + MENU_ORDER.length) % MENU_ORDER.length]!;
      setOpenMenuId(nextId);
      focusDropdownItem("first");
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      const items = Array.from(
        dropdownRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]') ?? [],
      );
      if (!items.length) return;
      if (event.key === "Home") {
        items[0]?.focus({ preventScroll: true });
        return;
      }
      if (event.key === "End") {
        items[items.length - 1]?.focus({ preventScroll: true });
        return;
      }
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      const nextIdx =
        currentIdx === -1
          ? event.key === "ArrowDown"
            ? 0
            : items.length - 1
          : (currentIdx + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[nextIdx]?.focus({ preventScroll: true });
    }
  };

  const triggers: ReadonlyArray<{ id: MenuBarSectionId; label: string }> = [
    { id: "desktop", label: t("桌面", "Desktop") },
    { id: "window", label: t("窗口", "Window") },
    { id: "go", label: t("前往", "Go") },
  ];

  return (
    <div
      ref={rootRef}
      className="os-menubar-menus no-print"
      role="menubar"
      aria-label={t("桌面顶部菜单", "Desktop top menu")}
      onKeyDown={handleMenuKeyDown}
    >
      {triggers.map((menu) => {
        const isOpen = openMenuId === menu.id;
        const isRendered = menuPresence.mounted && renderedMenuId === menu.id;
        return (
          <div key={menu.id} className="os-menubar-menu-anchor">
            <button
              ref={(el) => {
                triggerRefs.current[menu.id] = el;
              }}
              type="button"
              role="menuitem"
              className="os-menubar-menu-trigger"
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={() => {
                setOpenMenuId((prev) => (prev === menu.id ? null : menu.id));
              }}
              onPointerEnter={(event) => {
                if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") return;
                const bar = rootRef.current?.closest(".os-menubar") ?? document;
                const openAppMenu = bar.querySelector<HTMLDetailsElement>(".os-app-menu[open]");
                if (openAppMenu) {
                  openAppMenu.open = false;
                  window.dispatchEvent(new window.Event(CLOSE_APP_MENU_EVENT));
                  setOpenMenuId(menu.id);
                  return;
                }
                if (openMenuId !== null && openMenuId !== menu.id) {
                  setOpenMenuId(menu.id);
                }
              }}
              onKeyDown={(event) => {
                if (!openMenuId && (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  setOpenMenuId(menu.id);
                  focusDropdownItem("first");
                }
              }}
            >
              {menu.label}
            </button>

            {isRendered && menu.id === "desktop" && (
              <div
                ref={dropdownRef}
                className="os-menubar-dropdown bm-prism-rim"
                role="menu"
                data-state={menuPresence.phase}
                aria-hidden={menuPresence.phase === "closing" ? "true" : undefined}
                onAnimationEnd={menuPresence.onAnimationEnd}
                aria-label={t("桌面菜单", "Desktop menu")}
              >
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={desktopWidgetsOpen}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onToggleDesktopWidgets();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {desktopWidgetsOpen && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("显示桌面小组件", "Show Desktop Widgets")}</span>
                  <kbd className="os-menubar-kbd">⌘⇧W</kbd>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={desktopWidgetsPinTop}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onToggleDesktopWidgetsPinTop();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {desktopWidgetsPinTop && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("小组件置顶悬浮", "Keep Widgets Above Windows")}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onResetDesktopWidgets();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">{t("重置小组件默认叠放", "Reset Smart Widget Stacks")}</span>
                </button>

                <div className="os-menubar-divider" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    cycleScenicWallpaper();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">{t("切换雪山 / 镜湖冰晶壁纸", "Cycle 8K Alpine & Lake Wallpapers")}</span>
                  <kbd className="os-menubar-kbd">8K</kbd>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={stageRailOpen}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    setDesktopPreferences({ stageRailOpen: !stageRailOpen });
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {stageRailOpen && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("台前调度 (3D 透视侧栏)", "Stage Manager (3D Rail)")}</span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={dockAutoHide}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    setDesktopPreferences({ dockAutoHide: !dockAutoHide });
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {dockAutoHide && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("自动隐藏程序坞", "Auto-Hide Dock")}</span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={menuBarAutoHide}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    setDesktopPreferences({ menuBarAutoHide: !menuBarAutoHide });
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {menuBarAutoHide && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("自动隐藏顶部菜单栏", "Auto-Hide Top Menu Bar")}</span>
                </button>

                <div className="os-menubar-divider" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    setTheme(theme === "dark" ? "light" : "dark");
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">
                    {theme === "dark"
                      ? t("切换冰晶日光外观", "Switch to Daylight Ice-Crystal")
                      : t("切换黑曜石夜览外观", "Switch to Obsidian Dark")}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    emitShellEvent("betterme:open-settings", "desktop");
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">{t("桌面与程序坞设置…", "Desktop & Dock Settings…")}</span>
                </button>
              </div>
            )}

            {isRendered && menu.id === "window" && (
              <div
                ref={dropdownRef}
                className="os-menubar-dropdown bm-prism-rim"
                role="menu"
                data-state={menuPresence.phase}
                aria-hidden={menuPresence.phase === "closing" ? "true" : undefined}
                onAnimationEnd={menuPresence.onAnimationEnd}
                aria-label={t("窗口菜单", "Window menu")}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onClick={(event) => {
                    onMinimizeWindow({ shiftKey: event.shiftKey });
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">{t("最小化窗口", "Minimize Window")}</span>
                  <kbd className="os-menubar-kbd">⌘M</kbd>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!mainHidden && windowSnapMode === "maximized"}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onSelectWindowSnap("maximized");
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {!mainHidden && windowSnapMode === "maximized" && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("铺满工作区", "Fill Workspace Stage")}</span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!mainHidden && windowSnapMode === "centered"}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onSelectWindowSnap("centered");
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {!mainHidden && windowSnapMode === "centered" && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("居中冰晶浮动视窗 (75%)", "Centered Ice-Crystal Window (75%)")}</span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!mainHidden && windowSnapMode === "split-left"}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onSelectWindowSnap("split-left");
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {!mainHidden && windowSnapMode === "split-left" && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("左半屏分屏", "Tile Window to Left")}</span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!mainHidden && windowSnapMode === "split-right"}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onSelectWindowSnap("split-right");
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {!mainHidden && windowSnapMode === "split-right" && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("右半屏分屏", "Tile Window to Right")}</span>
                </button>

                <div className="os-menubar-divider" role="separator" />

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={iphoneMirrorOpen}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onToggleIphoneMirror();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {iphoneMirrorOpen && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("iPhone 16 Pro 镜像", "iPhone 16 Pro Mirroring")}</span>
                  <kbd className="os-menubar-kbd">F8</kbd>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={windowedLaunchpadOpen}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onToggleWindowedLaunchpad();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {windowedLaunchpadOpen && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("窗口化毛玻璃启动台", "Windowed Glass Launchpad")}</span>
                  <kbd className="os-menubar-kbd">⌘K</kbd>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={mainHidden}
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    onToggleShowDesktop();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true">
                    {mainHidden && <Check size={13} />}
                  </span>
                  <span className="os-menubar-item-label">{t("显示桌面 (收起全部窗口)", "Show Desktop")}</span>
                </button>
              </div>
            )}

            {isRendered && menu.id === "go" && (
              <div
                ref={dropdownRef}
                className="os-menubar-dropdown bm-prism-rim"
                role="menu"
                data-state={menuPresence.phase}
                aria-hidden={menuPresence.phase === "closing" ? "true" : undefined}
                onAnimationEnd={menuPresence.onAnimationEnd}
                aria-label={t("前往工作区菜单", "Go to workspace menu")}
              >
                {goWorkspaces.map((ws) => {
                  const active = page === ws.id && !mainHidden;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={active}
                      className="os-menubar-dropdown-item"
                      onPointerEnter={() => preloadDesktopTarget(ws.id)}
                      onPointerDown={() => preloadDesktopTarget(ws.id)}
                      onFocus={() => preloadDesktopTarget(ws.id)}
                      onClick={() => {
                        onNavigate(ws.id);
                        closeMenu();
                      }}
                    >
                      <span className="os-menubar-check" aria-hidden="true">
                        {active && <Check size={13} />}
                      </span>
                      <span className="os-menubar-go-icon" aria-hidden="true">
                        <img src={desktopIcons[ws.id]} alt="" draggable={false} />
                      </span>
                      <span className="os-menubar-item-label">{ws.label}</span>
                      <kbd className="os-menubar-kbd">{ws.shortcut}</kbd>
                    </button>
                  );
                })}

                <div className="os-menubar-divider" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onClick={() => {
                    window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT));
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">{t("AI 额度与引擎管家 (灵动岛)", "AI Quota & Engine Hub (Island)")}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="os-menubar-dropdown-item"
                  onPointerEnter={() => preloadDesktopTarget("settings")}
                  onPointerDown={() => preloadDesktopTarget("settings")}
                  onClick={() => {
                    onOpenSettings();
                    closeMenu();
                  }}
                >
                  <span className="os-menubar-check" aria-hidden="true" />
                  <span className="os-menubar-item-label">{t("系统设置…", "System Settings…")}</span>
                  <kbd className="os-menubar-kbd">⌘,</kbd>
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
