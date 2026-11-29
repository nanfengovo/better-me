import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { JOB_SEARCH_PREVIEW_LIMITS, evaluateJobSearchRow, type JobSearchRule, type JobSearchInputRow } from "@better-me/opportunities";
import { previewJobSearchRules, verifiedJobSearchPreview } from "../src/job-search/preview.js";
import { createAgentServer } from "../src/server.js";
import { registerTestIdentity } from "./fixtures/identity.js";

const travel: JobSearchRule = { id: "travel", label: "出差", mode: "exclude", match: ["出差", "travel"], exempt: ["偶尔出差"] };
const role: JobSearchRule = { id: "role", label: "C# 开发", mode: "prefer", match: ["C#"], exempt: [] };
const remote: JobSearchRule = { id: "remote", label: "远程办公", mode: "require", match: ["远程办公", "remote"], exempt: ["office only"] };

test("real QuickJS agrees with the watch evaluator and preserves original evidence for hard conflicts, unknowns and exceptions", async () => {
  const rows: JobSearchInputRow[] = [
    { id: "no", title: "C# 工程师", description: "无需出差。可远程办公。" },
    { id: "yes", title: "C# 工程师", description: "需要长期出差。可远程办公。" },
    { id: "both", title: "C# 工程师", description: "入职不用出差。交付阶段必须出差，可远程办公。" },
    { id: "missing", title: "C# 工程师", description: "远程办公。" },
    { id: "exception", title: "C# 工程师", description: "偶尔出差。可远程办公。" },
    { id: "exception-elsewhere", title: "C# 工程师", description: "试用期偶尔出差。后期每周出差，可远程办公。" },
    { id: "conditional", title: "C# 工程师", description: "可能需要出差。可远程办公。" },
    { id: "office", title: "C# Engineer", description: "No travel. Remote is not offered." },
    { id: "clear", title: "C# Engineer", description: "No travel; open to remote." },
    { id: "prefix", title: "C#Sharp", description: "No travel; remote." },
  ];
  const rules = [travel, role, remote];
  const result = await previewJobSearchRules({ rows, rules });
  assert.deepEqual(result.rows, rows.map(row => evaluateJobSearchRow(row, rules)));
  assert.deepEqual(result.rows.map(row => row.tier), ["priority", "conflict", "review", "review", "priority", "review", "review", "conflict", "priority", "review"]);
  const contradictory = result.rows.find(row => row.id === "both")!;
  assert.deepEqual(contradictory.evidence.filter(item => item.ruleId === "travel").map(item => item.quote).sort(), ["入职不用出差", "交付阶段必须出差"].sort());
  assert.equal(result.rows.find(row => row.id === "missing")!.evidence.some(item => item.ruleId === travel.id), false);
});

test("specific opposite phrases, modifiers and qualifications keep their local meaning", async () => {
  const noTravel: JobSearchRule = { ...travel, mode: "require", match: ["不需要出差", "无需出差"], exempt: ["需要出差"] };
  const row = { id: "x", title: "测试", description: "该岗位不需要出差" };
  assert.equal((await previewJobSearchRules({ rows: [row], rules: [noTravel] })).rows[0]?.tier, "priority");
  const descriptions = ["无需频繁出差", "We don't require travel.", "不接受出差者勿投", "是否需要出差", "No travel. Travel required."];
  const rows = descriptions.map((description, i) => ({ ...row, id: String(i), description }));
  assert.deepEqual((await previewJobSearchRules({ rows, rules: [travel] })).rows.map(candidate => candidate.tier),
    ["priority", "priority", "review", "review", "review"]);
});

test("remote work requirements use work conditions rather than product descriptions", async () => {
  const rule = { ...remote, match: ["远程办公", "远程工作", "全远程", "fully remote"], exempt: ["不支持远程", "不可远程", "不接受远程"] };
  const examples = [
    { description: "负责远程办公软件的研发。", tier: "review" },
    { description: "开发面向远程办公的产品。", tier: "review" },
    { description: "Develop software for fully remote work.", tier: "review" },
    { description: "本岗位支持远程办公。", tier: "priority", quote: "本岗位支持远程办公" },
    { description: "工作方式：全远程。", tier: "priority", quote: "工作方式：全远程" },
    { description: "This role is fully remote.", tier: "priority", quote: "This role is fully remote" },
    { description: "本岗位不可远程。", tier: "conflict", quote: "本岗位不可远程" },
    { description: "负责远程办公软件研发。本岗位不支持远程办公。", tier: "conflict", quote: "本岗位不支持远程办公" },
    { description: "远程办公：不支持", tier: "conflict", quote: "远程办公：不支持" },
    { description: "是否支持远程办公：否", tier: "conflict", quote: "是否支持远程办公：否" },
    { description: "远程工作：否", tier: "conflict", quote: "远程工作：否" },
    { description: "目前不支持远程", tier: "conflict", quote: "目前不支持远程" },
    { description: "团队不接受远程", tier: "conflict", quote: "团队不接受远程" },
    { description: "研发和交付办公产品，远程办公，视频会议与协作", tier: "review" },
    { description: "研发和交付办公产品，可远程办公", tier: "priority", quote: "可远程办公" },
    { description: "研发和交付办公产品，工作方式：远程办公", tier: "priority", quote: "工作方式：远程办公" },
    { description: "是否支持远程办公：是", tier: "priority", quote: "是否支持远程办公：是" },
    { description: "是否支持远程办公？", tier: "review", quote: "是否支持远程办公" },
    { description: "研发与测试", title: "远程办公SaaS产品研发", tier: "review" },
    { description: "远程办公。", tier: "priority", quote: "远程办公" },
  ] as const;
  const rows = examples.map(({ description, ...example }, i) => ({ id: String(i), title: "title" in example ? example.title : "软件工程师", description }));
  const result = await previewJobSearchRules({ rows, rules: [rule] });
  assert.deepEqual(result.rows, rows.map(row => evaluateJobSearchRow(row, [rule])));
  assert.deepEqual(result.rows, examples.map((example, i) => ({
    id: String(i), tier: example.tier, evidence: "quote" in example ? [{ ruleId: rule.id, quote: example.quote }] : [],
  })));
});

test("terms remain literal data, keep punctuation intact and return every row even when no rules apply", async () => {
  const literal = "C++";
  const rows = [{ id: "__proto__", title: literal, description: 'function() { throw Error("x") }' }];
  const rules = [{ ...role, match: [literal, "[a-z]*", "${ process.env }"] }];
  assert.deepEqual((await previewJobSearchRules({ rows, rules })).rows, [{ id: "__proto__", tier: "priority", evidence: [{ ruleId: role.id, quote: literal }] }]);
  assert.deepEqual((await previewJobSearchRules({ rows, rules: [] })).rows, [{ id: "__proto__", tier: "review", evidence: [] }]);
  assert.deepEqual((await previewJobSearchRules({ rows: [], rules })).rows, []);
});

test("the host rejects changed row order, absent IDs, invalid rule IDs and quotes borrowed from other rows", () => {
  const input = { rules: [role], rows: [{ id: "a", title: "C#", description: "" }, { id: "b", title: "Java", description: "" }] };
  const result = input.rows.map(row => evaluateJobSearchRow(row, input.rules));
  const verify = (rows: unknown[]) => verifiedJobSearchPreview(input, { rows });
  assert.deepEqual(verify(result), { rows: result });
  assert.throws(() => verify(result.slice(1)));
  assert.throws(() => verify([...result].reverse()));
  assert.throws(() => verify([result[0], { ...result[1], evidence: [{ ruleId: "role", quote: "C#" }] }]));
  assert.throws(() => verify([{ ...result[0], evidence: [{ ruleId: "invented", quote: "C#" }] }, result[1]]));
  assert.throws(() => verify([{ ...result[0], tier: "conflict", evidence: [] }, result[1]]));
});

test("HTTP preview requires the matching session, accepts bounded literal rules, rejects source code and oversized requests", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-job-preview-"));
  const token = "job-preview-fixture-token";
  const server = createAgentServer({ host: "127.0.0.1", port: 0, authToken: token, allowedOrigins: [],
    identityDirectory: path.join(directory, "identity"), runsDirectory: path.join(directory, "runs"),
    checkpointer: new MemorySaver() as never, runtimeDefinitions: [] });
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (body: string, headers: Record<string, string> = {}) => fetch(origin + "/api/v1/agent/job-search/preview", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers }, body,
    });
    const command = { rows: [{ id: "1", title: "Software", description: "long term travel required" }], rules: [travel] };
    const encoded = JSON.stringify(command);
    assert.equal((await post(encoded)).status, 401);
    const identity = await registerTestIdentity(origin, token, "preview-fixture");
    assert.equal((await post(encoded, { ...identity.headers, "X-BetterMe-Owner": "wrong" })).status, 409);
    assert.equal((await post(encoded, { ...identity.headers, Origin: "https://foreign.example" })).status, 403);
    const ok = await post(encoded, identity.headers);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).rows[0].tier, "conflict");
    for (const invalid of [
      "{", JSON.stringify({ ...command, source: "() => []" }),
      JSON.stringify({ ...command, rules: [travel, travel] }),
      JSON.stringify({ ...command, rows: [...command.rows, ...command.rows] }),
      JSON.stringify({ ...command, rules: [{ ...travel, match: ["   "] }] }),
      JSON.stringify({ ...command, rows: [{ ...command.rows[0], description: "a".repeat(JOB_SEARCH_PREVIEW_LIMITS.descriptionLength + 1) }] }),
    ]) assert.equal((await post(invalid, identity.headers)).status, 400);
    assert.equal((await post("x".repeat(JOB_SEARCH_PREVIEW_LIMITS.bodyBytes + 1), identity.headers)).status, 413);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
