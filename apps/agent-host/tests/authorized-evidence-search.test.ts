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

for (const [skill, decoy] of [["C#", "C++"], ["C++", "C#"], ["C", "C++"], [".NET", "net"], ["Node.js", "node js"], ["ASP.NET", "asp net"]] as const) {
  test(`exact technical term ${skill} ranks before ${decoy} and loses authority on revocation`, () => {
    const docs = Array.from({ length: 8 }, (_, i) => evidence("resume", "resume:" + i, "开发", `熟练掌握 ${decoy} 开发${i}。`));
    const exact = evidence("resume", "resume:exact", "开发", `在中国团队使用 ${skill}。负责开发企业应用，维护订单模块；负责业务数据分析、需求调研、开发、编写单元测试和集成测试。`);
    const query = `${skill} 开发`;
    const result = searchAuthorizedEvidence([...docs, exact], query);
    assert.equal(result.policy, "sqlite-fts5-int8-rrf");
    assert.equal(result.selected[0]?.evidence.id, exact.id);
    exact.revokedSource = true;
    for (const corpus of [[...docs, exact], [exact, docs[0]!]]) {
      const filtered = searchAuthorizedEvidence(corpus, query);
      assert.ok(filtered.selected.every(hit => hit.evidence.id !== exact.id));
      assert.equal(filtered.totalPassages, corpus.length - 1);
    }
  });
}
