/** @jsxRuntime automatic */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Braces, Check, Copy, Maximize2, Minimize2 } from "lucide-react";
import { Button } from "../../design-system";
import { useUiPreferences } from "../../lib/ui-preferences";

type CopyState = "idle" | "pending" | "copied" | "manual";

// The generated JSON contains only strings, objects and arrays. Keeping each
// token as text also lets a manual selection match the clipboard byte for byte.
function JsonText({ json }: { json: string }) {
  return json.split(/(?<=\n)/).map((line, index) => (
    <span key={index} className="mcp-line">
      {line.split(/("(?:[^"\\]|\\.)*")/g).map((token, i, tokens) =>
        i % 2 === 0 ? token : <span key={i} className={tokens[i + 1]?.startsWith(":") ? "mcp-key" : "mcp-value"}>{token}</span>,
      )}
    </span>
  ));
}

export function McpConfigPreview({ json, destination, template, invalid, active, missing }: {
  json: string;
  destination: string;
  template: boolean;
  invalid: boolean;
  active: boolean;
  missing: string;
}) {
  const { t } = useUiPreferences();
  const [copy, setCopy] = useState<CopyState>("idle");
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const code = useRef<HTMLPreElement>(null);
  const copyRequest = useRef<symbol | null>(null);
  const id = useId();

  useLayoutEffect(() => {
    const preview = code.current;
    if (!preview || !active || expanded) return;
    const measure = () => setOverflow(preview.scrollHeight > preview.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(preview);
    return () => observer.disconnect();
  }, [active, expanded, json]);

  useLayoutEffect(() => {
    setCopy("idle");
    return () => { copyRequest.current = null; };
  }, [json, destination, template, active]);

  useEffect(() => {
    if (copy !== "copied") return;
    const timer = window.setTimeout(() => setCopy("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copy]);

  async function handleCopy() {
    const request = Symbol();
    copyRequest.current = request;
    setCopy("pending");
    try {
      await navigator.clipboard.writeText(json);
      if (request === copyRequest.current) setCopy("copied");
    } catch {
      if (request !== copyRequest.current) return;
      setCopy("manual");
      if (code.current) {
        code.current.focus({ preventScroll: true });
        window.getSelection()?.selectAllChildren(code.current);
      }
    }
  }

  const action = expanded ? t("收起预览", "Compact preview") : t("展开完整配置", "Expand configuration");
  const SizeIcon = expanded ? Minimize2 : Maximize2;
  const CopyIcon = copy === "copied" ? Check : Copy;
  return (
    <section className="os-settings-card mcp-preview" data-expanded={expanded}>
      <header className="mcp-bar">
        <div className="mcp-title">
          <span className="mcp-symbol"><Braces size={17} aria-hidden="true" /></span>
          <div>
            <h2 id={id}>{template ? t("JSON 模板", "JSON template") : t("JSON 配置", "JSON configuration")}</h2>
            <small>{destination}</small>
          </div>
        </div>
        <div className="mcp-actions">
          {(overflow || expanded) && <Button variant="ghost" size="sm" aria-label={action} title={action} aria-expanded={expanded}
            aria-controls={id + "-code"} onClick={() => setExpanded(value => !value)}>
            <SizeIcon size={14} aria-hidden="true" />
          </Button>}
          <Button variant="primary" size="sm" disabled={copy === "pending" || invalid}
            onClick={() => void handleCopy()}>
            <CopyIcon size={14} aria-hidden="true" />
            <span aria-live="polite">{copy === "copied" ? t("已复制", "Copied")
              : template ? t("复制模板", "Copy template") : t("复制 JSON", "Copy JSON")}</span>
          </Button>
        </div>
      </header>
      {missing && <p className="mcp-missing" role="status">{missing}</p>}
      {copy === "manual" && <p className="mcp-message" role="alert">
        {t("无法写入剪贴板，请在预览中手动复制。", "Clipboard unavailable. Copy the text from the preview manually.")}
      </p>}
      <div className="mcp-source">
        <pre ref={code} tabIndex={0} id={id + "-code"} aria-labelledby={id}>
          <code><JsonText json={json} /></code>
        </pre>
      </div>
    </section>
  );
}
