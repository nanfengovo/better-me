import type {
  App,
  BrowserWindow,
  DesktopCapturer,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
} from "electron";
import type {
  HostDeviceMirrorStatus,
  MirrorLaunchTarget,
  MirrorPermissionState,
  MirrorPrivacyPane,
  UsbIosDevice,
} from "@better-me/agent-host/src/device-mirror/index.js";
import {
  buildSanitizedMacEnv,
  createHelperBinaryManager,
  defaultExecFile,
  parseHelperStatusJson,
  resolveDefaultPrecompiledHelperCandidates,
  resolveDefaultSwiftCandidates,
  type ExecFileOutput,
  type HelperBinaryManagerDeps,
  type ParsedHelperStatus,
} from "./iphone-mirror-binary.js";
import {
  createIphoneMirrorController,
  sortAndClassifyCaptureWindows,
  validateMirrorControlEvent,
  type DesktopCaptureWindowSource,
  type DesktopIphoneMirrorStatus,
  type IphoneMirrorControllerDeps,
  type MirrorControlEvent,
  type MirrorCropInsets,
} from "./iphone-mirror-daemon.js";

export type {
  HostDeviceMirrorStatus,
  MirrorLaunchTarget,
  MirrorPermissionState,
  MirrorPrivacyPane,
  UsbIosDevice,
  ExecFileOutput,
  HelperBinaryManagerDeps,
  ParsedHelperStatus,
  DesktopCaptureWindowSource,
  DesktopIphoneMirrorStatus,
  IphoneMirrorControllerDeps,
  MirrorControlEvent,
  MirrorCropInsets,
};

export {
  buildSanitizedMacEnv,
  createHelperBinaryManager,
  defaultExecFile,
  parseHelperStatusJson,
  resolveDefaultPrecompiledHelperCandidates,
  resolveDefaultSwiftCandidates,
  createIphoneMirrorController,
  sortAndClassifyCaptureWindows,
  validateMirrorControlEvent,
};

export interface MirrorPermitFrame {
  window: boolean;
  mainFrame: boolean;
  url?: string;
  origin?: string;
}

const VALID_WINDOW_SOURCE_ID_RE = /^window:[\w:-]{1,64}$/;

/**
 * Transient, one-shot loopback mainFrame permit for zero-picker window capture
 * and USB iOS video capture. Mirrors InventoryMicPermit's security invariants.
 */
export class PhoneMirrorPermit {
  private displayUntil = 0;
  private armedSourceId: string | null = null;
  private usbVideoUntil = 0;

  constructor(
    private readonly workspace: string,
    private readonly now: () => number = Date.now,
  ) {}

  private trusted(frame: MirrorPermitFrame): boolean {
    try {
      const site = new URL(this.workspace);
      const url = new URL(frame.url ?? "");
      return (
        frame.window &&
        frame.mainFrame &&
        (site.protocol === "http:" || site.protocol === "https:") &&
        (site.hostname === "127.0.0.1" || site.hostname === "[::1]" || site.hostname === "localhost") &&
        url.origin === site.origin &&
        frame.origin === site.origin &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }

  armDisplayCapture(frame: MirrorPermitFrame, sourceId: string): boolean {
    if (typeof sourceId !== "string" || !VALID_WINDOW_SOURCE_ID_RE.test(sourceId)) {
      return false;
    }
    if (!this.trusted(frame)) return false;
    this.armedSourceId = sourceId;
    this.displayUntil = this.now() + 15_000;
    return true;
  }

  consumeDisplayCapture(frame: MirrorPermitFrame): string | null {
    const active = this.displayUntil > this.now() && this.armedSourceId !== null && this.trusted(frame);
    const sourceId = active ? this.armedSourceId : null;
    if (active || this.displayUntil <= this.now()) {
      this.displayUntil = 0;
      this.armedSourceId = null;
    }
    return sourceId;
  }

  armUsbVideoCapture(frame: MirrorPermitFrame): boolean {
    if (!this.trusted(frame)) return false;
    this.usbVideoUntil = this.now() + 15_000;
    return true;
  }

  allowVideoCapture(frame: MirrorPermitFrame, types: readonly string[]): boolean {
    return (
      this.usbVideoUntil > this.now() &&
      this.trusted(frame) &&
      types.length === 1 &&
      types[0] === "video"
    );
  }

  requestVideoCapture(frame: MirrorPermitFrame, types: readonly string[]): boolean {
    if (!this.allowVideoCapture(frame, types)) return false;
    this.usbVideoUntil = 0;
    return true;
  }

  disarmAll(): void {
    this.displayUntil = 0;
    this.armedSourceId = null;
    this.usbVideoUntil = 0;
  }
}

const windowPermits = new WeakMap<BrowserWindow, PhoneMirrorPermit>();

export function getWindowPhoneMirrorPermit(win: BrowserWindow | null | undefined): PhoneMirrorPermit | undefined {
  return win ? windowPermits.get(win) : undefined;
}

export function installIphoneMirrorWindowSession(
  win: BrowserWindow,
  workspaceUrl: string,
  deps: {
    desktopCapturer: Pick<DesktopCapturer, "getSources">;
    now?: () => number;
    onDisarmOrClose?: () => void;
  },
): PhoneMirrorPermit {
  const permit = new PhoneMirrorPermit(workspaceUrl, deps.now);
  windowPermits.set(win, permit);

  const wc = win.webContents;
  wc.on("did-start-navigation", () => {
    permit.disarmAll();
    deps.onDisarmOrClose?.();
  });
  win.on("blur", () => {
    permit.disarmAll();
  });
  win.on("closed", () => {
    permit.disarmAll();
    deps.onDisarmOrClose?.();
  });

  wc.session.setDisplayMediaRequestHandler((request, callback) => {
    const safeDeny = () => {
      try {
        callback(null);
      } catch {
        // Frame may have been destroyed before callback ran.
      }
    };

    if (!request.videoRequested || win.isDestroyed()) {
      safeDeny();
      return;
    }

    const reqFrame = request.frame;
    const frameInfo: MirrorPermitFrame = {
      window: !win.isDestroyed() && Boolean(reqFrame) && reqFrame === wc.mainFrame,
      mainFrame: Boolean(reqFrame) && reqFrame === wc.mainFrame,
      url: reqFrame?.url,
      origin: (request.securityOrigin || reqFrame?.origin || "").replace(/\/$/, ""),
    };

    const targetSourceId = permit.consumeDisplayCapture(frameInfo);
    if (!targetSourceId) {
      safeDeny();
      return;
    }

    void deps.desktopCapturer
      .getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        if (win.isDestroyed()) {
          safeDeny();
          return;
        }
        const matched = sources.find((source) => source.id === targetSourceId);
        if (!matched) {
          safeDeny();
          return;
        }
        try {
          callback({ video: matched });
        } catch {
          // Frame destroyed before stream attach completed.
        }
      })
      .catch(() => {
        safeDeny();
      });
  });

  return permit;
}

export function registerIphoneMirrorIpc(options: {
  app: Pick<App, "getPath" | "getAppPath"> & { isPackaged?: boolean };
  ipcMain: Pick<IpcMain, "handle" | "on">;
  desktopCapturer: Pick<DesktopCapturer, "getSources">;
  getWindow: () => BrowserWindow | null;
}) {
  const controller = createIphoneMirrorController({
    app: options.app,
    desktopCapturer: options.desktopCapturer,
    getWindow: options.getWindow,
  });

  const frameFromEvent = (win: BrowserWindow, event: IpcMainInvokeEvent | IpcMainEvent): MirrorPermitFrame => {
    const wc = win.webContents;
    const f = event.senderFrame;
    return {
      window: event.sender === wc,
      mainFrame: Boolean(f) && f === wc.mainFrame,
      url: f?.url,
      origin: f?.origin,
    };
  };

  const requireTrustedWindow = (event: IpcMainInvokeEvent): BrowserWindow => {
    const win = options.getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error("Untrusted iPhone mirror IPC request.");
    }
    return win;
  };

  options.ipcMain.handle("iphone-mirror:get-status", async (event) => {
    requireTrustedWindow(event);
    return controller.getStatus();
  });

  options.ipcMain.handle("iphone-mirror:launch", async (event, target?: unknown) => {
    requireTrustedWindow(event);
    const resolvedTarget: MirrorLaunchTarget =
      target === "quicktime" ? "quicktime" : "iphone-mirroring";
    if (target !== undefined && target !== "iphone-mirroring" && target !== "quicktime") {
      return { ok: false, matchedSourceId: null, error: "invalid_launch_target" };
    }
    return controller.launchMirroringApp(resolvedTarget);
  });

  options.ipcMain.handle("iphone-mirror:list-windows", async (event) => {
    requireTrustedWindow(event);
    return controller.listCaptureWindows();
  });

  options.ipcMain.handle("iphone-mirror:arm-display-capture", async (event, sourceId: unknown) => {
    const win = requireTrustedWindow(event);
    if (typeof sourceId !== "string") return false;
    const permit = getWindowPhoneMirrorPermit(win);
    if (!permit) return false;
    return permit.armDisplayCapture(frameFromEvent(win, event), sourceId);
  });

  options.ipcMain.handle("iphone-mirror:arm-usb-video-capture", async (event) => {
    const win = requireTrustedWindow(event);
    const permit = getWindowPhoneMirrorPermit(win);
    if (!permit) return false;
    return permit.armUsbVideoCapture(frameFromEvent(win, event));
  });

  options.ipcMain.on("iphone-mirror:disarm-capture", (event) => {
    const win = options.getWindow();
    if (!win || win.isDestroyed()) return;
    if (event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) {
      getWindowPhoneMirrorPermit(win)?.disarmAll();
    }
  });

  options.ipcMain.handle("iphone-mirror:open-privacy", async (event, pane: unknown) => {
    requireTrustedWindow(event);
    if (pane !== "screen-recording" && pane !== "accessibility") {
      return { ok: false, error: "invalid_privacy_pane" };
    }
    return controller.openPrivacySettings(pane);
  });

  options.ipcMain.handle("iphone-mirror:set-remote-control", async (event, enabled: unknown) => {
    requireTrustedWindow(event);
    return controller.setRemoteControl(Boolean(enabled));
  });

  options.ipcMain.handle("iphone-mirror:send-control-event", async (event, controlEvent: unknown) => {
    requireTrustedWindow(event);
    return controller.sendControlEvent(controlEvent);
  });

  return controller;
}
