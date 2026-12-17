import assert from "node:assert/strict";
import { test } from "node:test";
import { probePlatformInSpotlight } from "../src/phone-use/ios-spotlight.js";
import { detectVisibleHomeAppIcons, isSpotlightOpen, looksLikeHomeScreen } from "../src/phone-use/ios-surface-guards.js";
import { createNavigatorContext, hasPinyinCandidateBar } from "../src/phone-use/navigator-types.js";
import { classifyScreenState } from "../src/phone-use/screen-classifier.js";
import type { PhoneOcrBlock } from "../src/phone-use/types.js";

function block(text: string, x: number, y: number): PhoneOcrBlock {
  return {
    text, center: [x, y], confidence: 0.99, id: Math.round(y * 1000 + x * 100),
    bbox: [x - 0.04, y - 0.012, x + 0.04, y + 0.012],
  };
}

const badges = [block("65", 0.236, 0.889), block("15", 0.898, 0.888)];
const home = [
  ...[0.22, 0.33, 0.44, 0.55, 0.66].flatMap((y, row) =>
    [0.17, 0.39, 0.61, 0.83].map((x, col) => block(`应用${row * 4 + col}`, x, y))),
  ...badges,
];
const search = [block("搜索", 0.21, 0.92)];

test("an aligned home caption targets its icon, not the next row of icon artwork", () => {
  const icons = detectVisibleHomeAppIcons([
    block("智联招聘", .83, .332), block("猎聘", .61, .28), block("猎聘", .61, .332),
    block("下一排图案", .83, .391),
  ]);
  assert.equal(icons.find(i => i.platform === "liepin")?.iconCenter[1], .28);
  const zhaopin = icons.find(i => i.platform === "zhaopin");
  assert.ok(zhaopin && zhaopin.iconCenter[1] > .26 && zhaopin.iconCenter[1] < .31);
});

test("dock notification counts do not turn an iOS home grid into Spotlight", () => {
  assert.equal(looksLikeHomeScreen(home), true);
  assert.equal(isSpotlightOpen(home), false);
  assert.equal(classifyScreenState(home).state, "home_screen");
  for (const label of ["15", "23", "199", "2 5", "10:22", "20%"]) {
    const blocks = [block(label, 0.35, 0.88)];
    assert.equal(hasPinyinCandidateBar(blocks), false, label);
    assert.equal(isSpotlightOpen(blocks), false, label);
  }
});

test("Zhaopin filters with an experience row do not look like a Pinyin candidate strip", () => {
  const rows = [block("🔍 C#", .233, .142), block("职位", .133, .193), block("公司 问小智AI", .379, .192),
    block("全部", .111, .235), block("最新", .236, .235), block("附近", .355, .234),
    block("上海、 筛选", .806, .236), block("1年以上", .26, .888)];
  assert.equal(isSpotlightOpen(rows), false);
  assert.equal(classifyScreenState(rows, "zhaopin", 3).state, "target_app_job_list");
  assert.equal(isSpotlightOpen(rows.filter(b => !b.text.includes("公司"))), true);
  const merged = [block("职位公司 问小智 AI", .315, .192), block("全部", .124, .236),
    block("最新 附近", .291, .236), block("上海、筛选", .808, .236), block("2年经验", .25, .91)];
  assert.equal(isSpotlightOpen(merged), false);
  const noSalary = [...merged.slice(0, 4), block("C#", .22, .14), block("研发工程师", .35, .325),
    block("工作经验", .68, .53), block("示例企业", .55, .63), block("岗位信息", .33, .74)];
  assert.equal(looksLikeHomeScreen(noSalary), false);
  assert.equal(looksLikeHomeScreen(noSalary.slice(1)), true);
  assert.equal(isSpotlightOpen(merged.slice(1)), true);
  assert.equal(isSpotlightOpen([...rows, block("最佳匹配", .18, .31)]), true);
  assert.equal(isSpotlightOpen([...rows, block("搜索 iPhone", .25, .93)]), true);
});

test("Spotlight still recognizes its search field and numbered Pinyin candidates", () => {
  assert.equal(isSpotlightOpen(search), true);
  for (const label of ["1 智联招聘", "2猎聘", "1 boss", "1 51job"]) {
    const blocks = [block(label, 0.35, 0.87)];
    assert.equal(hasPinyinCandidateBar(blocks), true, label);
    assert.equal(isSpotlightOpen(blocks), true, label);
    assert.equal(looksLikeHomeScreen(blocks), false, label);
  }
});

test("a return to the home grid before clearing or typing stops the Spotlight probe", async () => {
  for (const initiallyOpen of [false, true]) {
    const keys: string[] = [];
    const unexpected = async () => assert.fail("unexpected action on the home screen");
    const ctx = createNavigatorContext({
      driver: {
        observe: async () => ({
          ok: true, elapsedMs: 0, width: 400, height: 800, sha256: "fixture", ocrEngine: "fixture",
          blocks: initiallyOpen && !keys.length ? search : home, cards: [], humanGate: null,
        }),
        key: async ({ key }) => { keys.push(key); return { ok: true }; },
        type: unexpected, getStatus: unexpected, snapshotOnly: unexpected, tap: unexpected,
        swipe: unexpected, tapByText: unexpected, close: unexpected,
      },
    });
    const result = await probePlatformInSpotlight(ctx, "boss", "ios-continuity", undefined, [], "launching_app", false);
    assert.equal(result.ok, false);
    assert.deepEqual(keys, initiallyOpen ? ["clear"] : []);
  }
});
