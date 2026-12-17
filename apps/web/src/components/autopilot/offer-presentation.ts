import type { InstalledMicroApp } from "../../lib/micro-app-registry";
import { getWorkspaceTheme, WORKSPACE_THEMES, type WorkspaceAppearance, type WorkspacePalette, type WorkspaceThemeId } from "../../themes/workspace-theme";

type OfferDocument = Pick<InstalledMicroApp, "appId" | "version" | "verifierVersion" | "bundleHtml" | "codeHash">;

const fields = {
  inCo: "企业名称",
  inRole: "岗位名称",
  inBase: "月薪（千元）",
  inMonths: "薪资月数",
  inHours: "周工时（小时）",
  inCommute: "单程通勤（分钟）",
};

const appearances = ["light", "dark"] as const;

export function offerThemeKey(appearance: WorkspaceAppearance, themeId: WorkspaceThemeId): string {
  return `${appearance}-${getWorkspaceTheme(themeId).id}`;
}

function themeDeclarations(mode: WorkspaceAppearance, p: WorkspacePalette): string {
  // Only catalog-validated hex colors reach this stylesheet; the sandbox
  // receives a theme identifier, never raw CSS or host data.
  return `color-scheme:${mode};--bg:${p.canvas};--surface:${p.surface};--surface-soft:${p.surfaceSoft};--border:${p.border};--text:${p.text};--muted:${p.textSecondary};--accent:${p.accent};--accent-soft:${p.accentSoft};--accent-ink:${p.onAction};--offer-action:${p.action};--offer-action-hover:${p.actionHover};--offer-input:${p.input};--offer-focus:${p.focus};--offer-danger:${p.danger};--offer-danger-soft:${p.dangerSoft};--offer-danger-border:${p.dangerBorder};--warn:${p.warning};--ok:${mode === "dark" ? "#86efac" : "#166534"};`;
}

const appearanceFallback = getWorkspaceTheme();
const themeStyles = `
  :root:not([data-theme]), :root[data-theme="light"] {${themeDeclarations("light", appearanceFallback.light)}}
  :root[data-theme="dark"] {${themeDeclarations("dark", appearanceFallback.dark)}}
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme]) {${themeDeclarations("dark", appearanceFallback.dark)}}
  }
  ${WORKSPACE_THEMES.flatMap(theme => appearances.map(mode =>
    `:root[data-theme="${offerThemeKey(mode, theme.id)}"] {${themeDeclarations(mode, theme[mode])}}`)).join("")}
`;

// Iframe media queries follow the actual window (including snapped windows).
// Keep this presentation-only: no code, external resources or data projections.
const styles = `
  ${themeStyles}
  body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(310px, 26vw, 396px);
    grid-template-areas: "intro intro" "params editor" "cards editor" "verdict editor" "rpc editor" "actions actions";
    grid-template-rows: auto auto 1fr auto auto auto;
    max-width: 1660px;
    margin: 0 auto;
    padding: clamp(16px, 3vw, 48px);
    gap: clamp(12px, 1.3vw, 22px);
    overflow-wrap: anywhere;
    font: 14px/1.55 system-ui, -apple-system, "PingFang SC", sans-serif;
  }
  body > *, .card > *, .h > *, .top > *, .top label, .offer-field, .actions > * { min-width: 0 }
  .offer-heading { grid-area: intro; margin: 0; font-size: clamp(21px, 1.7vw, 29px); letter-spacing: -.025em }
  .top, .addbar, .card, .verdict, .empty { margin: 0; padding: clamp(14px, 1.5vw, 24px); border-radius: 16px }
  .top { grid-area: params; gap: 12px; font: inherit }
  .top > span { color: var(--muted); font: 12px/1.55 ui-monospace, monospace }
  .top > div { flex: 1 1 480px; justify-content: space-between }
  .top label { flex-wrap: wrap; font-weight: 550; max-width: 100% }
  .top label:has(#wlb) { flex: 1 1 300px }
  #wlb { margin: 0; min-width: 64px; flex: 1 1 64px }
  #wlbTxt { font-variant-numeric: tabular-nums; min-width: 3.5ch }
  #inGlobalRent { width: 100px !important; max-width: 100%; font: inherit; padding-inline: 10px !important }
  #cards { grid-area: cards; grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr)); align-content: start }
  #cards:has(.empty) { align-content: stretch }
  .empty { display: grid; place-content: center; padding: clamp(20px, 4vw, 68px); font: 14px/1.8 system-ui, sans-serif; text-wrap: pretty }
  .empty::before { content: "还没有对比项"; color: var(--text); font-size: 17px; font-weight: 650; margin-bottom: 7px }
  .title { font-size: 16px }
  .score { flex: none; white-space: nowrap }
  .meta, .box, .card-foot, .verdict { font: 13px/1.65 system-ui, sans-serif }
  .card-foot, .actions > div { flex-wrap: wrap }
  .addbar { grid-area: editor; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-self: start; gap: 14px 12px; font: inherit }
  .addbar h2 { font-size: 16px; margin: 0 }
  .addbar h2, .addbar button, .offer-field:has(#inCo, #inRole) { grid-column: 1 / -1 }
  .offer-field { display: grid; align-content: end; gap: 5px; font-size: 12.5px; font-weight: 550 }
  .offer-field input { background: var(--offer-input); display: block; width: 100% !important; min-width: 0; padding: 8px 10px; font: 14px system-ui, sans-serif; font-variant-numeric: tabular-nums; border-radius: 8px }
  button, .mini-btn, input { min-height: 40px; max-width: 100% }
  button, .mini-btn { font-size: 13px; padding: 8px 14px }
  #btnAddOffer { margin-top: 4px }
  button:not(.sec):not(.mini-btn), #btnAddOffer { background: var(--offer-action); border-color: var(--offer-action); color: var(--accent-ink) }
  @media (hover: hover) {
    button:not(.sec):not(.mini-btn):hover, #btnAddOffer:hover { background: var(--offer-action-hover) }
  }
  .pill.red { color: var(--offer-danger); border-color: var(--offer-danger-border); background: var(--offer-danger-soft) }
  :is(button, input):focus-visible { outline: 2px solid var(--offer-focus); outline-offset: 2px }
  .verdict { grid-area: verdict; background: var(--accent-soft); border-style: solid; font-size: 14px }
  #rpcStatus { grid-area: rpc; margin-top: 0 !important }
  .actions { grid-area: actions; margin: 0; padding-top: 16px }
  body:has(.empty) .actions button { opacity: .65; cursor: not-allowed }
  @media (max-width: 920px) {
    body { grid-template-columns: minmax(0, 1fr); grid-template-areas: "intro" "params" "cards" "editor" "verdict" "rpc" "actions"; grid-template-rows: auto; gap: 12px }
    button, input, .mini-btn { min-height: 44px }
    .offer-field input, #inGlobalRent { font-size: 16px }
    .top { gap: 6px }
    .empty { padding: 18px; font-size: 13px }
    .actions > div { width: 100% }
    .actions button { flex: 1 1 auto }
  }
  @media (min-width: 580px) and (max-width: 920px) {
    .addbar { grid-template-columns: repeat(4, minmax(0, 1fr)) }
    .offer-field:has(#inCo, #inRole) { grid-column: span 2 }
  }
  @media (max-width: 480px) {
    body { padding: 12px; gap: 10px }
    .top, .card, .verdict, .addbar { padding: 12px }
    .addbar { gap: 10px 8px }
    .offer-field { font-size: 12px }
    .top > div { gap: 2px !important }
    .top > span { font-size: 11px }
    .top label { font-size: 13px }
    .actions button { width: 100% }
  }
  @media (max-width: 299px) {
    .addbar { grid-template-columns: minmax(0, 1fr) }
    .h { flex-wrap: wrap }
  }
`;

/**
 * Old installations keep the reviewed document in local storage. Present both
 * known layouts without replacing them, rebuilding the app, or changing its
 * authority. The existing CSP and the complete script suffix stay byte-identical.
 * This is a layout choice, never a trust check.
 */
export function offerPresentation(app: OfferDocument): string {
  const html = app.bundleHtml;
  const legacy = app.version === "1.0.0" && app.verifierVersion === "quickjs-wasm-json-v1+container-build-v1"
    && app.codeHash === "8f4c2a9e71d03b5c";
  const reviewed = app.version === "1.1.0" && app.verifierVersion === "reviewed-builtin-v2";
  if (app.appId !== "offer-backcheck-radar" || !(legacy || reviewed)) return html;

  const head = html.indexOf("</head>");
  const body = html.indexOf("<body>");
  const form = html.indexOf('<div class="addbar mono">');
  const button = html.indexOf('<button type="button" class="sec" id="btnAddOffer">');
  const script = html.indexOf("<script>");
  if (head < 0 || body < head || form < body || button < form || script < button) return html;

  const inputs = html.slice(form, button);
  const labeled = inputs.replace(/<input id="(inCo|inRole|inBase|inMonths|inHours|inCommute)"[^>]*\/>/g, (input, id: keyof typeof fields) =>
    '<label class="offer-field"><span>' + fields[id] + "</span>" + input + "</label>");
  if (Object.keys(fields).some(id => !inputs.includes('id="' + id + '"'))) return html;

  return html.slice(0, head) + "<style>" + styles + "</style>"
    + html.slice(head, body + "<body>".length) + '<h1 class="offer-heading">Offer 对比</h1>'
    + html.slice(body + "<body>".length, form)
    + labeled.replace('<div class="addbar mono">', '<div class="addbar mono"><h2>添加测算项</h2>')
    + html.slice(button);
}
