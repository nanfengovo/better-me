import assert from "node:assert/strict";
import test from "node:test";
import {
  decomposeAtomicClaims,
  detectCrossExperienceMisattribution,
  locateUtf16EvidenceSpans,
  verifyGroundedRewrite,
} from "../src/index.js";

test("R-04 Claimify splits CN/EN coordinated clauses and preserves numbers like 1,250", () => {
  const cn = "主导订单服务重构，并将 P99 延迟从 200ms 降至 45ms，同时日处理 1,250 万请求。";
  const cnClaims = decomposeAtomicClaims(cn);
  assert.equal(cnClaims.length, 3);
  assert.equal(cnClaims[0]?.text, "主导订单服务重构");
  assert.equal(cnClaims[1]?.text, "将 P99 延迟从 200ms 降至 45ms");
  assert.equal(cnClaims[2]?.text, "日处理 1,250 万请求");
  assert.equal(cnClaims[1]?.hasQuantifier, true);
  for (const c of cnClaims) {
    assert.equal(cn.slice(c.startUtf16, c.endUtf16), c.text);
  }

  const en = "Led Redis cache migration, reducing p99 latency by 40%, and saved $120k/year.";
  const enClaims = decomposeAtomicClaims(en);
  assert.equal(enClaims.length, 3);
  assert.equal(enClaims[0]?.text, "Led Redis cache migration");
  assert.equal(enClaims[1]?.text, "reducing p99 latency by 40%");
  assert.equal(enClaims[2]?.text, "saved $120k/year");
  for (const c of enClaims) {
    assert.equal(en.slice(c.startUtf16, c.endUtf16), c.text);
  }
});

test("R-04 FullCite locates verified UTF-16 span anchors including emoji surrogate pairs", () => {
  const source = "Prefix 🚀 负责核心缓存架构；并将 P99 延迟从 200ms 降至 45ms。\r\n后续负责多活容灾。";
  const exactSpans = locateUtf16EvidenceSpans("P99 延迟从 200ms 降至 45ms", source);
  assert.equal(exactSpans.length, 1);
  const span = exactSpans[0]!;
  assert.ok(span.endUtf16 <= source.length);
  assert.equal(source.slice(span.startUtf16, span.endUtf16), "P99 延迟从 200ms 降至 45ms");
  assert.equal(span.matchMode, "exact");

  const compoundSpans = locateUtf16EvidenceSpans("负责核心缓存架构；并将 P99 延迟从 200ms 降至 45ms", source);
  assert.ok(compoundSpans.length >= 1);
  for (const s of compoundSpans) {
    assert.ok(s.startUtf16 >= 0 && s.endUtf16 <= source.length);
    assert.equal(source.slice(s.startUtf16, s.endUtf16), s.matchedText);
  }
});

test("R-04 Cross-Experience Misattribution Guard detects metrics/tech leaked from Experience B into Experience A draft", () => {
  const expA = "负责订单系统 PostgreSQL 查询优化，将接口耗时从 120ms 降至 60ms。";
  const expB = "实习期间接入 Kafka 消息队列与 Kubernetes 部署，支撑 50000 QPS 并降低 35% 成本。";
  const draftWithLeak = "负责订单系统 PostgreSQL 与 Kafka 查询优化，支撑 50000 QPS 并将耗时从 120ms 降至 60ms。";

  const report = detectCrossExperienceMisattribution({
    draft: draftWithLeak,
    citedSource: expA,
    alternateSources: [{ id: "exp-b", text: expB }],
  });

  assert.equal(report.misattributed, true);
  assert.ok(report.leakedMetrics.some((m) => m.includes("50000")));
  assert.ok(report.leakedTechTerms.includes("Kafka"));
  assert.ok(report.items.every((item) => item.alternateSourceIds.includes("exp-b")));

  const cleanDraft = "负责订单系统 PostgreSQL 查询优化，将接口耗时从 120ms 降至 60ms。";
  const cleanReport = detectCrossExperienceMisattribution({
    draft: cleanDraft,
    citedSource: expA,
    alternateSources: [expB],
  });
  assert.equal(cleanReport.misattributed, false);
  assert.deepEqual(cleanReport.items, []);
});

test("R-04 verifyGroundedRewrite surfaces advisory Claimify + misattribution without breaking existing grounding assertions", () => {
  const expA = "负责订单系统 PostgreSQL 查询优化，将接口耗时从 120ms 降至 60ms。";
  const expB = "使用 Kafka 支撑 50000 QPS。";
  const baseline = verifyGroundedRewrite(expA, [expA], [expA]);
  assert.equal(baseline.ok, true);
  assert.equal(baseline.advisory, undefined);

  const withAdvisory = verifyGroundedRewrite(
    "负责订单系统 PostgreSQL 与 Kafka 优化，将耗时从 120ms 降至 60ms。",
    [expA],
    [expA],
    { alternateSources: [expB] },
  );
  assert.equal(withAdvisory.uncitedNumbers.length, 0);
  assert.ok(withAdvisory.advisory);
  assert.ok(withAdvisory.advisory.atomicClaims.length >= 1);
  assert.equal(withAdvisory.advisory.crossExperienceMisattribution?.misattributed, true);
  assert.deepEqual(withAdvisory.advisory.crossExperienceMisattribution?.leakedTechTerms, ["Kafka"]);
});
