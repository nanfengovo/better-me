export const MERMAID_FRAME_MESSAGE = "betterme:mermaid-render";
const MAX_SOURCE_LENGTH = 16_000;

export function canRenderAgentMermaid(source: string): boolean {
  const text = source.trim();
  return text.length > 0 && text.length <= MAX_SOURCE_LENGTH && !/^---\s*(?:\r?\n|$)/u.test(text) && !/%%\s*\{/u.test(text);
}

export function buildAgentMermaidFrame(options: { source: string; isDark: boolean; runtimeUrl: string; nonce: string }): string {
  const { source, isDark, runtimeUrl, nonce } = options;
  if (!canRenderAgentMermaid(source)) throw new Error("unsupported_mermaid_source");
  if (!/^[a-f0-9]{32}$/u.test(nonce)) throw new Error("invalid_mermaid_nonce");
  const escapeAttribute = (value: string) => value.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;");
  // The untrusted diagram is a JS string literal in the sandbox, not HTML or script source.
  const request = JSON.stringify({ source, isDark, nonce, kind: MERMAID_FRAME_MESSAGE }).replace(/</gu, "\\u003c");
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none';">
<style>html,body{margin:0;background:transparent}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}main{box-sizing:border-box;padding:14px;overflow-x:auto}svg{display:block;height:auto;margin:auto;max-width:100%}</style>
</head><body><main id="figure"></main>
<script nonce="${nonce}" src="${escapeAttribute(runtimeUrl)}"></script>
<script nonce="${nonce}">
const request = ${request};
const root = document.getElementById("figure");
const report = (value) => parent.postMessage({kind:request.kind,nonce:request.nonce,...value}, "*");
const reportSize = () => report({status:"rendered",height:Math.ceil(root.getBoundingClientRect().height)});
async function render() {
  try {
    const renderer = globalThis.mermaid;
    const themeVariables = request.isDark
      ? { background:"transparent", primaryColor:"#1f2937", primaryTextColor:"#f1f5f9", primaryBorderColor:"#0f766e", lineColor:"#64748b", secondaryColor:"#16202e", tertiaryColor:"#0f172a", fontSize:"13px" }
      : { background:"transparent", primaryColor:"#f0fdfa", primaryTextColor:"#0f172a", primaryBorderColor:"#0f766e", lineColor:"#64748b", secondaryColor:"#f8fafc", tertiaryColor:"#f1f5f9", fontSize:"13px" };
    renderer.initialize({startOnLoad:false, securityLevel:"strict", htmlLabels:false, suppressErrorRendering:true,
      maxTextSize:${MAX_SOURCE_LENGTH}, maxEdges:250, theme:"base", themeVariables, flowchart:{ curve:"basis", padding:14 }});
    const result = await renderer.render("betterme-chat-diagram", request.source);
    root.innerHTML = result.svg;
    reportSize();
    if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(root);
  } catch { report({status:"failed"}); }
}
void render();
</script></body></html>`;
}
