import assert from "node:assert/strict";
import test from "node:test";
import { interpretJobSearchTurn as turn, isJobSearchRequest, JobSearchIntentSchema, type JobSearchIntent } from "../src/lib/job-search-intent";
import { defaultFreeChatTaskClient } from "../src/services/free-chat-task-client";
import { evaluateJobSearchRow } from "@better-me/opportunities";

const empty: JobSearchIntent = { role: "", region: "", skills: [], rules: [] };
const modes = (intent: JobSearchIntent) => intent.rules.map(rule => [rule.mode, rule.label]);
test("only action-oriented sourcing or drafting enters a job search conversation", () => {
  for (const s of ["帮我找上海的产品经理岗位", "先通过对话构建岗位需求再去采集", "先拟需求，上海的后端工程师", "先帮我拟一版上海后端研发的需求", "找工作", "find me design jobs"]) assert.equal(isJobSearchRequest(s), true, s);
  for (const s of ["怎么找上海的产品经理岗位", "帮我针对这个岗位优化简历", "想找工作，简历应该怎么写", "找一份适合这个岗位的简历模板", "帮我找一个岗位练习面试", "我以前做 C#，现在想转管理", "停止岗位采集", "我负责岗位的职位管理模块"]) assert.equal(isJobSearchRequest(s), false, s);
});

test("a pasted clarification reply keeps its career-planning context", () => {
  const reply = "以下是我的澄清回答：\n1. 请为未来 3 个月的求职确定一个主攻方向和一个备选方向。：主攻全栈，备选 AI 应用开发";
  assert.equal(isJobSearchRequest(reply), false);
  assert.equal(isJobSearchRequest("请按以下条件找全栈工程师岗位"), true);
});

test("answering a question about a job search does not ask the assistant to start one", () => {
  for (const reply of [
    "合同到期日、是否已开始寻找新机会 12月31。是",
    "是否已经开始找工作？是，预计下月到岗。",
    "找工作了吗？是的。",
    "我正在寻找新机会，合同月底到期。",
    "我已经找到工作了",
    "我已经开始岗位搜索了",
    "我想找工作，现在还没开始。",
    "「帮我找工作」是我上一条消息的内容。",
    "不要帮我寻找新的工作机会",
    "先不用搜上海的研发岗位。",
    "我不需要你帮我找工作",
    "Are you starting to look for jobs? Yes.",
    "I use this site to find jobs.",
    "Please don't search for jobs.",
    "How can I find design jobs?",
  ]) assert.equal(isJobSearchRequest(reply), false, reply);
});

test("explicit sourcing requests can follow background information", () => {
  for (const request of [
    "我月底离职，请帮我寻找新的工作机会。",
    "麻烦帮我搜一下上海的开发岗位",
    "能不能帮我找远程的前端职位？",
    "搜索北京的数据分析岗位",
    "请开始岗位采集",
    "我想先聊聊找哪些岗位",
    "I am available next month. Please find me developer jobs.",
    "Could you please search for remote developer jobs?",
    "Please look for design openings",
  ]) assert.equal(isJobSearchRequest(request), true, request);
});

test("draft first or transfer without sharing a resume or prior stack", async () => {
  const draft = await turn("先帮我拟一版上海后端研发的需求，排除长期驻场", undefined);
  assert.equal(draft.question, undefined);
  assert.equal(draft.intent.role, "后端研发");
  assert.equal(draft.intent.region, "上海");
  assert.deepEqual(modes(draft.intent), [["exclude", "长期驻场"]]);
  const changed = await turn("我在北京做 C#，现在想找上海 AI Agent 应用开发岗位，希望少出差，先看看有哪些机会", undefined);
  assert.equal(changed.question, undefined);
  assert.equal(changed.intent.role, "AI Agent 应用开发"); assert.equal(changed.intent.region, "上海");
  assert.deepEqual(changed.intent.skills, []); assert.deepEqual(modes(changed.intent), [["prefer", "少出差"]]);
  assert.equal((await turn("想从 C# 开发转 AI Agent 应用开发", undefined)).intent.role, "AI Agent 应用开发");
  const privateNote = await turn("帮我找上海的产品经理岗位，我叫赵某，手机号是13800000000，邮箱是demo@example.net", undefined);
  assert.equal(privateNote.intent.role, "产品经理"); assert.equal(privateNote.question, undefined);
  assert.doesNotMatch(JSON.stringify(privateNote.intent), /赵某|1380|example/);
});

test("a follow-up edits just the selected public fields and rule while retaining stable IDs", async () => {
  const { intent } = await turn("找北京的供应链经理岗位，必须弹性工作，优先班车，排除轮班", undefined);
  assert.deepEqual(modes(intent), [["require", "弹性工作"], ["prefer", "班车"], ["exclude", "轮班"]]);
  const edited = await turn("城市改为哥本哈根，方向换成采购工程师，把班车从优先改成必须，去掉轮班限制", intent);
  assert.equal(edited.question, undefined); assert.equal(edited.intent.region, "哥本哈根"); assert.equal(edited.intent.role, "采购工程师");
  assert.deepEqual(modes(edited.intent), [["require", "弹性工作"], ["require", "班车"]]);
  assert.equal(edited.intent.rules[1]!.id, intent.rules[1]!.id);
  assert.equal(intent.region, "北京"); assert.equal(intent.rules.length, 3);
  assert.deepEqual(modes((await turn("班车也可以接受", edited.intent)).intent), [["require", "弹性工作"]]);
});

test("only explicit skills become keywords and relaxing stack removes related rules without changing other criteria", async () => {
  const skillOnly = await turn("技术栈：Java、Python", empty);
  assert.equal(skillOnly.question, undefined); assert.deepEqual(skillOnly.intent.skills, ["Java", "Python"]);
  const strict = await turn("必须 Python，排除长期驻场", skillOnly.intent);
  const relaxed = await turn("语言不限，偶尔出差可以接受", strict.intent);
  assert.match(relaxed.question!, /哪类岗位/); assert.deepEqual(relaxed.intent.skills, []);
  assert.deepEqual(modes(relaxed.intent), [["exclude", "长期驻场"], ["prefer", "少出差"]]);
});

test("thresholds and unresolved branches cannot silently disappear or enter recruiter queries", async () => {
  const { intent, question } = await turn("想找杭州的后端工程师岗位，薪资至少30k，必须双休", empty);
  assert.equal(intent.role, "后端工程师"); assert.deepEqual(modes(intent), [["require", "双休"]]);
  assert.match(question!, /薪资至少30k/);
  assert.doesNotMatch(JSON.stringify(intent), /30k/);
  assert.match((await turn("找杭州或上海的后端岗位", empty)).question!, /杭州或上海/);
  assert.match((await turn("先帮我找工作", empty)).question!, /哪类岗位/);
  assert.equal((await turn("查询符合条件的岗位", empty)).intent.role, "");
});

test("introductory wording does not look like a threshold, but quantified bounds still need clarification", async () => {
  const { question } = await turn("以下是我的澄清回答：\n1. 请为未来 3 个月的求职确定一个主攻方向", empty);
  assert.match(question!, /澄清回答/);
  assert.doesNotMatch(question!, /数值门槛/);
  for (const condition of ["年龄35岁以下", "经验三年以上", "本科及以上", "每月出差 2 次及以下"]) {
    const result = await turn("找后端工程师岗位，" + condition, empty);
    assert.match(result.question!, /涉及数值门槛/, condition);
    assert.equal(result.intent.role, "后端工程师");
    assert.deepEqual(result.intent.rules, []);
  }
});

test("low travel and no travel have distinct evidence semantics", async () => {
  const { intent } = await turn("找研发工程师，不接受出差", empty);
  assert.deepEqual(modes(intent), [["require", "无需出差"]]);
  assert.equal(evaluateJobSearchRow({ id: "a", title: "研发工程师", description: "不需要出差" }, intent.rules).tier, "priority");
  assert.equal(evaluateJobSearchRow({ id: "b", title: "研发工程师", description: "偶尔出差" }, intent.rules).tier, "conflict");
  const relaxed = await turn("偶尔出差也可以，但不要长期驻场", intent);
  assert.deepEqual(modes(relaxed.intent), [["prefer", "少出差"], ["exclude", "长期驻场"]]);
  assert.equal(JobSearchIntentSchema.safeParse(relaxed.intent).success, true);
});

test("a complex grounded edit uses only the selected Host runtime and can never replace other rules", async t => {
  const initial = (await turn("找上海的供应链经理，排除轮班", empty)).intent;
  const selection = { workspaceKey: "intent:test", rootScopeKey: "test", runtime: { kind: "chatgpt" as const, profileId: "selected", model: "chosen" } };
  const send = t.mock.method(defaultFreeChatTaskClient, "send", async (input: Parameters<typeof defaultFreeChatTaskClient.send>[0]) => {
    assert.deepEqual(input.runtime, selection.runtime); assert.equal(input.rootScopeKey, "test");
    assert.match(input.messages[0]!.content, /班车接送/);
    return { content: JSON.stringify({ edits: [{ index: 0, op: "require", term: "班车接送" }] }) };
  });
  const done = await turn("班车接送是我的底线", initial, { model: selection });
  assert.equal(send.mock.callCount(), 1); assert.equal(done.question, undefined);
  assert.deepEqual(modes(done.intent), [["exclude", "轮班"], ["require", "班车接送"]]);
  await turn("排除驻场", initial, { model: selection });
  assert.equal(send.mock.callCount(), 1, "bounded literal edits need no model dispatch");
});

test("invalid, omitted, weakened or ungrounded model edits remain unresolved", async t => {
  const selection = { workspaceKey: "intent:test", runtime: { kind: "native" as const, runtimeId: "fixture" } };
  const replies = ["{}", '{"edits":[]}', '{"edits":[{"index":0,"op":"prefer","term":"班车"}]}',
    '{"edits":[{"index":0,"op":"require","term":"国外出差"}]}'];
  t.mock.method(defaultFreeChatTaskClient, "send", async () => ({ content: replies.shift() }));
  for (const _ of [...replies]) {
    const res = await turn("班车是我的底线", { ...empty, role: "采购经理" }, { model: selection });
    assert.match(res.question!, /班车/); assert.equal(res.intent.rules.length, 0);
  }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(turn("班车是我的底线", empty, { model: selection, signal: controller.signal }), { name: "AbortError" });
});

test("the worked conversation can preview the first batch and regrade an occasional onsite exception", async () => {
  const text = "帮我找上海的 AI 应用研发岗，我能接受偶尔出差，但不想长期驻场。技术栈不限，优先看能自己做产品的团队。";
  assert.equal(isJobSearchRequest(text), true);
  const first = await turn(text, undefined);
  assert.equal(first.question, undefined);
  assert.equal(first.intent.role, "AI 应用研发"); assert.equal(first.intent.region, "上海"); assert.deepEqual(first.intent.skills, []);
  assert.deepEqual(modes(first.intent), [["prefer", "少出差"], ["exclude", "长期驻场"], ["prefer", "自研产品"]]);
  const preference = first.intent.rules[2]!;
  assert.ok(preference.match.includes("能自己做产品的团队")); assert.ok(preference.match.includes("自研产品"));
  const candidate = { id: "a", title: "AI 应用研发", description: "自研产品。偶尔驻场。" };
  assert.equal(evaluateJobSearchRow(candidate, first.intent.rules).tier, "review");
  const next = await turn("偶尔驻场也可以，先看看会多出哪些", first.intent);
  assert.equal(next.question, undefined);
  assert.equal(next.intent.role, first.intent.role); assert.equal(next.intent.region, first.intent.region);
  assert.deepEqual(next.intent.skills, first.intent.skills);
  assert.ok(next.intent.rules.find(rule => rule.mode === "exclude" && rule.label === "长期驻场")?.exempt.includes("偶尔驻场"));
  assert.equal(evaluateJobSearchRow(candidate, next.intent.rules).tier, "priority");
  assert.equal(evaluateJobSearchRow({ ...candidate, description: "该岗需要长期驻场" }, next.intent.rules).tier, "conflict");
});

test("indecisive seekers can start with an activity and resume the guided conversation", async () => {
  const text = "我想先聊聊找什么工作，还没想好";
  assert.equal(isJobSearchRequest(text), true);
  const first = await turn(text, undefined);
  assert.match(first.question!, /更喜欢.*分析数据/); assert.deepEqual(first.intent, empty);
  const second = await turn("我喜欢分析数据", first.intent);
  assert.equal(second.question, undefined); assert.equal(second.intent.role, "数据分析");
});

test("a hard zero-travel condition never inherits occasional travel from the low-travel preference", async () => {
  for (const phrase of ["必须不出差", "必须无出差", "绝不出差", "必须零出差", "零出差", "严禁出差", "完全不接受任何出差", "出差零容忍", "不需要出差"]) {
    const parsed = await turn("上海的后端工程师，" + phrase, undefined);
    assert.equal(parsed.question, undefined, phrase);
    assert.deepEqual(modes(parsed.intent), [["require", "无需出差"]], phrase);
    assert.equal(evaluateJobSearchRow({ id: "a", title: "后端工程师", description: "该岗位需偶尔出差" }, parsed.intent.rules).tier, "conflict", phrase);
    assert.equal(evaluateJobSearchRow({ id: "b", title: "后端工程师", description: "该岗位不需要出差" }, parsed.intent.rules).tier, "priority", phrase);
  }
});
