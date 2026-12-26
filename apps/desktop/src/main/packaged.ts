import { Menu, Notification, Tray, app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, safeStorage, session, shell } from "electron";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createMainWindow, setupNativeMenu } from "./window.js";
import { registerAgentCompanion } from "./agent-companion-window.js";
import { clearStarHud, closeStarHudWindow, getStarHudState, isStarHudSender, syncStarHud, toggleStarHud } from "./hud-window.js";
import { desktopRuntimePorts, externalUrl, packagedSmokeLaunch } from "./launch-policy.js";
import { exportWindowToPdf } from "./pdf-export.js";
import { createElectronCredentialEncryption } from "./credential-encryption.js";
import { registerIphoneMirrorIpc } from "./iphone-mirror-bridge.js";
import { probeMirrorPermissions } from "./mirror-permission-probe.js";
import { createRecruitmentBrowserHost } from "./recruitment-browser.js";
import { registerGitWorktree } from "./git-worktree-ipc.js";

const STRIPPED_RUNTIME_ENV_RE =
  /^(?:NODE_OPTIONS|NODE_PATH|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE|ESBUILD_BINARY_PATH|TSX_TSCONFIG_PATH|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*)$/i;

export function sanitizePackagedRuntimeEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const environment = { ...sourceEnv };
  for (const key of Object.keys(environment)) {
    if (STRIPPED_RUNTIME_ENV_RE.test(key)) delete environment[key];
  }
  return environment;
}

export function startPackagedApp() {
  let launch: ReturnType<typeof packagedSmokeLaunch>;
  try { launch = packagedSmokeLaunch(app.commandLine); }
  catch (error) { console.error("Smoke profile rejected:", String(error)); app.exit(1); return; }
  const smoke = Boolean(launch), interactive = launch?.interactive === true;
  const product = app.getName();
  const [workspacePort] = desktopRuntimePorts(product);
  if (launch) app.setPath("userData", launch.profile);
  if (interactive && process.platform === "darwin") app.setActivationPolicy("prohibited");
  const userData = app.getPath("userData");
  const trace = (phase: string) => { if (smoke) appendFileSync(path.join(userData, "smoke-phases.txt"), phase + "\n", { mode: 0o600 }); };
  trace("profile-validated");
  // Do not silently import a developer browser/old Electron profile.
  for (const [key, name] of [["sessionData", "sessions"], ["logs", "logs"], ["crashDumps", "crashes"]] as const) {
    const directory = path.join(userData, name); mkdirSync(directory, { recursive: true, mode: 0o700 }); app.setPath(key, directory);
  }
  // LaunchServices must attribute this check to the installed application.
  // Run before the instance lock, workspace, servers or focus handlers exist.
  if (smoke && process.platform === "darwin" && app.commandLine.hasSwitch("mirror-permissions")) {
    app.setActivationPolicy("prohibited");
    const mode = app.commandLine.getSwitchValue("mirror-permissions");
    const helper = path.join(process.resourcesPath, "app.asar.unpacked/dist/native/iphone-mirror-helper");
    void app.whenReady().then(async () => {
      const report = await probeMirrorPermissions(helper, mode);
      writeFileSync(path.join(userData, "mirror-permissions.json"),
        JSON.stringify({ ...report, executable: process.execPath }), { flag: "wx", mode: 0o600 });
      app.exit(0);
    }).catch(() => app.exit(1));
    return;
  }
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  trace("user-data-ready");
  let child: ChildProcess | undefined, window: BrowserWindow | null = null;
  const recruitment = createRecruitmentBrowserHost({ getWindow: () => window });
  const recruitmentWindowToken = randomBytes(32).toString("hex");
  let ready: { origin: string; endpoint: string; token: string; port: number; runtimePid: number; node: string } | undefined;
  let opening: Promise<void> | undefined, quitting = false, stopped = false;
  let backgroundRequested = false;
  let backgroundTray: Tray | undefined;
  const resources = path.join(process.resourcesPath, "runtime");
  const preloadPath = path.resolve(__dirname, "../preload/index.cjs");
  const hudPreloadPath = path.resolve(__dirname, "../preload/hud.cjs");
  const companion = registerAgentCompanion(path.resolve(__dirname, "../preload/agent-companion.cjs"));
  const trusted = (event: Electron.IpcMainInvokeEvent) => !!window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  registerGitWorktree(() => window, trusted);
  ipcMain.handle("desktop:get-agent-info", event => {
    if (!trusted(event) || !ready) throw new Error("Workspace is not ready.");
    return { endpoint: ready.endpoint, token: ready.token, port: ready.port };
  });
  ipcMain.handle("desktop:open-external", async (event, input: unknown) => {
    const url = externalUrl(input); if (trusted(event) && url) await shell.openExternal(url);
  });
  ipcMain.handle("desktop:export-pdf", async (event, suggestedFilename?: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted PDF export request.");
    return exportWindowToPdf(window, suggestedFilename);
  });
  const iphoneMirror = registerIphoneMirrorIpc({
    app,
    ipcMain,
    desktopCapturer,
    getWindow: () => window,
  });
  const openOrToggleHud = () => { if (!backgroundRequested && !quitting) toggleStarHud(hudPreloadPath); };
  let lastJobWatchNotice = 0;
  ipcMain.handle("desktop:notify-job-watch", event => {
    if (!trusted(event) || !Notification.isSupported() || Date.now() - lastJobWatchNotice < 10_000) return;
    lastJobWatchNotice = Date.now();
    // A system banner omits account, resume and posting content.
    const notification = new Notification({ title: "BetterMe · 后台寻岗", body: "有新的官网岗位等待审阅。" });
    notification.on("click", () => { window?.show(); window?.focus(); window?.webContents.send("desktop:open-job-watch"); });
    notification.show();
  });
  ipcMain.handle("desktop:toggle-hud", event => { if (trusted(event) || isStarHudSender(event)) openOrToggleHud(); });
  ipcMain.handle("hud:get-state", event => {
    if (!isStarHudSender(event)) throw new Error("Untrusted HUD state request.");
    return getStarHudState();
  });
  ipcMain.handle("desktop:sync-hud", (event, payload: unknown) => {
    if (!trusted(event)) return false;
    return syncStarHud(hudPreloadPath, payload);
  });
  nativeTheme.on("updated", () => window?.webContents.send("desktop:theme-changed", nativeTheme.shouldUseDarkColors ? "dark" : "light"));

  async function runtime() {
    trace("runtime-spawn");
    const environment = sanitizePackagedRuntimeEnv(process.env);
    environment.BETTERME_DESKTOP_INTERACTIVE_SMOKE = interactive ? "1" : "0";
    if (interactive) delete environment.BETTERME_DESKTOP_WEB_ROOT;
    child = spawn(process.execPath, [path.join(app.getAppPath(), "dist/runtime/server.mjs")], {
      cwd: resources, env: { ...environment, ELECTRON_RUN_AS_NODE: "1", NODE_ENV: "production", BETTERME_DESKTOP_PRODUCT: product, BETTERME_DESKTOP_DATA: path.join(userData, "runtime"), BETTERME_DESKTOP_SMOKE: smoke ? "1" : "0", BETTERME_RECRUITMENT_WINDOW_TOKEN: recruitmentWindowToken }, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true,
    });
    const ownedRuntime = child;
    child.on("message", (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const request = message as { type?: unknown; id?: unknown; payload?: unknown };
      if (request.type !== "betterme:recruitment" || typeof request.id !== "string"
        || !/^[a-f0-9-]{36}$/.test(request.id) || ownedRuntime !== child || !ownedRuntime.connected) return;
      void recruitment.dispatch(request.payload).then(
        value => { if (ownedRuntime.connected) ownedRuntime.send({ type: "betterme:recruitment-result", id: request.id, ok: true, value }, () => {}); },
        () => { if (ownedRuntime.connected) ownedRuntime.send({ type: "betterme:recruitment-result", id: request.id, ok: false }, () => {}); },
      );
    });
    const credentialEncryption = createElectronCredentialEncryption(safeStorage, () => app.isReady());
    child.on("message", (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const msg = message as { type?: unknown; id?: unknown; op?: unknown; payload?: unknown };
      if (msg.type !== "betterme:siwc-crypto" || typeof msg.id !== "string") return;
      const sendCrypto = (payload: Record<string, unknown>) => {
        if (ownedRuntime === child && ownedRuntime.connected) {
          ownedRuntime.send(payload, () => {});
        }
      };
      void (async () => {
        try {
          if (msg.op === "available") {
            sendCrypto({ type: "betterme:siwc-crypto-result", id: msg.id, ok: true, result: await credentialEncryption.isAvailable() });
          } else if (msg.op === "encrypt" && typeof msg.payload === "string") {
            const encrypted = await credentialEncryption.encrypt(msg.payload);
            sendCrypto({ type: "betterme:siwc-crypto-result", id: msg.id, ok: true, result: Buffer.from(encrypted).toString("base64") });
          } else if (msg.op === "decrypt" && typeof msg.payload === "string") {
            const plaintext = await credentialEncryption.decrypt(Buffer.from(msg.payload, "base64"));
            sendCrypto({ type: "betterme:siwc-crypto-result", id: msg.id, ok: true, result: plaintext });
          } else {
            sendCrypto({ type: "betterme:siwc-crypto-result", id: msg.id, ok: false, error: "Invalid credential crypto request." });
          }
        } catch {
          sendCrypto({ type: "betterme:siwc-crypto-result", id: msg.id, ok: false, error: "OS credential encryption failed." });
        }
      })();
    });
    // Never relay tokens, URLs containing credentials or model payloads to the UI.
    let diagnostics = "";
    child.stdout?.resume();
    child.stderr?.on("data", data => { diagnostics = (diagnostics + String(data)).slice(-6000); });
    await new Promise<void>((accept, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        child!.removeListener("error", fail);
        child!.removeListener("exit", fail);
        child!.removeListener("message", onReady);
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error("Bundled services did not become ready in time.")); }, 30_000);
      const fail = () => { cleanup(); reject(new Error("Bundled services failed to start. " + diagnostics.replace(/Bearer\s+\S+/gi, "Bearer <REDACTED>"))); };
      const onReady = (message: unknown) => {
        const value = message as Record<string, unknown>;
        if (value?.type !== "betterme:ready") return;
        try {
          const origin = new URL(String(value.origin)), endpoint = new URL(String(value.agentEndpoint));
          if (origin.hostname !== "127.0.0.1" || origin.protocol !== "http:" || origin.pathname !== "/" || !smoke && origin.port !== String(workspacePort)
            || endpoint.hostname !== "127.0.0.1" || endpoint.protocol !== "http:" || !/^[A-Za-z0-9_-]{43,128}$/.test(String(value.agentToken))) throw new Error("Invalid bundled service handshake.");
          ready = { origin: origin.origin, endpoint: endpoint.origin, token: String(value.agentToken), port: Number(value.port), runtimePid: Number(value.runtimePid), node: String(value.node) };
          cleanup(); accept();
          trace("runtime-ready");
        } catch (error) { cleanup(); reject(error); }
      };
      child!.once("error", fail); child!.once("exit", fail);
      child!.on("message", onReady);
    });
    child!.once("exit", () => { ready = undefined; if (!quitting) { dialog.showErrorBox("本机服务已停止", "请重新打开 BetterMe，在 Agent 透视查看任务恢复状态。已保存的资料不受影响。"); app.quit(); } });
  }
  let runtimeStarting: Promise<void> | undefined;
  const ensureRuntime = () => (runtimeStarting ??= runtime().catch(err => {
    runtimeStarting = undefined;
    throw err;
  }));
  // Pre-warm bundled Node + SQLite runtime in parallel with Electron native app readiness.
  let initialRuntimeBoot: Promise<void> | undefined = ensureRuntime();
  initialRuntimeBoot.catch(() => { /* Surfaced deterministically in bootstrap() once app is ready. */ });

  // Keep the original owner process and authenticated IPC alive. This does
  // not detach the runtime, adopt a loopback port, or register a login item.
  function continueInBackground() {
    if (quitting || backgroundRequested || !window || !ready) return false;
    const current = window;
    if (process.platform !== "darwin" && !backgroundTray) {
      try {
        const icon = nativeImage.createFromPath(path.join(resources, "icon.png"));
        if (icon.isEmpty()) return false;
        const tray = new Tray(icon.resize({ width: 20 }));
        try {
          tray.setToolTip("BetterMe · 正在后台运行");
          tray.setContextMenu(Menu.buildFromTemplate([
            { label: "打开 BetterMe", click: () => { if (!quitting) void bootstrap(); } },
            { label: "退出 BetterMe 并停止本机服务", click: () => app.quit() },
          ]));
          tray.on("double-click", () => { if (!quitting) void bootstrap(); });
          backgroundTray = tray;
        } catch (error) { tray.destroy(); throw error; }
      } catch {
        dialog.showErrorBox("无法保留后台入口", "工作台没有关闭，本机服务仍在运行。");
        return false;
      }
    }
    backgroundRequested = true;
    const closed = () => {
      clearStarHud();
      closeStarHudWindow();
      companion.close();
    };
    current.once("closed", closed);
    current.webContents.once("will-prevent-unload", () => {
      // A renderer with unsaved user changes can veto a native close. Do
      // not override it or leave a stale tray entry claiming background.
      current.off("closed", closed);
      backgroundRequested = false;
      backgroundTray?.destroy();
      backgroundTray = undefined;
    });
    current.close();
    return true;
  }

  async function open(verifySmoke = true) {
    if (window) { if (!interactive) { window.show(); window.focus(); } return; }
    backgroundRequested = false;
    backgroundTray?.destroy();
    backgroundTray = undefined;
    if (!ready) {
      const pending = initialRuntimeBoot ?? ensureRuntime();
      initialRuntimeBoot = undefined;
      await pending;
    } else {
      initialRuntimeBoot = undefined;
    }
    trace("window-create");
    if (!interactive) setupNativeMenu(openOrToggleHud, () => { companion.reveal(); if (!window) void bootstrap(); }, continueInBackground);
    const workspaceUrl = ready!.origin + "/?workspace=resume";
    window = createMainWindow({
      preloadPath,
      workspaceUrl,
      restrictOrigin: true,
      backgroundQa: interactive,
      iconPath: path.join(resources, "icon.png"),
      onMirrorWindowDisarmOrClose: () => iphoneMirror.stopRemoteControl(),
    });
    if (!interactive) companion.attach(window, workspaceUrl);
    window.on("closed", () => { iphoneMirror.stopRemoteControl(); closeStarHudWindow(); window = null; });
    if (smoke && verifySmoke) {
      const current = window;
      await new Promise<void>((accept, reject) => { current.webContents.once("did-finish-load", () => accept()); current.webContents.once("did-fail-load", (_event, _code, message) => reject(new Error(message))); });
      trace("renderer-loaded");
      let rendered = false;
      for (let attempt = 0; attempt < 250; attempt++) {
        rendered = await current.webContents.executeJavaScript("Boolean(document.querySelector('#root')?.childElementCount)");
        if (rendered) break;
        await new Promise(accept => setTimeout(accept, 40));
      }
      if (!rendered) throw new Error("The packaged renderer did not mount.");
      trace("renderer-mounted");
      const health = await fetch(ready!.origin + "/healthz");
      if (!health.ok) throw new Error("Packaged runtime health check failed.");
      const anonymousRecruitment = await fetch(ready!.origin + "/api/jd/embedded-accounts", {
        method: "POST", headers: { Origin: ready!.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "list" }),
      });
      await anonymousRecruitment.body?.cancel();
      if (anonymousRecruitment.status !== 403) throw new Error("Recruitment access accepted a request outside the desktop window.");
      const recruitmentReady = await current.webContents.executeJavaScript(`(async () => {
        const send = (path, body) => fetch(path, {
          method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
        }).then(response => response.ok ? response.json() : null);
        const [capability, overview] = await Promise.all([
          send("/api/jd/search-session", {action: "capabilities"}),
          send("/api/jd/embedded-accounts", {action: "list"}),
        ]);
        return capability?.embedded === true && capability?.batch === "ready" && overview?.available === true
          && overview.accounts?.length === 4
          && overview.accounts.every(account => account.state === "not_connected");
      })()`);
      if (!recruitmentReady) throw new Error("The workspace could not access its embedded recruitment account overview.");
      trace("recruitment-ready");
      let backgroundRoundTrip: true | undefined;
      if (app.commandLine.hasSwitch("betterme-smoke-background")) {
        const runtimePid = ready!.runtimePid;
        const closed = once(current, "closed");
        if (!continueInBackground()) throw new Error("Could not enter background mode.");
        await closed;
        if (!backgroundRequested || window !== null) throw new Error("Workspace did not close in background mode.");
        const backgroundHealth = await fetch(ready!.origin + "/healthz");
        await backgroundHealth.body?.cancel();
        if (!backgroundHealth.ok || ready?.runtimePid !== runtimePid) throw new Error("The owned runtime did not remain healthy in background mode.");
        // Use the same open path as Dock activation and the tray action.
        await open(false);
        const reopened = window as BrowserWindow | null;
        if (!reopened || reopened.isDestroyed() || ready?.runtimePid !== runtimePid) throw new Error("Reopen replaced the runtime or did not create a window.");
        let mounted = false;
        for (let attempt = 0; attempt < 250; attempt++) {
          if (!reopened.webContents.isLoadingMainFrame()) {
            mounted = await reopened.webContents.executeJavaScript("Boolean(document.querySelector('#root')?.childElementCount)");
            if (mounted) break;
          }
          await new Promise(accept => setTimeout(accept, 40));
        }
        if (!mounted) throw new Error("The reopened workspace did not mount.");
        trace("background-reopened");
        backgroundRoundTrip = true;
      }
      const mirror = process.platform === "darwin" && app.commandLine.hasSwitch("mirror-preflight")
        ? await iphoneMirror.getStatus() : undefined;
      const state = {
        version: app.getVersion(), platform: process.platform, arch: process.arch, rendererMounted: rendered,
        recruitmentReady, ...(backgroundRoundTrip ? { backgroundRoundTrip } : {}), node: ready!.node, runtimePid: ready!.runtimePid, origin: ready!.origin,
        ...(mirror ? { mirror: {
          helperReady: mirror.helperReady, permissions: mirror.permissions, windowFound: mirror.iphoneMirroringWindowFound,
        } } : {}),
      };
      writeFileSync(path.join(userData, "smoke-result.json"), JSON.stringify(state, null, 2), { flag: "wx", mode: 0o600 });
      if (interactive) {
        // A crashed external test driver must not leave the isolated runtime behind.
        setTimeout(() => app.quit(), 15 * 60_000).unref();
        trace("interactive-ready");
        return;
      }
      app.quit();
    }
  }
  const bootstrap = () => opening ??= open().catch(error => {
    if (smoke) { writeFileSync(path.join(userData, "smoke-error.txt"), String(error), { mode: 0o600 }); process.exitCode = 1; }
    else dialog.showErrorBox("无法打开 BetterMe", "本机服务无法启动。没有替换其他服务或清除资料。请检查端口占用，并重新打开应用。");
    app.quit();
  }).finally(() => { opening = undefined; });
  app.whenReady().then(() => {
    // Put the proof on loopback requests from the owning workspace. The
    // sandboxed third-party views have separate sessions and no preload.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["http://127.0.0.1/*"] }, (details, next) => {
      const headers = details.requestHeaders;
      const origin = ready?.origin;
      const url = details.url;
      if (
        origin &&
        details.webContentsId === window?.webContents.id &&
        (url === origin || url.startsWith(origin + "/") || url.startsWith(origin + "?"))
      ) {
        if (url.startsWith(origin + "/api/jd/") && !url.includes("/..")) {
          headers["X-BetterMe-Recruitment-Window"] = recruitmentWindowToken;
        } else if (url.includes("jd")) {
          const target = new URL(url);
          if (target.origin === origin && target.pathname.startsWith("/api/jd/")) {
            headers["X-BetterMe-Recruitment-Window"] = recruitmentWindowToken;
          }
        }
      }
      next({ requestHeaders: headers });
    });
    try {
      if (!interactive) globalShortcut?.register?.("CommandOrControl+Shift+H", openOrToggleHud);
    } catch { /* Menu accelerator remains active if OS shortcut registration is unavailable. */ }
    trace("app-ready");
    return bootstrap();
  });
  app.on("activate", () => { if (!interactive && !quitting) void bootstrap(); });
  app.on("second-instance", () => { if (!interactive && !quitting) void bootstrap(); });
  app.on("window-all-closed", () => {
    iphoneMirror.stopRemoteControl();
    closeStarHudWindow();
    if (!backgroundRequested && (process.platform !== "darwin" || smoke)) app.quit();
  });
  app.on("before-quit", event => {
    try { globalShortcut?.unregisterAll?.(); } catch { /* ignore */ }
    iphoneMirror.stopRemoteControl();
    clearStarHud();
    companion.close();
    backgroundTray?.destroy();
    backgroundTray = undefined;
    if (stopped) return;
    event.preventDefault(); if (quitting) return; quitting = true;
    trace("runtime-shutdown");
    const finish = () => {
      void recruitment.closeAll().catch(() => {}).finally(() => { trace("runtime-exited"); stopped = true; app.quit(); });
    };
    const owned = child;
    if (!owned?.pid || owned.exitCode !== null || owned.signalCode !== null) { finish(); return; }
    const deadline = setTimeout(() => owned.kill("SIGKILL"), 20_000);
    owned.once("exit", () => { clearTimeout(deadline); finish(); });
    if (owned.connected) owned.send({ type: "shutdown" }); else owned.kill("SIGTERM");
  });
}
