import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { MemorySaver } from "@langchain/langgraph";
import { createAgentServer } from "../src/server.js";
import { createPhoneDriver } from "../src/phone-use/driver.js";
import {
  createAndroidScrcpyEngine,
  createDeviceMirrorService,
  createIosStreamEngine,
  createMirrorWsConnection,
  encodeScrcpyControlMessage,
  floatToScrcpyI16FixedPoint,
  isValidAdbWifiAddress,
  parseAdbDevicesOutput,
  parseIosHelperStatusOutput,
  parseMirrorClientControlMessage,
  parseScrcpyVersionOutput,
  parseSystemProfilerUsbIosDevices,
  ScrcpyVideoStreamDemuxer,
  STREAM_FLAG_LOSSLESS_PNG,
  StreamTicketStore,
} from "../src/device-mirror/index.js";
import { registerTestIdentity } from "./fixtures/identity.js";

function encodeClientMaskedWsFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }
  return Buffer.concat([header, mask, masked]);
}

function decodeServerWsFrames(
  chunk: Buffer,
  carry: Buffer,
): { frames: Array<{ opcode: number; payload: Buffer }>; remainder: Buffer } {
  let buf = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  while (buf.length >= 2) {
    const opcode = buf[0]! & 0x0f;
    let len = buf[1]! & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < 4) break;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) break;
      len = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    if (buf.length < offset + len) break;
    frames.push({ opcode, payload: Buffer.from(buf.subarray(offset, offset + len)) });
    buf = buf.subarray(offset + len);
  }
  return { frames, remainder: Buffer.from(buf) };
}

describe("parseSystemProfilerUsbIosDevices", () => {
  it("extracts Apple iPhone/iPad USB devices, masks serial to last 4 chars, deduplicates, and ignores non-iOS accessories", () => {
    const sample = JSON.stringify({
      SPUSBDataType: [
        {
          _name: "USB31Bus",
          _items: [
            {
              _name: "USB2.0 Hub",
              _items: [
                {
                  _name: "iPhone",
                  manufacturer: "Apple Inc.",
                  vendor_id: "apple_vendor_id",
                  product_id: "0x12a8",
                  serial_num: "00008130-001A2B3C4D5E9F81",
                },
                {
                  // Duplicate entry for the same physical iPhone on companion interface
                  _name: "iPhone",
                  manufacturer: "Apple Inc.",
                  product_id: "0x12a8",
                  serial_num: "00008130-001A2B3C4D5E9F81",
                },
                {
                  _name: "iPad",
                  vendor_id: "0x05ac (Apple Inc.)",
                  product_id: "0x12ab",
                  serial_num: "DLXX1234Z7Q9",
                },
                {
                  _name: "Apple Internal Keyboard / Trackpad",
                  manufacturer: "Apple Inc.",
                  product_id: "0x0341",
                  serial_num: "FM7123456789",
                },
                {
                  _name: "iPhone Fast Charger",
                  manufacturer: "Generic Accessory Corp",
                  vendor_id: "0x1234",
                  product_id: "0x9999",
                  serial_num: "CHG987654321",
                },
              ],
            },
          ],
        },
      ],
    });

    const devices = parseSystemProfilerUsbIosDevices(sample);
    assert.deepEqual(devices, [
      { name: "iPhone", serialSuffix: "9F81", productId: "0x12a8" },
      { name: "iPad", serialSuffix: "Z7Q9", productId: "0x12ab" },
    ]);
    assert.equal(JSON.stringify(devices).includes("00008130"), false, "full UDID must never be exposed");
    assert.deepEqual(parseSystemProfilerUsbIosDevices(""), []);
    assert.deepEqual(parseSystemProfilerUsbIosDevices("{broken-json"), []);
  });
});

describe("Android adb & scrcpy protocol parsers and binary encoders", () => {
  it("parses adb devices -l (USB + Wi-Fi), scrcpy --version, and validates Wi-Fi host:port", () => {
    const adbOut = [
      "List of devices attached",
      "* daemon started successfully",
      "R5CT9988ABC          device usb:1-1 product:dm3qxxx model:SM_S9180 device:dm3q transport_id:1",
      "192.168.1.88:5555    device product:shennong model:Xiaomi_14_Pro device:shennong transport_id:2",
      "emulator-5554        unauthorized usb:1-2 transport_id:3",
      "",
    ].join("\n");

    assert.deepEqual(parseAdbDevicesOutput(adbOut), [
      { serial: "R5CT9988ABC", state: "device", model: "SM S9180", product: "dm3qxxx", transport: "usb" },
      { serial: "192.168.1.88:5555", state: "device", model: "Xiaomi 14 Pro", product: "shennong", transport: "wifi" },
      { serial: "emulator-5554", state: "unauthorized", transport: "usb" },
    ]);

    assert.equal(parseScrcpyVersionOutput("scrcpy 3.1 <https://github.com/Genymobile/scrcpy>"), "3.1");
    assert.equal(parseScrcpyVersionOutput("scrcpy 3.3.4\ndependencies:\n - SDL 2.30.8"), "3.3.4");
    assert.equal(parseScrcpyVersionOutput("scrcpy 4.1 <https://github.com/Genymobile/scrcpy>"), "4.1");

    assert.equal(isValidAdbWifiAddress("192.168.1.42:5555"), true);
    assert.equal(isValidAdbWifiAddress("pixel.local:41923"), true);
    assert.equal(isValidAdbWifiAddress("-s:5555"), false);
    assert.equal(isValidAdbWifiAddress("192.168.1.42:70000"), false);
    assert.equal(isValidAdbWifiAddress("192.168.1.42;rm -rf /:5555"), false);

    // Also verify negative multi-monitor coordinates in parseIosHelperStatusOutput
    const iosStatus = parseIosHelperStatusOutput(
      JSON.stringify({
        iphoneMirroringAppInstalled: true,
        iphoneMirroringRunning: true,
        iphoneMirroringWindowFound: true,
        quickTimeInstalled: true,
        usbIosDevices: [],
        permissions: { screenRecording: "granted", accessibility: "granted" },
        window: { pid: 10692, windowId: 33682, title: "iPhone镜像", x: 994, y: -1052, width: 294, height: 649, isOnscreen: true },
      }),
    );
    assert.equal(iosStatus?.window?.x, 994);
    assert.equal(iosStatus?.window?.y, -1052);
    assert.equal(iosStatus?.window?.title, "iPhone镜像");
  });

  it("demuxes scrcpy 3.x legacy (12B codec meta, bit-63 config, bit-62 keyframe) AND scrcpy 4.1 (4B codecId, 12B PACKET_FLAG_SESSION + rotation, bit-62 config, bit-61 keyframe)", () => {
    // ── A. scrcpy 3.x legacy demuxer ──
    let dummyFired = 0;
    const metas: Array<{ deviceName: string; codecId: number; width: number; height: number }> = [];
    const frames: Array<{ flags: number; ptsMs: number; annexB: Buffer }> = [];

    const demuxerV3 = new ScrcpyVideoStreamDemuxer(
      {
        onDummyByte: () => { dummyFired += 1; },
        onMeta: (m) => { metas.push(m); },
        onFrame: (f) => { frames.push(f); },
      },
      { scrcpyVersion: "3.3.1" },
    );

    const dummy = Buffer.from([0x00]);
    const nameBuf = Buffer.alloc(64, 0);
    Buffer.from("Xiaomi 14 Pro", "utf8").copy(nameBuf, 0);

    const codecMetaV3 = Buffer.alloc(12);
    codecMetaV3.writeUInt32BE(0x68323634, 0); // 'h264'
    codecMetaV3.writeUInt32BE(1080, 4);
    codecMetaV3.writeUInt32BE(2400, 8);

    const spsPps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x1f, 0x00, 0x00, 0x00, 0x01, 0x68, 0xeb, 0xe3, 0xcb]);
    const configHdrV3 = Buffer.alloc(12);
    configHdrV3.writeBigUInt64BE(1n << 63n, 0);
    configHdrV3.writeUInt32BE(spsPps.length, 8);

    const idrNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21]);
    const keyHdrV3 = Buffer.alloc(12);
    keyHdrV3.writeBigUInt64BE((1n << 62n) | 33_000n, 0);
    keyHdrV3.writeUInt32BE(idrNal.length, 8);

    const pNal = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x22]);
    const deltaHdrV3 = Buffer.alloc(12);
    deltaHdrV3.writeBigUInt64BE(50_000n, 0);
    deltaHdrV3.writeUInt32BE(pNal.length, 8);

    const fullWireV3 = Buffer.concat([dummy, nameBuf, codecMetaV3, configHdrV3, spsPps, keyHdrV3, idrNal, deltaHdrV3, pNal]);
    for (let offset = 0; offset < fullWireV3.length; offset += 7) {
      demuxerV3.push(fullWireV3.subarray(offset, offset + 7));
    }

    assert.equal(dummyFired, 1);
    assert.deepEqual(metas, [{ deviceName: "Xiaomi 14 Pro", codecId: 0x68323634, width: 1080, height: 2400 }]);
    assert.equal(frames.length, 2);
    assert.equal(frames[0]!.flags, 0x03);
    assert.equal(frames[0]!.ptsMs, 33);
    assert.deepEqual(frames[0]!.annexB, Buffer.concat([spsPps, idrNal]));
    assert.equal(frames[1]!.flags, 0x00);
    assert.equal(frames[1]!.ptsMs, 50);
    assert.deepEqual(frames[1]!.annexB, pNal);

    // ── B. scrcpy 4.1 demuxer (4B codecId + 12B PACKET_FLAG_SESSION + rotation reset) ──
    let v4Dummy = 0;
    const v4Metas: Array<{ deviceName: string; codecId: number; width: number; height: number; reset?: boolean }> = [];
    const v4Frames: Array<{ flags: number; ptsMs: number; annexB: Buffer }> = [];

    const demuxerV4 = new ScrcpyVideoStreamDemuxer(
      {
        onDummyByte: () => { v4Dummy += 1; },
        onMeta: (m) => { v4Metas.push(m); },
        onFrame: (f) => { v4Frames.push(f); },
      },
      { scrcpyVersion: "4.1" },
    );

    const codecHeaderV4 = Buffer.alloc(4);
    codecHeaderV4.writeUInt32BE(0x68323634, 0);

    const sessionMetaInitial = Buffer.alloc(12);
    sessionMetaInitial.writeUInt32BE(0x80000000, 0); // PACKET_FLAG_SESSION, reset=0
    sessionMetaInitial.writeUInt32BE(1080, 4);
    sessionMetaInitial.writeUInt32BE(2400, 8);

    const configHdrV4 = Buffer.alloc(12);
    configHdrV4.writeBigUInt64BE(1n << 62n, 0); // V4_PACKET_FLAG_CONFIG
    configHdrV4.writeUInt32BE(spsPps.length, 8);

    const keyHdrV4 = Buffer.alloc(12);
    keyHdrV4.writeBigUInt64BE((1n << 61n) | 25_000n, 0); // V4_PACKET_FLAG_KEY_FRAME @ 25ms
    keyHdrV4.writeUInt32BE(idrNal.length, 8);

    // Simulate landscape rotation session meta (reset = 1) + new SPS/PPS + new keyframe
    const sessionMetaRotate = Buffer.alloc(12);
    sessionMetaRotate.writeUInt32BE(0x80000001, 0); // PACKET_FLAG_SESSION | reset=1
    sessionMetaRotate.writeUInt32BE(2400, 4);
    sessionMetaRotate.writeUInt32BE(1080, 8);

    const spsLandscape = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x20]);
    const configHdrV4Rot = Buffer.alloc(12);
    configHdrV4Rot.writeBigUInt64BE(1n << 62n, 0);
    configHdrV4Rot.writeUInt32BE(spsLandscape.length, 8);

    const keyHdrV4Rot = Buffer.alloc(12);
    keyHdrV4Rot.writeBigUInt64BE((1n << 61n) | 100_000n, 0);
    keyHdrV4Rot.writeUInt32BE(idrNal.length, 8);

    const fullWireV4 = Buffer.concat([
      dummy,
      nameBuf,
      codecHeaderV4,
      sessionMetaInitial,
      configHdrV4,
      spsPps,
      keyHdrV4,
      idrNal,
      deltaHdrV3,
      pNal,
      sessionMetaRotate,
      configHdrV4Rot,
      spsLandscape,
      keyHdrV4Rot,
      idrNal,
    ]);
    for (let offset = 0; offset < fullWireV4.length; offset += 5) {
      demuxerV4.push(fullWireV4.subarray(offset, offset + 5));
    }

    assert.equal(v4Dummy, 1);
    assert.deepEqual(v4Metas, [
      { deviceName: "Xiaomi 14 Pro", codecId: 0x68323634, width: 1080, height: 2400 },
      { deviceName: "Xiaomi 14 Pro", codecId: 0x68323634, width: 2400, height: 1080, reset: true },
    ]);
    assert.equal(v4Frames.length, 3);
    assert.equal(v4Frames[0]!.flags, 0x03);
    assert.equal(v4Frames[0]!.ptsMs, 25);
    assert.deepEqual(v4Frames[0]!.annexB, Buffer.concat([spsPps, idrNal]));
    assert.equal(v4Frames[1]!.flags, 0x00);
    assert.equal(v4Frames[1]!.ptsMs, 50);
    assert.equal(v4Frames[2]!.flags, 0x03);
    assert.equal(v4Frames[2]!.ptsMs, 100);
    assert.deepEqual(v4Frames[2]!.annexB, Buffer.concat([spsLandscape, idrNal]));
  });

  it("encodes exact scrcpy binary ControlMessages for touch (32B), scroll i16fp (21B), Chinese clipboard paste, and actions", () => {
    const state = { width: 1080, height: 2400, pointerDown: false, clipboardSeq: 0n };

    const down = encodeScrcpyControlMessage({ type: "pointerDown", nx: 0.5, ny: 0.25, button: "left" }, state)!;
    assert.equal(down.length, 32);
    assert.equal(down[0], 2); // TYPE_INJECT_TOUCH_EVENT
    assert.equal(down[1], 0); // ACTION_DOWN
    assert.equal(down.readUInt16BE(22), 0xffff); // pressure = 1.0

    const scroll = encodeScrcpyControlMessage({ type: "wheel", nx: 0.5, ny: 0.5, deltaX: 0, deltaY: 60 }, state)!;
    assert.equal(scroll.length, 21);
    assert.equal(scroll[0], 3); // TYPE_INJECT_SCROLL_EVENT
    assert.equal(scroll.readInt16BE(13), 0);
    assert.equal(scroll.readInt16BE(15), floatToScrcpyI16FixedPoint(-0.5));
    assert.equal(scroll.readInt32BE(17), 0);

    const chinese = encodeScrcpyControlMessage({ type: "text", text: "自动化控制工程师" }, state)!;
    const expectedUtf8 = Buffer.from("自动化控制工程师", "utf8");
    assert.equal(chinese[0], 9); // TYPE_SET_CLIPBOARD
    assert.equal(chinese.readBigUInt64BE(1), 1n);
    assert.equal(chinese[9], 1); // paste = 1
    assert.equal(chinese.readUInt32BE(10), expectedUtf8.length);
    assert.deepEqual(chinese.subarray(14), expectedUtf8);

    const back = encodeScrcpyControlMessage({ type: "action", action: "back" }, state)!;
    assert.deepEqual(back, Buffer.from([4, 0, 4, 1]));

    const home = encodeScrcpyControlMessage({ type: "action", action: "home" }, state)!;
    assert.equal(home.length, 28);
    assert.equal(home[0], 0);
    assert.equal(home.readInt32BE(2), 3); // KEYCODE_HOME

    // Single-window control messages validate cleanly and no-op safely on Android scrcpy
    assert.deepEqual(
      parseMirrorClientControlMessage(JSON.stringify({ type: "setSingleWindow", enabled: true })),
      { type: "setSingleWindow", enabled: true },
    );
    assert.deepEqual(
      parseMirrorClientControlMessage(JSON.stringify({ type: "setSingleWindow", enabled: false })),
      { type: "setSingleWindow", enabled: false },
    );
    assert.equal(
      parseMirrorClientControlMessage(JSON.stringify({ type: "setSingleWindow", enabled: "yes" })),
      null,
    );
    assert.deepEqual(
      parseMirrorClientControlMessage(
        JSON.stringify({ type: "syncAnchor", screenX: 980, screenY: -887, width: 294, height: 649 }),
      ),
      { type: "syncAnchor", screenX: 980, screenY: -887, width: 294, height: 649 },
    );
    assert.equal(
      parseMirrorClientControlMessage(
        JSON.stringify({ type: "syncAnchor", screenX: 980, screenY: -887, width: 80, height: 649 }),
      ),
      null,
    );
    assert.equal(
      parseMirrorClientControlMessage(
        JSON.stringify({ type: "syncAnchor", screenX: 980, screenY: -20000, width: 294, height: 649 }),
      ),
      null,
    );
    assert.equal(
      parseMirrorClientControlMessage(
        JSON.stringify({ type: "syncAnchor", screenX: 980, screenY: 100, width: 294, height: 3200 }),
      ),
      null,
    );
    assert.equal(encodeScrcpyControlMessage({ type: "setSingleWindow", enabled: true }, state), null);
    assert.equal(
      encodeScrcpyControlMessage(
        { type: "syncAnchor", screenX: 980, screenY: -887, width: 294, height: 649 },
        state,
      ),
      null,
    );
  });
});

describe("createDeviceMirrorService & Android ScrcpySession", () => {
  it("enforces 2.5s USB TTL cache, uses safe execFile arrays, launches apps, and opens privacy panes on darwin", async () => {
    let clock = 10_000;
    let mirrorRunning = false;
    const calls: Array<{ file: string; args: readonly string[] }> = [];

    const svc = createDeviceMirrorService({
      platform: "darwin",
      now: () => clock,
      sleep: async () => { clock += 350; },
      helperBinaryCandidates: [],
      existsSync: (target) =>
        target === "/System/Applications/iPhone Mirroring.app" ||
        target === "/System/Applications/QuickTime Player.app",
      execFile: async (file, args) => {
        calls.push({ file, args });
        if (file === "system_profiler") {
          return {
            code: 0,
            stdout: JSON.stringify({
              SPUSBDataType: [
                {
                  _name: "iPhone",
                  manufacturer: "Apple Inc.",
                  product_id: "0x12a8",
                  serial_num: "00008140000011223344C0DE",
                },
              ],
            }),
            stderr: "",
          };
        }
        if (file === "pgrep") {
          return mirrorRunning
            ? { code: 0, stdout: "9182\n", stderr: "" }
            : { code: 1, stdout: "", stderr: "" };
        }
        if (file === "open") {
          if (args[0] === "-g" && args[1] === "-b" && args[2] === "com.apple.ScreenContinuity") {
            mirrorRunning = true;
          }
          return { code: 0, stdout: "", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const first = await svc.getStatus();
    assert.equal(first.platform, "darwin");
    assert.equal(first.iphoneMirroringAppInstalled, true);
    assert.equal(first.quickTimeInstalled, true);
    assert.equal(first.iphoneMirroringRunning, false);
    assert.equal(first.iphoneMirroringBundleId, "com.apple.ScreenContinuity");
    assert.deepEqual(first.usbIosDevices, [{ name: "iPhone", serialSuffix: "C0DE", productId: "0x12a8" }]);
    assert.equal(typeof first.iosStreamEngine.screenCaptureKitAvailable, "boolean");
    assert.equal(first.android.adbInstalled, false);

    // Within 2.5s TTL, system_profiler must NOT be re-invoked
    clock += 1_000;
    await svc.getStatus();
    assert.equal(calls.filter((c) => c.file === "system_profiler").length, 1);

    // After 2.5s TTL expires, system_profiler refreshes
    clock += 2_000;
    await svc.getStatus();
    assert.equal(calls.filter((c) => c.file === "system_profiler").length, 2);

    // Launching iPhone Mirroring invokes `open -g -b com.apple.ScreenContinuity` in the background and returns refreshed status
    const launchRes = await svc.launch("iphone-mirroring");
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.launched, "iphone-mirroring");
    assert.equal(launchRes.status.iphoneMirroringRunning, true);
    assert.deepEqual(
      calls.find((c) => c.file === "open")?.args,
      ["-g", "-b", "com.apple.ScreenContinuity"],
    );

    // Opening privacy pane uses hardcoded URL with execFile
    const privacyRes = await svc.openPrivacy("screen-recording");
    assert.deepEqual(privacyRes, { ok: true, pane: "screen-recording" });
    assert.deepEqual(calls.at(-1), {
      file: "open",
      args: ["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"],
    });
  });

  it("returns safe non-macOS defaults without invoking system commands on linux/win32", async () => {
    let called = false;
    const svc = createDeviceMirrorService({
      platform: "linux",
      execFile: async () => {
        called = true;
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    const status = await svc.getStatus();
    assert.equal(status.platform, "linux");
    assert.equal(status.iphoneMirroringAppInstalled, false);
    assert.equal(status.iphoneMirroringRunning, false);
    assert.deepEqual(status.usbIosDevices, []);
    assert.deepEqual(status.permissions, { screenRecording: "unknown", accessibility: "unknown" });

    const launchRes = await svc.launch("quicktime");
    assert.equal(launchRes.ok, false);
    assert.equal(launchRes.error, "macOS only");

    const privacyRes = await svc.openPrivacy("accessibility");
    assert.equal(privacyRes.ok, false);
    assert.equal(privacyRes.error, "macOS only");

    const hideRes = await svc.hideNativeWindow();
    assert.equal(hideRes.ok, false);
    assert.equal(hideRes.error, "macOS only");

    const showRes = await svc.showNativeWindow();
    assert.equal(showRes.ok, false);
    assert.equal(showRes.error, "macOS only");
    assert.equal(called, false);
  });

  it("preflights both permissions before a background launch and pins input to the original window", async () => {
    const mirror = createDeviceMirrorService({ platform: "linux" });
    const status = {
      ...await mirror.getStatus(), platform: "darwin", iphoneMirroringAppInstalled: true,
      iosStreamEngine: { screenCaptureKitAvailable: true, helperBinaryReady: true, windowId: 42 },
    };
    const calls: string[] = [];
    const driver = createPhoneDriver({ deviceMirrorService: {
      ...mirror, getStatus: async () => status,
      launch: async launched => {
        calls.push(launched);
        return { ok: true, launched, status: { ...status, iphoneMirroringWindowFound: true } };
      },
      hideNativeWindow: async () => { calls.push("park"); return { ok: true }; },
      getLatestIosFramePng: async () => ({
        png: Buffer.from("stale"), windowId: 99, width: 394, height: 800, capturedAt: Date.now(),
      }),
    } });
    try {
      await assert.rejects(driver.prepareIosCollection!(), /mirror_permission_probe_failed/);
      status.permissions.screenRecording = "denied";
      await assert.rejects(driver.prepareIosCollection!(), /screen_recording_denied/);
      status.permissions = { screenRecording: "granted", accessibility: "denied" };
      await assert.rejects(driver.prepareIosCollection!(), /accessibility_denied/);
      assert.deepEqual(calls, []);
      status.permissions.accessibility = "granted";
      await driver.prepareIosCollection!();
      assert.deepEqual(calls, ["iphone-mirroring", "park"]);
      assert.equal((await driver.observe({ deviceType: "ios-continuity" })).error, "mirror_window_changed");
      assert.equal((await driver.snapshotOnly({ deviceType: "ios-continuity" })).error, "mirror_window_changed");
    } finally { await driver.close(); }
  });

  it("uses only the packaged mirror helper for Electron's Node host, including without Xcode", async () => {
    const execPath = "/Applications/BetterMe.app/Contents/MacOS/BetterMe";
    const binary = "/Applications/BetterMe.app/Contents/Resources/app.asar.unpacked/dist/native/iphone-mirror-helper";
    let installed = true;
    const engine = createIosStreamEngine({
      platform: "darwin", osRelease: "25.0.0", execPath,
      existsSync: file => installed && file === binary,
      readFile: async () => assert.fail("Packaged host must not read Swift source"),
      execFile: async () => assert.fail("Packaged host must not invoke swiftc"),
    });
    assert.ok(engine.hasScreenCaptureKitSupport());
    assert.deepEqual(await engine.ensureHelperBinary(), { binaryPath: binary });
    for (const variant of [" QA", " Dev"]) {
      const variantPath = execPath + variant;
      const variantEngine = createIosStreamEngine({
        platform: "darwin", osRelease: "25.0.0", execPath: variantPath,
        existsSync: file => file === binary,
        execFile: async () => assert.fail("QA host must use its own signed helper"),
      });
      assert.deepEqual(await variantEngine.ensureHelperBinary(), { binaryPath: binary });
    }
    installed = false;
    assert.equal(engine.hasScreenCaptureKitSupport(), false);
    assert.equal((await engine.ensureHelperBinary()).binaryPath, null);
  });

  it("streams Retina 1:1 iOS meta (windowWidth/windowHeight, default maxDim 2160), passes lossless 4:4:4 PNG (0x04) through H.264 backpressure, and invokes hide-behind", async () => {
    const pngMagicPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

    // 1. Verify createMirrorWsConnection passes STREAM_FLAG_LOSSLESS_PNG (0x04) straight through
    // even when socket backpressure dropped an H.264 delta frame (without clearing H.264 keyframe gate!)
    const writtenFrames: Buffer[] = [];
    let simulatedWritableLength = 3 * 1024 * 1024; // > 2MB MAX_BACKPRESSURE_BUFFER_BYTES
    const mockDuplex = Object.assign(new EventEmitter(), {
      destroyed: false,
      writable: true,
      write(chunk: Buffer) {
        writtenFrames.push(Buffer.from(chunk));
        return true;
      },
      end() {},
      destroy() {},
    });
    Object.defineProperty(mockDuplex, "writableLength", {
      get: () => simulatedWritableLength,
    });

    const wsConn = createMirrorWsConnection(mockDuplex as never);
    // Under >2MB backpressure, H.264 P-frame (flags=0x00) is dropped and sets waitingForKeyframeAfterDrop = true
    wsConn.sendVideoFrame(0x00, 100, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x11]));
    assert.equal(writtenFrames.length, 0);

    // Lossless 4:4:4 PNG (flags=0x04) MUST pass straight through even while >2MB backpressure & waitingForKeyframeAfterDrop!
    wsConn.sendVideoFrame(STREAM_FLAG_LOSSLESS_PNG, 118, pngMagicPayload);
    assert.equal(writtenFrames.length, 1);

    // Backpressure subsides, but H.264 P-frame (flags=0x00) MUST STILL wait for an H.264 keyframe!
    simulatedWritableLength = 0;
    wsConn.sendVideoFrame(0x00, 135, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x22]));
    assert.equal(writtenFrames.length, 1, "PNG frame must not clear H.264 waitingForKeyframeAfterDrop gate");

    // Next H.264 IDR keyframe (flags=0x03) clears gate and subsequent P-frames flow normally
    wsConn.sendVideoFrame(0x03, 150, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x1f]));
    wsConn.sendVideoFrame(0x00, 166, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0x33]));
    assert.equal(writtenFrames.length, 3);

    const decodedOut = decodeServerWsFrames(Buffer.concat(writtenFrames), Buffer.alloc(0)).frames;
    assert.equal(decodedOut[0]!.payload[0], STREAM_FLAG_LOSSLESS_PNG);
    assert.equal(decodedOut[0]!.payload.readUInt32BE(1), 118);
    assert.deepEqual(decodedOut[0]!.payload.subarray(5), pngMagicPayload);

    // 2. Verify createIosStreamEngine default maxDim=2160, windowWidth/windowHeight meta forwarding, and hideNativeWindow()
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-ios-retina-test-"));
    try {
      const swiftSrc = "// Retina 1:1 mock swift source";
      const spawnedArgs: Array<readonly string[]> = [];
      const execCalls: Array<{ file: string; args: readonly string[] }> = [];

      const iosEngine = createIosStreamEngine({
        platform: "darwin",
        osRelease: "25.0.0",
        cacheDir,
        swiftSourceCandidates: ["/mock/iphone-mirror-helper.swift"],
        existsSync: (target) =>
          target === "/mock/iphone-mirror-helper.swift" ||
          target === "/usr/bin/swiftc" ||
          target.startsWith(cacheDir),
        readFile: async () => swiftSrc,
        execFile: async (file, args) => {
          execCalls.push({ file, args });
          if (file === "/usr/bin/swiftc") {
            const outIdx = args.indexOf("-o");
            if (outIdx >= 0 && args[outIdx + 1]) {
              await fs.writeFile(args[outIdx + 1]!, "#!/bin/sh\n", { mode: 0o700 });
            }
            return { code: 0, stdout: "", stderr: "" };
          }
          if (args[0] === "status") {
            return {
              code: 0,
              stdout: JSON.stringify({
                iphoneMirroringAppInstalled: true,
                iphoneMirroringRunning: true,
                iphoneMirroringWindowFound: true,
                quickTimeInstalled: true,
                usbIosDevices: [],
                permissions: { screenRecording: "granted", accessibility: "granted" },
                window: { pid: 888, windowId: 33682, title: "iPhone镜像", x: 994, y: -1052, width: 294, height: 649 },
              }),
              stderr: "",
            };
          }
          if (args[0] === "hide-behind") {
            return {
              code: 0,
              stdout: JSON.stringify({ ok: true, activatedApp: "Antigravity" }),
              stderr: "",
            };
          }
          if (args[0] === "show-native") {
            return {
              code: 0,
              stdout: JSON.stringify({ ok: true }),
              stderr: "",
            };
          }
          return { code: 0, stdout: "", stderr: "" };
        },
        spawnProcess: (_file, args) => {
          spawnedArgs.push(args);
          const stdin = new PassThrough();
          const stdout = new PassThrough();
          const proc = Object.assign(new EventEmitter(), {
            stdin,
            stdout,
            stderr: new PassThrough(),
            exitCode: null as number | null,
            signalCode: null as NodeJS.Signals | null,
            kill() {
              proc.exitCode = 0;
              return true;
            },
          });
          if (args[0] === "stream-ios") {
            const makePkt = (type: number, flags: number, ptsMs: number, payload: Buffer) => {
              const hdr = Buffer.alloc(12);
              hdr[0] = type;
              hdr[1] = flags;
              hdr.writeUInt32BE(ptsMs, 2);
              hdr.writeUInt32BE(payload.length, 6);
              return Buffer.concat([hdr, payload]);
            };
            let requestCount = 0;
            stdin.on("data", (chunk: Buffer) => {
              if (chunk.toString("utf8").includes("SNAP")) {
                requestCount++;
                const requestId = Number(chunk.toString("utf8").trim().split(" ")[1]);
                const freshSnapPng = Buffer.from([
                  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
                  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
                  0x00, 0x00, 0x02, 0x4c, // width = 588
                  0x00, 0x00, 0x05, 0x12, // height = 1298
                ]);
                // Preview PNGs can arrive after the request with pixels from before it.
                stdout.write(makePkt(2, STREAM_FLAG_LOSSLESS_PNG, 95, freshSnapPng));
                if (requestCount === 1) return;
                const meta = Buffer.alloc(16);
                meta.writeBigUInt64BE(BigInt(Date.now() - (requestCount === 2 ? 5000 : 0)));
                meta.writeUInt32BE(requestCount === 3 ? 43 : 42, 8);
                meta.writeUInt32BE(123, 12);
                stdout.write(makePkt(4, 0, requestId || 1, Buffer.concat([meta, freshSnapPng])));
              }
            });
            queueMicrotask(() => {
              const metaBuf = Buffer.from(
                JSON.stringify({
                  deviceName: "iPhone镜像",
                  windowId: 42,
                  width: 588,
                  height: 1298,
                  windowWidth: 294,
                  windowHeight: 649,
                  fps: 60,
                  permissions: { screenRecording: "granted", accessibility: "granted" },
                }),
                "utf8",
              );
              const streamingStatusBuf = Buffer.from(JSON.stringify({ state: "streaming" }), "utf8");
              const h264HighIdr = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28, 0x00, 0x00, 0x00, 0x01, 0x65, 0x88]);
              stdout.write(
                Buffer.concat([
                  makePkt(1, 0, 0, metaBuf),
                  makePkt(3, 0, 0, streamingStatusBuf),
                  makePkt(2, 0x03, 12, h264HighIdr),
                  makePkt(2, STREAM_FLAG_LOSSLESS_PNG, 28, pngMagicPayload),
                ]),
              );
            });
          }
          return proc as never;
        },
      });

      const hideRes = await iosEngine.hideNativeWindow({ parkX: 980.4, parkY: -887.2 });
      assert.deepEqual(hideRes, { ok: true, activatedApp: "Antigravity" });
      assert.deepEqual(
        execCalls.find((c) => c.args[0] === "hide-behind")?.args,
        ["hide-behind", "--park-x", "980", "--park-y", "-887"],
      );

      const showRes = await iosEngine.showNativeWindow();
      assert.deepEqual(showRes, { ok: true });
      assert.equal(execCalls.some((c) => c.args[0] === "show-native"), true);

      execCalls.length = 0;

      const sentJson: Array<Record<string, unknown>> = [];
      const sentFrames: Array<{ flags: number; ptsMs: number; payload: Buffer }> = [];
      const fakeConn = {
        closed: false,
        sendJson(m: Record<string, unknown>) {
          sentJson.push(m);
        },
        sendVideoFrame(flags: number, ptsMs: number, payload: Buffer) {
          sentFrames.push({ flags, ptsMs, payload });
        },
        close() {},
        onControlMessage() {},
        onClose() {},
      };

      const session = await iosEngine.startSession(fakeConn as never, {});
      await new Promise((r) => setTimeout(r, 25));

      const streamCall = spawnedArgs.find((a) => a[0] === "stream-ios");
      assert.deepEqual(streamCall, ["stream-ios", "--fps", "60", "--max-dim", "2160"]);

      const daemonCall = spawnedArgs.find((a) => a[0] === "control-daemon");
      assert.deepEqual(
        daemonCall,
        ["control-daemon", "--single-window"],
        "ios-stream must spawn control-daemon in single-window mode",
      );
      assert.equal(
        execCalls.some((c) => c.args[0] === "hide-behind"),
        true,
        "ios-stream must automatically invoke hide-behind once streaming starts",
      );

      const metaMsg = sentJson.find((m) => m.type === "meta");
      assert.equal(metaMsg?.width, 588);
      assert.equal(metaMsg?.height, 1298);
      assert.equal(metaMsg?.windowWidth, 294);
      assert.equal(metaMsg?.windowHeight, 649);

      assert.equal(sentFrames.length, 2);
      assert.equal(sentFrames[0]!.flags, 0x03);
      assert.equal(sentFrames[1]!.flags, STREAM_FLAG_LOSSLESS_PNG);
      assert.deepEqual(sentFrames[1]!.payload, pngMagicPayload);

      for (const reason of ["preview-only", "stale timestamp", "wrong window"]) {
        assert.equal(await iosEngine.getLatestIosFramePng({ fresh: true, timeoutMs: 60 }), null, reason);
      }
      assert.ok(await iosEngine.getLatestIosFramePng(), "preview still uses its own cache");
      const livePng = await iosEngine.getLatestIosFramePng({ fresh: true, timeoutMs: 500 });
      assert.ok(livePng);
      assert.equal(livePng.windowId, 42);
      assert.equal(livePng.frameId, 123);
      assert.equal(livePng.width, 588);
      assert.equal(livePng.height, 1298);
      assert.equal(livePng.png.length, 24);

      session.close();
      // Once stream session closes, getLatestIosFramePng returns null so caller falls back cleanly
      assert.equal(await iosEngine.getLatestIosFramePng({ fresh: true }), null);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("coalesces queued pointerMove & wheel commands while control-daemon is busy and drops stale pointerMove before pointerUp", async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-ios-coalesce-test-"));
    try {
      const daemonLines: Array<Record<string, unknown>> = [];
      let releaseNextDaemonAck: (() => void) | null = null;
      let daemonStdoutRef: PassThrough | null = null;

      const iosEngine = createIosStreamEngine({
        platform: "darwin",
        osRelease: "25.0.0",
        cacheDir,
        swiftSourceCandidates: ["/mock/iphone-mirror-helper.swift"],
        existsSync: (target) =>
          target === "/mock/iphone-mirror-helper.swift" ||
          target === "/usr/bin/swiftc" ||
          target.startsWith(cacheDir),
        readFile: async () => "// coalesce mock swift",
        execFile: async (file, args) => {
          if (file === "/usr/bin/swiftc") {
            const outIdx = args.indexOf("-o");
            if (outIdx >= 0 && args[outIdx + 1]) {
              await fs.writeFile(args[outIdx + 1]!, "#!/bin/sh\n", { mode: 0o700 });
            }
          }
          if (args[0] === "status") {
            return {
              code: 0,
              stdout: JSON.stringify({
                iphoneMirroringAppInstalled: true,
                iphoneMirroringRunning: true,
                iphoneMirroringWindowFound: true,
                quickTimeInstalled: true,
                usbIosDevices: [],
                permissions: { screenRecording: "granted", accessibility: "granted" },
                window: { pid: 888, windowId: 100, title: "iPhone镜像", x: 500, y: 100, width: 294, height: 649 },
              }),
              stderr: "",
            };
          }
          return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        },
        spawnProcess: (_file, args) => {
          const stdin = new PassThrough();
          const stdout = new PassThrough();
          const proc = Object.assign(new EventEmitter(), {
            stdin,
            stdout,
            stderr: new PassThrough(),
            exitCode: null as number | null,
            signalCode: null as NodeJS.Signals | null,
            kill() {
              proc.exitCode = 0;
              return true;
            },
          });
          if (args[0] === "control-daemon") {
            daemonStdoutRef = stdout;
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
                const parsed = JSON.parse(line) as Record<string, unknown>;
                daemonLines.push(parsed);
                if (parsed.type === "pointerDown") {
                  // Hold ack until test explicitly flushes so subsequent moves/wheels queue up
                  releaseNextDaemonAck = () => {
                    stdout.write(JSON.stringify({ ok: true }) + "\n");
                  };
                } else {
                  stdout.write(JSON.stringify({ ok: true }) + "\n");
                }
              }
            });
          } else if (args[0] === "stream-ios") {
            queueMicrotask(() => {
              const metaPayload = Buffer.from(
                JSON.stringify({
                  deviceName: "iPhone镜像",
                  width: 588,
                  height: 1298,
                  windowWidth: 294,
                  windowHeight: 649,
                  fps: 60,
                  permissions: { screenRecording: "granted", accessibility: "granted" },
                }),
                "utf8",
              );
              const hdr = Buffer.alloc(12);
              hdr[0] = 1;
              hdr.writeUInt32BE(metaPayload.length, 6);
              stdout.write(Buffer.concat([hdr, metaPayload]));
            });
          }
          return proc as never;
        },
      });

      let onControl!: (msg: any) => void;
      const fakeConn = {
        closed: false,
        sendJson() {},
        sendVideoFrame() {},
        close() {},
        onControlMessage(fn: (msg: any) => void) {
          onControl = fn;
        },
        onClose() {},
      };

      const session = await iosEngine.startSession(fakeConn as never, {});
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(daemonStdoutRef);

      // 1. pointerDown enters in-flight state; 3 rapid pointerMoves coalesce into ONLY the latest coordinate!
      onControl({ type: "pointerDown", nx: 0.5, ny: 0.8, button: "left" });
      onControl({ type: "pointerMove", nx: 0.5, ny: 0.7, buttons: 1 });
      onControl({ type: "pointerMove", nx: 0.5, ny: 0.5, buttons: 1 });
      onControl({ type: "pointerMove", nx: 0.5, ny: 0.3, buttons: 1 });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(daemonLines.length, 1, "Only 1 command may be written in-flight while awaiting daemon ack");
      assert.equal(daemonLines[0]?.type, "pointerDown");

      (releaseNextDaemonAck as (() => void) | null)?.();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(daemonLines.length, 2, "3 queued pointerMoves must coalesce into 1 single latest pointerMove");
      assert.equal(daemonLines[1]?.type, "pointerMove");
      assert.equal(daemonLines[1]?.ny, 0.3);

      // 2. While another pointerDown is in-flight, queued pointerMove followed by pointerUp drops the stale pointerMove,
      //    and consecutive wheel events accumulate their deltas cleanly!
      daemonLines.length = 0;
      onControl({ type: "pointerDown", nx: 0.4, ny: 0.6, button: "left" });
      onControl({ type: "pointerMove", nx: 0.4, ny: 0.5, buttons: 1 });
      onControl({ type: "pointerUp", nx: 0.4, ny: 0.45, button: "left" });
      onControl({ type: "wheel", nx: 0.5, ny: 0.5, deltaX: 0, deltaY: 40 });
      onControl({ type: "wheel", nx: 0.5, ny: 0.5, deltaX: -12, deltaY: 60 });
      await new Promise((r) => setTimeout(r, 10));

      (releaseNextDaemonAck as (() => void) | null)?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(
        daemonLines.map((item) => item.type),
        ["pointerDown", "pointerUp", "wheel"],
        "Stale queued pointerMove before pointerUp must be dropped and consecutive wheels coalesced",
      );
      assert.equal(daemonLines[2]?.deltaX, -12);
      assert.equal(daemonLines[2]?.deltaY, 100);

      session.close();
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("runs Android scrcpy 4.1 push, port forward, dual TCP video+control tunnel, and cleans up adb forward (including mid-forward early close)", async () => {
    const adbCalls: Array<readonly string[]> = [];
    let shellKilled = false;
    const receivedControlBytes: Buffer[] = [];

    // Spin up a local loopback mock scrcpy 4.1 server accepting Video + Control sockets
    const mockAndroidServer = net.createServer();
    let acceptedCount = 0;
    mockAndroidServer.on("connection", (sock) => {
      acceptedCount += 1;
      if (acceptedCount === 1) {
        // Video socket (scrcpy 4.1): dummy byte + 64B device meta + 4B codecId + 12B PACKET_FLAG_SESSION + V4 config + V4 IDR
        const name = Buffer.alloc(64, 0);
        Buffer.from("Pixel 9 Pro", "utf8").copy(name);
        const codecHeader = Buffer.alloc(4);
        codecHeader.writeUInt32BE(0x68323634, 0);
        const sessionMeta = Buffer.alloc(12);
        sessionMeta.writeUInt32BE(0x80000000, 0);
        sessionMeta.writeUInt32BE(720, 4);
        sessionMeta.writeUInt32BE(1600, 8);
        const sps = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f]);
        const cfgHdr = Buffer.alloc(12);
        cfgHdr.writeBigUInt64BE(1n << 62n, 0); // V4_PACKET_FLAG_CONFIG
        cfgHdr.writeUInt32BE(sps.length, 8);
        const idr = Buffer.from([0, 0, 0, 1, 0x65, 0xaa, 0xbb]);
        const keyHdr = Buffer.alloc(12);
        keyHdr.writeBigUInt64BE((1n << 61n) | 16_000n, 0); // V4_PACKET_FLAG_KEY_FRAME
        keyHdr.writeUInt32BE(idr.length, 8);
        // Send everything immediately in back-to-back writes to exercise sock.pause()/resume()!
        sock.write(Buffer.from([0x00]));
        sock.write(Buffer.concat([name, codecHeader, sessionMeta, cfgHdr, sps, keyHdr, idr]));
      } else {
        // Control socket
        sock.on("data", (chunk) => {
          receivedControlBytes.push(Buffer.from(chunk));
        });
      }
    });
    await new Promise<void>((resolve) => mockAndroidServer.listen(0, "127.0.0.1", resolve));
    const mockPort = (mockAndroidServer.address() as net.AddressInfo).port;

    try {
      let delayNextForward = false;
      const engine = createAndroidScrcpyEngine({
        existsSync: (p) =>
          p === "/opt/homebrew/bin/adb" ||
          p === "/opt/homebrew/bin/scrcpy" ||
          p === "/opt/homebrew/share/scrcpy/scrcpy-server",
        allocateLocalPort: async () => mockPort,
        execFile: async (file, args) => {
          if (file === "/opt/homebrew/bin/scrcpy") {
            return { code: 0, stdout: "scrcpy 4.1 <https://github.com/Genymobile/scrcpy>\n", stderr: "" };
          }
          if (file === "/opt/homebrew/bin/adb") {
            adbCalls.push(args);
            if (args[0] === "devices") {
              return {
                code: 0,
                stdout: "List of devices attached\nSER123456 device usb:1-1 model:Pixel_9_Pro product:caiman\n",
                stderr: "",
              };
            }
            if (delayNextForward && args.includes("forward") && !args.includes("--remove")) {
              delayNextForward = false;
              await new Promise((r) => setTimeout(r, 40));
            }
            return { code: 0, stdout: "", stderr: "" };
          }
          return { code: 1, stdout: "", stderr: "" };
        },
        spawnProcess: (_file, args) => {
          adbCalls.push(args);
          const proc = Object.assign(new EventEmitter(), {
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            exitCode: null as number | null,
            signalCode: null as NodeJS.Signals | null,
            kill() {
              shellKilled = true;
              proc.exitCode = 0;
              return true;
            },
          });
          return proc as never;
        },
      });

      const sentJson: Array<Record<string, unknown>> = [];
      const sentVideo: Array<{ flags: number; ptsMs: number; annexB: Buffer }> = [];
      const controlHandlers: Array<(m: any) => void> = [];
      const closeHandlers: Array<() => void> = [];
      let wsClosed = false;

      const fakeWs = {
        get closed() { return wsClosed; },
        sendJson(m: Record<string, unknown>) { sentJson.push(m); },
        sendVideoFrame(flags: number, ptsMs: number, annexB: Buffer) { sentVideo.push({ flags, ptsMs, annexB }); },
        close() {
          wsClosed = true;
          closeHandlers.forEach((fn) => fn());
        },
        onControlMessage(fn: (m: any) => void) { controlHandlers.push(fn); },
        onClose(fn: () => void) { closeHandlers.push(fn); },
      };

      await engine.startSession(fakeWs as never, { serial: "SER123456", fps: 60, maxDim: 1280 });
      await new Promise((r) => setTimeout(r, 60));

      assert.equal(
        adbCalls.some((a) => a.includes("com.genymobile.scrcpy.Server") && a.includes("4.1")),
        true,
        "must pass exact scrcpy 4.1 version to Server",
      );
      assert.equal(sentJson.some((m) => m.type === "meta" && m.width === 720 && m.height === 1600), true);
      assert.equal(sentVideo.length, 1);
      assert.equal(sentVideo[0]!.flags, 0x03);
      assert.equal(sentVideo[0]!.ptsMs, 16);

      // Send Chinese text control event over WS -> forwarded to scrcpy control socket
      controlHandlers[0]!({ type: "text", text: "你好BOSS" });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(receivedControlBytes.length > 0, true);
      assert.equal(receivedControlBytes[0]![0], 9); // TYPE_SET_CLIPBOARD

      // Closing WS kills adb shell and removes port forward
      fakeWs.close();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(shellKilled, true);
      assert.equal(
        adbCalls.some((a) => a.includes("forward") && a.includes("--remove") && a.includes(`tcp:${mockPort}`)),
        true,
      );

      // Verify early WS close WHILE `adb forward` is in-flight still removes the port forward!
      adbCalls.length = 0;
      delayNextForward = true;
      let earlyClosed = false;
      const earlyCloseHandlers: Array<() => void> = [];
      const earlyWs = {
        get closed() { return earlyClosed; },
        sendJson() {},
        sendVideoFrame() {},
        close() {
          earlyClosed = true;
          earlyCloseHandlers.forEach((fn) => fn());
        },
        onControlMessage() {},
        onClose(fn: () => void) { earlyCloseHandlers.push(fn); },
      };
      const inFlightPromise = engine.startSession(earlyWs as never, { serial: "SER123456" });
      await new Promise((r) => setTimeout(r, 10));
      earlyWs.close(); // Close while `adb forward` is still running!
      await inFlightPromise;
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(
        adbCalls.some((a) => a.includes("forward") && a.includes("--remove") && a.includes(`tcp:${mockPort}`)),
        true,
        "must remove adb forward even when WS closed while forward command was in-flight",
      );
    } finally {
      await new Promise<void>((resolve) => mockAndroidServer.close(() => resolve()));
    }
  });
});

describe("agent-host /api/v1/agent/device-mirror/* HTTP + RFC 6455 WebSocket routes", () => {
  let server: http.Server;
  let directory: string;
  let identityHeaders: Record<string, string>;
  let baseUrl: string;
  let serverPort: number;
  let sessionClosedCount = 0;
  const receivedControls: unknown[] = [];
  const receivedHideArgs: Array<{ parkX?: number; parkY?: number } | undefined> = [];
  let showNativeCalledCount = 0;
  const token = "test-device-mirror-secret-token";

  before(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-device-mirror-http-"));
    const baseService = createDeviceMirrorService({
      platform: "darwin",
      now: () => 1700000000000,
      sleep: async () => {},
      helperBinaryCandidates: [],
      existsSync: (p) =>
        p === "/System/Applications/iPhone Mirroring.app" ||
        p === "/System/Applications/QuickTime Player.app" ||
        p === "/opt/homebrew/bin/adb",
      execFile: async (file, args) => {
        if (file === "pgrep") return { code: 0, stdout: "4242\n", stderr: "" };
        if (file === "system_profiler") return { code: 0, stdout: "{\"SPUSBDataType\":[]}", stderr: "" };
        if (file === "/opt/homebrew/bin/adb" && args[0] === "connect") {
          return { code: 0, stdout: `connected to ${args[1]}\n`, stderr: "" };
        }
        if (file === "/opt/homebrew/bin/adb" && args[0] === "devices") {
          return { code: 0, stdout: "List of devices attached\n192.168.1.50:5555 device model:Pixel_8\n", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    const mockService = {
      ...baseService,
      async hideNativeWindow(opts?: { parkX?: number; parkY?: number }) {
        receivedHideArgs.push(opts);
        return { ok: true, activatedApp: "BetterMe" };
      },
      async showNativeWindow() {
        showNativeCalledCount += 1;
        return { ok: true };
      },
      async startStreamSession(conn: any, ticket: any) {
        conn.onClose(() => {
          sessionClosedCount += 1;
        });
        // The client sends its first control immediately after the HTTP 101,
        // before a slow permission/lease check has installed the listener.
        await new Promise(resolve => setTimeout(resolve, 30));
        conn.onControlMessage((msg: unknown) => {
          receivedControls.push(msg);
          conn.sendJson({ type: "control-ack", ok: true });
        });
        conn.sendJson({
          type: "meta",
          deviceType: ticket.deviceType,
          deviceName: "iPhone镜像",
          width: 434,
          height: 960,
          codec: "h264",
          fps: ticket.fps ?? 60,
          remoteControlSupported: true,
        });
        conn.sendJson({ type: "status", state: "streaming" });
        conn.sendVideoFrame(0x03, 120, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x1f]));
        return { close: () => {} };
      },
    };

    server = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: ["http://127.0.0.1:5173"],
      authToken: token,
      checkpointer: new MemorySaver() as never,
      runsDirectory: directory,
      deviceMirrorService: mockService,
    });
    if (!server.listening) {
      await new Promise((resolve) => server.once("listening", resolve));
    }
    const addr = server.address() as { port: number };
    serverPort = addr.port;
    baseUrl = `http://127.0.0.1:${serverPort}`;
    identityHeaders = (await registerTestIdentity(baseUrl, token)).headers;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });

  it("enforces Bearer token and authenticated owner checks on device-mirror routes", async () => {
    const noToken = await fetch(`${baseUrl}/api/v1/agent/device-mirror/status`);
    assert.equal(noToken.status, 401);

    const noIdentity = await fetch(`${baseUrl}/api/v1/agent/device-mirror/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(noIdentity.status, 401);

    const wrongOwner = await fetch(`${baseUrl}/api/v1/agent/device-mirror/status`, {
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "X-BetterMe-Owner": "wrong-owner-id",
      },
    });
    assert.equal(wrongOwner.status, 409);
  });

  it("serves status (with iosStreamEngine + android), launch, open-privacy, and android/connect with strict Zod validation", async () => {
    const statusRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/status`, {
      headers: { ...identityHeaders, Authorization: `Bearer ${token}` },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.iphoneMirroringBundleId, "com.apple.ScreenContinuity");
    assert.equal(statusJson.iphoneMirroringRunning, true);
    assert.equal(typeof statusJson.iosStreamEngine?.screenCaptureKitAvailable, "boolean");
    assert.equal(statusJson.android?.adbInstalled, true);
    assert.equal(statusJson.android?.devices?.[0]?.serial, "192.168.1.50:5555");

    const connectRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/android/connect`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ address: "192.168.1.50:5555" }),
    });
    assert.equal(connectRes.status, 200);
    const connectJson = await connectRes.json();
    assert.equal(connectJson.ok, true);
    assert.match(connectJson.output, /connected to 192\.168\.1\.50:5555/);

    const badConnectRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/android/connect`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ address: "192.168.1.50:99999" }),
    });
    assert.equal(badConnectRes.status, 400);

    const launchRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/launch`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ target: "iphone-mirroring" }),
    });
    assert.equal(launchRes.status, 200);
    assert.equal((await launchRes.json()).ok, true);

    const badLaunchRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/launch`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ target: "Calculator", extra: true }),
    });
    assert.equal(badLaunchRes.status, 400);

    const privacyRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/open-privacy`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pane: "accessibility" }),
    });
    assert.equal(privacyRes.status, 200);
    assert.deepEqual(await privacyRes.json(), { ok: true, pane: "accessibility" });

    // Single-Window mode: POST /api/v1/agent/device-mirror/hide-native (accepts empty body or {})
    const hideUnauthorized = await fetch(`${baseUrl}/api/v1/agent/device-mirror/hide-native`, {
      method: "POST",
    });
    assert.equal(hideUnauthorized.status, 401);

    const hideEmptyBodyRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/hide-native`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
      },
    });
    assert.equal(hideEmptyBodyRes.status, 200);
    assert.deepEqual(await hideEmptyBodyRes.json(), { ok: true, activatedApp: "BetterMe" });

    const hideJsonBodyRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/hide-native`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(hideJsonBodyRes.status, 200);
    assert.deepEqual(await hideJsonBodyRes.json(), { ok: true, activatedApp: "BetterMe" });

    const hideParkCoordsRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/hide-native`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ parkX: 920, parkY: -887 }),
    });
    assert.equal(hideParkCoordsRes.status, 200);
    assert.deepEqual(await hideParkCoordsRes.json(), { ok: true, activatedApp: "BetterMe" });
    assert.deepEqual(receivedHideArgs.at(-1), { parkX: 920, parkY: -887 });

    const badHideRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/hide-native`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ unexpected: true }),
    });
    assert.equal(badHideRes.status, 400);

    // POST /api/v1/agent/device-mirror/show-native
    const showUnauthorized = await fetch(`${baseUrl}/api/v1/agent/device-mirror/show-native`, {
      method: "POST",
    });
    assert.equal(showUnauthorized.status, 401);

    const showEmptyRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/show-native`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
      },
    });
    assert.equal(showEmptyRes.status, 200);
    assert.deepEqual(await showEmptyRes.json(), { ok: true });
    assert.equal(showNativeCalledCount, 1);

    const showBadBodyRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/show-native`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ unexpected: true }),
    });
    assert.equal(showBadBodyRes.status, 400);

    // Verify raised maxDim limit up to 2560 (2160 & 2560 succeed; >2560 rejected with 400)
    const retinaTicketRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/stream-ticket`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceType: "ios-continuity", fps: 60, maxDim: 2560 }),
    });
    assert.equal(retinaTicketRes.status, 200);

    const overMaxDimRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/stream-ticket`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceType: "ios-continuity", fps: 60, maxDim: 2561 }),
    });
    assert.equal(overMaxDimRes.status, 400);
  });

  it("mints single-use 30s stream tickets, enforces Origin & replay protection on WS upgrade, and streams H.264 + control", async () => {
    // Unit-check 30s TTL expiration on StreamTicketStore
    let fakeClock = 1_000;
    const ttlStore = new StreamTicketStore({ ttlMs: 30_000, now: () => fakeClock });
    const rec = ttlStore.mint({ ownerId: "u1", deviceType: "ios-continuity" });
    fakeClock += 30_001;
    assert.equal(ttlStore.consume(rec.ticket), null);

    // Mint ticket over HTTP
    const ticketRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/stream-ticket`, {
      method: "POST",
      headers: {
        ...identityHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceType: "ios-continuity", fps: 30, maxDim: 960 }),
    });
    assert.equal(ticketRes.status, 200);
    const ticketJson = await ticketRes.json();
    assert.equal(ticketJson.ok, true);
    assert.match(ticketJson.ticket, /^[a-f0-9]{64}$/);
    assert.equal(ticketJson.wsUrl, `ws://127.0.0.1:${serverPort}${ticketJson.wsPath}`);

    // 1. Untrusted Origin must be rejected (403) WITHOUT consuming the valid ticket or allowing hijack
    const evilStatus = await new Promise<number>((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port: serverPort,
        path: ticketJson.wsPath,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          Origin: "https://evil.example",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        },
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end();
    });
    assert.equal(evilStatus, 403);

    // 2. Valid Origin + valid single-use ticket upgrades to RFC 6455 WebSocket (101)
    const wsResult = await new Promise<{
      textMessages: Array<Record<string, unknown>>;
      binaryFrames: Buffer[];
    }>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: serverPort,
        path: ticketJson.wsPath,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          Origin: "http://127.0.0.1:5173",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        },
      });
      req.on("error", reject);
      req.on("upgrade", (_res, socket, head) => {
        socket.setTimeout(5000, () => socket.destroy(new Error("Missing first mirror control acknowledgement")));
        socket.on("error", reject);
        let carry: Buffer = Buffer.alloc(0);
        let settled = false;
        const textMessages: Array<Record<string, unknown>> = [];
        const binaryFrames: Buffer[] = [];

        const onChunk = (chunk: Buffer) => {
          const decoded = decodeServerWsFrames(chunk, carry);
          carry = decoded.remainder;
          for (const f of decoded.frames) {
            if (f.opcode === 0x1) {
              textMessages.push(JSON.parse(f.payload.toString("utf8")));
            } else if (f.opcode === 0x2) {
              binaryFrames.push(f.payload);
            }
          }
          const gotPong = textMessages.some((m) => m.type === "pong");
          const gotAck = textMessages.some((m) => m.type === "control-ack" && m.ok === true);
          if (!settled && binaryFrames.length >= 1 && gotPong && gotAck) {
            settled = true;
            socket.off("data", onChunk);
            socket.write(encodeClientMaskedWsFrame(0x8, Buffer.from([0x03, 0xe8])));
            socket.end();
            resolve({ textMessages, binaryFrames });
          }
        };

        if (head.length > 0) onChunk(head);
        socket.on("data", onChunk);

        // Send client ping + Chinese text control frame
        socket.write(encodeClientMaskedWsFrame(0x1, Buffer.from(JSON.stringify({ type: "ping" }), "utf8")));
        socket.write(
          encodeClientMaskedWsFrame(
            0x1,
            Buffer.from(JSON.stringify({ type: "text", text: "自动化控制工程师" }), "utf8"),
          ),
        );
      });
      req.end();
    });

    assert.equal(wsResult.textMessages.some((m) => m.type === "meta" && m.codec === "h264"), true);
    assert.equal(wsResult.textMessages.some((m) => m.type === "status" && m.state === "streaming"), true);
    assert.equal(wsResult.binaryFrames.length, 1);
    assert.equal(wsResult.binaryFrames[0]![0], 0x03);
    assert.equal(wsResult.binaryFrames[0]!.readUInt32BE(1), 120);
    assert.deepEqual(
      wsResult.binaryFrames[0]!.subarray(5, 9),
      Buffer.from([0x00, 0x00, 0x00, 0x01]),
    );
    assert.deepEqual(receivedControls, [{ type: "text", text: "自动化控制工程师" }]);

    // Wait briefly for close propagation
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(sessionClosedCount, 1);

    // 3. Replaying the same ticket a second time MUST fail with 401 Unauthorized!
    const replayStatus = await new Promise<number>((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port: serverPort,
        path: ticketJson.wsPath,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          Origin: "http://127.0.0.1:5173",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        },
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end();
    });
    assert.equal(replayStatus, 401);

    // 4. Malformed upgrade request-target URL returns 400 Bad Request cleanly without crashing
    const malformedResp = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: serverPort }, () => {
        sock.write(
          [
            "GET http://[invalid-ipv6/api/v1/agent/device-mirror/stream HTTP/1.1",
            "Host: 127.0.0.1",
            "Connection: Upgrade",
            "Upgrade: websocket",
            `Origin: http://127.0.0.1:5173`,
            `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
            "\r\n",
          ].join("\r\n"),
        );
      });
      let raw = "";
      sock.setEncoding("utf8");
      sock.on("data", (d) => { raw += d; });
      sock.on("end", () => resolve(raw));
      sock.on("close", () => resolve(raw));
      sock.on("error", reject);
    });
    assert.match(malformedResp, /^HTTP\/1\.1 400 /);
  });
});
