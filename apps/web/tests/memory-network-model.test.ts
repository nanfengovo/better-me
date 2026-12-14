import assert from "node:assert/strict";
import test from "node:test";
import { FORGET_THRESHOLD, retention, stateAt, strengthAt, takesPartInRetrieval, type MemoryNode } from "@better-me/agent-contracts";
import {
  assembleMemoryPrefix,
  buildDemoMemorySources,
  fadingBy,
  fourArmRecall,
  highlightExcerpt,
  layoutMemories,
  memoryEdgeReason,
  memoryEdges,
  memoryHealthReport,
  memoryNodes,
  recallMemories,
} from "../src/components/memory-network/memory-model";

const DAY = 86_400_000;
const now = Date.parse("2026-12-11T00:00:00Z");
const node = (id: string, patch: Partial<MemoryNode> = {}): MemoryNode => ({
  id, zone: "preference", label: id, text: id, tags: [], evidence: "explicit", recallCount: 0, pinned: false,
  writtenAt: new Date(now).toISOString(), ...patch,
});

test("retention fades with time, reinforces on recall and never touches corrections or pins", () => {
  const fresh = node("a");
  assert.equal(strengthAt(fresh, now), 100);
  const later = strengthAt(fresh, now + 120 * DAY);
  assert.ok(later > 30 && later < 40, `${later}`);
  assert.ok(strengthAt({ ...fresh, recallCount: 4 }, now + 120 * DAY) > later);
  assert.equal(strengthAt(node("c", { zone: "correction" }), now + 3650 * DAY), 100);
  assert.equal(strengthAt(node("p", { pinned: true }), now + 3650 * DAY), 100);
  assert.equal(retention(node("w", { state: "withdrawn" }), now), 0);
});

test("a memory goes dormant below the threshold and stops taking part in retrieval", () => {
  const item = node("a", { zone: "practice" });
  const day = Math.ceil(-Math.log(FORGET_THRESHOLD) * 30) + 1;
  assert.equal(stateAt(item, now), "active");
  assert.equal(stateAt(item, now + day * DAY), "dormant");
  assert.equal(takesPartInRetrieval(item, now + day * DAY), false);
  assert.equal(stateAt(node("c", { state: "candidate" }), now), "candidate");
});

test("fadingBy lists only unpinned memories that cross the threshold", () => {
  const list = [node("soon", { zone: "practice" }), node("later"), node("pinned", { zone: "practice", pinned: true }), node("rule", { zone: "correction" })];
  assert.deepEqual(fadingBy(list, now, 60).map(item => item.id), ["soon"]);
  assert.deepEqual(fadingBy(list, now, 0), []);
});

test("edges link shared sources and topics without duplicates or self loops", () => {
  const list = [node("a", { source: "t1", tags: ["x"] }), node("b", { source: "t1", tags: ["x"] }), node("c", { tags: ["x"] })];
  const edges = memoryEdges(list);
  assert.ok(edges.every(edge => edge.from !== edge.to));
  assert.equal(new Set(edges.map(edge => [edge.from, edge.to].sort().join("|"))).size, edges.length);
  assert.ok(edges.some(edge => edge.kind === "source"));
});

test("layout is deterministic and keeps nodes finite", () => {
  const list = Array.from({ length: 12 }, (_, i) => node(`n${i}`, { zone: i % 2 ? "skill" : "project", source: `t${i % 3}` }));
  const first = layoutMemories(list, memoryEdges(list), now);
  const second = layoutMemories(list, memoryEdges(list), now);
  assert.deepEqual(first.map(item => [item.x, item.y]), second.map(item => [item.x, item.y]));
  assert.ok(first.every(item => Number.isFinite(item.x) && Number.isFinite(item.y)));
});

test("recall matches clues directly, pulls linked neighbours and skips dormant memories", () => {
  const list = [
    node("pets", { text: "我现在暂时不想养宠物", tags: ["宠物"], source: "s1" }),
    node("dog", { text: "姐姐家的金毛叫豆豆", tags: ["宠物"], source: "s1" }),
    node("work", { text: "目标岗位 后端工程师", tags: ["岗位"] }),
    node("old", { zone: "practice", text: "宠物 旧练习", writtenAt: new Date(now - 400 * DAY).toISOString() }),
  ];
  const result = recallMemories("我适不适合再养宠物", list, memoryEdges(list), now);
  assert.deepEqual(result.direct.map(item => item.id).slice(0, 2).sort(), ["dog", "pets"]);
  assert.ok(!result.direct.some(item => item.id === "old"));
  assert.ok(!result.direct.some(item => item.id === "work"));
  assert.equal(recallMemories("", list, [], now).direct.length, 0);
});

test("snoozed practice stays excluded until the deadline even with a local pin", async () => {
  const model = await import("../src/components/memory-network/memory-model");
  const deadline = now + DAY;
  const list = model.memoryNodes({ review: { status: "ready", revision: 1, suggestions: [], practice: [
    { id: "a", gap: "language", assessment: "unclear", state: "snoozed", until: new Date(deadline).toISOString() },
  ] } }, new Set(["practice:a"]));
  assert.equal(list[0]!.writtenAt, undefined);
  assert.equal(model.stateAt(list[0]!, now), "snoozed");
  assert.equal(recallMemories("language", list, [], deadline - 1).direct.length, 0);
  assert.equal(recallMemories("language", list, [], deadline).direct.length, 1);
});

test("body scans count examined memories separately from displayed matches", () => {
  let reads = 0;
  const list = Array.from({ length: 400 }, (_, i) => ({ ...node(String(i)), get text() { reads++; return "example"; } }));
  const result = recallMemories("example", list, [], now);
  assert.equal(result.direct.length, 5);
  assert.equal(reads, 400);
  assert.equal(reads, result.read);
  assert.equal(recallMemories("", list, [], now).read, 0);
});

test("time projection keeps dense graph positions stable without re-reading node bodies", async () => {
  const { memoryPositions, projectMemoryTime } = await import("../src/components/memory-network/memory-model");
  let reads = 0;
  const list = Array.from({ length: 800 }, (_, i) => ({ ...node(String(i)), get text() { reads++; return "test"; } }));
  const positions = memoryPositions(list, memoryEdges(list));
  const first = projectMemoryTime(positions, now);
  const later = projectMemoryTime(positions, now + DAY * 365);
  assert.equal(reads, 800);
  assert.equal(new Set(first.map(n => [n.x, n.y].join(","))).size, 800);
  assert.ok(first.every((n, i) => n.x === later[i]!.x && n.y === later[i]!.y && n.retrievable && !later[i]!.retrievable));
});

test("fourArmRecall fuses LEX, ACT, 2-hop GRAPH and PROFILE with RRF and explainable contributions", () => {
  const demo = buildDemoMemorySources(now);
  const nodes = memoryNodes(demo);
  const edges = memoryEdges(nodes);

  const rrf = fourArmRecall("200台 AGV 死锁 恢复", nodes, edges, now, { strategy: "rrf", limit: 10 });
  assert.ok(rrf.hits.length >= 4);
  assert.ok(rrf.armCounts.lex > 0);
  assert.ok(rrf.armCounts.act > 0);
  assert.ok(rrf.armCounts.graph > 0);
  assert.ok(rrf.armCounts.profile > 0);

  // Every hit carries normalized explainable arm contributions summing to 100%
  for (const hit of rrf.hits) {
    const totalPct = hit.contributions.lex + hit.contributions.act + hit.contributions.graph + hit.contributions.profile;
    assert.equal(totalPct, 100);
    assert.ok(hit.rrfScore > 0);
  }

  // Lexical-only comparison disables GRAPH and PROFILE arms
  const lexOnly = fourArmRecall("200台 AGV 死锁 恢复", nodes, edges, now, { strategy: "lexical", limit: 10 });
  assert.equal(lexOnly.armCounts.graph, 0);
  assert.equal(lexOnly.armCounts.profile, 0);
  assert.ok(rrf.hits.length >= lexOnly.hits.length);
  assert.ok(rrf.hits.some(hit => hit.hop === 1 || hit.hop === 2 || hit.hop === 3));
});

test("source grounding preserves exact excerpts, beforeText diffs, edge reasons, and keyword highlights", () => {
  const demo = buildDemoMemorySources(now);
  const nodes = memoryNodes(demo);
  const edges = memoryEdges(nodes);

  const corr = nodes.find(n => n.id === "correction:demo_corr_agv_metric");
  assert.ok(corr?.origin);
  assert.equal(corr.origin.taskId, "ct_8a1f4c29e0b34d7195a2c6184f01b7e2");
  assert.match(corr.origin.excerpt, /200 台 AGV/);
  assert.match(corr.origin.beforeText ?? "", /主导生产环境 200 台/);

  const proj = nodes.find(n => n.id === "project:demo_proj_recovery");
  assert.ok(proj?.origin?.filePath?.includes("DeadlockRecoveryGrain.cs:L64–L112"));

  const byId = new Map(nodes.map(n => [n.id, n]));
  for (const edge of edges) {
    const reason = memoryEdgeReason(edge, byId.get(edge.from), byId.get(edge.to));
    assert.ok(reason.length >= 4);
  }

  const segments = highlightExcerpt("现场实车 38 台，离线仿真 200 台 AGV 死锁压测", ["200", "死锁"]);
  assert.deepEqual(segments.filter(s => s.hit).map(s => s.text), ["200", "死锁"]);
});

test("assembleMemoryPrefix packs hits strictly within the 5000B budget and memoryHealthReport audits drift", () => {
  const demo = buildDemoMemorySources(now);
  const nodes = memoryNodes(demo);
  const edges = memoryEdges(nodes);
  const rrf = fourArmRecall("AGV 死锁 调度", nodes, edges, now, { limit: 10 });

  const full = assembleMemoryPrefix(rrf.hits, nodes, 5000);
  assert.ok(full.included.length > 0);
  assert.ok(full.usedBytes <= 5000);
  assert.match(full.previewText, /Memory Nebula/);

  // Tight budget overflows remaining hits cleanly without exceeding budgetBytes
  const tight = assembleMemoryPrefix(rrf.hits, nodes, 260);
  assert.ok(tight.usedBytes <= 260);
  assert.ok(tight.overflowed.length > 0);

  const health = memoryHealthReport(nodes, edges, now, demo.review);
  assert.equal(health.total, nodes.length);
  assert.equal(health.grounded, nodes.length);
  assert.equal(health.drifted, 1);
  assert.ok(health.score >= 40 && health.score <= 100);
});
