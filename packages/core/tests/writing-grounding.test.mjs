import assert from "node:assert/strict";
import test from "node:test";
import {
  hasUnbackedStrongerClaims,
  hasUnbackedWritingScope,
  hasUncitedWritingNumber,
  parseChineseInteger,
} from "../dist/ai/writing-grounding.js";

const plainSource = ["负责订单服务后端开发，参与接口设计与联调。"];
const uncited = draft => hasUncitedWritingNumber(draft, plainSource, plainSource);
const citedBy = (draft, source) => !hasUncitedWritingNumber(draft, [source], [source]);

test("Chinese numerals cannot smuggle uncited quantities past the guard", () => {
  for (const draft of [
    "将接口延迟降低三成",
    "带领五人团队完成重构",
    "QPS 提升两倍",
    "服务十余万用户",
    "转化率提升百分之三十",
    "订单量翻番",
    "成本减少一半",
    "支撑百万级日活",
    "获得部门第一名",
    "覆盖三千五百家门店",
    "上万用户同时在线",
    "三年后端开发经验",
    "日处理一万五千笔订单",
  ]) assert.equal(uncited(draft), true, draft);
});

test("Arabic quantities keep their existing behavior", () => {
  assert.equal(uncited("将接口延迟降低30%"), true);
  assert.equal(uncited("服务 10 万用户"), true);
  assert.equal(citedBy("将接口延迟降低30%", "接口延迟降低30%"), true);
  assert.equal(citedBy("延迟降低 30.0%", "延迟降低30%"), true);
  assert.equal(citedBy("服务 10 万用户", "累计服务10万用户"), true);
});

test("a Chinese numeral is cited by its equivalent source quantity in either script", () => {
  assert.equal(citedBy("将接口延迟降低三成", "接口延迟降低了30%"), true);
  assert.equal(citedBy("接口延迟降低30%", "接口延迟降低三成"), true);
  assert.equal(citedBy("带领五人团队", "团队共5人，由我带领"), true);
  assert.equal(citedBy("带领5名工程师", "带领五人小组"), true);
  assert.equal(citedBy("QPS 提升两倍", "QPS 提升2倍"), true);
  assert.equal(citedBy("服务10万用户", "服务十万用户"), true);
  assert.equal(citedBy("团队三十多人", "团队30多人"), true);
  assert.equal(citedBy("转化率提升百分之三十", "转化率提升30%"), true);
  assert.equal(citedBy("成本减少一半", "成本降低50%"), true);
  assert.equal(citedBy("订单量翻番", "订单量翻了一倍"), true);
});

test("an approximation is a different claim from an exact amount", () => {
  assert.equal(citedBy("服务十余万用户", "服务10万用户"), false);
  assert.equal(citedBy("服务10余万用户", "服务十余万用户"), true);
  assert.equal(citedBy("团队30多人", "团队30人"), false);
});

test("ordinary Chinese words containing numeral characters are not quantities", () => {
  for (const draft of [
    "设计了一个缓存层",
    "作为一名后端工程师参与联调",
    "统一接口规范并一次性导入历史数据",
    "负责二次开发与进一步优化",
    "接入第三方支付和百度地图",
    "建立唯一索引，避免万一出现重复写入",
    "整理了一些模块的文档",
    "推动一体化交付",
  ]) assert.equal(uncited(draft), false, draft);
});

test("parseChineseInteger handles positional and colloquial forms", () => {
  const cases = [["五", 5], ["十", 10], ["十五", 15], ["二十", 20], ["一百零五", 105], ["三千五", 3500], ["一万五", 15000],
    ["一万零五", 10005], ["两千五百", 2500], ["十万", 100000], ["三亿", 3e8], ["一亿两千万", 1.2e8], ["万", 10000]];
  for (const [text, value] of cases) assert.equal(parseChineseInteger(text), value, text);
  assert.equal(parseChineseInteger("二〇二四"), undefined);
  assert.equal(parseChineseInteger("一二"), undefined);
});

test("hasUnbackedWritingScope and hasUnbackedStrongerClaims apply NFKC normalization before comparison", () => {
  // Full-width punctuation and ASCII in source vs half-width quote should still recognize coverage.
  const fullWidthSource = ["主导了核心服务重构，并实现了Ｓｉｇｎｉｆｉｃａｎｔｌｙ性能提升。"];
  const halfWidthQuote = ["主导了核心服务重构,并实现了Significantly性能提升。"];
  assert.equal(hasUnbackedWritingScope("主导核心服务重构", fullWidthSource, halfWidthQuote), false);
  assert.equal(hasUnbackedStrongerClaims("Significantly improved service throughput", fullWidthSource, halfWidthQuote), false);

  // Full-width unbacked claims in draft must still be rejected.
  assert.equal(hasUnbackedWritingScope("ｌｅｄ core platform migration", ["Participated in service refactor."], ["Participated in service refactor."]), true);
  assert.equal(hasUnbackedStrongerClaims("ｓｉｇｎｉｆｉｃａｎｔｌｙ improved throughput", ["Refactored service handler."], ["Refactored service handler."]), true);
});

test("Chinese 翻N番 (2^n) and 翻N倍 (linear) are distinguished and 翻三倍 never grounds 8x", () => {
  assert.equal(citedBy("订单量翻三倍", "订单量翻了三倍"), true);
  assert.equal(citedBy("订单量翻两倍", "订单量翻了两倍"), true);
  assert.equal(citedBy("订单量提升 8 倍", "订单量翻三倍"), false);
  assert.equal(citedBy("订单量提升 8 倍", "订单量翻三番"), true);
  assert.equal(citedBy("订单量提升 4 倍", "订单量翻两番"), true);
  assert.equal(uncited("订单量翻三倍"), true);
});
