import assert from "node:assert/strict";
import { test } from "node:test";
import { createPhoneJobCollector } from "../src/phone-use/collector.js";
import type { PhoneDriver } from "../src/phone-use/driver.js";
import { createPhoneNavigator } from "../src/phone-use/fsm-runner.js";
import { probePlatformInSpotlight } from "../src/phone-use/ios-spotlight.js";
import { createNavigatorContext } from "../src/phone-use/navigator-types.js";
import { classifyScreenState } from "../src/phone-use/screen-classifier.js";
import { pausedMirrorButton } from "../src/phone-use/platform-parsers.js";
import type { PhoneCollectedJob, PhoneObserveResult, PhoneOcrBlock } from "../src/phone-use/types.js";

function block(text: string, x: number, y: number): PhoneOcrBlock {
  return { id: Math.round(x * 100 + y * 1000), text, confidence: 0.98, center: [x, y],
    bbox: [x - 0.05, y - 0.01, x + 0.05, y + 0.01] };
}

const brand = block("BOSS 直聘", 0.5, 0.025);

test("anchors the BOSS magnifier to the role row and only resumes the two-label Continuity overlay", () => {
  const paused = [block("连接暂停", 0.5, 0.5416), block("继续", 0.5, 0.6556)];
  assert.equal(classifyScreenState(paused, "boss", 0).state, "device_locked");
  assert.equal(pausedMirrorButton(paused)?.text, "继续");
  assert.equal(pausedMirrorButton([...paused, brand]), undefined);
  assert.equal(pausedMirrorButton([paused[0]!, block("继续", 0.9, 0.65)]), undefined);
  const feed = [block("BOSS 直聘", 0.5, 0.08), block("全栈工程师", 0.21, 0.138),
    block("推荐", 0.1, 0.19), block("附近", 0.24, 0.19), block("最新", 0.4, 0.19),
    block("职位", 0.18, 0.96), block("我的", 0.82, 0.96)];
  assert.deepEqual(classifyScreenState(feed, "boss", 3).searchBarTarget?.center, [0.89, 0.138]);
});
test("BOSS uses the role row below the mirror title and status icons, even with merged OCR labels", () => {
  const feed = [block("12:55", .17, .094), block("BOSS 直聘", .5, .083),
    block("▂▃ 5G", .79, .095), block("934", .89, .094),
    block("全栈工程师", .19, .139), block(".NET", .42, .139), block("C#", .58, .139),
    block("推荐", .11, .186), block("附近", .23, .186), block("最新", .36, .186),
    block("上海", .7, .186), block("筛选", .86, .186), block("职位", .2, .944), block("我的", .8, .944)];
  assert.deepEqual(classifyScreenState(feed, "boss", 3).searchBarTarget?.center, [.89, .139]);
});
const query = "上海 C# .NET";
const card: PhoneCollectedJob = {
  id: "sample", platform: "boss", platformName: "BOSS直聘", title: "C# 后端工程师", company: "示例企业",
  salaryText: "25-35K", locationText: "上海", tags: [], cardText: "C# 后端工程师", screenshotHash: "abc",
  capturedAt: "2026-12-11T02:00:00.000Z",
};
const list = [brand, block("推荐", 0.12, 0.13), block("25-35K", 0.8, 0.21)];
const editor = (text = "搜索职位") => [brand, block(text, 0.37, 0.09), block("搜索", 0.87, 0.09), block("历史搜索", 0.22, 0.22)];
const results = [brand, block(query, 0.35, 0.09), block("25-35K", 0.8, 0.21)];
const spotlight = [block("Siri 建议", 0.3, 0.15), block("搜索", 0.21, 0.92)];
const chat = [...editor(), block("输入消息", 0.28, 0.86), block("发送", 0.84, 0.86)];
const noWait = async () => {};
const options = { platform: "boss", keyword: "C# .NET", city: "上海" } as const;

function view(blocks: PhoneOcrBlock[]): PhoneObserveResult {
  return { ok: true, elapsedMs: 1, width: 588, height: 1298, sha256: "abc", ocrEngine: "fixture",
    blocks, cards: blocks === results || blocks === list ? [card] : [], humanGate: null };
}

function scenario() {
  const actions: string[] = [];
  let screen = list;
  const driver: PhoneDriver = {
    getStatus: async () => ({
      ok: true, ready: true, platform: "darwin", activeDeviceType: "ios-continuity",
      appleVisionAvailable: true, opencvAvailable: true,
      permissions: { accessibility: "granted", screenRecording: "granted" }, iosWindowFound: true, androidDevices: [],
    }),
    observe: async () => view(screen),
    snapshotOnly: async () => ({ ok: false }),
    tap: async () => {
      actions.push(screen === list ? "open" : "submit");
      screen = screen === list ? editor() : results;
      return { ok: true };
    },
    key: async ({ key }) => { actions.push(key); return { ok: true }; },
    type: async ({ text, submit }) => {
      assert.equal(submit, false);
      actions.push(text);
      screen = editor(text);
      return { ok: true };
    },
    tapByText: async () => assert.fail("unexpected text tap"),
    swipe: async () => assert.fail("unexpected swipe"),
    close: noWait,
  };
  const navigator = createPhoneNavigator({ driver, sleep: noWait });
  return { actions, driver, navigator, setScreen: (next: PhoneOcrBlock[]) => { screen = next; } };
}

test("BOSS compact editor verifies its inline candidate, search action and results independently", async () => {
  const chrome = [block("13:461", 0.17, 0.094), block("BOSS 直聘", 0.498, 0.083), block("5G", 0.78, 0.094)];
  const heading = [block("Ai 问闪闪", 0.18, 0.183), block("搜索", 0.845, 0.183)];
  const empty = [...chrome, block("推荐职位名", 0.29, 0.144), ...heading,
    block("历史搜索", 0.13, 0.237), block("搜索发现", 0.14, 0.35)];
  const suggestions = [block("职位", 0.41, 0.35), block("职位", 0.5, 0.48)];
  const typed = [...chrome, block("C#", 0.17, 0.145)];
  const listed = [...chrome, block("C#", 0.2, 0.134), block("职位", 0.114, 0.186),
    block("公司", 0.226, 0.186), block("上海", 0.13, 0.236), block("25-35K", 0.84, 0.36),
    block("2-3年", 0.18, 0.87)];
  assert.equal(classifyScreenState(listed, "boss", 0).state, "target_app_job_list");
  assert.equal(classifyScreenState(empty, "boss", 0).state, "target_app_search_input");
  assert.equal(classifyScreenState(chrome, "boss", 0).visibleAppIcons.length, 0);
  const singleCandidate = [...chrome, block("DOTNET", 0.223, 0.144), block("1 DOTNET", 0.488, 0.182), suggestions[0]!];
  assert.equal(classifyScreenState(singleCandidate, "boss", 0).state, "target_app_search_input");
  for (const candidate of ["C#", "C++"]) {
    const { driver, navigator, actions, setScreen } = scenario();
    setScreen(empty);
    driver.type = async ({ text, submit }) => {
      assert.equal(text, "C#");
      assert.equal(submit, false);
      setScreen([...typed, block("1 " + candidate, 0.32, 0.182), block("2", 0.6, 0.182), ...suggestions]);
      return { ok: true };
    };
    driver.tap = async ({ x }) => {
      if (x === .37) {
        actions.push("focus");
      } else if (x === 0.32) {
        actions.push("candidate");
        setScreen([...typed, ...heading, ...suggestions]);
      } else {
        assert.equal(x, 0.845);
        actions.push("submit");
        setScreen(listed);
      }
      return { ok: true };
    };
    const result = await navigator.searchJobs(options);
    if (candidate === "C#") {
      assert.equal(result.ok, true, result.error);
      assert.equal(result.city, "上海");
      assert.equal(result.appliedSearchText, "C#");
      assert.deepEqual(actions, ["focus", "clear", "candidate", "submit"]);
    } else {
      assert.equal(result.error, "search_ime_unverified");
      assert.deepEqual(actions, ["focus", "clear"]);
    }
  }
});

test("checks the editor after opening, after clear and after typing, even when Spotlight shows the app name", async () => {
  for (const wrong of [spotlight, chat, [], [brand, block("历史搜索", 0.25, 0.23)], [...editor(), ...spotlight]]) {
    const { driver, navigator, actions, setScreen } = scenario();
    driver.tap = async () => { setScreen(wrong); return { ok: true }; };
    const result = await navigator.searchJobs(options);
    assert.equal(result.ok, false);
    assert.deepEqual(actions, []);
  }
  for (const wrong of [spotlight, chat, editor("原关键词")]) {
    const { driver, navigator, actions, setScreen } = scenario();
    driver.key = async () => { setScreen(wrong); return { ok: true }; };
    const result = await navigator.searchJobs(options);
    assert.equal(result.error, "search_clear_unverified");
    assert.deepEqual(actions, ["open"]);
  }
  for (const wrong of [spotlight, chat, editor("上海 C"), editor("上海 .NET C#")]) {
    const { driver, navigator, actions, setScreen } = scenario();
    driver.type = async () => { setScreen(wrong); return { ok: true }; };
    const result = await navigator.searchJobs(options);
    assert.equal(result.error, "search_text_unverified");
    assert.deepEqual(actions, ["open", "clear"]);
  }
});

test("aborts a failed clear and a foreground package change on Android, and verifies a normal search", async () => {
  const first = scenario();
  first.driver.key = async () => ({ ok: false, error: "clear_failed" });
  assert.equal((await first.navigator.searchJobs(options)).error, "clear_failed");
  assert.deepEqual(first.actions, ["open"]);

  const next = scenario();
  const android = { ...options, deviceType: "android-scrcpy" as const, serial: "test" };
  let pkg = "com.hpbr.bosszhipin";
  next.driver.getAndroidForegroundPackage = async () => pkg;
  next.driver.key = async () => { pkg = "com.example.messages"; return { ok: true }; };
  assert.equal((await next.navigator.searchJobs(android)).ok, false);
  assert.deepEqual(next.actions, ["open"]);

  const valid = scenario();
  valid.driver.getAndroidForegroundPackage = async () => "com.hpbr.bosszhipin";
  assert.equal((await valid.navigator.searchJobs(android)).ok, true);
  assert.deepEqual(valid.actions, ["open", "clear", query, "submit"]);
});

test("will not enter an app name if Spotlight disappears between clear and type", async () => {
  const { driver, actions, setScreen } = scenario();
  setScreen(spotlight);
  driver.key = async () => { setScreen(chat); return { ok: true }; };
  const result = await probePlatformInSpotlight(createNavigatorContext({ driver, sleep: noWait }),
    "boss", "ios-continuity", undefined, [], "launching_app", false);
  assert.equal(result.ok, false);
  assert.deepEqual(actions, []);
});

test("retries the original query only, pauses after two retries and resumes the same round", async () => {
  const { driver, navigator } = scenario();
  const originalSearch = navigator.searchJobs;
  const attempted: string[] = [];
  navigator.searchJobs = async ({ platform, keyword }) => {
    attempted.push(keyword);
    return { ok: false, platform, keyword, cards: [], humanGate: null, trace: [],
      screenState: "spotlight_search", error: "search_editor_unverified" };
  };
  const collector = createPhoneJobCollector({ driver, navigator, sleep: noWait });
  try {
    const request = { ...options, requestId: "chat-message-1", maxJobs: 1, minMonthlyCny: 25000 };
    const [first, retry] = await Promise.all([collector.startCollection("owner", request), collector.startCollection("owner", request)]);
    const id = first.session.sessionId;
    assert.equal(retry.session.sessionId, id);
    for (let attempt = 0; attempt < 3; attempt++) await collector.stepCollection("owner", id);
    assert.deepEqual(attempted, [options.keyword, options.keyword, options.keyword]);
    const paused = collector.getCollectionStatus("owner", id).session!;
    assert.equal(paused.status, "paused_for_human");
    assert.equal(paused.lastError, "search_editor_unverified");
    assert.equal(paused.reviewedJobs?.length, 0);
    navigator.searchJobs = originalSearch;
    await collector.resumeCollection("owner", id);
    const { session } = await collector.stepCollection("owner", id);
    assert.equal(session.status, "completed");
    assert.equal(session.jobs[0]?.id, card.id);
    assert.equal((await collector.startCollection("owner", request)).session.sessionId, id);
  } finally { await collector.close(); }
});

test("manual takeover while a clear is in flight cancels the pending text and keeps the round resumable", async () => {
  const { driver, actions } = scenario();
  const entered = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  driver.key = async () => { entered.resolve(); await done.promise; return { ok: true }; };
  const collector = createPhoneJobCollector({ driver, sleep: noWait });
  try {
    const { session } = await collector.startCollection("owner", { ...options, autoRun: true, maxJobs: 1 });
    await entered.promise;
    const paused = collector.pauseCollection("owner");
    done.resolve();
    assert.equal((await paused).session.status, "paused_for_human");
    assert.deepEqual(actions, ["open"]);
    assert.equal(collector.getCollectionProgress("owner", session.sessionId)?.action, "resume");
  } finally { done.resolve(); await collector.close(); }
});

test("waits for a temporarily busy iPhone and pauses on a changed window or an exhausted reconnect budget", async () => {
  for (const mode of ["lock", "changed", "timeout"]) {
    const { driver, actions } = scenario();
    let reads = 0;
    driver.observe = async () => {
      reads++;
      if (mode === "changed") return { ...view([]), ok: false, error: "mirror_window_changed" };
      if (mode === "timeout" || reads < 3) return view([block("iPhone 使用中", 0.5, 0.4)]);
      return view(list);
    };
    const collector = createPhoneJobCollector({ driver, sleep: noWait });
    try {
      const { session } = await collector.startCollection("owner",
        { platform: "boss", deviceType: "ios-continuity", autoRun: true, maxJobs: 1 });
      await new Promise<void>(resolve => setImmediate(resolve));
      const final = collector.getCollectionStatus("owner", session.sessionId).session!;
      assert.equal(final.status, mode === "lock" ? "completed" : "paused_for_human");
      if (mode === "changed") assert.equal(final.recoveryPending, true);
      if (mode === "timeout") assert.equal(reads, 9);
      assert.deepEqual(actions, []);
    } finally { await collector.close(); }
  }
});

test("a classifier-only human gate blocks card collection and swipes", async () => {
  const { driver } = scenario();
  driver.observe = async () => ({ ...view(list), blocks: [block("请完成安全验证", .5, .4), block("拖动滑块", .5, .5)] });
  const collector = createPhoneJobCollector({ driver, sleep: noWait });
  try {
    const { session } = await collector.startCollection("fixture", { platform: "boss", autoNavigate: false, autoRun: false, maxJobs: 1 });
    const step = await collector.stepCollection("fixture", session.sessionId);
    assert.equal(step.session.status, "paused_for_human");
    assert.equal(step.session.jobs.length, 0);
  } finally { await collector.close(); }
});
