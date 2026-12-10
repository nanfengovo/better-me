import { app, BrowserWindow, ipcMain, Menu, screen, type IpcMainEvent, type Rectangle } from "electron";
import { AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD, AGENT_CHARACTER_PACKS, agentCharacterEffortAssetPath, isAgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentCompanionCommand, AgentCompanionSnapshot, CompanionScene, CompanionSurface } from "./agent-companion-contract.js";
import { agentCompanionDocument } from "./agent-companion-document.js";

const packRoles = new Map<string, string>();
for (const [role, pack] of Object.entries(AGENT_CHARACTER_PACKS)) {
  if (pack) packRoles.set(pack, role);
}
const poses = new Set(["idle", "think", "wait", "focus", "cheer", "greet", "sleepy", "cruise", "boost", "overdrive", "redline"]);
const roleId = /^[a-z][a-z0-9-]{0,29}$/;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const supported = process.platform === "darwin" || process.platform === "win32";

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim().slice(0, max) : "";
}

export function sanitizeAgentCompanion(value: unknown): AgentCompanionSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (input.surface !== "desktop" && input.surface !== "window" && input.surface !== "hidden") return null;
  if (input.pack !== null && (typeof input.pack !== "string" || !packRoles.has(input.pack))) return null;
  const portrait = input.portrait;
  if (portrait !== undefined && (
    input.pack !== null || (portrait !== "betterme" && portrait !== "antigravity" && portrait !== "local")
  )) return null;
  if (typeof input.pose !== "string" || !poses.has(input.pose)) return null;
  const roles: AgentCompanionSnapshot["roles"] = [];
  for (const candidate of Array.isArray(input.roles) ? input.roles.slice(0, 24) : []) {
    if (!candidate || typeof candidate !== "object") continue;
    const id = candidate.id;
    const label = text(candidate.label, 40);
    if (typeof id === "string" && roleId.test(id) && label && !roles.some(role => role.id === id)) roles.push({ id, label });
  }
  const phase = input.phase === "running" || input.phase === "attention" ? input.phase : "idle";
  const effort = isAgentCharacterEffortForm(input.effort) ? input.effort : undefined;
  return {
    surface: input.surface,
    pack: input.pack,
    ...(portrait === undefined ? {} : { portrait }),
    pose: input.pose,
    name: text(input.name, 64) || "BetterMe Agent",
    model: text(input.model, 100) || undefined,
    phase,
    effort,
    locale: input.locale === "en" ? "en" : "zh",
    motion: input.motion === true,
    showName: input.showName !== false,
    role: typeof input.role === "string" && roleId.test(input.role) ? input.role : "follow-agent",
    roles,
  };
}

function localOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password) return url.origin;
  } catch { /* The companion only serves a local workspace. */ }
}

export function sceneOf(value: AgentCompanionSnapshot, origin: string, zoom = 1): CompanionScene {
  const { name, model, phase, locale, motion, showName, pack, portrait } = value;
  const prefix = pack ? `${origin}/agent-characters/local/agent-speed/${pack}/` : undefined;
  const effort = value.effort !== "default" ? value.effort : undefined;
  const pose = value.effort === "default" ? "idle" : value.pose;
  const character = portrait ?? (pack ? packRoles.get(pack) : undefined);
  const detail = zoom > AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD;
  const effortPath = agentCharacterEffortAssetPath(character, effort);
  const detailEffortPath = detail ? agentCharacterEffortAssetPath(character, effort, "detail") : undefined;
  return {
    name, model, phase, effort, locale, motion, showName,
    artwork: portrait ? `${origin}/agent-characters/bundled/${portrait}-v3.webp` : prefix && `${prefix}${pose}.webp`,
    detailArtwork: detail && portrait ? `${origin}/agent-characters/bundled/${portrait}-v3-detail.webp` : undefined,
    effortArtwork: effortPath && `${origin}/${effortPath}`,
    detailEffortArtwork: detailEffortPath && `${origin}/${detailEffortPath}`,
    layers: motion && pose === "idle" && prefix ? [`${prefix}idle-back.webp`, `${prefix}idle-front.webp`] : undefined,
  };
}

type SavedPlacement = { x: number; y: number; zoom: number };
type Drag = { cursor: { x: number; y: number }; bounds: Rectangle };

export function registerAgentCompanion(preload: string) {
  let main: BrowserWindow | undefined;
  let origin: string | undefined;
  let win: BrowserWindow | undefined;
  let snapshot: AgentCompanionSnapshot | undefined;
  let sceneReady = false;
  let requestedShow = false;
  let mouseThrough = false;
  let ignored = false;
  let menuOpen = false;
  let drag: Drag | undefined;
  let zoom = 1;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  function placementPath() { return path.join(app.getPath("userData"), "agent-companion-placement.json"); }

  function restorePlacement(): SavedPlacement | undefined {
    try {
      const { x, y, zoom } = JSON.parse(readFileSync(placementPath(), "utf8"));
      if ([x, y, zoom].every(Number.isFinite)) return { x, y, zoom: clamp(zoom, .6, 2) };
    } catch { /* First use or unavailable preference file. */ }
  }

  function persistPlacement() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!win || win.isDestroyed()) return;
    const { x, y } = win.getBounds();
    try {
      const file = placementPath();
      const temp = file + ".tmp";
      writeFileSync(temp, JSON.stringify({ x, y, zoom }), { mode: 0o600 });
      renameSync(temp, file);
    } catch { /* The current window can still move with preferences unavailable. */ }
  }

  function dimensions(area: Rectangle) {
    const height = Math.min(Math.round(246 * zoom), area.height);
    return { width: Math.min(Math.round(height * .66), area.width), height };
  }

  function withinArea(x: number, y: number, area: Rectangle) {
    const size = dimensions(area);
    return {
      ...size,
      x: Math.round(clamp(x, area.x, area.x + area.width - size.width)),
      y: Math.round(clamp(y, area.y, area.y + area.height - size.height)),
    };
  }

  function resetBounds() {
    if (!win || win.isDestroyed()) return;
    const detail = zoom > AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD;
    zoom = 1;
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const { width, height } = dimensions(area);
    win.setBounds(withinArea(area.x + area.width - width - 24, area.y + area.height - height - 24, area));
    if (detail) pushScene();
    persistPlacement();
  }

  function resize(value: number, pointer = false) {
    if (!win || win.isDestroyed()) return;
    const old = win.getBounds();
    const area = screen.getDisplayMatching(old).workArea;
    const cursor = pointer ? screen.getCursorScreenPoint() : { x: old.x + old.width / 2, y: old.y + old.height };
    const detail = zoom > AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD;
    zoom = clamp(value, .6, 2);
    const size = dimensions(area);
    win.setBounds(withinArea(cursor.x - (cursor.x - old.x) * size.width / old.width,
      cursor.y - (cursor.y - old.y) * size.height / old.height, area));
    if (detail !== (zoom > AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD)) pushScene();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(persistPlacement, 180);
  }

  function pushScene() {
    if (!win || win.isDestroyed() || !sceneReady || !snapshot || !origin) return;
    win.webContents.send("companion:scene", sceneOf(snapshot, origin, zoom));
    if (!win.isVisible()) win.showInactive();
  }

  function setIgnored(value: boolean) {
    if (!win || win.isDestroyed() || ignored === value) return;
    ignored = value;
    win.setIgnoreMouseEvents(value, value && !mouseThrough ? { forward: true } : undefined);
  }

  function send(command: AgentCompanionCommand, activate = false) {
    if (!main || main.isDestroyed() || !origin || localOrigin(main.webContents.getURL()) !== origin) return;
    if (activate) {
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
    }
    main.webContents.send("desktop:agent-companion-command", command);
  }

  function setSurface(surface: CompanionSurface) {
    if (snapshot) snapshot = { ...snapshot, surface };
    if (surface !== "desktop") closeWindow();
    send({ type: "set-surface", surface });
  }

  function openMenu() {
    if (!win || win.isDestroyed() || !snapshot || menuOpen || drag) return;
    const state = snapshot;
    const t = (zh: string, en: string) => state.locale === "zh" ? zh : en;
    const options: Electron.MenuItemConstructorOptions[] = [
      { label: t("打开 Agent 面板", "Open Agent panel"), click: () => send({ type: "open-agent" }, true) },
      { type: "separator" },
      { label: t("角色", "Character"), submenu: state.roles.map(role => ({
        type: "radio", label: role.label, checked: role.id === state.role, click: () => send({ type: "set-role", role: role.id }),
      })) },
      { label: t("大小", "Size"), submenu: [
        ...[60, 85, 100, 125, 150, 200].map(percent => ({
          type: "radio" as const, label: percent + "%", checked: Math.abs(zoom - percent / 100) < .006, click: () => resize(percent / 100),
        })),
        { type: "separator" }, { label: t("位置和大小归位", "Reset position and size"), click: resetBounds },
      ] },
      { label: t("显示名称", "Show name"), type: "checkbox", checked: state.showName, click: () => send({ type: "toggle-name" }) },
      { label: t("角色动效", "Motion"), type: "checkbox", checked: state.motion, click: () => send({ type: "toggle-motion" }) },
      { type: "separator" },
      { label: t("系统置顶", "Always on top"), type: "checkbox", checked: true, click: () => setSurface("window") },
      { label: t("鼠标穿透", "Ignore mouse"), type: "checkbox", checked: mouseThrough, click: () => {
        mouseThrough = !mouseThrough;
        // Reissue the native option even if the last hover had already enabled forwarding.
        ignored = !mouseThrough;
        setIgnored(mouseThrough);
      } },
      { label: t("隐藏悬浮窗", "Hide companion"), click: () => setSurface("hidden") },
      { type: "separator" },
      { label: t("悬浮窗设置…", "Companion settings…"), click: () => send({ type: "open-settings" }, true) },
    ];
    menuOpen = true;
    Menu.buildFromTemplate(options).popup({ window: win, callback: () => { menuOpen = false; } });
  }

  function closeWindow() {
    if (saveTimer) persistPlacement();
    const previous = win;
    win = undefined;
    drag = undefined;
    sceneReady = false;
    menuOpen = false;
    mouseThrough = false;
    ignored = false;
    if (previous && !previous.isDestroyed()) previous.destroy();
  }

  function fitWindow() {
    if (!win || win.isDestroyed()) return;
    const old = win.getBounds();
    win.setBounds(withinArea(old.x, old.y, screen.getDisplayMatching(old).workArea));
  }

  function createWindow(currentOrigin: string) {
    const restored = restorePlacement();
    zoom = restored?.zoom ?? 1;
    const area = (restored ? screen.getDisplayNearestPoint({ x: restored.x, y: restored.y })
      : main ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay()).workArea;
    const size = dimensions(area);
    const bounds = withinArea(restored?.x ?? area.x + area.width - size.width - 24,
      restored?.y ?? area.y + area.height - size.height - 24, area);
    const overlay = new BrowserWindow({
      ...bounds, title: "BetterMe Agent · 悬浮窗", frame: false, transparent: true,
      backgroundColor: "#00000000", hasShadow: false, show: false, focusable: false, skipTaskbar: true,
      acceptFirstMouse: process.platform === "darwin",
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, hiddenInMissionControl: true,
      webPreferences: {
        preload, sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true,
        spellcheck: false, partition: "betterme-agent-companion", backgroundThrottling: true,
      },
    });
    win = overlay;
    overlay.setAlwaysOnTop(true, "floating");
    if (process.platform === "darwin") overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    overlay.webContents.on("will-frame-navigate", event => event.preventDefault());
    overlay.webContents.on("will-redirect", event => event.preventDefault());
    overlay.webContents.on("will-attach-webview", event => event.preventDefault());
    overlay.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    overlay.webContents.session.setPermissionCheckHandler(() => false);
    overlay.on("closed", () => {
      screen.removeListener("display-removed", fitWindow);
      screen.removeListener("display-metrics-changed", fitWindow);
      if (overlay === win) closeWindow();
    });
    overlay.webContents.on("render-process-gone", () => {
      if (overlay === win) setSurface("window");
    });
    screen.on("display-removed", fitWindow);
    screen.on("display-metrics-changed", fitWindow);
    void overlay.loadURL(agentCompanionDocument(currentOrigin)).catch(() => {
      if (overlay === win) setSurface("window");
    });
  }

  function sync(value: unknown): boolean {
    if (value === null) { snapshot = undefined; closeWindow(); return false; }
    const next = sanitizeAgentCompanion(value);
    if (!next || !supported || !origin) return false;
    if (requestedShow) {
      requestedShow = false;
      next.surface = "desktop";
      send({ type: "set-surface", surface: "desktop" });
    }
    snapshot = next;
    if (next.surface !== "desktop") { closeWindow(); return false; }
    if (!win || win.isDestroyed()) createWindow(origin); else pushScene();
    return true;
  }

  function ownEvent(event: IpcMainEvent) {
    return win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
  }

  ipcMain.handle("desktop:sync-agent-companion", (event, value: unknown) => {
    if (!main || main.isDestroyed() || !origin || event.sender !== main.webContents ||
      event.senderFrame !== main.webContents.mainFrame || localOrigin(event.senderFrame.url) !== origin) return false;
    return sync(value);
  });
  ipcMain.on("companion:ready", event => {
    if (!ownEvent(event)) return;
    sceneReady = true;
    pushScene();
  });
  ipcMain.on("companion:open", event => { if (ownEvent(event) && !mouseThrough) send({ type: "open-agent" }, true); });
  ipcMain.on("companion:menu", event => { if (ownEvent(event) && !mouseThrough) openMenu(); });
  ipcMain.on("companion:hit", (event, hit: unknown) => {
    if (ownEvent(event) && !mouseThrough && !menuOpen && !drag && typeof hit === "boolean" && process.platform === "darwin") setIgnored(!hit);
  });
  ipcMain.on("companion:grab", event => {
    if (!ownEvent(event) || !win || mouseThrough || menuOpen) return;
    drag = { cursor: screen.getCursorScreenPoint(), bounds: win.getBounds() };
  });
  function moveWindow() {
    if (!drag || !win || win.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const { bounds, cursor: initial } = drag;
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    win.setBounds(withinArea(bounds.x + cursor.x - initial.x, bounds.y + cursor.y - initial.y, area));
  }
  ipcMain.on("companion:move", event => { if (ownEvent(event)) moveWindow(); });
  ipcMain.on("companion:drop", (event, moved: unknown) => {
    if (!ownEvent(event) || !drag) return;
    if (moved === true) { moveWindow(); persistPlacement(); }
    drag = undefined;
  });
  ipcMain.on("companion:zoom", (event, factor: unknown) => {
    if (ownEvent(event) && !drag && !menuOpen && !mouseThrough && typeof factor === "number" && Number.isFinite(factor)) {
      resize(zoom * clamp(factor, .27, 3.6), true);
    }
  });

  return {
    attach(window: BrowserWindow, workspaceUrl: string) {
      main = window;
      origin = localOrigin(workspaceUrl);
      const clear = () => { snapshot = undefined; closeWindow(); };
      window.webContents.on("did-start-navigation", event => { if (event.isMainFrame && !event.isSameDocument) clear(); });
      window.webContents.on("render-process-gone", clear);
      window.once("closed", () => {
        if (main !== window) return;
        clear();
        main = undefined;
        origin = undefined;
      });
    },
    reveal() {
      if (!supported) return;
      if (!snapshot) { requestedShow = true; return; }
      mouseThrough = false;
      setIgnored(false);
      const next = { ...snapshot, surface: "desktop" } as const;
      sync(next);
      send({ type: "set-surface", surface: "desktop" });
    },
    close: closeWindow,
  };
}
