import { app, BrowserWindow, ipcMain, Menu, screen, type IpcMainEvent, type Rectangle, type Session } from "electron";
import { AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD, AGENT_CHARACTER_PACKS, agentCharacterEffortAssetPath, isAgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";
import { isSpeedTitleTheme, SPEED_TITLE_THEMES } from "@better-me/agent-contracts/agent-companion-telemetry";
import type { AgentCompanionTelemetry } from "@better-me/agent-contracts/agent-companion-telemetry-schema";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentCompanionCommand, AgentCompanionSnapshot, CompanionPhoneNotice, CompanionScene, CompanionSurface } from "./agent-companion-contract.js";
import { agentCompanionDocument, agentCompanionPath } from "./agent-companion-document.js";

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

const TELEMETRY_STAGES = new Set(["starting", "thinking", "reading", "searching", "executing", "generating", "validating", "retry", "ready", "stopped"]);
const TELEMETRY_REASONS = new Set(["incomplete", "invalid_reply", "budget", "cancelled", "interrupted", "provider"]);
const TELEMETRY_TOOL_RE = /^[\p{L}\p{N}_.:-]+$/u;
const TELEMETRY_TOOL_STATUSES = new Set(["pending", "in_progress", "completed", "failed", "denied"]);
const TELEMETRY_RATE_KINDS = new Set(["live", "last", "average"]);
const TELEMETRY_COST_KINDS = new Set(["perSecond", "estimated", "local", "plan"]);
const TELEMETRY_KEYS = new Set([
  "stage", "reason", "tool", "toolStatus", "retries", "outputTokens", "tokenRate", "rateKind",
  "download", "upload", "costUsd", "costKind", "todayUsd", "partialToday", "score", "perfDeltaPct", "cacheHitPct",
  "firstTokenMs", "modelMs", "thinkingRate", "speedTheme", "cpuPct", "cpuCores", "memPct", "memUsedBytes", "memTotalBytes",
]);

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function sanitizeTelemetry(value: unknown): AgentCompanionTelemetry | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!TELEMETRY_KEYS.has(key)) return undefined;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const raw = input[key];
    if (raw === undefined) continue;
    switch (key) {
      case "stage":
        if (typeof raw !== "string" || !TELEMETRY_STAGES.has(raw)) return undefined;
        break;
      case "reason":
        if (typeof raw !== "string" || !TELEMETRY_REASONS.has(raw)) return undefined;
        break;
      case "tool":
        if (typeof raw !== "string" || raw.length > 64 || !TELEMETRY_TOOL_RE.test(raw)) return undefined;
        break;
      case "toolStatus":
        if (typeof raw !== "string" || !TELEMETRY_TOOL_STATUSES.has(raw)) return undefined;
        break;
      case "rateKind":
        if (typeof raw !== "string" || !TELEMETRY_RATE_KINDS.has(raw)) return undefined;
        break;
      case "costKind":
        if (typeof raw !== "string" || !TELEMETRY_COST_KINDS.has(raw)) return undefined;
        break;
      case "speedTheme":
        if (!isSpeedTitleTheme(raw)) return undefined;
        break;
      case "partialToday":
        if (typeof raw !== "boolean") return undefined;
        break;
      case "perfDeltaPct":
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < -100 || raw > 10000) return undefined;
        break;
      case "cacheHitPct":
      case "cpuPct":
      case "memPct":
        if (!isPercent(raw)) return undefined;
        break;
      case "cpuCores":
        if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0 || raw > 1024) return undefined;
        break;
      default:
        if (!isNonNegativeFinite(raw)) return undefined;
        break;
    }
    out[key] = raw;
  }
  return out as AgentCompanionTelemetry;
}

function sanitizePhoneNotice(value: unknown): CompanionPhoneNotice | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  const { sessionId, tone } = input;
  const label = text(input.label, 64);
  if (typeof sessionId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)
    || !label || (tone !== "attention" && tone !== "running")) return;
  return { sessionId, tone, label, detail: text(input.detail, 64) || undefined };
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
    telemetry: sanitizeTelemetry(input.telemetry),
    phoneNotice: sanitizePhoneNotice(input.phoneNotice),
    effort,
    locale: input.locale === "en" ? "en" : "zh",
    motion: input.motion === true,
    showName: input.showName !== false,
    ...(isSpeedTitleTheme(input.speedTheme) ? { speedTheme: input.speedTheme } : {}),
    ...(typeof input.idleHide === "boolean" ? { idleHide: input.idleHide } : {}),
    ...(input.toolbarDocked === true ? { toolbarDocked: true } : {}),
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
  const { name, model, phase, telemetry, phoneNotice, locale, motion, showName, pack, portrait } = value;
  const prefix = pack ? `${origin}/agent-characters/local/agent-speed/${pack}/` : undefined;
  const effort = value.effort !== "default" ? value.effort : undefined;
  const lifecyclePose = Boolean(telemetry) && (value.pose === "cheer" || value.pose === "sleepy" || value.pose === "greet");
  const activePose = Boolean(telemetry?.stage && phase !== "idle") || lifecyclePose;
  const pose = value.effort === "default" && !activePose ? "idle" : value.pose;
  const character = portrait ?? (pack ? packRoles.get(pack) : undefined);
  const detail = zoom > AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD;
  const effortPath = agentCharacterEffortAssetPath(character, activePose && pack ? undefined : effort);
  const detailEffortPath = detail ? agentCharacterEffortAssetPath(character, effort, "detail") : undefined;
  return {
    name, model, phase, telemetry, phoneNotice, effort, locale, motion, showName,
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
  let companionSession: Session | undefined;
  let requestedShow = false;
  let mouseThrough = false;
  let ignored = false;
  let pointerInside = false;
  let menuOpen = false;
  let drag: Drag | undefined;
  let zoom = 1;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let idleHideTimer: ReturnType<typeof setTimeout> | undefined;
  let hiddenByIdle = false;
  let lastPushedSceneJson: string | undefined;

  function clearIdleHideTimer() {
    if (idleHideTimer) {
      clearTimeout(idleHideTimer);
      idleHideTimer = undefined;
    }
  }

  function updateIdleHideSchedule() {
    if (!win || win.isDestroyed() || !snapshot) {
      clearIdleHideTimer();
      hiddenByIdle = false;
      return;
    }
    const shouldIdleHide =
      snapshot.idleHide === true &&
      snapshot.phase === "idle" &&
      !snapshot.phoneNotice &&
      !pointerInside &&
      !menuOpen &&
      !drag;
    if (!shouldIdleHide) {
      clearIdleHideTimer();
      if (hiddenByIdle) {
        hiddenByIdle = false;
        if (!snapshot.toolbarDocked && !win.isVisible()) win.showInactive();
      }
      return;
    }
    if (hiddenByIdle || idleHideTimer) return;
    idleHideTimer = setTimeout(() => {
      idleHideTimer = undefined;
      if (!win || win.isDestroyed() || !snapshot || snapshot.idleHide !== true || snapshot.phase !== "idle" || snapshot.phoneNotice || pointerInside || menuOpen || drag) return;
      hiddenByIdle = true;
      win.hide();
    }, 60_000);
  }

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
    const height = Math.min(Math.round(312 * zoom), area.height);
    return { width: Math.min(Math.max(135, Math.round(height * .58)), area.width), height };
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
    if (!win || win.isDestroyed() || !sceneReady || !snapshot || snapshot.toolbarDocked || !origin) return;
    const nextScene = sceneOf(snapshot, origin, zoom);
    const nextJson = JSON.stringify(nextScene);
    if (nextJson !== lastPushedSceneJson) {
      lastPushedSceneJson = nextJson;
      win.webContents.send("companion:scene", nextScene);
    }
    updateIdleHideSchedule();
    if (!hiddenByIdle && !win.isVisible()) win.showInactive();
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
      { label: t("速度称号", "Speed titles"), submenu: SPEED_TITLE_THEMES.map(theme => ({
        type: "radio" as const,
        label: state.locale === "en" ? theme.en : theme.zh,
        checked: (state.speedTheme ?? "vehicle") === theme.id,
        click: () => send({ type: "set-speed-theme", theme: theme.id }),
      })) },
      { label: t("显示名称", "Show name"), type: "checkbox", checked: state.showName, click: () => send({ type: "toggle-name" }) },
      { label: t("角色动效", "Motion"), type: "checkbox", checked: state.motion, click: () => send({ type: "toggle-motion" }) },
      { label: t("闲置时隐藏", "Hide when idle"), type: "checkbox", checked: state.idleHide === true, click: () => send({ type: "toggle-idle-hide" }) },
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
    updateIdleHideSchedule();
    Menu.buildFromTemplate(options).popup({
      window: win,
      callback: () => {
        menuOpen = false;
        updateIdleHideSchedule();
      },
    });
  }

  function closeWindow() {
    clearIdleHideTimer();
    hiddenByIdle = false;
    lastPushedSceneJson = undefined;
    if (saveTimer) persistPlacement();
    const previous = win;
    win = undefined;
    drag = undefined;
    sceneReady = false;
    menuOpen = false;
    pointerInside = false;
    mouseThrough = false;
    ignored = false;
    if (previous && !previous.isDestroyed()) previous.destroy();
  }

  function fitWindow() {
    if (!win || win.isDestroyed()) return;
    const old = win.getBounds();
    win.setBounds(withinArea(old.x, old.y, screen.getDisplayMatching(old).workArea));
  }

  function installCompanionProtocol(session: Session) {
    if (session === companionSession) return;
    companionSession = session;
    // The isolated window serves its own document at the trusted workspace
    // origin. The static gateway can then keep rejecting cross-site requests.
    session.protocol.handle("http", async request => {
      const url = new URL(request.url);
      if (url.origin !== origin || url.search || request.method !== "GET") return new Response(null, { status: 404 });
      if (url.pathname === agentCompanionPath) {
        return new Response(agentCompanionDocument, { headers: { "Content-Type": "text/html; charset=UTF-8" } });
      }
      if (!/^\/agent-characters\/(?:[a-z0-9-]+\/)+[a-z0-9-]+\.webp$/.test(url.pathname)) {
        return new Response(null, { status: 404 });
      }
      try {
        const response = await session.fetch(url.href, {
          bypassCustomProtocolHandlers: true, credentials: "omit", redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        if (response.ok && response.headers.get("content-type")?.startsWith("image/webp")) return response;
        await response.body?.cancel();
      } catch { /* The character can keep its existing frame while the workspace is unavailable. */ }
      return new Response(null, { status: 404 });
    });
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
    installCompanionProtocol(overlay.webContents.session);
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
    void overlay.loadURL(currentOrigin + agentCompanionPath).catch(() => {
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
    const characterOrModelChanged =
      snapshot !== undefined &&
      (snapshot.role !== next.role ||
        snapshot.pack !== next.pack ||
        snapshot.portrait !== next.portrait ||
        snapshot.model !== next.model);
    if (characterOrModelChanged && hiddenByIdle) {
      clearIdleHideTimer();
      hiddenByIdle = false;
    }
    snapshot = next;
    if (next.surface !== "desktop") { closeWindow(); return false; }
    // Keep the existing placement, zoom and mouse-through setting across page changes.
    if (next.toolbarDocked) {
      pointerInside = false;
      drag = undefined;
      if (win && !win.isDestroyed() && win.isVisible()) win.hide();
      updateIdleHideSchedule();
      return false;
    }
    if (!win || win.isDestroyed()) createWindow(origin); else pushScene();
    return true;
  }

  function ownEvent(event: IpcMainEvent, allowDocked = false) {
    return (allowDocked || !snapshot?.toolbarDocked) && win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
  }

  ipcMain.handle("desktop:sync-agent-companion", (event, value: unknown) => {
    if (!main || main.isDestroyed() || !origin || event.sender !== main.webContents ||
      event.senderFrame !== main.webContents.mainFrame || localOrigin(event.senderFrame.url) !== origin) return false;
    return sync(value);
  });
  ipcMain.on("companion:ready", event => {
    if (!ownEvent(event, true)) return;
    sceneReady = true;
    lastPushedSceneJson = undefined;
    pushScene();
  });
  ipcMain.on("companion:open", event => { if (ownEvent(event) && !mouseThrough) send({ type: "open-agent" }, true); });
  ipcMain.on("companion:open-phone-collection", (event, sessionId: unknown) => {
    if (ownEvent(event) && !mouseThrough && typeof sessionId === "string" && snapshot?.phoneNotice?.sessionId === sessionId) {
      send({ type: "open-phone-collection", sessionId }, true);
    }
  });
  ipcMain.on("companion:menu", event => { if (ownEvent(event) && !mouseThrough) openMenu(); });
  ipcMain.on("companion:hit", (event, hit: unknown) => {
    if (!ownEvent(event) || typeof hit !== "boolean") return;
    if (pointerInside !== hit) {
      pointerInside = hit;
      updateIdleHideSchedule();
    }
    if (!mouseThrough && !menuOpen && !drag && process.platform === "darwin") setIgnored(!hit);
  });
  ipcMain.on("companion:grab", event => {
    if (!ownEvent(event) || !win || mouseThrough || menuOpen) return;
    drag = { cursor: screen.getCursorScreenPoint(), bounds: win.getBounds() };
    updateIdleHideSchedule();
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
    updateIdleHideSchedule();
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
      clearIdleHideTimer();
      hiddenByIdle = false;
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
