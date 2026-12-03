import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bell, CheckCircle2, Sparkles, X } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";

export const GLASS_TOAST_EVENT = "betterme:glass-toast";

export type GlassToastTone = "cyan" | "emerald" | "amber" | "rose";

export interface GlassToastPayload {
  id?: string;
  title: string;
  body?: string;
  badge?: string;
  tone?: GlassToastTone;
  timestampLabel?: string;
}

interface ActiveGlassToast extends GlassToastPayload {
  id: string;
  createdAt: number;
  closing?: boolean;
}

export function dispatchGlassToast(payload: GlassToastPayload): void {
  if (typeof window === "undefined") return;
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(new EventCtor(GLASS_TOAST_EVENT, { detail: payload }));
}

export function DesktopToastStack() {
  const { t, reduceMotion } = useUiPreferences();
  const [toasts, setToasts] = useState<ActiveGlassToast[]>([]);
  const hoveredRef = useRef(false);
  const closeTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback(
    (id: string) => {
      if (reduceMotion) {
        setToasts((prev) => prev.filter((item) => item.id !== id));
        return;
      }
      setToasts((prev) =>
        prev.map((item) => (item.id === id && !item.closing ? { ...item, closing: true } : item)),
      );
      if (!closeTimersRef.current.has(id)) {
        const handle = window.setTimeout(() => {
          closeTimersRef.current.delete(id);
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, 150);
        closeTimersRef.current.set(id, handle);
      }
    },
    [reduceMotion],
  );

  useEffect(() => {
    const timers = closeTimersRef.current;
    return () => {
      timers.forEach((handle) => window.clearTimeout(handle));
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const onToast = (raw: Event) => {
      const detail = (raw as CustomEvent<GlassToastPayload>).detail;
      if (!detail?.title) return;
      const id = detail.id ?? `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const existingTimer = closeTimersRef.current.get(id);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        closeTimersRef.current.delete(id);
      }
      setToasts((prev) => {
        const filtered = prev.filter((item) => item.id !== id);
        return [{ ...detail, id, createdAt: Date.now(), closing: false }, ...filtered].slice(0, 3);
      });
    };
    window.addEventListener(GLASS_TOAST_EVENT, onToast);
    return () => window.removeEventListener(GLASS_TOAST_EVENT, onToast);
  }, []);

  useEffect(() => {
    if (!toasts.length) return;
    const timer = window.setInterval(() => {
      if (hoveredRef.current || (typeof document !== "undefined" && document.hidden)) return;
      const cutoff = Date.now() - 4500;
      toasts.forEach((item) => {
        if (!item.closing && item.createdAt <= cutoff) {
          dismissToast(item.id);
        }
      });
    }, 350);
    return () => window.clearInterval(timer);
  }, [dismissToast, toasts]);

  return (
    <div
      className="os-glass-toast-stack no-print"
      aria-live="polite"
      aria-relevant="additions"
      onPointerEnter={() => {
        hoveredRef.current = true;
      }}
      onPointerLeave={() => {
        hoveredRef.current = false;
      }}
    >
      {toasts.map((toast) => {
        const tone = toast.tone ?? "emerald";
        const Icon =
          tone === "rose" || tone === "amber"
            ? AlertTriangle
            : tone === "cyan"
              ? Sparkles
              : toast.badge
                ? CheckCircle2
                : Bell;
        return (
          <div
            key={toast.id}
            className="os-glass-toast"
            data-tone={tone}
            data-state={toast.closing ? "closing" : "open"}
            role="status"
          >
            <span className="os-glass-toast-squircle" data-tone={tone} aria-hidden="true">
              <Icon size={17} />
            </span>
            <div className="os-glass-toast-copy">
              <div className="os-glass-toast-head">
                <strong>{toast.title}</strong>
                <time>{toast.timestampLabel ?? t("刚刚", "Just now")}</time>
              </div>
              {toast.body && <p>{toast.body}</p>}
              {toast.badge && (
                <span className="os-glass-toast-pill" data-tone={tone}>
                  {toast.badge}
                </span>
              )}
            </div>
            <button
              type="button"
              className="os-glass-toast-close"
              aria-label={t("关闭通知横幅", "Dismiss notification banner")}
              onClick={() => dismissToast(toast.id)}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
