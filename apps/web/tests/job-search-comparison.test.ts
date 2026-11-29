import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { activatePrincipal } from "../src/lib/identity";
import type { JobSearchModelSelection } from "../src/lib/job-search-intent";
import { defaultFreeChatTaskClient } from "../src/services/free-chat-task-client";
import { runJobSearchComparison as compare } from "../src/services/job-search-comparison";

const ownerId = "00000000-0000-4000-8000-000000000024";
const otherId = "00000000-0000-4000-8000-000000000025";
const login = (id: string) => activatePrincipal({ id, username: "test-user", displayName: "Test" });
beforeEach(() => login(ownerId)); afterEach(() => activatePrincipal(undefined));
const model: JobSearchModelSelection = { runtime: { kind: "native", runtimeId: "fixture" }, preferredRuntimeId: "fixture", workspaceKey: "compare-test", rootScopeKey: "career-workspace" };
const rows = [{ id: "internal-1001", title: "第一个合成岗位", description: "工作内容保密测试材料 A" }, { id: "internal-1002", title: "另一合成岗位", description: "明确安排轮岗培养。" }];
const order = { rows: [{ id: rows[1]!.id, evidence: ["轮岗培养"] }, { id: rows[0]!.id, evidence: [] }] };
const source = '(rows) => ({ rows: rows.map(({id,description}) => ({id,evidence:description.includes("轮岗培养")?["轮岗培养"]:[]})).sort((a,b)=>b.evidence.length-a.evidence.length) })';
const signal = () => new AbortController().signal;

test("the selected model gets only the instruction and synthetic example; the authenticated local Host gets source and the frozen batch", async t => {
  const requests: string[] = [];
  t.mock.method(defaultFreeChatTaskClient, "send", async (input: Parameters<typeof defaultFreeChatTaskClient.send>[0]) => {
    requests.push(input.messages[0]!.id);
    assert.equal(input.responseContract, "job_search_comparison_v1"); assert.equal(input.runtime, model.runtime); assert.equal(input.rootScopeKey, model.rootScopeKey);
    assert.equal(input.preferredRuntimeId, "fixture"); assert.equal(input.context, undefined);
    assert.match(input.messages[0]!.content, /helpers\.rankByTerms/); assert.match(input.messages[0]!.content, /按培养机会排序/); assert.match(input.messages[0]!.content, /sample1/);
    for (const row of rows) for (const field of Object.values(row)) assert.ok(!input.messages[0]!.content.includes(field));
    return { content: JSON.stringify({ source }) };
  });
  const post = t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.match(path, /\/api\/v1\/agent\/job-search\/compare$/); assert.equal(init.method, "POST");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-BetterMe-Owner"), ownerId); assert.match(headers.get("Authorization")!, /^Bearer /);
    assert.equal(init.credentials, "include");
    assert.deepEqual(JSON.parse(String(init.body)), { source, rows });
    return Response.json(order);
  });
  assert.deepEqual(await compare("按培养机会排序", rows, model, signal()), order);
  assert.deepEqual(await compare("按培养机会排序", rows, model, signal()), order);
  assert.equal(requests[0], requests[1], "reconciliation uses the original model message ID");
  assert.equal(post.mock.callCount(), 2);
});

test("empty, duplicate, or overlong input never incurs model usage", async t => {
  const send = t.mock.method(defaultFreeChatTaskClient, "send", () => assert.fail());
  await assert.rejects(compare("比较", [], model, signal()), /这批岗位/);
  await assert.rejects(compare("比较", [rows[0]!, rows[0]!], model, signal()), /这批岗位/);
  await assert.rejects(compare(" ", rows, model, signal()), /4000/);
  assert.equal(send.mock.callCount(), 0);
});

test("invalid model output and cancellation or runtime/identity changes between generation and execution never reach the sandbox", async t => {
  let reply = "收到", afterGeneration = () => {};
  t.mock.method(defaultFreeChatTaskClient, "send", async () => { afterGeneration(); return { content: reply }; });
  const post = t.mock.method(globalThis, "fetch", () => assert.fail("must not execute"));
  await assert.rejects(compare("比较", rows, model, signal()), /未返回/);
  reply = JSON.stringify({ source });
  const controller = new AbortController(); afterGeneration = () => controller.abort();
  await assert.rejects(compare("比较", rows, model, controller.signal), { name: "AbortError" });
  let selected = true; afterGeneration = () => { selected = false; };
  await assert.rejects(compare("比较", rows, { ...model, assertSelected: () => { if (!selected) throw new Error("模型已切换"); } }, signal()), /模型已切换/);
  afterGeneration = () => login(otherId);
  await assert.rejects(compare("比较", rows, model, signal()), { name: "IdentityBoundaryError" });
  assert.equal(post.mock.callCount(), 0);
});

test("rejects a fabricated, cross-row or mismatched sandbox receipt", async t => {
  t.mock.method(defaultFreeChatTaskClient, "send", async () => ({ content: JSON.stringify({ source }) }));
  const receipts: unknown[] = [
    { rows: [{ id: rows[0]!.id, evidence: ["轮岗培养"] }, { id: rows[1]!.id, evidence: [] }] },
    { rows: [{ id: "unrelated", evidence: [] }, { id: rows[1]!.id, evidence: [] }] },
    { rows: [order.rows[0], order.rows[0]] },
    { rows: [order.rows[0]] },
    { rows: [{ id: rows[0]!.id, evidence: [" "] }, order.rows[0]] },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json(receipts.shift()));
  for (const _ of [...receipts]) await assert.rejects(compare("比较", rows, model, signal()), /无法与原文核对/);
});

test("late sandbox completion after cancellation cannot replace the earlier display", async t => {
  const controller = new AbortController();
  t.mock.method(defaultFreeChatTaskClient, "send", async () => ({ content: JSON.stringify({ source }) }));
  t.mock.method(globalThis, "fetch", async () => { controller.abort(); return Response.json(order); });
  await assert.rejects(compare("比较", rows, model, controller.signal), { name: "AbortError" });
});
