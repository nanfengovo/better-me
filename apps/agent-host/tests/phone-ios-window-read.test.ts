import assert from "node:assert/strict";
import { test } from "node:test";
import { createDeviceMirrorService } from "../src/device-mirror/index.js";
import { phoneRequestScope } from "../src/phone-use/discovery-operations.js";
import { createPhoneDriver } from "../src/phone-use/driver.js";
import { createVisionBridge } from "../src/phone-use/vision-bridge.js";

test("retries transient iOS OCR window loss only for the prepared window and never retries a changed window", async () => {
  const mirror = createDeviceMirrorService({ platform: "linux" });
  const status = await mirror.getStatus();
  const attempts: (number | undefined)[] = [];
  let failures = ["window_not_found"];
  const driver = createPhoneDriver({
    deviceMirrorService: {
      ...mirror, hideNativeWindow: async () => ({ ok: true }),
      getStatus: async () => ({
        ...status, platform: "darwin", iphoneMirroringAppInstalled: true, iphoneMirroringWindowFound: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosStreamEngine: { ...status.iosStreamEngine, windowId: 42 },
      }),
    },
    visionBridge: {
      ...createVisionBridge(),
      allocateTempPngPath: async () => "/fixture/ocr.png",
      visionOcr: async options => {
        attempts.push(options?.windowId);
        const error = failures.shift();
        return { ok: !error, error, width: 588, height: 1298, engine: "fixture", elapsedMs: 2, sha256: "", blocks: [] };
      },
    },
  });
  const read = () => driver.observe({ deviceType: "ios-continuity", platform: "boss" });
  try {
    await phoneRequestScope.run({ owner: "owner-a" }, async () => {
      await driver.prepareIosCollection!();
      assert.equal((await read()).ok, true);
      assert.deepEqual(attempts.splice(0), [42, 42]);
      failures = ["mirror_window_changed"];
      assert.equal((await read()).error, "mirror_window_changed");
      assert.deepEqual(attempts.splice(0), [42]);
      failures = Array(4).fill("window_not_found");
      assert.equal((await read()).error, "window_not_found");
      assert.deepEqual(attempts.splice(0), [42, 42, 42]);
    });
    await phoneRequestScope.run({ owner: "owner-b" }, async () => {
      assert.equal((await read()).error, "window_not_found");
      assert.deepEqual(attempts, [undefined]);
    });
  } finally { await driver.close(); }
});
