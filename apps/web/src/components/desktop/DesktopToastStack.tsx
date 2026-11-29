import { useEffect, useRef, useState } from "react";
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
}

export function dispatchGlassToast(payload: GlassToastPayload): void {
  if (typeof window === "undefined") return;
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(new EventCtor(GLASS_TOAST_EVENT, { detail: payload }));
}

export function DesktopToastStack() {
  const { t } = useUiPreferences();
  const [toasts, setToasts] = useState<ActiveGlassToast[]>([]);
  const hoveredRef = useRef(false);

  useEffect(() => {
    const onToast = (raw: Event) => {
      const detail = (raw as CustomEvent<GlassToastPayload>).detail;
      if (!detail?.title) return;
      const id = detail.id ?? `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => {
        const filtered = prev.filter((item) => item.id !== id);
        return [{ ...detail, id, createdAt: Date.now() }, ...filtered].slice(0, 3);
      });
    };
    window.addEventListener(GLASS_TOAST_EVENT, onToast);
    return () => window.removeEventListener(GLASS_TOAST_EVENT, onToast);
  }, []);

  useEffect(() => {
    if (!toasts.length) return;
    const timer = window.setInterval(() => {
      if (hoveredRef.current) return;
      const cutoff = Date.now() - 4500;
      setToasts((prev) => prev.filter((item) => item.createdAt > cutoff));
    }, 450);
    return () => window.clearInterval(timer);
  }, [toasts.length]);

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
          <div key={toast.id} className="os-glass-toast" data-tone={tone} role="status">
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
              onClick={() => setToasts((prev) => prev.filter((item) => item.id !== toast.id))}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
