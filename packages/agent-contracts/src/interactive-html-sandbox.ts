/**
 * BetterMe Isolated Open HTML Escape Hatch Contract (`bm-html` / `betterme-html`).
 * Apache-2.0 clean-room implementation.
 *
 * Used strictly as a fallback when a user-requested interactive mini-app exceeds
 * the 24-component native catalog (e.g., HTML5 Canvas arcade games, Web Audio
 * synths, bespoke spatial ledgers). Executes inside an opaque-origin iframe
 * (`sandbox="allow-scripts"`, NO `allow-same-origin`) with zero network access
 * and a strict CSP header injected before guest markup.
 */

export const INTERACTIVE_HTML_LIMITS = Object.freeze({
  maxBytes: 48 * 1024,
  minHeightPx: 120,
  maxHeightPx: 1200,
});

export const INTERACTIVE_HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

export function isInteractiveHtmlFenceLang(lang: string): boolean {
  const token = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
  return token === "bm-html" || token === "betterme-html";
}

export type InteractiveHtmlValidationResult =
  | { ok: true; html: string; title?: string }
  | { ok: false; error: string };

const FORBIDDEN_PATTERNS: readonly { code: string; re: RegExp }[] = [
  { code: "csp_override_forbidden", re: /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy/i },
  { code: "base_tag_forbidden", re: /<base\b/i },
  { code: "external_url_forbidden", re: /\b(?:src|href|action|poster|data)\s*=\s*["']?\s*(?:https?:|\/\/|javascript:|vbscript:)/i },
  { code: "external_import_forbidden", re: /@import\s+(?:url\s*\(\s*)?["']?\s*(?:https?:|\/\/)/i },
  { code: "external_css_url_forbidden", re: /url\(\s*["']?\s*(?:https?:|\/\/)/i },
  { code: "network_api_forbidden", re: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/i },
  { code: "frame_escape_forbidden", re: /\b(?:window|self|globalThis)\.(?:top|parent|opener)\b/i },
  { code: "cookie_access_forbidden", re: /\bdocument\.cookie\b/i },
];

export function validateInteractiveHtmlApp(rawHtml: string): InteractiveHtmlValidationResult {
  const html = rawHtml.trim();
  if (!html) return { ok: false, error: "empty_html" };
  const bytes = new TextEncoder().encode(html).length;
  if (bytes > INTERACTIVE_HTML_LIMITS.maxBytes) {
    return { ok: false, error: "html_size_limit_exceeded" };
  }

  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(html)) {
      return { ok: false, error: rule.code };
    }
  }

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle = titleMatch?.[1]?.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const title = rawTitle ? rawTitle.slice(0, 80) : undefined;

  return { ok: true, html, ...(title ? { title } : {}) };
}

const SAFE_THEME_KEY_RE = /^--(?:ui|bm)-[a-z0-9-]{1,48}$/;
const SAFE_THEME_VAL_RE = /^(?:#[\da-fA-F]{3,8}|(?:rgba?|hsla?)\([^;<>]{1,64}\)|[a-zA-Z0-9,\s.'"_-]{1,120})$/;

export function sanitizeInteractiveHtmlThemeVars(
  vars: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!vars) return out;
  for (const [key, value] of Object.entries(vars)) {
    if (!SAFE_THEME_KEY_RE.test(key)) continue;
    const trimmed = String(value ?? "").trim();
    if (!trimmed || !SAFE_THEME_VAL_RE.test(trimmed)) continue;
    out[key] = trimmed;
  }
  return out;
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function themeVarsToCss(vars: Readonly<Record<string, string>>): string {
  const entries = Object.entries(vars);
  if (!entries.length) return "";
  return entries.map(([k, v]) => `${k}:${v};`).join("");
}

function buildBridgeScript(nonce: string): string {
  const safeNonce = JSON.stringify(nonce);
  return `<script>(function(){
var NONCE=${safeNonce};
var lastH=0;
function postHeight(){
  try{
    var d=document.documentElement;
    var b=document.body;
    var h=b?Math.max(b.scrollHeight,Math.ceil(b.getBoundingClientRect().height),b.offsetHeight):d?d.scrollHeight:0;
    h=Math.max(${INTERACTIVE_HTML_LIMITS.minHeightPx},Math.min(${INTERACTIVE_HTML_LIMITS.maxHeightPx},Math.ceil(h)));
    if(Math.abs(h-lastH)>=2){lastH=h;parent.postMessage({type:"bm-html-height",nonce:NONCE,height:h},"*");}
  }catch(_e){}
}
function applyVars(vars,isDark){
  var root=document.documentElement;
  if(typeof isDark==="boolean")root.style.colorScheme=isDark?"dark":"light";
  if(vars&&typeof vars==="object"){
    for(var k in vars){
      if(!Object.prototype.hasOwnProperty.call(vars,k))continue;
      if(/^--(?:ui|bm)-[a-z0-9-]{1,48}$/.test(k)&&typeof vars[k]==="string"){
        root.style.setProperty(k,vars[k]);
      }
    }
  }
}
window.addEventListener("message",function(ev){
  var msg=ev&&ev.data;
  if(!msg||msg.nonce!==NONCE)return;
  if(msg.type==="bm-html-theme"){applyVars(msg.vars,msg.isDark);postHeight();}
  if(msg.type==="bm-html-measure"){lastH=0;postHeight();}
});
if(typeof ResizeObserver==="function"){
  try{var ro=new ResizeObserver(postHeight);ro.observe(document.documentElement);}catch(_e){}
}
window.addEventListener("load",function(){postHeight();setTimeout(postHeight,80);});
setTimeout(postHeight,20);
})();</script>`;
}

export function buildIsolatedHtmlAppSrcDoc(options: {
  html: string;
  nonce: string;
  isDark: boolean;
  themeVars?: Readonly<Record<string, string>>;
}): string {
  const safeVars = sanitizeInteractiveHtmlThemeVars(options.themeVars);
  const colorScheme = options.isDark ? "dark" : "light";
  const baseStyle = `<style id="bm-host-theme">
:root{color-scheme:${colorScheme};${themeVarsToCss(safeVars)}}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;color:var(--ui-text,${options.isDark ? "#edeef4" : "#0f172a"});font-family:var(--bm-font-ui,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);font-size:13.5px;line-height:1.55;-webkit-font-smoothing:antialiased}
button,input,select,textarea{font:inherit;color:inherit}
</style>`;

  const headInject = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(INTERACTIVE_HTML_CSP)}">${baseStyle}`;
  const bridge = buildBridgeScript(options.nonce);

  const trimmed = options.html.trim();
  const hasFullDoc = /<(?:!doctype|html|head|body)\b/i.test(trimmed);
  if (!hasFullDoc) {
    return `<!doctype html><html><head>${headInject}</head><body>${trimmed}${bridge}</body></html>`;
  }

  let doc = trimmed;
  if (/<head\b[^>]*>/i.test(doc)) {
    doc = doc.replace(/<head\b[^>]*>/i, (m) => `${m}${headInject}`);
  } else if (/<html\b[^>]*>/i.test(doc)) {
    doc = doc.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${headInject}</head>`);
  } else {
    doc = `<!doctype html><html><head>${headInject}</head>${doc}</html>`;
  }

  if (/<\/body>/i.test(doc)) {
    doc = doc.replace(/<\/body>/i, () => `${bridge}</body>`);
  } else if (/<\/html>/i.test(doc)) {
    doc = doc.replace(/<\/html>/i, () => `${bridge}</html>`);
  } else {
    doc = `${doc}${bridge}`;
  }

  return doc;
}
