/** @jsxRuntime automatic */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Maximize2, Minimize2, Workflow } from "lucide-react";
import { buildAgentMermaidFrame, canRenderAgentMermaid, MERMAID_FRAME_MESSAGE } from "../lib/agent-mermaid-frame";
import { useUiPreferences } from "../lib/ui-preferences";

interface MermaidFrameState {
  source: string;
  isDark: boolean;
  nonce?: string;
  html?: string;
  status: "loading" | "rendered" | "failed";
  height?: number;
}

export function AgentMermaidDiagram({ source, isDark, sourceView }: { source: string; isDark: boolean; sourceView: ReactNode }) {
  const { t } = useUiPreferences();
  const contentId = useId();
  const iframe = useRef<HTMLIFrameElement>(null);
  const [preview, setPreview] = useState<MermaidFrameState>();
  const [showSource, setShowSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const allowed = canRenderAgentMermaid(source);
  const current = preview?.source === source && preview.isDark === isDark ? preview : undefined;
  const failed = !allowed || current?.status === "failed";
  const rendered = current?.status === "rendered";

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    let aborted = false;
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    const fail = () => {
      aborted = true;
      if (active) setPreview({ source, isDark, status: "failed" });
    };
    const timeout = window.setTimeout(fail, 12_000);

    const onMessage = (event: MessageEvent) => {
      if (aborted || !iframe.current || event.source !== iframe.current.contentWindow || event.origin !== "null") return;
      const payload = event.data;
      if (!payload || payload.kind !== MERMAID_FRAME_MESSAGE || payload.nonce !== nonce) return;
      if (payload.status === "failed") {
        window.clearTimeout(timeout);
        fail();
      } else if (payload.status === "rendered" && typeof payload.height === "number" && Number.isFinite(payload.height)) {
        window.clearTimeout(timeout);
        const height = Math.min(780, Math.max(60, Math.ceil(payload.height)));
        setPreview(state => state?.nonce === nonce ? { ...state, status: "rendered", height } : state);
      }
    };

    window.addEventListener("message", onMessage);
    void import("@mermaid-js/tiny/dist/mermaid.tiny.js?url").then(({ default: assetUrl }) => {
      if (!active || aborted) return;
      const runtimeUrl = new URL(assetUrl, window.location.href).href;
      const html = buildAgentMermaidFrame({ source, isDark, runtimeUrl, nonce });
      setPreview({ source, isDark, nonce, html, status: "loading" });
    }).catch(() => {
      window.clearTimeout(timeout);
      fail();
    });

    return () => {
      active = false;
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
    };
  }, [source, isDark, allowed]);

  return (
    <figure data-testid="agent-mermaid-diagram" className={`my-2 rounded-2xl border overflow-hidden ${isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-input,#22232a)]" : "border-slate-200 bg-slate-50"}`}>
      <figcaption className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold"><Workflow size={13} aria-hidden="true" />Mermaid</span>
        {!failed && <div className="flex items-center gap-1.5">
          <button type="button" className="agent-btn-press inline-flex items-center gap-1 cursor-pointer rounded-md px-2 py-0.5 border border-current/15" aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>
            {expanded ? <Minimize2 size={11} aria-hidden="true" /> : <Maximize2 size={11} aria-hidden="true" />}
            <span>{expanded ? t("适应宽度", "Fit") : t("放大", "Expand")}</span>
          </button>
          <button type="button" className="agent-btn-press cursor-pointer rounded-md px-2 py-0.5 border border-current/15" aria-expanded={showSource} aria-controls={contentId} onClick={() => setShowSource(value => !value)}>
            {showSource ? t("收起源码", "Hide source") : t("查看源码", "View source")}
          </button>
        </div>}
      </figcaption>
      {failed ? <p role="status" className="px-3 py-1">{t("图表未能渲染，可查看或复制源码。", "Diagram could not be rendered. Its source is available below.")}</p> : <>
        {!rendered && <p role="status" className="px-3 py-1">{t("正在渲染图表…", "Rendering diagram…")}</p>}
        {current?.html && <div className={expanded ? "overflow-x-auto" : undefined}>
          <iframe ref={iframe} key={current.nonce} title={t("Mermaid 图表", "Mermaid diagram")} sandbox="allow-scripts" srcDoc={current.html}
            className="block border-0" style={{ width: expanded ? "140%" : "100%", height: current.height ?? 1, visibility: rendered ? "visible" : "hidden" }} />
        </div>}
      </>}
      <div id={contentId} hidden={!showSource && !failed}>
        {(showSource || failed) && sourceView}
      </div>
    </figure>
  );
}
