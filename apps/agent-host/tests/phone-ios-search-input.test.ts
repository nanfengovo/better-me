import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createDeviceMirrorService } from "../src/device-mirror/index.js";
import { phoneRequestScope } from "../src/phone-use/discovery-operations.js";
import { createPhoneDriver, type PhoneDriver } from "../src/phone-use/driver.js";
import { createPhoneNavigator } from "../src/phone-use/fsm-runner.js";
import { planIosSearchRepair } from "../src/phone-use/ios-search-input.js";
import type { PhoneObserveResult, PhoneOcrBlock } from "../src/phone-use/types.js";
import { createVisionBridge } from "../src/phone-use/vision-bridge.js";

function block(text: string, x: number, y: number): PhoneOcrBlock {
  return { text, center: [x, y], confidence: 0.99, id: Math.round(y * 1000 + x * 100),
    bbox: [x - 0.04, y - 0.012, x + 0.04, y + 0.012] };
}
const brand = block("BOSS 直聘", 0.5, 0.083);
const search = block("搜索", 0.845, 0.183);
const compactControls = [block("AI 问闪闪", 0.18, 0.183), search];
const empty = [brand, block("推荐职位名", 0.35, 0.144), ...compactControls,
  block("历史搜索", 0.13, 0.237), block("搜索发现", 0.14, 0.35)];
const field = (text: string, candidate?: string) => [
  brand, block(text, 0.32, 0.144),
  ...(candidate ? [block("1 " + candidate, 0.32, 0.182), block("2", 0.6, 0.182)] : compactControls),
  block("职位", 0.4, 0.35),
];
const listing = (text: string) => [brand, block(text, 0.36, 0.134),
  block("职位", 0.114, 0.186), block("公司", 0.226, 0.186), block("25-35K", 0.84, 0.36)];
const query = "ASP.NET Core";
const noWait = async () => {};

function scenario() {
  const actions: string[] = [];
  let screen: PhoneObserveResult = {
    ok: true, elapsedMs: 1, width: 588, height: 1298, sha256: "fixture", ocrEngine: "fixture",
    blocks: empty, cards: [], humanGate: null, deviceType: "ios-continuity",
  };
  const show = (blocks: PhoneOcrBlock[], change: Partial<PhoneObserveResult> = {}) => {
    screen = { ...screen, blocks, ...change };
  };
  const driver: PhoneDriver = {
    getStatus: async () => ({
      ok: true, ready: true, platform: "darwin", activeDeviceType: "ios-continuity",
      appleVisionAvailable: true, opencvAvailable: true, permissions: { screenRecording: "granted", accessibility: "granted" },
      iosWindowFound: true, androidDevices: [],
    }),
    observe: async () => screen,
    snapshotOnly: async () => ({ ok: false }),
    tap: async ({ x }) => {
      if (x === 0.32) {
        actions.push("candidate");
        show(field("ASP.NET CORE"));
      } else {
        assert.equal(x, search.center[0]);
        actions.push("submit");
        show(listing("ASP.NET CORE"));
      }
      return { ok: true };
    },
    type: async ({ text, submit, deviceType }) => {
      assert.equal(submit, false);
      assert.equal(deviceType, "ios-continuity");
      actions.push(text);
      if (text === query) show(field("ASP。NETCORE"));
      else if (text === "ASP 1.") show(field("ASP1."));
      else if (text === "NET  CORE ") show(field("ASP.NET CORE"));
      else assert.fail("unexpected text");
      return { ok: true };
    },
    key: async ({ key }) => {
      assert.equal(key, "clear");
      actions.push(key);
      show(empty);
      return { ok: true };
    },
    editIosSearchField: async key => {
      actions.push(key);
      if (key === "ArrowLeft") show(field("ASP1|."));
      if (key === "Backspace") show(field("ASP|."));
      if (key === "ArrowRight") show(field("ASP."));
      if (key === "Space") show(field("ASP.NET CORE"));
      return { ok: true };
    },
    tapByText: async () => assert.fail("unexpected text tap"),
    swipe: async () => assert.fail("unexpected swipe"),
    close: noWait,
  };
  const navigator = createPhoneNavigator({ driver, sleep: noWait });
  const run = () => navigator.searchJobs({ platform: "boss", deviceType: "ios-continuity", keyword: query, city: "上海" });
  return { actions, driver, run, show };
}

test("repairs an iPhone Pinyin period and swallowed space once, with a readback after each edit", async () => {
  const { run, actions } = scenario();
  const result = await run();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.keyword, query);
  assert.equal(result.city, "上海");
  assert.deepEqual(actions, ["clear", query, "clear", "ASP 1.", "ArrowLeft", "Backspace", "ArrowRight", "NET  CORE ", "submit"]);
});

test("accepts only separator loss for short ASCII terms and bounds general punctuation repair", () => {
  assert.deepEqual(planIosSearchRepair("Java Developer", "JAVADEVELOPER"),
    [{ kind: "text", text: "JAVA  DEVELOPER ", expected: "JAVA DEVELOPER" }]);
  assert.equal(planIosSearchRepair("Node.js", "NODE。JS")?.length, 5);
  assert.deepEqual(planIosSearchRepair(".NET Core", "。NETCORE")?.[0], { kind: "text", text: "1.", expected: "1." });
  assert.equal(planIosSearchRepair("A.B.C", "A。B。C")?.length, 9);
  assert.equal(planIosSearchRepair("A.B.C.D", "A。B。C。D"), undefined);
  assert.equal(planIosSearchRepair(query, "ASP.NET C++"), undefined);
  assert.equal(planIosSearchRepair(query, "ASP.NET CORE"), undefined);
});

test("manual takeover revokes pending correction keys before the next write", async () => {
  const { driver, actions, run } = scenario();
  const edit = driver.editIosSearchField!;
  let valid = true;
  driver.editIosSearchField = async key => {
    const result = await edit(key);
    valid = false;
    return result;
  };
  await assert.rejects(phoneRequestScope.run({
    owner: "fixture", check: () => { if (!valid) throw Error("collection_lease_lost"); },
  }, run), /collection_lease_lost/u);
  assert.equal(actions.at(-1), "ArrowLeft");
});

test("never submits uncorrected punctuation, a surviving helper digit or concatenated words", async () => {
  for (const corrupt of ["ASP。NETCORE", "ASP1.NET CORE", "ASP.NETCORE"]) {
    const { run, driver, actions, show } = scenario();
    const type = driver.type;
    driver.type = async opts => {
      const result = await type(opts);
      if (opts.text === "NET  CORE ") show(field(corrupt));
      return result;
    };
    assert.equal((await run()).error, "search_input_unrepresentable", corrupt);
    assert.equal(actions.filter(action => action === "clear").length, 2);
    assert.equal(actions.includes("submit"), false);
  }
});

test("lost focus, another device and verification gates stop the repair before backspace", async () => {
  for (const mode of ["spotlight", "device", "captcha", "rejected", "wrong-prefix"]) {
    const { run, driver, actions, show } = scenario();
    const edit = driver.editIosSearchField!;
    driver.editIosSearchField = async key => {
      await edit(key);
      if (mode === "captcha") show(field("ASP1."), {
        humanGate: { reason: "captcha", matchedText: "滑块验证", confidence: 1 },
      });
      if (mode === "device") show(field("ASP1."), { deviceType: "android-scrcpy" });
      if (mode === "spotlight") show([block("Siri 建议", 0.3, 0.15), block("搜索", 0.21, 0.92)]);
      if (mode === "wrong-prefix") show(field("ASP2."));
      if (mode === "rejected") return { ok: false, error: "control_timeout" };
      return { ok: true };
    };
    const result = await run();
    assert.equal(result.ok, false, mode);
    if (mode === "captcha") assert.equal(result.humanGate?.reason, "captcha");
    if (mode === "device") assert.equal(result.error, "mirror_window_changed");
    if (mode === "rejected") assert.equal(result.error, "control_timeout");
    assert.equal(actions.at(-1), "ArrowLeft", mode);
  }
});

test("checks composing suffix and post-commit field, including the bottom hardware candidate strip", async () => {
  for (const mode of ["inline", "bottom", "unexpected", "changed"]) {
    const { run, driver, actions, show } = scenario();
    driver.type = async () => {
      if (mode === "bottom") show([...field("ASP.NET CORE"), block("1 CORE", 0.28, 0.86)]);
      else show(field("ASP.NET CORE", mode === "unexpected" ? "WRONG" : "CORE"));
      return { ok: true };
    };
    const tap = driver.tap;
    driver.tap = async opts => {
      const result = await tap(opts);
      if (mode === "changed") show(field("ASP.NET COVE"));
      return result;
    };
    const result = await run();
    if (mode === "unexpected" || mode === "changed") {
      assert.equal(result.error, "search_ime_unverified");
      assert.equal(actions.includes("submit"), false);
    } else {
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(actions, ["clear", mode === "bottom" ? "Space" : "candidate", "submit"]);
    }
  }
});

test("internal edit keys require the original prepared owner's window and use the background daemon", async () => {
  const mirror = createDeviceMirrorService({ platform: "linux" });
  const status = await mirror.getStatus();
  const commands: Record<string, unknown>[] = [];
  const driver = createPhoneDriver({
    deviceMirrorService: {
      ...mirror, hideNativeWindow: async () => ({ ok: true }),
      getStatus: async () => ({
        ...status, platform: "darwin", iphoneMirroringAppInstalled: true, iphoneMirroringWindowFound: true,
        permissions: { screenRecording: "granted", accessibility: "granted" },
        iosStreamEngine: { ...status.iosStreamEngine, windowId: 42 },
      }),
    },
    visionBridge: createVisionBridge({ ensureHelperBinary: async () => ({ binaryPath: "/fixture/helper" }) }),
    spawnProcess: () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdin.on("data", chunk => {
        const command = JSON.parse(String(chunk));
        commands.push(command);
        stdout.write(JSON.stringify({ ok: true, id: command.id }) + "\n");
      });
      return Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough(), exitCode: null,
        signalCode: null, kill: () => true }) as never;
    },
  });
  try {
    assert.equal((await driver.editIosSearchField!("Backspace")).ok, false);
    await phoneRequestScope.run({ owner: "owner-a" }, async () => {
      await driver.prepareIosCollection!();
      assert.equal((await driver.editIosSearchField!("ArrowLeft")).ok, true);
    });
    await phoneRequestScope.run({ owner: "owner-b" }, async () => {
      assert.equal((await driver.editIosSearchField!("ArrowRight")).ok, false);
    });
    assert.deepEqual(commands.map(({ type, key, background, windowId }) => ({ type, key, background, windowId })),
      [{ type: "key", key: "ArrowLeft", background: true, windowId: 42 }]);
  } finally { await driver.close(); }
});
