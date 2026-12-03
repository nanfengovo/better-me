import { BrowserWindow, type IpcMainInvokeEvent } from "electron";

export interface StarHudCard {
  id: string;
  orgZh: string;
  orgEn: string;
  roleZh: string;
  roleEn: string;
  projectZh: string;
  projectEn: string;
  period: string;
  ownershipLabelZh: string;
  ownershipLabelEn: string;
  situationZh: string;
  situationEn: string;
  taskZh: string;
  taskEn: string;
  actionsZh: string[];
  actionsEn: string[];
  resultsZh: string[];
  resultsEn: string[];
  defensesZh: string[];
  defensesEn: string[];
  keywordsZh: string[];
  keywordsEn: string[];
}

export interface StarHudSyncPayload {
  cards: StarHudCard[];
  activeCardId?: string;
  lang?: "zh" | "en";
  cueOnly?: boolean;
  open?: boolean;
  close?: boolean;
}

let hudWindow: BrowserWindow | null = null;
let hudDirty = false;
let hudReadyShown = false;
let syncedState: {
  cards: StarHudCard[];
  activeCardId: string;
  lang: "zh" | "en";
  cueOnly: boolean;
} = {
  cards: [],
  activeCardId: "",
  lang: "zh",
  cueOnly: false,
};

export function isStarHudWindowCreated(): boolean {
  return Boolean(hudWindow && !hudWindow.isDestroyed());
}

export function getStarHudStateSnapshot(): Readonly<typeof syncedState> & { windowCreated: boolean; dirtyWhenHidden: boolean } {
  return {
    ...syncedState,
    cards: [...syncedState.cards],
    windowCreated: isStarHudWindowCreated(),
    dirtyWhenHidden: hudDirty,
  };
}

function cleanStr(value: unknown, maxLen = 1200): string {
  return typeof value === "string" ? value.slice(0, maxLen) : "";
}

function cleanStrArray(value: unknown, maxItems = 8, maxLen = 800): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(0, maxItems)
    .map((item) => item.slice(0, maxLen));
}

export function sanitizeStarHudPayload(raw: unknown): StarHudSyncPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as Record<string, unknown>;
  const rawCards = Array.isArray(src.cards) ? src.cards.slice(0, 12) : [];
  const cards: StarHudCard[] = [];
  for (const item of rawCards) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = cleanStr(rec.id, 120);
    if (!id) continue;
    cards.push({
      id,
      orgZh: cleanStr(rec.orgZh, 200),
      orgEn: cleanStr(rec.orgEn, 200),
      roleZh: cleanStr(rec.roleZh, 200),
      roleEn: cleanStr(rec.roleEn, 200),
      projectZh: cleanStr(rec.projectZh, 200),
      projectEn: cleanStr(rec.projectEn, 200),
      period: cleanStr(rec.period, 80),
      ownershipLabelZh: cleanStr(rec.ownershipLabelZh, 120),
      ownershipLabelEn: cleanStr(rec.ownershipLabelEn, 120),
      situationZh: cleanStr(rec.situationZh, 1600),
      situationEn: cleanStr(rec.situationEn, 1600),
      taskZh: cleanStr(rec.taskZh, 1600),
      taskEn: cleanStr(rec.taskEn, 1600),
      actionsZh: cleanStrArray(rec.actionsZh, 8, 800),
      actionsEn: cleanStrArray(rec.actionsEn, 8, 800),
      resultsZh: cleanStrArray(rec.resultsZh, 8, 800),
      resultsEn: cleanStrArray(rec.resultsEn, 8, 800),
      defensesZh: cleanStrArray(rec.defensesZh, 6, 800),
      defensesEn: cleanStrArray(rec.defensesEn, 6, 800),
      keywordsZh: cleanStrArray(rec.keywordsZh, 8, 120),
      keywordsEn: cleanStrArray(rec.keywordsEn, 8, 120),
    });
  }
  return {
    cards,
    activeCardId: cleanStr(src.activeCardId, 120),
    lang: src.lang === "en" ? "en" : "zh",
    cueOnly: src.cueOnly === true,
    open: src.open !== false,
    close: src.close === true,
  };
}

function buildHudHtml(): string {
  const safeJson = JSON.stringify(syncedState)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';">
<style>
  :root {
    --hud-alpha: 0.9;
    --border: rgba(56, 189, 248, 0.36);
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --accent-ink: #03131e;
    --warn: #f59e0b;
  }
  *{box-sizing:border-box;margin:0;padding:0;user-select:none}
  body{background:transparent;color:var(--text);font-family:-apple-system,"PingFang SC",system-ui,sans-serif;padding:6px;font-size:12px;height:100vh;overflow:hidden}
  .window{background:rgba(12, 19, 34, var(--hud-alpha));backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border:1.5px solid var(--border);border-radius:14px;height:100%;display:flex;flex-direction:column;box-shadow:0 16px 36px rgba(0,0,0,0.58);overflow:hidden}
  .drag-header{-webkit-app-region:drag;display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-bottom:1px solid rgba(255,255,255,0.09);background:rgba(255,255,255,0.03);gap:8px}
  .title{font-weight:750;font-size:11.5px;color:var(--accent);display:flex;align-items:center;gap:6px;white-space:nowrap}
  .controls{-webkit-app-region:no-drag;display:flex;align-items:center;gap:5px}
  .ctrl-btn{cursor:pointer;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);color:var(--text);font:650 10.5px monospace;padding:2px 7px;border-radius:5px}
  .ctrl-btn.on{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
  .ctrl-btn:hover{border-color:var(--accent)}
  .subbar{-webkit-app-region:no-drag;display:flex;justify-content:space-between;align-items:center;gap:6px;padding:6px 10px;background:rgba(0,0,0,0.22);border-bottom:1px solid rgba(255,255,255,0.06);flex-wrap:wrap}
  .pills{display:flex;gap:4px;flex-wrap:wrap}
  .tabs{display:flex;gap:5px}
  .tab-btn{cursor:pointer;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);color:var(--text);padding:3px 9px;border-radius:6px;font:700 11px monospace}
  .tab-btn.active{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
  .content{-webkit-app-region:no-drag;flex:1;overflow-y:auto;padding:10px 13px;font-size:12.5px;line-height:1.62}
  .meta{font:600 10.5px monospace;color:var(--muted);margin-bottom:6px}
  .list{padding-left:16px;margin-bottom:10px}
  .list li{margin-bottom:4px}
  .kw-wrap{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 10px}
  .kw{padding:3px 8px;border-radius:6px;background:rgba(56,189,248,0.14);border:1px solid var(--accent);color:var(--accent);font:700 11.5px monospace}
  .defense-box{margin-top:8px;background:rgba(245,158,11,0.1);border:1px dashed var(--warn);padding:8px 10px;border-radius:8px;font-size:11.5px}
  .defense-title{color:var(--warn);font-weight:700;margin-bottom:4px}
  .defense-item{color:var(--text);margin-top:3px}
</style>
</head>
<body>
  <div class="window">
    <div class="drag-header">
      <div class="title"><span>🎙 STAR 置顶提词 HUD</span></div>
      <div class="controls">
        <input id="alphaRange" type="range" min="55" max="98" value="90" title="窗口透明度" style="width:54px;accent-color:#38bdf8" />
        <button type="button" class="ctrl-btn" id="btnLang">中/EN</button>
        <button type="button" class="ctrl-btn" id="btnCue">浓缩</button>
        <button type="button" class="ctrl-btn" id="btnClose">✕</button>
      </div>
    </div>
    <div class="subbar">
      <div id="pills" class="pills"></div>
      <div id="tabs" class="tabs"></div>
    </div>
    <div id="body" class="content"></div>
  </div>
  <script id="hud-seed" type="application/json">${safeJson}</script>
  <script>
    const state = JSON.parse(document.getElementById('hud-seed').textContent || '{}');
    let cards = Array.isArray(state.cards) ? state.cards : [];
    let activeCardId = state.activeCardId || (cards[0] && cards[0].id) || '';
    let lang = state.lang === 'en' ? 'en' : 'zh';
    let cueOnly = Boolean(state.cueOnly);
    let tab = 'S';

    function el(tag, cls, text) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function render() {
      const pillsEl = document.getElementById('pills');
      const tabsEl = document.getElementById('tabs');
      const bodyEl = document.getElementById('body');
      const btnLang = document.getElementById('btnLang');
      const btnCue = document.getElementById('btnCue');
      btnLang.textContent = lang === 'en' ? 'EN' : '中文';
      btnLang.classList.toggle('on', lang === 'en');
      btnCue.textContent = cueOnly ? '关键词' : '全文';
      btnCue.classList.toggle('on', cueOnly);

      pillsEl.replaceChildren();
      tabsEl.replaceChildren();
      bodyEl.replaceChildren();

      const cur = cards.find(c => c.id === activeCardId) || cards[0] || null;
      if (!cur) {
        const b = el('b', '', '请先在工作台勾选并同步真实 FactBase 提词卡片');
        const p = el('p', '', '在「自动化工坊 -> #20 沙箱应用工坊 -> STAR 实时面试提词器」中勾选真实项目经历，点击「同步至浮动 HUD」即可在此多屏置顶展示。本窗口绝不预置任何虚构故事或指标。');
        p.style.marginTop = '6px';
        p.style.color = '#94a3b8';
        bodyEl.append(b, p);
        return;
      }

      cards.forEach((c, idx) => {
        const b = el('button', 'ctrl-btn' + (c.id === cur.id ? ' on' : ''), '#' + (idx + 1) + ' ' + (lang === 'en' ? (c.projectEn || c.orgEn) : (c.projectZh || c.orgZh)).slice(0, 12));
        b.type = 'button';
        b.onclick = () => { activeCardId = c.id; render(); };
        pillsEl.append(b);
      });

      ['S', 'T', 'A', 'R'].forEach(k => {
        const tBtn = el('button', 'tab-btn' + (tab === k ? ' active' : ''), k);
        tBtn.type = 'button';
        tBtn.onclick = () => { tab = k; render(); };
        tabsEl.append(tBtn);
      });

      const isEn = lang === 'en';
      const meta = el('div', 'meta', (isEn ? (cur.orgEn + ' · ' + cur.roleEn) : (cur.orgZh + ' · ' + cur.roleZh)) + ' (' + cur.period + ') · ' + (isEn ? cur.ownershipLabelEn : cur.ownershipLabelZh));
      bodyEl.append(meta);

      const lines = tab === 'S' ? [isEn ? cur.situationEn : cur.situationZh]
        : tab === 'T' ? [isEn ? cur.taskEn : cur.taskZh]
        : tab === 'A' ? (isEn ? cur.actionsEn : cur.actionsZh)
        : (isEn ? cur.resultsEn : cur.resultsZh);

      if (cueOnly) {
        const wrap = el('div', 'kw-wrap');
        const kws = isEn ? cur.keywordsEn : cur.keywordsZh;
        (kws.length ? kws : ['FactBase']).forEach(kw => wrap.append(el('span', 'kw', kw)));
        bodyEl.append(wrap);
        if (lines[0]) bodyEl.append(el('div', 'meta', '▸ ' + String(lines[0]).slice(0, 88)));
      } else {
        const ul = el('ul', 'list');
        lines.forEach(line => ul.append(el('li', '', line)));
        bodyEl.append(ul);
      }

      const defBox = el('div', 'defense-box');
      defBox.append(el('div', 'defense-title', isEn ? '🛡 Verified Follow-up Defense' : '🛡 已核实追问与边界防线'));
      (isEn ? cur.defensesEn : cur.defensesZh).forEach(d => defBox.append(el('div', 'defense-item', '• ' + d)));
      bodyEl.append(defBox);
    }

    document.getElementById('btnLang').onclick = () => { lang = lang === 'zh' ? 'en' : 'zh'; render(); };
    document.getElementById('btnCue').onclick = () => { cueOnly = !cueOnly; render(); };
    document.getElementById('btnClose').onclick = () => {
      if (window.desktopApi && window.desktopApi.toggleStarPrompterHud) window.desktopApi.toggleStarPrompterHud();
      else window.close();
    };
    document.getElementById('alphaRange').oninput = (e) => {
      document.documentElement.style.setProperty('--hud-alpha', String((Number(e.target.value) || 90) / 100));
    };
    render();
  </script>
</body>
</html>`;
}

export function isStarHudSender(event?: IpcMainInvokeEvent): boolean {
  return Boolean(
    hudWindow &&
      !hudWindow.isDestroyed() &&
      event &&
      event.sender === hudWindow.webContents &&
      event.senderFrame === hudWindow.webContents.mainFrame,
  );
}

function showHudFlickerFree(win: BrowserWindow): void {
  win.webContents?.setBackgroundThrottling?.(false);
  if (hudReadyShown) {
    win.show?.();
    win.focus?.();
    return;
  }
  let revealed = false;
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    hudReadyShown = true;
    if (typeof win.isDestroyed === "function" && win.isDestroyed()) return;
    win.show?.();
    win.focus?.();
  };
  win.once?.("ready-to-show", reveal);
  const fallback = setTimeout(reveal, 120);
  fallback?.unref?.();
}

function loadHudContent(win: BrowserWindow): void {
  hudDirty = false;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildHudHtml())}`);
}

function ensureHudWindow(preloadPath: string): { win: BrowserWindow; created: boolean } {
  if (hudWindow && !hudWindow.isDestroyed()) {
    return { win: hudWindow, created: false };
  }
  hudReadyShown = false;
  hudWindow = new BrowserWindow({
    width: 500,
    height: 390,
    minWidth: 360,
    minHeight: 260,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    hasShadow: true,
    resizable: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  hudWindow.setAlwaysOnTop?.(true, "floating", 1);
  hudWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
  hudWindow.on("hide", () => {
    hudWindow?.webContents?.setBackgroundThrottling?.(true);
  });
  hudWindow.on("closed", () => {
    hudWindow = null;
    hudDirty = false;
    hudReadyShown = false;
  });
  loadHudContent(hudWindow);
  return { win: hudWindow, created: true };
}

export function toggleStarHud(preloadPath: string): BrowserWindow {
  if (hudWindow && !hudWindow.isDestroyed()) {
    if (hudWindow.isVisible()) {
      hudWindow.webContents?.setBackgroundThrottling?.(true);
      hudWindow.hide();
      return hudWindow;
    }
    if (hudDirty) {
      loadHudContent(hudWindow);
    }
    showHudFlickerFree(hudWindow);
    return hudWindow;
  }
  const { win } = ensureHudWindow(preloadPath);
  showHudFlickerFree(win);
  return win;
}

export function syncStarHud(preloadPath: string, rawPayload: unknown): boolean {
  const clean = sanitizeStarHudPayload(rawPayload);
  if (!clean) return false;
  if (clean.close) {
    clearStarHud();
    return true;
  }
  syncedState = {
    cards: clean.cards,
    activeCardId: clean.activeCardId || clean.cards[0]?.id || "",
    lang: clean.lang ?? "zh",
    cueOnly: clean.cueOnly ?? false,
  };
  if (clean.open === false) {
    if (hudWindow && !hudWindow.isDestroyed()) {
      if (hudWindow.isVisible()) {
        loadHudContent(hudWindow);
      } else {
        // Defer reloading hidden HUD DOM until next show so background renderer stays idle.
        hudDirty = true;
      }
    }
    return true;
  }
  const { win, created } = ensureHudWindow(preloadPath);
  if (!created) {
    loadHudContent(win);
  }
  showHudFlickerFree(win);
  return true;
}

export function closeStarHudWindow(): void {
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.close();
  }
  hudWindow = null;
  hudDirty = false;
  hudReadyShown = false;
}

export function clearStarHud(): void {
  syncedState = { cards: [], activeCardId: "", lang: "zh", cueOnly: false };
  closeStarHudWindow();
}
