import { SPEED_TITLE_THEMES, type SpeedTitleTheme } from "@better-me/agent-contracts/agent-companion-telemetry";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft, ArrowUpRight, Check, ChevronRight, Eye, EyeOff, Gauge, Maximize2, Minus, MoonStar, Pin,
  Plus, RotateCcw, Settings2, Sparkles, VenetianMask, type LucideIcon,
} from "lucide-react";
import { PET_FLOAT_MAX_ZOOM, PET_FLOAT_MIN_ZOOM, type Point } from "../lib/pet-float-layout";
import "./agent-pet-context-menu.css";

export type AgentPetContextAction =
  | { type: "open-agent" | "open-settings" | "reset" | "toggle-name" | "toggle-motion" | "toggle-desktop" | "toggle-idle-hide" | "hide" }
  | { type: "set-role"; role: string }
  | { type: "set-speed-theme"; theme: SpeedTitleTheme }
  | { type: "zoom"; factor: number };

type MenuPage = "main" | "roles" | "size" | "speed-theme";

interface AgentPetContextMenuProps {
  anchor: Point;
  locale: "zh" | "en";
  role: string;
  roles: readonly { id: string; label: string }[];
  zoom?: number;
  showName: boolean;
  motion: boolean;
  speedTheme?: SpeedTitleTheme;
  idleHide?: boolean;
  detached?: boolean;
  onAction: (action: AgentPetContextAction) => void;
  onClose: (restoreFocus: boolean) => void;
}

interface MenuItemProps {
  icon?: LucideIcon;
  label: string;
  value?: string;
  checked?: boolean;
  radio?: boolean;
  page?: MenuPage;
  disabled?: boolean;
  onClick: () => void;
}

function MenuItem({ icon: Icon, label, value, checked, radio, page, disabled, onClick }: MenuItemProps) {
  return (
    <button type="button" className="agent-pet-context-item" tabIndex={-1}
      role={radio ? "menuitemradio" : checked !== undefined ? "menuitemcheckbox" : "menuitem"}
      aria-checked={checked} aria-haspopup={page ? "menu" : undefined}
      data-menu-page={page} disabled={disabled} onClick={onClick}>
      <span className="agent-pet-context-icon" aria-hidden="true">{Icon && <Icon size={15} strokeWidth={1.8} />}</span>
      <span className="agent-pet-context-label">{label}</span>
      {value && <span className="agent-pet-context-value">{value}</span>}
      {checked && <Check className="agent-pet-context-check" size={15} aria-hidden="true" />}
      {page && <ChevronRight className="agent-pet-context-chevron" size={14} aria-hidden="true" />}
    </button>
  );
}

const boundsInset = 8;
const anchorGap = 4;
const scales = [PET_FLOAT_MIN_ZOOM, 1, 1.5, PET_FLOAT_MAX_ZOOM];

function menuPosition(anchor: number, size: number, start: number, available: number) {
  const lower = start + boundsInset;
  const upper = start + available - boundsInset - size;
  const after = anchor + anchorGap;
  const before = anchor - anchorGap - size;
  const preferred = after > upper && before >= lower ? before : after;
  return Math.max(lower, Math.min(upper, preferred));
}

export function AgentPetContextMenu({
  anchor, locale, role, roles, zoom = 1, showName, motion, speedTheme = "vehicle", idleHide = false, detached, onAction, onClose,
}: AgentPetContextMenuProps) {
  const [page, setPage] = useState<MenuPage>("main");
  const panel = useRef<HTMLDivElement>(null);
  const returnPage = useRef<"roles" | "size" | "speed-theme">(null);
  const t = (zh: string, en: string) => locale === "zh" ? zh : en;
  const labels = {
    main: t("Agent 右键菜单", "Agent context menu"),
    roles: t("角色", "Character"),
    size: t("大小", "Size"),
    "speed-theme": t("速度称号", "Speed titles"),
  };

  useLayoutEffect(() => {
    const menu = panel.current;
    if (!menu) return;
    const viewport = window.visualViewport;
    const place = () => {
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      menu.style.maxWidth = `${Math.max(0, width - boundsInset * 2)}px`;
      menu.style.maxHeight = `${Math.max(0, height - boundsInset * 2)}px`;
      const { width: menuWidth, height: menuHeight } = menu.getBoundingClientRect();
      menu.style.left = `${menuPosition(anchor.x, menuWidth, left, width)}px`;
      menu.style.top = `${menuPosition(anchor.y, menuHeight, top, height)}px`;
    };
    place();
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [anchor.x, anchor.y, page, roles.length]);

  useLayoutEffect(() => {
    const menu = panel.current;
    if (!menu) return;
    menu.scrollTop = 0;
    const target = page === "main" && returnPage.current
      ? menu.querySelector<HTMLButtonElement>(`[data-menu-page="${returnPage.current}"]`)
      : menu.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]');
    const item = target ?? menu.querySelector<HTMLButtonElement>(".agent-pet-context-item");
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page]);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (panel.current && !event.composedPath().includes(panel.current)) onClose(false);
    };
    const blur = () => onClose(false);
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("blur", blur);
    };
  }, [onClose]);

  function openSubmenu(next: "roles" | "size" | "speed-theme") {
    returnPage.current = next;
    setPage(next);
  }

  function choose(action: AgentPetContextAction) {
    const focusDestination = action.type === "open-agent" || action.type === "open-settings" ||
      action.type === "toggle-desktop" || action.type === "hide";
    onClose(!focusDestination);
    onAction(action);
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || (event.key === "ArrowLeft" && page !== "main")) {
      event.preventDefault();
      event.stopPropagation();
      if (page === "main") onClose(true);
      else setPage("main");
      return;
    }
    if (event.key === "Tab") {
      onClose(true);
      return;
    }
    if (event.key === "ArrowRight") {
      const destination = (event.target as HTMLElement).dataset.menuPage;
      if (destination === "roles" || destination === "size" || destination === "speed-theme") {
        event.preventDefault();
        event.stopPropagation();
        openSubmenu(destination);
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    event.stopPropagation();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".agent-pet-context-item:not(:disabled)")];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (current + 1) % items.length
      : current <= 0 ? items.length - 1 : current - 1;
    items[next]?.focus({ preventScroll: true });
    items[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  const roleLabel = roles.find(item => item.id === role)?.label;
  const speedThemeMeta = SPEED_TITLE_THEMES.find(item => item.id === speedTheme) ?? SPEED_TITLE_THEMES[0]!;
  const speedThemeLabel = locale === "en" ? speedThemeMeta.en : speedThemeMeta.zh;
  return createPortal(
    <div ref={panel} className="agent-pet-context-menu no-print" role="menu" aria-label={labels[page]}
      onKeyDown={handleKeys} onContextMenu={event => event.preventDefault()}>
      {page !== "main" && <>
        <MenuItem icon={ArrowLeft} label={t("返回", "Back")} value={labels[page]} onClick={() => setPage("main")} />
        <hr role="separator" />
      </>}
      {page === "roles" && roles.map(item => <MenuItem key={item.id} label={item.label} radio checked={role === item.id}
        onClick={() => choose({ type: "set-role", role: item.id })} />)}
      {page === "speed-theme" && SPEED_TITLE_THEMES.map(item => (
        <MenuItem key={item.id} label={locale === "en" ? item.en : item.zh} radio checked={speedTheme === item.id}
          onClick={() => choose({ type: "set-speed-theme", theme: item.id })} />
      ))}
      {page === "size" && <>
        <MenuItem icon={Minus} label={t("缩小", "Shrink")} disabled={zoom <= PET_FLOAT_MIN_ZOOM}
          onClick={() => choose({ type: "zoom", factor: 1 / 1.2 })} />
        <MenuItem icon={Plus} label={t("放大", "Enlarge")} disabled={zoom >= PET_FLOAT_MAX_ZOOM}
          onClick={() => choose({ type: "zoom", factor: 1.2 })} />
        <hr role="separator" />
        {scales.map(scale => <MenuItem key={scale} label={`${Math.round(scale * 100)}%`} radio checked={Math.abs(zoom - scale) < 0.005}
          onClick={() => choose({ type: "zoom", factor: scale / zoom })} />)}
        <hr role="separator" />
        <MenuItem icon={RotateCcw} label={t("恢复默认位置和大小", "Reset position and size")}
          onClick={() => choose({ type: "reset" })} />
      </>}
      {page === "main" && <>
        <MenuItem icon={ArrowUpRight} label={t("打开 Agent 面板", "Open Agent panel")}
          onClick={() => choose({ type: "open-agent" })} />
        <MenuItem icon={Settings2} label={t("角色设置", "Character settings")}
          onClick={() => choose({ type: "open-settings" })} />
        <hr role="separator" />
        <MenuItem icon={VenetianMask} label={labels.roles} value={roleLabel} page="roles"
          onClick={() => openSubmenu("roles")} />
        <MenuItem icon={Maximize2} label={labels.size} value={`${Math.round(zoom * 100)}%`} page="size"
          onClick={() => openSubmenu("size")} />
        <MenuItem icon={Gauge} label={labels["speed-theme"]} value={speedThemeLabel} page="speed-theme"
          onClick={() => openSubmenu("speed-theme")} />
        <MenuItem icon={Eye} label={t("显示 Agent 名称", "Show Agent name")} checked={showName}
          onClick={() => choose({ type: "toggle-name" })} />
        <MenuItem icon={Sparkles} label={t("角色动效", "Character motion")} checked={motion}
          onClick={() => choose({ type: "toggle-motion" })} />
        <MenuItem icon={MoonStar} label={t("闲置时隐藏", "Hide when idle")} checked={idleHide}
          onClick={() => choose({ type: "toggle-idle-hide" })} />
        <hr role="separator" />
        {detached !== undefined && <MenuItem icon={Pin} label={t("系统置顶", "Always on top")} checked={detached}
          onClick={() => choose({ type: "toggle-desktop" })} />}
        <MenuItem icon={EyeOff} label={t("隐藏悬浮角色", "Hide floating character")}
          onClick={() => choose({ type: "hide" })} />
      </>}
    </div>,
    document.body,
  );
}
