import { useCallback, useEffect, useRef, type AnimationEvent } from "react";
import { ChevronDown, Check } from "lucide-react";
import { desktopIcons, type DesktopPage } from "./DesktopDock";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { shouldSkipExitAnimation } from "../../lib/useAnimatedPresence";
import { preloadWorkspacePage } from "../../app-shell/workspace-preload";
import "./app-menu.css";

export const CLOSE_MENUBAR_DROPDOWNS_EVENT = "betterme:close-menubar-dropdowns";
export const CLOSE_APP_MENU_EVENT = "betterme:close-app-menu";

function eventElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof (target as { closest?: unknown }).closest === "function") return target as Element;
  const parent = (target as { parentElement?: unknown }).parentElement;
  if (parent && typeof Element !== "undefined" && parent instanceof Element) return parent;
  return null;
}

export function DesktopAppMenu({
  page,
  title,
  onNavigate,
}: {
  page: DesktopPage;
  title: string;
  onNavigate: (page: DesktopPage) => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { t } = useUiPreferences();
  const reduceMotion = useReducedMotion();

  const apps = [
    { id: "resume", label: t("简历工作室", "Resume studio") },
    { id: "agent", label: t("AI 顾问", "AI workspace") },
    { id: "opportunities", label: t("岗位与投递", "Jobs & applications") },
    { id: "atlas", label: t("岗位地图", "Opportunity atlas") },
    { id: "home", label: t("今日与目标", "Today & goals") },
    { id: "growth", label: t("成长工坊", "Growth studio") },
    { id: "resources", label: t("知识与资料库", "Knowledge & resources") },
    { id: "autopilot", label: t("自动化工坊", "Autopilot studio") },
  ] as const;

  const cancelClosing = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
    if (ref.current?.dataset.closing) {
      delete ref.current.dataset.closing;
    }
  }, []);

  const finishClose = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
    if (ref.current) {
      delete ref.current.dataset.closing;
      ref.current.open = false;
    }
  }, []);

  const close = useCallback(
    (options?: { restoreFocus?: boolean; immediate?: boolean }) => {
      const el = ref.current;
      if (!el || !el.open) return;
      if (options?.restoreFocus) {
        el.querySelector("summary")?.focus();
      }
      if (options?.immediate || shouldSkipExitAnimation(reduceMotion)) {
        finishClose();
        return;
      }
      if (el.dataset.closing === "true") return;
      el.dataset.closing = "true";
      closeTimerRef.current = setTimeout(finishClose, 185);
    },
    [reduceMotion, finishClose],
  );

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== undefined) {
        clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const el = eventElement(event.target);
      if (ref.current?.open && (!el || !ref.current.contains(el))) {
        close();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const el = eventElement(event.target);
      if (ref.current?.open && (!el || !ref.current.contains(el))) {
        close();
      }
    };
    const onExternalClose = () => {
      if (ref.current?.open) {
        close({ immediate: true });
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener(CLOSE_APP_MENU_EVENT, onExternalClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener(CLOSE_APP_MENU_EVENT, onExternalClose);
    };
  }, [close]);

  const handleNavAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (ref.current?.dataset.closing === "true") {
      finishClose();
    }
  };

  return (
    <details
      ref={ref}
      className="os-app-menu"
      onToggle={() => {
        if (ref.current?.open) {
          cancelClosing();
          if (typeof window !== "undefined") {
            window.dispatchEvent(new window.Event(CLOSE_MENUBAR_DROPDOWNS_EVENT));
          }
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close({ restoreFocus: true });
        }
      }}
    >
      <summary
        aria-label={t("应用菜单", "Applications")}
        onClick={(event) => {
          const el = ref.current;
          if (!el || !el.open) return;
          if (el.dataset.closing === "true") {
            event.preventDefault();
            cancelClosing();
            return;
          }
          if (!shouldSkipExitAnimation(reduceMotion)) {
            event.preventDefault();
            close();
          }
        }}
        onPointerEnter={(event) => {
          if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") return;
          const bar = ref.current?.closest(".os-menubar") ?? document;
          const openDropdownTrigger = bar.querySelector('.os-menubar-menu-trigger[aria-expanded="true"]');
          if (openDropdownTrigger && ref.current) {
            window.dispatchEvent(new window.Event(CLOSE_MENUBAR_DROPDOWNS_EVENT));
            cancelClosing();
            ref.current.open = true;
          }
        }}
      >
        {title}
        <ChevronDown size={12} aria-hidden="true" />
      </summary>
      <nav
        aria-label={t("切换应用", "Switch application")}
        onAnimationEnd={handleNavAnimationEnd}
      >
        {apps.map((app) => (
          <button
            key={app.id}
            type="button"
            aria-current={page === app.id ? "page" : undefined}
            onPointerEnter={() => preloadWorkspacePage(app.id)}
            onPointerDown={() => preloadWorkspacePage(app.id)}
            onFocus={() => preloadWorkspacePage(app.id)}
            onClick={() => {
              close({ immediate: true, restoreFocus: true });
              onNavigate(app.id);
            }}
          >
            <img src={desktopIcons[app.id]} alt="" width={28} height={28} />
            <span>{app.label}</span>
            {page === app.id && <Check size={14} aria-hidden="true" />}
          </button>
        ))}
      </nav>
    </details>
  );
}
