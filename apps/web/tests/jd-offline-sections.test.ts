import assert from "node:assert/strict";
import test from "node:test";
import { startJdMatch } from "../src/services/agent-client";

test("offline JD analysis keeps all inline sections and discards URL-only lines", async () => {
  const result = await startJdMatch({
    threadId: "offline-jd", allowedProfileEntryIds: [],
    rawJd: " 岗位职责：交付库存接口；岗位要求：独立设计数据库。加分项：PostgreSQL\r\nhttps://example.invalid/no-evidence",
    llmConfig: { provider: "openai-compatible", model: "offline", baseUrl: "https://example.invalid", apiKey: "", temperature: 0 },
  });
  assert.deepEqual(result.structuredJd?.responsibilities, ["交付库存接口"]);
  assert.deepEqual(result.structuredJd?.requirements, ["独立设计数据库"]);
  assert.deepEqual(result.structuredJd?.preferences, ["PostgreSQL"]);
});

test("offline diagnostics reject labels, negative mentions and unsupported years", async () => {
  for (const [key,quote,expected] of [
    ["profile:skills","Kafka","gap"],["claim","未使用 Kafka。","gap"],["claim","有两年 Kafka 运维经验。","gap"],
    ["claim","有六年 Kafka 运维经验。","claimed"],
  ] as const) {
    const result=await startJdMatch({
      threadId:"offline-jd", allowedProfileEntryIds:["claim"], sessionClaims:{[key]:quote},
      rawJd:"任职要求：5 年以上 Kafka 运维经验。",
      llmConfig:{provider:"openai-compatible",model:"offline",baseUrl:"https://example.invalid",apiKey:"",temperature:0},
    });
    assert.equal(result.proposals[0]?.evidenceType,expected,quote);
  }
});
