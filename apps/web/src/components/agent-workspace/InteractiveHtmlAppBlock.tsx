/** @jsxRuntime automatic */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Code2, Info, Maximize2, Minimize2, ShieldCheck } from "lucide-react";
import {
  buildIsolatedHtmlAppSrcDoc,
  INTERACTIVE_HTML_LIMITS,
  sanitizeInteractiveHtmlThemeVars,
  validateInteractiveHtmlApp,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import "./interactive-ui-catalog.css";

function readHostThemeVars(): Record<string, string> {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return {};
  const cs = getComputedStyle(document.documentElement);
  const keys = [
    "--ui-canvas",
    "--ui-surface",
    "--ui-surface-raised",
    "--ui-surface-soft",
    "--ui-input",
    "--ui-hover",
    "--ui-border",
    "--ui-border-strong",
    "--ui-text",
    "--ui-text-secondary",
    "--ui-text-muted",
    "--ui-accent",
    "--ui-accent-soft",
    "--ui-action",
    "--ui-action-hover",
    "--ui-on-action",
    "--ui-focus",
    "--ui-warning",
    "--ui-warning-soft",
    "--ui-danger",
    "--ui-danger-soft",
    "--bm-font-ui",
    "--bm-font-mono",
    "--bm-radius-sm",
    "--bm-radius-md",
    "--bm-radius-card",
    "--bm-radius-control",
  ];
  const raw: Record<string, string> = {};
  for (const key of keys) {
    const val = cs.getPropertyValue(key).trim();
    if (val) raw[key] = val;
  }
  const aliases: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["--ui-bg", ["--ui-canvas", "--ui-surface"]],
    ["--ui-bg-subtle", ["--ui-surface-raised", "--ui-surface-soft"]],
    ["--ui-surface-2", ["--ui-surface-raised", "--ui-surface-soft"]],
    ["--ui-fg", ["--ui-text"]],
    ["--ui-accent-text", ["--ui-on-action"]],
    ["--ui-accent-fg", ["--ui-on-action"]],
    ["--ui-warn", ["--ui-warning"]],
    ["--ui-error", ["--ui-danger"]],
  ];
  for (const [alias, sources] of aliases) {
    if (raw[alias]) continue;
    for (const src of sources) {
      const value = raw[src];
      if (value) {
        raw[alias] = value;
        break;
      }
    }
  }
  return sanitizeInteractiveHtmlThemeVars(raw);
}

function makeNonce(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch { /* fallback */ }
  return `bm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface InteractiveHtmlAppBlockProps {
  code: string;
  closed: boolean;
  isDark: boolean;
  verificationState?: "provisional" | "verified" | "failed";
}

export const InteractiveHtmlAppBlock = memo(function InteractiveHtmlAppBlock({
  code,
  closed,
  isDark,
  verificationState = "verified",
}: InteractiveHtmlAppBlockProps) {
  const { t, workspaceThemeId } = useUiPreferences();
  const surfaceRef = useRef<HTMLElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [nonce] = useState(makeNonce);
  const [height, setHeight] = useState(280);
  const [fullscreen, setFullscreen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const canRender = closed && verificationState !== "provisional";
  const validation = useMemo(() => (canRender ? validateInteractiveHtmlApp(code) : null), [canRender, code]);

  // Build srcDoc once per validated HTML block so theme switches update live via postMessage without reloading state.
  const srcDoc = useMemo(() => {
    if (!validation?.ok) return "";
    return buildIsolatedHtmlAppSrcDoc({
      html: validation.html,
      nonce,
      isDark,
      themeVars: readHostThemeVars(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validation, nonce]);

  useEffect(() => {
    if (!validation?.ok) return;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (fullscreen) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: unknown; nonce?: unknown; height?: unknown } | null;
      if (!data || data.type !== "bm-html-height" || data.nonce !== nonce) return;
      if (typeof data.height !== "number" || !Number.isFinite(data.height)) return;
      const clamped = Math.max(
        INTERACTIVE_HTML_LIMITS.minHeightPx,
        Math.min(INTERACTIVE_HTML_LIMITS.maxHeightPx, Math.round(data.height)),
      );
      setHeight(clamped);
    };
    window.addEventListener("message", onMessage);
    if (!fullscreen) {
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: "bm-html-measure", nonce }, "*");
      } catch { /* iframe initializing */ }
    }
    return () => window.removeEventListener("message", onMessage);
  }, [validation?.ok, nonce, fullscreen]);

  useEffect(() => {
    if (!validation?.ok) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: "bm-html-theme", nonce, isDark, vars: readHostThemeVars() }, "*");
    } catch { /* iframe initializing */ }
  }, [validation?.ok, nonce, isDark, workspaceThemeId]);

  useEffect(() => {
    const onFullscreenChange = () => {
      const active = document.fullscreenElement === surfaceRef.current;
      if (!active) setFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.fullscreenElement === surfaceRef.current && typeof document.exitFullscreen === "function") {
          void document.exitFullscreen().catch(() => {});
        }
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const toggleFullscreen = () => {
    if (fullscreen) {
      if (document.fullscreenElement === surfaceRef.current && typeof document.exitFullscreen === "function") {
        void document.exitFullscreen().catch(() => {});
      }
      setFullscreen(false);
      return;
    }
    setFullscreen(true);
    const el = surfaceRef.current;
    if (el && typeof el.requestFullscreen === "function") {
      void el.requestFullscreen().catch(() => {});
    }
  };

  if (!canRender) {
    return (
      <section className={`bm-iui-surface bm-ihtml-surface${isDark ? " is-dark" : ""}`} data-testid="interactive-html-block" data-status="streaming">
        <div className="bm-iui-streaming-pill" role="status">
          <span className="bm-iui-streaming-dot" aria-hidden="true" />
          <span>{t("正在生成开放式交互应用…", "Generating isolated interactive app…")}</span>
        </div>
      </section>
    );
  }

  if (!validation?.ok) {
    return (
      <section className={`bm-iui-surface bm-ihtml-surface${isDark ? " is-dark" : ""}`} data-testid="interactive-html-block" data-status="rejected">
        <div className="bm-iui-error" role="status">
          {t(
            `开放式交互应用未通过无网沙箱安全校验（${validation?.error ?? "invalid_html"}），已安全拦截。`,
            `Isolated HTML app blocked by zero-network sandbox policy (${validation?.error ?? "invalid_html"}).`,
          )}
        </div>
      </section>
    );
  }

  const title = validation.title || t("交互小应用", "Interactive Mini-App");

  return (
    <section
      ref={surfaceRef}
      className={`bm-iui-surface bm-ihtml-surface${isDark ? " is-dark" : ""}${fullscreen ? " is-fullscreen" : ""}`}
      data-testid="interactive-html-block"
      data-status="ready"
      aria-label={title}
    >
      <header className="bm-ihtml-header">
        <div className="bm-ihtml-title-wrap">
          <strong className="bm-ihtml-title">{title}</strong>
          <span className="bm-ihtml-badge">
            <ShieldCheck size={12} aria-hidden="true" />
            <span>{t("独立源隔离 · 无网络", "Isolated · Offline")}</span>
          </span>
        </div>
        <div className="bm-ihtml-actions">
          <button
            type="button"
            className="bm-iui-info-trigger"
            aria-label={t("查看源码", "View source")}
            aria-pressed={showSource}
            onClick={() => setShowSource((v) => !v)}
          >
            <Code2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="bm-iui-info-trigger"
            aria-label={fullscreen ? t("退出全屏", "Exit fullscreen") : t("全屏查看", "Fullscreen")}
            aria-pressed={fullscreen}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
          </button>
          <div className="bm-ihtml-info-wrap">
            <button
              type="button"
              className="bm-iui-info-trigger"
              aria-label={t("隔离安全说明", "Sandbox safety info")}
              aria-expanded={infoOpen}
              onClick={() => setInfoOpen((v) => !v)}
            >
              <Info size={14} aria-hidden="true" />
            </button>
            {infoOpen && (
              <div className="bm-iui-info-popover" role="dialog" aria-label={t("HTML 隔离沙箱说明", "HTML Sandbox Details")}>
                <strong>{t("独立源 iframe · 无网络访问", "Opaque-origin iframe · zero network")}</strong>
                <div>
                  {t(
                    "运行在 sandbox=\"allow-scripts\"（无 allow-same-origin）与严格 CSP 下，禁止外部请求、Cookie、表单提交与宿主 DOM 访问。",
                    "Runs under sandbox=\"allow-scripts\" (without allow-same-origin) and strict CSP blocking network, cookies, forms, and host DOM access.",
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {showSource ? (
        <pre className="bm-ihtml-source">
          <code>{validation.html}</code>
        </pre>
      ) : (
        <iframe
          ref={iframeRef}
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          className="bm-ihtml-frame"
          style={fullscreen ? undefined : { height: `${height}px` }}
        />
      )}
    </section>
  );
});
