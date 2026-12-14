import assert from "node:assert/strict";
import test from "node:test";
import { activatePrincipal } from "../src/lib/identity";
import { RecoveryMessageSchema } from "../src/lib/advisor-recovery";
import { executePhoneJobSearch, phoneJobCriteria, phoneJobRequest, routeJobSearch } from "../src/lib/phone-job-search";
import { chatMessagesForRequest, type ChatMessage } from "../src/services/agent-client";

const zh = (text: string) => text;
const prompt = "帮我在 BOSS 直聘上找上海的 C#、.NET 岗位，月薪 25K 以上，找到 30 个合适的通知我。";
const user: ChatMessage = { role: "user", id: "phone-chat-test", content: prompt };
const previous: ChatMessage = { role: "assistant", id: "mobile", content: "查岗已暂停", phoneCollectionSessionId: "phone-collect-same" };

async function criteriaFor(text: string) {
  const command = routeJobSearch(text, true);
  assert.ok(command && command !== "website" && command.action === "start");
  return phoneJobCriteria(command.query, zh);
}

test("direct instruction compiles to one bounded, review-only iPhone search without a model", async () => {
  const criteria = await criteriaFor(prompt);
  assert.deepEqual(phoneJobRequest(criteria, "message-1", { city: "北京", minMonthlyCny: 10000 }), {
    platform: "boss", deviceType: "ios-continuity", requestId: "message-1",
    keyword: "C# .NET", city: "上海", minMonthlyCny: 25000, maxJobs: 30,
    autoRun: true, autoNavigate: true, openDetail: false, visionConsent: false,
  });
  const partial = await criteriaFor("用我的 iPhone 在 BOSS 直聘上找 8 个深圳 Java 后端岗位");
  const request = phoneJobRequest(partial, "message-2", { city: "北京", minMonthlyCny: 10000 });
  assert.equal(request.keyword, "Java 后端");
  assert.equal(request.city, "深圳");
  assert.equal(request.maxJobs, 8);
  assert.equal(request.minMonthlyCny, 10000);
  const any = await criteriaFor("帮我在 BOSS 上找全栈岗位，全国，薪资不限。");
  const all = phoneJobRequest(any, "message-3", { city: "北京", minMonthlyCny: 10000 });
  assert.equal(all.city, undefined);
  assert.equal(all.minMonthlyCny, undefined);
  assert.deepEqual(await criteriaFor(prompt + "测试岗位别导入正式岗位库。"), criteria);
});

test("discussions, quotes, generated next steps and negations cannot start or redirect a phone job search", () => {
  for (const text of [
    "帮我介绍一下 BOSS 直聘", "别在 BOSS 直聘找 .NET 岗位", "在 BOSS 直聘上找工作有什么技巧？",
    "我已经在 BOSS 上找到了岗位", "请帮我改一份 BOSS 直聘的求职简历",
    "以下是我的澄清回答：\n1. " + prompt, "“" + prompt + "”", "假如我让你在手机找工作，你会怎么做？",
    "用 iPhone 在 BOSS 直聘找 Java 岗位并自动投递", "帮我在 BOSS 直聘找职位然后给 HR 发消息",
    "请在电脑上打开 BOSS 直聘并给我演示找岗位", "查看原来的 .NET 岗位有哪些技术要求？",
  ]) assert.equal(routeJobSearch(text, true), undefined, text);
  assert.equal(routeJobSearch(prompt, false), undefined);
  assert.equal(routeJobSearch("继续刚才没完成的查岗", false), undefined);
  assert.equal(routeJobSearch("帮我找上海的全栈工程师岗位", true), "website");
  assert.deepEqual(routeJobSearch("继续刚才没完成的查岗", true), { action: "resume" });
  assert.deepEqual(routeJobSearch("暂停手机查岗", true), { action: "pause" });
  assert.deepEqual(routeJobSearch("停止本轮查岗", true), { action: "stop" });
  assert.deepEqual(routeJobSearch("打开这轮查岗结果", true), { action: "review" });
  assert.equal(routeJobSearch("查看本轮结果", true), undefined);
  assert.deepEqual(routeJobSearch("查看本轮结果", true, [previous]), { action: "review" });
});

test("ambiguous conditions never silently become broader searches", async () => {
  for (const condition of ["月薪20K到30K", "年薪30万", "月薪25K以下", "月薪不超过10K", "目标101个", "目标0条", "必须双休", "北京或深圳"]) {
    await assert.rejects(criteriaFor("在 BOSS 直聘找上海软件开发岗位，" + condition));
  }
});

test("chat recovery preserves the phone receipt locally and omits it from later model messages", () => {
  assert.deepEqual(RecoveryMessageSchema.parse(previous), previous);
  const [sent] = chatMessagesForRequest([previous]);
  assert.equal(Object.hasOwn(sent!, "phoneCollectionSessionId"), false);
});

test("a control never targets the latest device session or a mismatch in the original thread", async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return Response.json({ session: { sessionId: "phone-collect-other", status: "paused_for_human" } });
  });
  const signal = new AbortController().signal;
  await assert.rejects(executePhoneJobSearch({ action: "resume" }, user, [], signal, zh), /原对话/);
  assert.deepEqual(requests, []);
  await assert.rejects(executePhoneJobSearch({ action: "resume" }, user, [previous], signal, zh), /当前账号/);
  assert.equal(requests.length, 1);
  assert.match(requests[0]!, /status\?sessionId=phone-collect-same$/u);
});

test("manual retry reconciles a lost start receipt and a later intentional search gets its own request", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /collect\/start$/u);
    calls.push(JSON.parse(String(init.body)).requestId);
    return Response.json({ session: { status: "running", sessionId: "phone-collect-qa", platform: "boss", maxJobs: 30 } });
  });
  const action = routeJobSearch(prompt, true);
  assert.ok(action && action !== "website");
  const failed: ChatMessage = { role: "assistant", id: "msg-err-1", content: "timeout" };
  const retry = { ...user, id: "phone-chat-retry" };
  const signal = new AbortController().signal;
  const receipt = await executePhoneJobSearch(action, retry, [user, failed], signal, zh);
  assert.equal(receipt.phoneCollectionSessionId, "phone-collect-qa");
  await executePhoneJobSearch(action, { ...user, id: "phone-chat-new" }, [user, failed, retry, receipt], signal, zh);
  assert.deepEqual(calls, [user.id, "phone-chat-new"]);
});

test("switching owner during preference retrieval cancels the pending start", async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    activatePrincipal(undefined);
    return Response.json({ revision: 0, fact: null });
  });
  const signal = new AbortController().signal;
  await assert.rejects(executePhoneJobSearch({ action: "start", query: "Java开发岗位" }, user, [], signal, zh));
  assert.equal(requests.length, 1);
  assert.match(requests[0]!, /search-preference$/u);
});
