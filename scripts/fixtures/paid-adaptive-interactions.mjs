import assert from "node:assert/strict";
import { until } from "./agent-os-p0-runtime.mjs";

export const introduction = "帮我准备一下英文自我介绍和英语口语，书面语的突击训练";
const vote = "给我做一个中文的现场投票微应用。甲、乙两个方案各有一个加票按钮，分别标为“投甲”“投乙”，独立分两行显示甲乙的累计票数，初始都是 0。再放一个“清零”按钮让两个票数同时归零。需要能连续点击的自定义界面。";
const revision = "最后一票是误点。请根据刚才的操作记录，给最后点击的那个选项加一个单独撤一票的按钮，最低为零。保留现有按钮和当前票数，仍分两行显示。";
const cards = (page, type) => page.locator('[data-adaptive-status="committed"][data-adaptive-type="' + type + '"]');
const accepted = async (node, label) => {
  const line = (await node.locator(".bm-iui-text").allInnerTexts()).find(text => text.includes(label) && /\d/u.test(text));
  return Number(line?.match(/-?\d+/u)?.[0]);
};

async function show(locator, shot, name) {
  await locator.waitFor();
  await locator.scrollIntoViewIfNeeded();
  await shot(name);
}

export async function verifyVoting({ page, send, report, shot, step, button }) {
  const first = await send("app", vote);
  assert(first.types.includes("app"));
  const before = cards(page, "app").first();
  const original = before.locator(".bm-iui-body").first();
  const states = report.voteStates = [];
  async function count(body, a, b, action) {
    await until(async () => await accepted(body, "甲") === a && await accepted(body, "乙") === b, "counters " + a + "/" + b, 6500);
    states.push({ action, a, b });
  }
  async function press(body, label, a, b) {
    await button(body, label).click();
    await count(body, a, b, label);
  }
  await count(original, 0, 0, "initial");
  await show(original, shot, "votes-before");
  await press(original, "投甲", 1, 0);
  await press(original, "投甲", 2, 0);
  await press(original, "投乙", 2, 1);
  const trigger = before.locator("button[data-adaptive-feedback]");
  await until(async () => (await trigger.innerText()).includes("3 次操作"), "three accepted operations");
  await show(original, shot, "votes-after");
  await trigger.click();
  await before.getByLabel("调整要求").fill(revision);
  await before.locator("summary").filter({ hasText: "查看将分享的操作数据" }).click();
  const preview = await before.locator('pre[aria-label="将分享的操作数据"]').innerText();
  const data = report.feedback = JSON.parse(preview);
  assert.equal(data.type, "app");
  assert.equal(data.changes, 3);
  assert.equal(data.button, "投乙");
  assert.deepEqual(data.metrics.map(m => m.value), [2,1]);
  const submit = before.locator("button[data-send-feedback]");
  await show(submit, shot, "votes-reviewed");
  assert.equal(report.cases.length, 1);
  step("three accepted actions, latest button and counters reviewed before dispatch");

  // Do not name the chosen option or either value in the natural-language request.
  const next = await send("app-adjust", revision + "\n\n[UI feedback]\n" + preview, {
    activate: () => submit.click(), previous: first,
  });
  assert(next.types.includes("app"));
  assert.equal(await cards(page, "app").count(), 2);
  const after = cards(page, "app").last();
  const revised = after.locator(".bm-iui-body").first();
  await count(revised, 2, 1, "revised initial");
  await show(revised, shot, "votes-revised");
  const labels = report.revisedButtons = await revised.getByRole("button").allInnerTexts();
  const additions = labels.filter(label => !["投甲", "投乙", "清零"].includes(label));
  assert.equal(additions.length, 1, "One independent undo button expected");
  const undo = additions[0];
  await press(revised, undo, 2, 0);
  await show(revised, shot, "votes-undo");
  await press(revised, undo, 2, 0);
  await press(revised, "投甲", 3, 0);
  await press(revised, "投乙", 3, 1);
  await press(revised, "清零", 0, 0);
  await show(revised, shot, "votes-reset");
  await button(page, "查看上一版").click();
  const previous = before.locator("xpath=ancestor::article[1]");
  await until(() => previous.evaluate(article => document.activeElement === article), "previous version focused");
  assert.equal(await previous.getAttribute("data-adaptive-task"), first.taskId);
  await count(original, 2, 1, "previous after revised reset");
  await shot("votes-previous");
  step("same task revised, last action undone, floor and reset checked, previous version compared");

  // Give the Agent only the review panel's built-in request this time.
  await press(revised, "投乙", 0, 1);
  await press(revised, "投乙", 0, 2);
  await press(revised, "投甲", 1, 2);
  await after.locator("button[data-adaptive-feedback]").click();
  const empty = after.getByLabel("调整要求");
  assert.equal(await empty.inputValue(), "");
  const fallback = await empty.getAttribute("placeholder");
  assert(fallback);
  await after.locator("summary").filter({ hasText: "查看将分享的操作数据" }).click();
  const reviewed = await after.locator('pre[aria-label="将分享的操作数据"]').innerText();
  const latest = report.defaultFeedback = JSON.parse(reviewed);
  assert.equal(latest.button, "投甲");
  assert.equal(latest.changes, 8);
  assert.deepEqual(latest.metrics.map(m => m.value), [1,2]);
  const generate = after.locator("button[data-send-feedback]");
  await show(generate, shot, "votes-default-feedback");
  const auto = await send("app-auto", fallback + "\n\n[UI feedback]\n" + reviewed, {
    activate: () => generate.click(), previous: next,
  });
  assert(auto.types.includes("app"));
  await until(async () => await cards(page, "app").count() === 3, "three versions");
  const generated = cards(page, "app").last().locator(".bm-iui-body").first();
  await show(generated, shot, "votes-auto");
  report.autoRevision = {
    labels: await generated.getByRole("button").allInnerTexts(),
    text: await generated.locator(".bm-iui-text").allInnerTexts(),
  };
  await count(generated, 1, 2, "default revision initial");
  const cast = report.autoRevision.labels.find(label => label.includes("甲") && !/撤|减|退|-/.test(label));
  assert(cast, "No vote for option A");
  await press(generated, cast, 2, 2);
  await show(generated, shot, "votes-auto-updated");
  step("third version generated from default request, resulting controls and counts observed");
}

export async function verifyGrowth({ page, send, report, shot, step, button, composer }) {
  const first = await send("intro", introduction);
  assert(first.types.includes("speech") && first.types.includes("draft") && first.goal);
  const speech = cards(page, "speech").first();
  await show(speech, shot, "speech");
  const draft = cards(page, "draft").first();
  const input = draft.locator("textarea.bm-iui-textarea").first();
  await input.fill("The test failed. I will check the logs.");
  await draft.getByText(/8 词/).first().waitFor();
  await show(input, shot, "writing");

  const goal = cards(page, "goal").first();
  const writes = report.plans;
  await show(button(goal, "加入成长计划"), shot, "goal-before");
  assert.equal(writes.length, 0);
  await button(goal, "加入成长计划").click();
  await button(goal, "记录完成一次").click();
  await goal.getByText("本次已记录").first().waitFor();
  await until(() => writes.length === 2, "goal created and progress recorded");
  assert.equal(writes[1].completed, 1);
  await button(goal, "调整下一步").click();
  const feedback = goal.getByLabel("这次感受");
  const date = goal.getByLabel("建议复习日");
  await feedback.selectOption("easy");
  const easy = await date.inputValue();
  await show(feedback, shot, "goal-easy");
  await feedback.selectOption("hard");
  await goal.getByLabel("单次可用分钟").fill("12");
  const hard = await date.inputValue();
  const minutes = Number(await goal.getByLabel("复习分钟").inputValue());
  report.difficulty = { easy, hard, preferred: 12, minutes };
  assert(easy > hard && minutes >= 5 && minutes <= 12);
  const confirm = button(goal, "确认调整");
  await show(confirm, shot, "goal-hard-review");
  assert.equal(writes.length, 2);
  await confirm.click();
  await until(() => writes.length === 3, "adjusted goal");
  assert.equal(writes[2].source, "local");
  assert.deepEqual(writes[2].reviews, [{ dueDate: hard, minutes }]);
  await goal.locator(".bm-goal-history summary").click();
  await show(goal.locator(".bm-goal-history"), shot, "goal-local");
  step("progress recorded, hard/easy and available time compared, one adjustment confirmed");

  await page.getByTestId("agent-companion-new-chat").click();
  await page.locator(".agent-companion-chat-thread article").first().waitFor({ state: "detached" });
  const share = page.locator(".agent-companion-resume-share[aria-pressed]").first();
  if (await share.getAttribute("aria-pressed") === "true") await share.click();
  const picker = page.locator(".agent-companion-chat-empty .bm-growth-goal").first();
  await picker.getByRole("button", { name: /^继续成长/u }).click();
  const stage = button(picker, "起草继续请求");
  await show(stage, shot, "goal-new-chat");
  if (await composer.inputValue()) {
    assert.equal(await composer.inputValue(), introduction);
    await composer.clear();
  }
  await stage.click();
  await until(async () => (await composer.inputValue()).includes("[Goal feedback]"), "new chat goal draft");
  const prompt = await composer.inputValue();
  const data = JSON.parse(prompt.split("\n\n[Goal feedback]\n")[1]);
  assert.equal(data.revision, writes[2].revision);
  assert.equal(data.feedback, "hard");
  assert.equal(data.progress, "1/" + first.goal.target);
  assert.equal(data.preferredMinutes, 12);
  assert.equal(data.next, writes[2].milestone);
  assert.equal(data.title, first.goal.title);
  assert.equal(data.objective, first.goal.objective);
  await shot("goal-feedback-reviewed");
  assert.equal(writes.length, 3);
  const revised = await send("goal-adjust", prompt, { activate: () => composer.press("Enter") });
  assert.notEqual(revised.taskId, first.taskId);
  assert.equal(revised.goal?.title, first.goal.title);
  assert.equal(revised.goal?.objective, first.goal.objective);
  assert.notEqual(revised.goal.next, data.next);
  await button(goal, "查看 Agent 建议").click();
  assert.equal(await goal.getByLabel("调整后的下一步").inputValue(), revised.goal.next);
  await show(confirm, shot, "goal-agent-review");
  assert.equal(writes.length, 3, "proposal must not write until confirmed");
  await confirm.click();
  await goal.getByText("已采纳本次调整").waitFor();
  await until(() => writes.length === 4, "Agent adjustment confirmed");
  assert.deepEqual(writes.map(w => w.kind), ["create", "record_evidence", "adjust_growth", "adjust_growth"]);
  assert(writes.every(w => w.planId === writes[0].planId && w.http >= 200 && w.http < 300));
  assert.equal(writes[3].source, "agent");
  assert.equal(writes[3].completed, 1);
  assert.equal(writes[3].history, 2);
  assert.equal(writes[3].reviews.length, 1);
  assert.equal(writes[3].milestone, revised.goal.next);
  await goal.locator(".bm-goal-history summary").click();
  await show(goal.locator(".bm-goal-history"), shot, "goal-agent-applied");
  step("different chat, same plan, confirmed Agent suggestion, two history records and one pending review");
}
