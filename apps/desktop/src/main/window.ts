import { BrowserWindow, desktopCapturer, shell, nativeTheme, Menu, app, dialog } from "electron";
import { externalUrl } from "./launch-policy.js";
import { installSocialLogin } from "./social-login.js";
import { installInventoryMic } from "./inventory-microphone.js";
import { installIphoneMirrorWindowSession } from "./iphone-mirror-bridge.js";

export interface MainWindowOptions {
  preloadPath: string;
  workspaceUrl: string;
  restrictOrigin: boolean;
  /** Isolated QA windows render without activating the user's desktop. */
  backgroundQa?: boolean;
  iconPath?: string;
  onMirrorWindowDisarmOrClose?: () => void;
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const isMac = process.platform === "darwin";

  const win = new BrowserWindow({
    width: 1540,
    height: 980,
    minWidth: 1180,
    minHeight: 760,
    show: false,
    title: "BetterMe · 职业工作台",
    icon: options.iconPath,
    titleBarStyle: isMac ? "hiddenInset" : "default",
    trafficLightPosition: isMac ? { x: 18, y: 18 } : undefined,
    vibrancy: isMac ? "under-window" : undefined,
    visualEffectState: "active",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0B0F13" : "#F8FAFC",
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: !options.backgroundQa,
    },
  });

  let shown = false;
  const revealMainWindow = () => {
    if (shown) return;
    shown = true;
    if (typeof win.isDestroyed === "function" && win.isDestroyed()) return;
    win.webContents?.setBackgroundThrottling?.(false);
    if(!options.backgroundQa){win.show?.();win.focus?.();}
  };

  const showFallback = setTimeout(revealMainWindow, 2500);
  showFallback?.unref?.();

  win.once("ready-to-show", () => {
    if (typeof clearTimeout === "function") clearTimeout(showFallback);
    revealMainWindow();
  });

  win.on("hide", () => {
    win.webContents?.setBackgroundThrottling?.(true);
  });
  win.on("minimize", () => {
    win.webContents?.setBackgroundThrottling?.(true);
  });
  win.on("show", () => {
    win.webContents?.setBackgroundThrottling?.(false);
  });
  win.on("restore", () => {
    win.webContents?.setBackgroundThrottling?.(false);
  });
  win.once("closed", () => {
    shown = true;
    if (typeof clearTimeout === "function") clearTimeout(showFallback);
  });

  // Open external links in default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = externalUrl(url);
    if (safe) void shell.openExternal(safe);
    return { action: "deny" };
  });

  win.webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  if (options.restrictOrigin) {
    const origin = new URL(options.workspaceUrl).origin;
    const stayOnWorkspace = (event: { preventDefault(): void }, destination: string) => {
      try { if (new URL(destination).origin === origin) return; } catch { /* deny invalid destinations */ }
      event.preventDefault();
    };
    win.webContents.on("will-navigate", stayOnWorkspace);
    win.webContents.on("will-redirect", stayOnWorkspace);
    win.webContents.on("will-frame-navigate", (details) => {
      try { if (new URL(details.url).origin === origin) return; } catch { /* deny invalid destinations */ }
      details.preventDefault();
    });
  }
  installSocialLogin(win, options.workspaceUrl, !app.isPackaged || app.getName() === "better-me-desktop");
  const mirrorPermit = installIphoneMirrorWindowSession(win, options.workspaceUrl, {
    desktopCapturer,
    onDisarmOrClose: options.onMirrorWindowDisarmOrClose,
  });
  installInventoryMic(win, options.workspaceUrl, {
    allowVideoCapture: (frame, types) => mirrorPermit.allowVideoCapture(frame, types),
    requestVideoCapture: (frame, types) => mirrorPermit.requestVideoCapture(frame, types),
  });
  void win.loadURL(options.workspaceUrl).catch(() => {
    if (win.isDestroyed()) return;
    dialog.showErrorBox("无法打开 BetterMe 工作台", "本机工作台页面加载失败。请检查本机 BetterMe Web 服务后重新打开窗口。");
    win.close();
  });

  return win;
}

export function setupNativeMenu(
  onToggleHud: () => void,
  onShowAgentCompanion?: () => void,
  onContinueInBackground?: () => void,
): void {
  const isMac = process.platform === "darwin";

  const macAppMenu: Electron.MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: app.name,
          submenu: [
            { role: "about" },
            { type: "separator" },
            {
              label: "STAR 实时提词悬浮窗 (HUD)",
              accelerator: "CommandOrControl+Shift+H",
              click: onToggleHud,
            },
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            ...(onContinueInBackground ? [{
              label: "关闭界面，在后台继续",
              accelerator: "CommandOrControl+Shift+W",
              click: onContinueInBackground,
            }, { type: "separator" as const }] : []),
            { role: "quit" },
          ],
        },
      ]
    : [];

  const windowTail: Electron.MenuItemConstructorOptions[] = isMac
    ? [{ type: "separator" }, { role: "front" }, { type: "separator" }, { role: "window" }]
    : [{ role: "close" }];

  const template: Electron.MenuItemConstructorOptions[] = [
    ...macAppMenu,
    {
      label: "编辑",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { role: "reload", accelerator: "CommandOrControl+R" },
        { role: "forceReload", accelerator: "CommandOrControl+Shift+R" },
        { role: "toggleDevTools", accelerator: "Alt+CommandOrControl+I" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        {
          label: "STAR 面试提词 HUD 悬浮窗",
          accelerator: "CommandOrControl+Shift+H",
          click: onToggleHud,
        },
        ...(onShowAgentCompanion && (isMac || process.platform === "win32") ? [{
          label: "显示 Agent 悬浮窗",
          accelerator: "CommandOrControl+Shift+J",
          click: onShowAgentCompanion,
        }] : []),
        ...(!isMac && onContinueInBackground ? [{
          label: "关闭界面，在后台继续",
          accelerator: "CommandOrControl+Shift+W",
          click: onContinueInBackground,
        }] : []),
        ...windowTail,
      ],
    },
    {
      label: "帮助",
      submenu: [
        {
          label: "访问 BetterMe 官方文档",
          click: () => shell.openExternal("https://github.com/nanfengovo/better-me"),
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}
