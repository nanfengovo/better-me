import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { StarHudCard } from "../main/hud-window.js";

export interface HudState {
  cards: StarHudCard[];
  activeCardId: string;
  lang: "zh" | "en";
  cueOnly: boolean;
}

export interface StarHudApi {
  close: () => Promise<void>;
  getState: () => Promise<HudState>;
  onState: (callback: (state: HudState) => void) => () => void;
}

const starHudApi: StarHudApi = {
  close: () => ipcRenderer.invoke("desktop:toggle-hud"),
  getState: () => ipcRenderer.invoke("hud:get-state"),
  onState: (callback) => {
    const listener = (_event: IpcRendererEvent, state: HudState) => callback(state);
    ipcRenderer.on("hud:state", listener);
    return () => ipcRenderer.removeListener("hud:state", listener);
  },
};

// Expose ONLY minimal HUD state/close IPC; never expose main desktopApi channels.
contextBridge.exposeInMainWorld("starHudApi", starHudApi);

let cards: StarHudCard[] = [];
let activeCardId = "";
let lang: "zh" | "en" = "zh";
let cueOnly = false;
let tab: "S" | "T" | "A" | "R" = "S";

function el(tag: string, cls: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function render(): void {
  const pillsEl = document.getElementById("pills");
  const tabsEl = document.getElementById("tabs");
  const bodyEl = document.getElementById("body");
  const btnLang = document.getElementById("btnLang");
  const btnCue = document.getElementById("btnCue");
  if (!pillsEl || !tabsEl || !bodyEl || !btnLang || !btnCue) return;

  btnLang.textContent = lang === "en" ? "EN" : "中文";
  btnLang.classList.toggle("on", lang === "en");
  btnCue.textContent = cueOnly ? "关键词" : "全文";
  btnCue.classList.toggle("on", cueOnly);

  pillsEl.replaceChildren();
  tabsEl.replaceChildren();
  bodyEl.replaceChildren();

  const cur = cards.find((c) => c.id === activeCardId) ?? cards[0] ?? null;
  if (!cur) {
    const b = el("b", "", "请先在工作台勾选并同步真实 FactBase 提词卡片");
    const p = el(
      "p",
      "",
      "在「自动化工坊 -> #20 沙箱应用工坊 -> STAR 实时面试提词器」中勾选真实项目经历，点击「同步至浮动 HUD」即可在此多屏置顶展示。本窗口绝不预置任何虚构故事或指标。",
    );
    p.style.marginTop = "6px";
    p.style.color = "#94a3b8";
    bodyEl.append(b, p);
    return;
  }

  cards.forEach((c, idx) => {
    const label = `#${idx + 1} ${(lang === "en" ? c.projectEn || c.orgEn : c.projectZh || c.orgZh).slice(0, 12)}`;
    const b = el("button", `ctrl-btn${c.id === cur.id ? " on" : ""}`, label) as HTMLButtonElement;
    b.type = "button";
    b.onclick = () => {
      activeCardId = c.id;
      render();
    };
    pillsEl.append(b);
  });

  (["S", "T", "A", "R"] as const).forEach((k) => {
    const tBtn = el("button", `tab-btn${tab === k ? " active" : ""}`, k) as HTMLButtonElement;
    tBtn.type = "button";
    tBtn.onclick = () => {
      tab = k;
      render();
    };
    tabsEl.append(tBtn);
  });

  const isEn = lang === "en";
  const metaText = `${isEn ? `${cur.orgEn} · ${cur.roleEn}` : `${cur.orgZh} · ${cur.roleZh}`} (${cur.period}) · ${isEn ? cur.ownershipLabelEn : cur.ownershipLabelZh}`;
  bodyEl.append(el("div", "meta", metaText));

  const lines =
    tab === "S"
      ? [isEn ? cur.situationEn : cur.situationZh]
      : tab === "T"
        ? [isEn ? cur.taskEn : cur.taskZh]
        : tab === "A"
          ? isEn
            ? cur.actionsEn
            : cur.actionsZh
          : isEn
            ? cur.resultsEn
            : cur.resultsZh;

  if (cueOnly) {
    const wrap = el("div", "kw-wrap");
    const kws = isEn ? cur.keywordsEn : cur.keywordsZh;
    (kws.length ? kws : ["FactBase"]).forEach((kw) => wrap.append(el("span", "kw", kw)));
    bodyEl.append(wrap);
    if (lines[0]) bodyEl.append(el("div", "meta", `▸ ${String(lines[0]).slice(0, 88)}`));
  } else {
    const ul = el("ul", "list");
    lines.forEach((line) => ul.append(el("li", "", line)));
    bodyEl.append(ul);
  }

  const defBox = el("div", "defense-box");
  defBox.append(el("div", "defense-title", isEn ? "🛡 Verified Follow-up Defense" : "🛡 已核实追问与边界防线"));
  (isEn ? cur.defensesEn : cur.defensesZh).forEach((d) => defBox.append(el("div", "defense-item", `• ${d}`)));
  bodyEl.append(defBox);
}

function applyState(next: HudState | null | undefined): void {
  if (!next || typeof next !== "object") return;
  cards = Array.isArray(next.cards) ? next.cards : [];
  activeCardId = next.activeCardId || cards[0]?.id || "";
  lang = next.lang === "en" ? "en" : "zh";
  cueOnly = Boolean(next.cueOnly);
  render();
}

ipcRenderer.on("hud:state", (_event: IpcRendererEvent, next: HudState) => {
  applyState(next);
});

window.addEventListener("DOMContentLoaded", () => {
  const btnLang = document.getElementById("btnLang");
  const btnCue = document.getElementById("btnCue");
  const btnClose = document.getElementById("btnClose");
  const alphaRange = document.getElementById("alphaRange") as HTMLInputElement | null;

  if (btnLang) btnLang.onclick = () => { lang = lang === "zh" ? "en" : "zh"; render(); };
  if (btnCue) btnCue.onclick = () => { cueOnly = !cueOnly; render(); };
  if (btnClose) btnClose.onclick = () => { void starHudApi.close(); };
  if (alphaRange) {
    alphaRange.oninput = (e) => {
      const val = Number((e.target as HTMLInputElement | null)?.value) || 90;
      document.documentElement.style.setProperty("--hud-alpha", String(val / 100));
    };
  }
  render();
  void starHudApi.getState().then(applyState).catch(() => {});
});
