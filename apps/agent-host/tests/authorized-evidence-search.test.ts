import assert from "node:assert/strict";
import test from "node:test";
import { searchAuthorizedEvidence } from "../src/kernel/authorized-evidence-search.js";
import { evidence } from "../src/tasks/evidence.js";

test("task retrieval uses local SQLite hybrid search and only mounts original authorized passages", () => {
  const docs = ["仓储门锁", "演讲训练", "物流包装", "采购计划", "仓库库存", "财务报表", "接口开发", "分布式限流策略和漏桶算法"]
    .map((text, index) => evidence("resume", String(index), "fixture", text));
  const before = searchAuthorizedEvidence(docs, "限流策略 漏桶算法");
  assert.equal(before.policy, "sqlite-fts5-int8-rrf");
  assert.equal(before.selected[0]?.evidence, docs[7]);
  assert.equal(before.selected[0]?.evidence.startOffset, 0);
  const after = searchAuthorizedEvidence(docs.slice(0, -1), "限流策略 漏桶算法");
  assert.ok(after.selected.every(hit => hit.evidence.id !== docs[7]!.id));
});
