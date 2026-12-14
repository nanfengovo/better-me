import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { installInventoryMic } from "../src/main/inventory-microphone.js";
import {
  PhoneMirrorPermit,
  createHelperBinaryManager,
  createIphoneMirrorController,
  installIphoneMirrorWindowSession,
  registerIphoneMirrorIpc,
  resolveDefaultPrecompiledHelperCandidates,
  resolveDefaultSwiftCandidates,
  sortAndClassifyCaptureWindows,
  validateMirrorControlEvent,
} from "../src/main/iphone-mirror-bridge.js";

test("iPhone controls stay process-targeted without foreground, cursor or clipboard handoffs", async () => {
  const swift = await fs.readFile(new URL("../src/native/iphone-mirror-helper.swift", import.meta.url), "utf8");
  const controls = swift.slice(swift.indexOf("private final class ControlDaemonContext"), swift.indexOf("private func runControlDaemon"));
  assert.ok(controls.includes("postToPid("));
  assert.match(controls, /windowNumber: window\.windowId/u);
  assert.match(controls, /setWindowPoint\?\(/u);
  assert.match(controls, /release\.postToPid\(window\.pid\)[\s\S]*hover\.postToPid\(window\.pid\)[\s\S]*wheelY: next - sent/u);
  assert.match(controls, /current\.windowId == window\.windowId/u);
  assert.doesNotMatch(swift, /kAXRaiseAction|activateRunningApp\(continuityApp\)/);
  for (const forbidden of [".post(tap:", "CGWarpMouseCursorPosition", "activateContinuity", "activateRunningApp", "NSPasteboard", "kAXRaiseAction"]) {
    assert.equal(controls.includes(forbidden), false, forbidden);
  }
});

test("PhoneMirrorPermit enforces loopback mainFrame, 15s TTL, and strict one-shot display & USB video capture", () => {
  let now = 5_000;
  const origin = "http://127.0.0.1:32741";
  const permit = new PhoneMirrorPermit(`${origin}/?workspace=resume`, () => now);
  const trustedFrame = { window: true, mainFrame: true, url: `${origin}/?workspace=resume`, origin };

  assert.equal(permit.consumeDisplayCapture(trustedFrame), null);
  assert.equal(permit.allowVideoCapture(trustedFrame, ["video"]), false);

  // Reject untrusted frames and non-window source IDs
  assert.equal(permit.armDisplayCapture({ ...trustedFrame, mainFrame: false }, "window:42:0"), false);
  assert.equal(permit.armDisplayCapture({ ...trustedFrame, window: false }, "window:42:0"), false);
  assert.equal(permit.armDisplayCapture({ ...trustedFrame, origin: "https://evil.example" }, "window:42:0"), false);
  assert.equal(permit.armDisplayCapture(trustedFrame, "screen:0:0"), false);
  assert.equal(permit.armDisplayCapture(trustedFrame, ""), false);

  // One-shot display capture consumption
  assert.equal(permit.armDisplayCapture(trustedFrame, "window:42:0"), true);
  assert.equal(permit.consumeDisplayCapture({ ...trustedFrame, mainFrame: false }), null);
  assert.equal(permit.consumeDisplayCapture(trustedFrame), "window:42:0");
  assert.equal(permit.consumeDisplayCapture(trustedFrame), null, "must consume display permit after single use");

  // Display capture TTL expiry
  assert.equal(permit.armDisplayCapture(trustedFrame, "window:99:0"), true);
  now += 15_001;
  assert.equal(permit.consumeDisplayCapture(trustedFrame), null);

  // USB video capture permit allows video only, never audio or audio+video, and is one-shot
  assert.equal(permit.armUsbVideoCapture(trustedFrame), true);
  assert.equal(permit.allowVideoCapture(trustedFrame, ["audio"]), false);
  assert.equal(permit.allowVideoCapture(trustedFrame, ["audio", "video"]), false);
  assert.equal(permit.allowVideoCapture(trustedFrame, ["video"]), true);
  assert.equal(permit.requestVideoCapture(trustedFrame, ["audio", "video"]), false);
  assert.equal(permit.requestVideoCapture(trustedFrame, ["video"]), true);
  assert.equal(permit.allowVideoCapture(trustedFrame, ["video"]), false, "USB video permit must be consumed once");

  // Explicit disarm revokes active permits immediately
  assert.equal(permit.armDisplayCapture(trustedFrame, "window:77:0"), true);
  assert.equal(permit.armUsbVideoCapture(trustedFrame), true);
  permit.disarmAll();
  assert.equal(permit.consumeDisplayCapture(trustedFrame), null);
  assert.equal(permit.allowVideoCapture(trustedFrame, ["video"]), false);
});

test("installIphoneMirrorWindowSession + installInventoryMic enables zero-picker display capture and USB video without altering mic rules", async () => {
  const origin = "http://127.0.0.1:32741";
  const mainFrame = { url: `${origin}/?workspace=resume`, origin };

  let checkHandler: ((sender: unknown, permission: string, requestingOrigin: string, details: { isMainFrame: boolean; requestingUrl: string; mediaType?: string }) => boolean) | undefined;
  let requestHandler: ((sender: unknown, permission: string, callback: (allowed: boolean) => void, details: { isMainFrame: boolean; requestingUrl: string; securityOrigin?: string; mediaTypes?: string[] }) => void) | undefined;
  let displayMediaHandler: ((request: { frame: unknown; securityOrigin: string; videoRequested: boolean; audioRequested: boolean; userGesture: boolean }, callback: (streams: { video?: unknown } | null) => void) => void) | undefined;

  const webContents = Object.assign(new EventEmitter(), {
    mainFrame,
    ipc: {
      handle() {},
      on() {},
    },
    session: {
      setPermissionCheckHandler(fn: typeof checkHandler) { checkHandler = fn; },
      setPermissionRequestHandler(fn: typeof requestHandler) { requestHandler = fn; },
      setDisplayMediaRequestHandler(fn: typeof displayMediaHandler) { displayMediaHandler = fn; },
    },
  });

  let disarmCallbacks = 0;
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    isFocused: () => true,
  });

  const mockSources = [
    { id: "window:101:0", name: "Notes" },
    { id: "window:555:0", name: "iPhone Mirroring" },
  ];

  const mirrorPermit = installIphoneMirrorWindowSession(win as never, `${origin}/?workspace=resume`, {
    desktopCapturer: {
      getSources: async () => mockSources as never,
    },
    onDisarmOrClose: () => { disarmCallbacks += 1; },
  });

  installInventoryMic(win as never, `${origin}/?workspace=resume`, {
    allowVideoCapture: (f, t) => mirrorPermit.allowVideoCapture(f, t),
    requestVideoCapture: (f, t) => mirrorPermit.requestVideoCapture(f, t),
  });

  assert.ok(checkHandler && requestHandler && displayMediaHandler);

  // Unarmed video check/request is denied
  assert.equal(
    checkHandler(webContents, "media", `${origin}/`, { isMainFrame: true, requestingUrl: `${origin}/?workspace=resume`, mediaType: "video" }),
    false,
  );

  // Armed USB video grants video once, while keeping audio denied
  const frame = { window: true, mainFrame: true, url: mainFrame.url, origin };
  assert.equal(mirrorPermit.armUsbVideoCapture(frame), true);
  assert.equal(
    checkHandler(webContents, "media", `${origin}/`, { isMainFrame: true, requestingUrl: `${origin}/?workspace=resume`, mediaType: "video" }),
    true,
  );
  assert.equal(
    checkHandler(webContents, "media", `${origin}/`, { isMainFrame: true, requestingUrl: `${origin}/?workspace=resume`, mediaType: "audio" }),
    false,
  );

  let grantedFirst = false;
  requestHandler(webContents, "media", (ok) => { grantedFirst = ok; }, {
    isMainFrame: true,
    requestingUrl: `${origin}/?workspace=resume`,
    securityOrigin: `${origin}/`,
    mediaTypes: ["video"],
  });
  assert.equal(grantedFirst, true);

  let grantedSecond = true;
  requestHandler(webContents, "media", (ok) => { grantedSecond = ok; }, {
    isMainFrame: true,
    requestingUrl: `${origin}/?workspace=resume`,
    securityOrigin: `${origin}/`,
    mediaTypes: ["video"],
  });
  assert.equal(grantedSecond, false);

  // Zero-picker DisplayMedia handler attaches exact window source once
  assert.equal(mirrorPermit.armDisplayCapture(frame, "window:555:0"), true);
  const firstStream = await new Promise<{ video?: unknown } | null>((resolve) => {
    displayMediaHandler!(
      { frame: mainFrame, securityOrigin: `${origin}/`, videoRequested: true, audioRequested: false, userGesture: true },
      resolve,
    );
  });
  assert.deepEqual(firstStream, { video: mockSources[1] });

  const secondStream = await new Promise<{ video?: unknown } | null>((resolve) => {
    displayMediaHandler!(
      { frame: mainFrame, securityOrigin: `${origin}/`, videoRequested: true, audioRequested: false, userGesture: true },
      resolve,
    );
  });
  assert.equal(secondStream, null);

  // Blur & navigation & close disarm immediately
  assert.equal(mirrorPermit.armUsbVideoCapture(frame), true);
  win.emit("blur");
  assert.equal(mirrorPermit.allowVideoCapture(frame, ["video"]), false);

  assert.equal(mirrorPermit.armDisplayCapture(frame, "window:555:0"), true);
  webContents.emit("did-start-navigation");
  assert.equal(mirrorPermit.consumeDisplayCapture(frame), null);
  assert.equal(disarmCallbacks, 1);

  win.emit("closed");
  assert.equal(disarmCallbacks, 2);
});

test("sortAndClassifyCaptureWindows prioritizes iPhone Mirroring (with or without space) and QuickTime while excluding onboarding & BetterMe", () => {
  const sorted = sortAndClassifyCaptureWindows(
    [
      { id: "window:10:0", name: "Safari" },
      { id: "window:15:0", name: "欢迎使用iPhone镜像" },
      { id: "window:16:0", name: "Welcome to iPhone Mirroring" },
      { id: "window:20:0", name: "BetterMe · 职业工作台" },
      { id: "window:30:0", name: "QuickTime Player" },
      { id: "window:40:0", name: "iPhone镜像" },
      { id: "window:41:0", name: "iPhone 镜像" },
      { id: "window:50:0", name: "   " },
      { id: "window:60:0", name: "Custom Title" },
    ],
    { excludeSourceId: "window:99:0", helperWindowId: 60 },
  );

  assert.deepEqual(sorted, [
    { id: "window:60:0", name: "Custom Title", isIphoneMirroring: true, isQuickTime: false },
    { id: "window:40:0", name: "iPhone镜像", isIphoneMirroring: true, isQuickTime: false },
    { id: "window:41:0", name: "iPhone 镜像", isIphoneMirroring: true, isQuickTime: false },
    { id: "window:30:0", name: "QuickTime Player", isIphoneMirroring: false, isQuickTime: true },
    { id: "window:10:0", name: "Safari", isIphoneMirroring: false, isQuickTime: false },
    { id: "window:15:0", name: "欢迎使用iPhone镜像", isIphoneMirroring: false, isQuickTime: false },
    { id: "window:16:0", name: "Welcome to iPhone Mirroring", isIphoneMirroring: false, isQuickTime: false },
  ]);
});

test("validateMirrorControlEvent clamps coordinates/crops, supports Chinese text & back action, and rejects malformed payloads", () => {
  assert.deepEqual(
    validateMirrorControlEvent({
      type: "pointerDown",
      nx: 1.5,
      ny: -0.2,
      button: "left",
      crop: { top: 0.055, bottom: 0.01, left: 0.8, right: -0.1 },
    }),
    {
      type: "pointerDown",
      nx: 1,
      ny: 0,
      button: "left",
      crop: { top: 0.055, bottom: 0.01, left: 0.45, right: 0 },
    },
  );
  assert.deepEqual(
    validateMirrorControlEvent({ type: "action", action: "home" }),
    { type: "action", action: "home" },
  );
  assert.deepEqual(
    validateMirrorControlEvent({ type: "action", action: "back" }),
    { type: "action", action: "back" },
  );
  assert.deepEqual(
    validateMirrorControlEvent({ type: "text", text: "自动化控制工程师" }),
    { type: "text", text: "自动化控制工程师" },
  );
  assert.equal(validateMirrorControlEvent({ type: "text", text: "" }), null);
  assert.equal(validateMirrorControlEvent({ type: "action", action: "reboot" }), null);
  assert.equal(validateMirrorControlEvent({ type: "pointerMove", nx: Number.NaN, ny: 0.5 }), null);
  assert.equal(validateMirrorControlEvent({ type: "key", key: "" }), null);
});

test("createIphoneMirrorController & registerIphoneMirrorIpc manage helper compilation, status, launch, and NDJSON control-daemon", async () => {
  const tmpUserData = await fs.mkdtemp(path.join(os.tmpdir(), "bm-mirror-bridge-test-"));
  try {
    let accessibilityState: "granted" | "denied" = "denied";
    const daemonCommands: Array<Record<string, unknown>> = [];
    const spawnedBinaries: string[] = [];
    const executedBinaries: string[] = [];
    let daemonKilled = false;

    const createFakeDaemon = () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const proc = Object.assign(new EventEmitter(), {
        stdin,
        stdout,
        stderr,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill(sig?: NodeJS.Signals) {
          daemonKilled = true;
          proc.signalCode = sig ?? "SIGTERM";
          proc.emit("exit", null, proc.signalCode);
          return true;
        },
      });
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          idx = buf.indexOf("\n");
          if (!line) continue;
          const cmd = JSON.parse(line) as Record<string, unknown>;
          daemonCommands.push(cmd);
          if (cmd.type === "ping") {
            stdout.write(JSON.stringify({ ok: true, pong: true }) + "\n");
          } else {
            stdout.write(JSON.stringify({ ok: true }) + "\n");
          }
        }
      });
      return proc;
    };

    const controller = createIphoneMirrorController({
      app: {
        getPath: () => tmpUserData,
        getAppPath: () => tmpUserData,
      },
      desktopCapturer: {
        getSources: async () =>
          [
            { id: "window:777:0", name: "iPhone Mirroring" },
            { id: "window:888:0", name: "QuickTime Player" },
          ] as never,
      },
      getWindow: () => null,
      platform: "darwin",
      swiftSourceCandidates: ["/virtual/iphone-mirror-helper.swift"],
      readFile: async () => "// mock swift helper source",
      existsSync: (p) => {
        if (p === "/System/Applications/iPhone Mirroring.app") return true;
        if (p === "/System/Applications/QuickTime Player.app") return true;
        return p.startsWith(tmpUserData);
      },
      execFile: async (file, args) => {
        if (file === "/usr/bin/swiftc") {
          const outIdx = args.indexOf("-o");
          const outFile = args[outIdx + 1]!;
          await fs.writeFile(outFile, "#!/bin/sh\n", { mode: 0o700 });
          return { code: 0, stdout: "", stderr: "" };
        }
        if (file !== "system_profiler") executedBinaries.push(file);
        if (file === "system_profiler") {
          return {
            code: 0,
            stdout: JSON.stringify({
              SPUSBDataType: [
                {
                  _name: "USB31Bus",
                  _items: [
                    { _name: "iPhone", manufacturer: "Apple Inc.", product_id: "0x12a8", serial_num: "000081209999ABCD" },
                  ],
                },
              ],
            }),
            stderr: "",
          };
        }
        if (args[0] === "status" || args[0] === "launch") {
          return {
            code: 0,
            stdout: JSON.stringify({
              platform: "darwin",
              iphoneMirroringAppInstalled: true,
              iphoneMirroringRunning: true,
              iphoneMirroringWindowFound: true,
              iphoneMirroringBundleId: "com.apple.ScreenContinuity",
              quickTimeInstalled: true,
              usbIosDevices: [],
              permissions: { screenRecording: "granted", accessibility: accessibilityState },
              window: { pid: 4321, windowId: 777, title: "iPhone镜像", x: 994, y: -1052, width: 294, height: 649, isOnscreen: true },
              checkedAt: 123456,
            }),
            stderr: "",
          };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
      spawnDaemon: (binaryPath) => {
        spawnedBinaries.push(binaryPath);
        return createFakeDaemon() as never;
      },
      sleep: async () => {},
    });

    const canonicalExpected = path.join(tmpUserData, "native-helper", "iphone-mirror-helper");
    const status = await controller.getStatus();
    assert.equal(status.helperReady, true);
    assert.equal(executedBinaries.at(-1), canonicalExpected, "must execute stable canonicalBin, never hashedBin");
    assert.equal(status.iphoneMirroringWindowFound, true);
    assert.equal(status.matchedSourceId, "window:777:0");
    assert.deepEqual(status.iosStreamEngine.windowBounds, { width: 294, height: 649 });
    assert.deepEqual(status.usbIosDevices, [{ name: "iPhone", serialSuffix: "ABCD", productId: "0x12a8" }]);

    // Remote control refuses activation when Accessibility is denied
    const deniedRc = await controller.setRemoteControl(true);
    assert.deepEqual(deniedRc, { ok: false, active: false, error: "accessibility_denied" });

    // Once Accessibility is granted, remote control starts control-daemon and forwards events
    accessibilityState = "granted";
    const enabledRc = await controller.setRemoteControl(true);
    assert.deepEqual(enabledRc, { ok: true, active: true });
    assert.deepEqual(spawnedBinaries, [canonicalExpected], "control-daemon must spawn stable canonicalBin for TCC persistence");

    const pointerRes = await controller.sendControlEvent({
      type: "pointerDown",
      nx: 0.5,
      ny: 0.5,
      button: "left",
      crop: { top: 0.055, bottom: 0.01, left: 0.02, right: 0.02 },
    });
    assert.deepEqual(pointerRes, { ok: true });
    assert.equal(daemonCommands.some((c) => c.type === "pointerDown"), true);

    const stopRc = await controller.setRemoteControl(false);
    assert.deepEqual(stopRc, { ok: true, active: false });
    assert.equal(daemonKilled, true);

    // Also verify IPC sender validation rejects untrusted frames
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const mainFrame = { url: "http://127.0.0.1:32741/?workspace=resume", origin: "http://127.0.0.1:32741" };
    const wc = { mainFrame };
    const win = { isDestroyed: () => false, webContents: wc };
    registerIphoneMirrorIpc({
      app: { getPath: () => tmpUserData, getAppPath: () => tmpUserData },
      ipcMain: {
        handle(ch, fn) { handlers.set(ch, fn as (...args: unknown[]) => unknown); },
        on() { return this as never; },
      },
      desktopCapturer: { getSources: async () => [] },
      getWindow: () => win as never,
    });
    await assert.rejects(
      async () => {
        await handlers.get("iphone-mirror:list-windows")!({ sender: wc, senderFrame: { url: "https://evil.invalid" } });
      },
      /Untrusted iPhone mirror IPC request/,
    );
  } finally {
    await fs.rm(tmpUserData, { recursive: true, force: true });
  }
});

test("electron-builder.json and package.json package/unpack iphone-mirror-helper.swift and declare NSCameraUsageDescription", async () => {
  const desktopRoot = path.resolve(import.meta.dirname, "..");
  const [builderRaw, pkgRaw] = await Promise.all([
    fs.readFile(path.join(desktopRoot, "electron-builder.json"), "utf8"),
    fs.readFile(path.join(desktopRoot, "package.json"), "utf8"),
  ]);
  const builder = JSON.parse(builderRaw) as {
    files?: string[];
    asarUnpack?: string[];
    mac?: { extendInfo?: Record<string, string> };
  };
  const pkg = JSON.parse(pkgRaw) as { files?: string[] };

  assert.ok(pkg.files?.includes("src/native/iphone-mirror-helper.swift"));
  assert.ok(builder.files?.includes("src/native/iphone-mirror-helper.swift"));
  assert.ok(builder.asarUnpack?.includes("dist/native/iphone-mirror-helper"));
  assert.ok(builder.asarUnpack?.includes("src/native/iphone-mirror-helper.swift"));
  assert.equal(typeof builder.mac?.extendInfo?.NSCameraUsageDescription, "string");
  assert.ok((builder.mac?.extendInfo?.NSCameraUsageDescription?.length ?? 0) > 10);

  // Verify Swift source file exists and has removed Antigravity hardcode & NSLock exit(0)
  const swiftPath = path.join(desktopRoot, "src/native/iphone-mirror-helper.swift");
  const swiftStat = await fs.stat(swiftPath);
  assert.equal(swiftStat.isFile(), true);
  const swiftText = await fs.readFile(swiftPath, "utf8");
  assert.doesNotMatch(swiftText, /Antigravity/);
  assert.doesNotMatch(swiftText, /func writeDataAtomically/);
  assert.match(swiftText, /resolveSandboxedTempPngPath/);

  // Verify precompiled helper candidates cover app.asar.unpacked and dist/native
  const precompiledCandidates = resolveDefaultPrecompiledHelperCandidates({
    resourcesPath: "/Applications/BetterMe.app/Contents/Resources",
    appPath: "/Applications/BetterMe.app/Contents/Resources/app.asar",
    dirname: path.join(desktopRoot, "dist/main"),
  });
  assert.ok(
    precompiledCandidates.includes(
      "/Applications/BetterMe.app/Contents/Resources/app.asar.unpacked/dist/native/iphone-mirror-helper",
    ),
  );
  assert.ok(precompiledCandidates.includes(path.join(desktopRoot, "dist/native/iphone-mirror-helper")));

  // Verify resolveDefaultSwiftCandidates covers app.asar.unpacked, app.asar, and dist/main paths
  const candidates = resolveDefaultSwiftCandidates({
    resourcesPath: "/Applications/BetterMe.app/Contents/Resources",
    appPath: "/Applications/BetterMe.app/Contents/Resources/app.asar",
    dirname: path.join(desktopRoot, "dist/main"),
  });
  assert.ok(
    candidates.includes(
      "/Applications/BetterMe.app/Contents/Resources/app.asar.unpacked/src/native/iphone-mirror-helper.swift",
    ),
  );
  assert.ok(
    candidates.includes(
      "/Applications/BetterMe.app/Contents/Resources/app.asar/src/native/iphone-mirror-helper.swift",
    ),
  );
  assert.ok(candidates.includes(path.join(desktopRoot, "src/native/iphone-mirror-helper.swift")));
});

test("createHelperBinaryManager prefers precompiled helper, blocks swiftc in packaged builds, and preserves stable canonicalBin in dev", async () => {
  const tmpUserData = await fs.mkdtemp(path.join(os.tmpdir(), "bm-mirror-binary-test-"));
  try {
    // 1. Precompiled binary wins with zero swiftc invocations
    let swiftcCalls = 0;
    const precompiledPath = path.join(tmpUserData, "dist/native/iphone-mirror-helper");
    const precompiledMgr = createHelperBinaryManager({
      app: { getPath: () => tmpUserData, getAppPath: () => tmpUserData, isPackaged: true },
      platform: "darwin",
      precompiledBinaryCandidates: [precompiledPath],
      existsSync: (p) => p === precompiledPath,
      execFile: async () => {
        swiftcCalls += 1;
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const res1 = await precompiledMgr.ensureCompiledHelper();
    assert.equal(res1.binaryPath, precompiledPath);
    assert.equal(swiftcCalls, 0);

    // 2. Packaged app without precompiled binary refuses runtime swiftc
    const packagedMissingMgr = createHelperBinaryManager({
      app: { getPath: () => tmpUserData, getAppPath: () => tmpUserData, isPackaged: true },
      platform: "darwin",
      precompiledBinaryCandidates: ["/nonexistent/dist/native/iphone-mirror-helper"],
      existsSync: () => false,
      execFile: async () => {
        swiftcCalls += 1;
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const res2 = await packagedMissingMgr.ensureCompiledHelper();
    assert.equal(res2.binaryPath, null);
    assert.equal(swiftcCalls, 0);

    // 3. Unpackaged dev fallback writes & returns stable canonicalBin and updates atomically only when hash changes
    let sourceVersion = "// swift v1";
    const makeDevMgr = () =>
      createHelperBinaryManager({
        app: { getPath: () => tmpUserData, getAppPath: () => tmpUserData, isPackaged: false },
        platform: "darwin",
        swiftSourceCandidates: ["/virtual/helper.swift"],
        readFile: async () => sourceVersion,
        execFile: async (file, args) => {
          if (file === "/usr/bin/swiftc") {
            swiftcCalls += 1;
            const outFile = args[args.indexOf("-o") + 1]!;
            await fs.writeFile(outFile, `#!/bin/sh\n# ${sourceVersion}\n`, { mode: 0o700 });
          }
          return { code: 0, stdout: "", stderr: "" };
        },
      });
    const canonicalBin = path.join(tmpUserData, "native-helper", "iphone-mirror-helper");
    const dev1 = await makeDevMgr().ensureCompiledHelper();
    assert.equal(dev1.binaryPath, canonicalBin);
    assert.equal(swiftcCalls, 1);

    // Same hash: skips recompiling and returns same canonicalBin
    const dev2 = await makeDevMgr().ensureCompiledHelper();
    assert.equal(dev2.binaryPath, canonicalBin);
    assert.equal(swiftcCalls, 1);

    // Updated source hash: atomically updates canonicalBin and STILL returns canonicalBin (not hashedBin)
    sourceVersion = "// swift v2";
    const dev3 = await makeDevMgr().ensureCompiledHelper();
    assert.equal(dev3.binaryPath, canonicalBin);
    assert.equal(swiftcCalls, 2);
    const updatedContents = await fs.readFile(canonicalBin, "utf8");
    assert.match(updatedContents, /swift v2/);
  } finally {
    await fs.rm(tmpUserData, { recursive: true, force: true });
  }
});

function respondingMirrorDaemon() {
  const stdin = new PassThrough(), stdout = new PassThrough();
  stdin.on("data", chunk => stdout.write(JSON.stringify({ id: JSON.parse(chunk.toString()).id, ok: true, pong: true }) + "\n"));
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, stdin, stdout, kill: () => true }) as never;
}

for (const failure of ["nonzero", "malformed", "rejected", "missing"]) {
  test("mirror control stays inactive on an unverifiable helper status: " + failure, async () => {
    let spawns = 0, granted = false;
    const controller = createIphoneMirrorController({
      app: { getPath: () => "/virtual", getAppPath: () => "/virtual" },
      platform: "darwin", getWindow: () => null, desktopCapturer: { getSources: async () => [] },
      isPackaged: true, precompiledBinaryCandidates: ["/virtual/fake"], existsSync: () => granted || failure !== "missing",
      execFile: async () => {
        const stdout = JSON.stringify({ permissions: { accessibility: "granted", screenRecording: "granted" } });
        if (granted) return { code: 0, stdout, stderr: "" };
        if (failure === "rejected") throw new Error("status failed");
        if (failure === "nonzero") return { code: 1, stdout, stderr: "" };
        return { code: 0, stdout: "{bad", stderr: "" };
      },
      spawnDaemon: () => { spawns++; return respondingMirrorDaemon(); },
    });
    try {
      const unavailable = { ok: false, active: false, error: failure === "missing"
        ? "Precompiled native Swift helper binary not found in packaged app." : "helper_unavailable" };
      assert.deepEqual(await controller.setRemoteControl(true), unavailable);
      assert.equal(spawns, 0);
      granted = true;
      assert.equal((await controller.setRemoteControl(true)).active, true);
      granted = false;
      assert.deepEqual(await controller.setRemoteControl(true), unavailable);
      assert.equal(spawns, 1);
      assert.equal((await controller.sendControlEvent({ type: "action", action: "home" })).error, "remote_control_inactive");
    } finally { controller.stopRemoteControl(); }
  });
}

test("obsolete mirror permission checks cannot re-enable control after stop or window close", async () => {
  for (const reopen of [false, true]) {
    const entered = Promise.withResolvers<void>(), complete = Promise.withResolvers<void>();
    let checks = 0, spawns = 0;
    const controller = createIphoneMirrorController({
      app: { getPath: () => "/virtual", getAppPath: () => "/virtual" },
      platform: "darwin", getWindow: () => null, desktopCapturer: { getSources: async () => [] },
      isPackaged: true, precompiledBinaryCandidates: ["/virtual/fake"], existsSync: () => true,
      execFile: async () => {
        if (++checks === 1) { entered.resolve(); await complete.promise; }
        return { code: 0, stdout: JSON.stringify({ permissions: { accessibility: "granted", screenRecording: "granted" } }), stderr: "" };
      },
      spawnDaemon: () => {
        spawns++;
        return respondingMirrorDaemon();
      },
    });
    const pending = controller.setRemoteControl(true);
    await entered.promise;
    if (reopen) {
      controller.stopRemoteControl();
      assert.equal((await controller.setRemoteControl(true)).active, true);
    } else {
      assert.equal((await controller.setRemoteControl(false)).active, false);
    }
    complete.resolve();
    assert.equal((await pending).active, false);
    assert.equal(spawns, reopen ? 1 : 0);
    assert.equal((await controller.sendControlEvent({ type: "action", action: "home" })).ok, reopen);
    controller.stopRemoteControl();
  }
});
