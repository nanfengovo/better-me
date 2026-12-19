// Run with node --import tsx scripts/verify-job-journey.mjs after building the web app.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { chromium } from "../apps/web/node_modules/playwright-core/index.mjs";
import "../packages/agent-contracts/src/local-chat-context.ts";
import { createAgentServer } from "../apps/agent-host/src/server.ts";
import { allocatePort, createMockOpenAiServer, createStaticAndProxyGateway, findChromeExecutable } from "./verify-golden-flow.mjs";

const requireHost = createRequire(new URL("../apps/agent-host/package.json", import.meta.url));
const requireWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { MemorySaver } = requireHost("@langchain/langgraph");
const stage = process.argv[3] || "v94";
assert.ok(["review", "v94"].includes(stage), "Use review for synthetic inference or v94 for offline preparation");
const output = path.resolve(process.argv[4] || "output/playwright/job-journey-v9");
await mkdir(output, { recursive: true });
const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "betterme-journey-")));
const port = await allocatePort();
const origin = "http://127.0.0.1:" + port;
const fixture = createMockOpenAiServer();
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
const fixtureUrl = "http://127.0.0.1:" + fixture.address().port + "/v1";
const revised = "仅限 Payments · XYZ-42 · 参与支付接口的缓存验证";
let decisions = 0;
const host = createAgentServer({
  port: 0, host: "127.0.0.1", allowedOrigins: [origin], authToken: "better-me-agent-token", pricingSyncEnabled: false,
  identityDirectory: path.join(folder, "accounts"), runsDirectory: path.join(folder, "runs"),
  checkpointer: new MemorySaver(), runtimeDefinitions: [],
  careerTaskReasoner: async () => async (prompt, _signal, phase, _images, _candidate, contract) => {
    decisions++;
    console.log("synthetic model step", phase, contract?.mode);
    if (contract?.mode === "resume_field_plan") {
      assert.equal(contract.fieldIds.length, 1);
      return JSON.stringify({
        kind: "field_plan", questions: [],
        selections: [{ fieldId: contract.fieldIds[0], include: true, reason: "与岗位的缓存验证要求相关" }],
      });
    }
    assert.ok(prompt.includes("XYZ-42"));
    if (contract?.mode === "resume_source_rewrites") {
      assert.equal(contract.fieldIds.length, 1);
      return JSON.stringify({ kind: "source_rewrites", selectedIds: [],
        rewrites: [{ fieldId: contract.fieldIds[0], sentenceIndex: 0, text: revised }] });
    }
    assert.equal(contract?.mode, "resume_sentence_polish");
    return JSON.stringify({ text: revised });
  },
});
await once(host, "listening");
const gateway = createStaticAndProxyGateway(process.argv[2] || "apps/web/dist", "http://127.0.0.1:" + host.address().port);
gateway.listen(port, "127.0.0.1");
await once(gateway, "listening");
let browser, page;
const errors = [];
const checks = [];
const jobA = "Engineer · Payments";
const jobB = "Engineer · Logistics";
const marker = "仅限 Payments · XYZ-42 · 参与支付接口缓存验证";
const button = (name, root = page) => root.getByRole("button", { name, exact: true });
const dialog = () => page.locator("dialog.opportunity-dialog[open]");
const screenshot = name => page.screenshot({ path: path.join(output, (stage === "review" ? "review-" : "") + name + ".png") });
const navigate = async workspace => {
  await page.goto(origin + "/?workspace=" + workspace, { waitUntil: "domcontentloaded" });
  await page.locator(".studio-app").waitFor();
  await page.locator("section.workspace-boot").waitFor({ state: "detached" });
};
async function createJob(title) {
  await button("收藏岗位").first().click();
  const form = dialog();
  await form.getByLabel("公司名称").fill("Northwind Lab");
  await form.getByLabel("岗位名称").fill(title);
  await form.getByLabel("详情来源链接").fill("https://example.invalid/" + (title === jobA ? "payments" : "logistics"));
  await form.getByLabel("岗位正文 / JD").fill(title === jobA ? "Build payment APIs and validate Redis caches." : "Plan warehouse dispatch and shipment routing.");
  await button("保存岗位", form).click();
  await form.getByRole("heading", { name: title, exact: true }).waitFor();
}
async function openJob(title) {
  await page.locator(".opportunity-row-main").filter({ hasText: title }).first().click();
  await dialog().getByRole("heading", { name: title, exact: true }).waitFor();
}
const claim = () => page.getByRole("textbox", { name: /中文要点 1$/ }).first();
const switcher = () => page.getByRole("combobox", { name: "切换简历" });
async function editJob() {
  await button("手动编辑岗位版", dialog()).click();
  await claim().waitFor();
}
async function checkCopies() {
  await createJob(jobA);
  await editJob();
  const original = await claim().inputValue();
  assert.ok(original);
  await claim().fill(marker);
  await claim().blur();
  await page.keyboard.press("ControlOrMeta+s");
  await page.locator("#resume-preview-panel").getByText(marker, { exact: false }).first().waitFor();
  await switcher().click();
  await page.getByRole("option", { name: "我的简历", exact: true }).click();
  await page.waitForFunction(text => !document.querySelector("#resume-preview-panel")?.textContent.includes(text), marker);
  assert.equal(await claim().inputValue(), original);
  await page.keyboard.press("ControlOrMeta+s");
  await navigate("opportunities");
  await openJob(jobA);
  await editJob();
  assert.equal(await claim().inputValue(), marker);
  await switcher().click();
  assert.equal(await page.getByRole("option", { name: /Engineer · Payments/ }).count(), 1);
  await page.keyboard.press("Escape");
  await navigate("opportunities");
  await createJob(jobB);
  await editJob();
  assert.equal(await claim().inputValue(), original);
  await screenshot("v90-isolated-logistics");
  checks.push("A edits isolated from general and B, work copy recovered after reload and repeat click");
}
async function checkDeadline() {
  await navigate("opportunities");
  await openJob(jobA);
  const form = dialog();
  await form.getByRole("textbox", { name: "下一步", exact: true }).fill("回访 Payments · 逾期核查");
  await form.getByLabel(/^跟进时间/).fill("2025-01-01T10:00");
  await button("保存跟进", form).click();
  await button("记录投递", form).first().click();
  const submission = form.locator("[data-submission-form]");
  await submission.getByLabel("实际投递时间").fill("2025-01-02T09:30");
  await submission.getByLabel("投递渠道").fill("官网 · 合成记录");
  assert.match(await submission.getByLabel("投递材料").locator("option:checked").innerText(), /Payments/);
  await button("结果待核实", submission).click();
  await button("核实投递结果", form).click();
  assert.equal(await form.locator("details[data-application-id]").count(), 0);
  assert.equal(await submission.getByLabel("实际投递时间").inputValue(), "2025-01-02T09:30");
  assert.equal(await submission.getByLabel("投递渠道").inputValue(), "官网 · 合成记录");
  await button("确认已投递", submission).click();
  await submission.getByRole("alert").filter({ hasText: "同一文件" }).waitFor();
  assert.equal(await form.locator("details[data-application-id]").count(), 0);
  await submission.getByLabel("确认是当时使用的同一份材料").check();
  await button("确认已投递", submission).click();
  const submitted = form.locator("details[data-application-id]");
  await submitted.waitFor();
  assert.equal(await submitted.count(), 1);
  assert.match(await submitted.innerText(), /2025.*官网.*Payments/);
  assert.equal(await form.getByRole("combobox", { name: "投递阶段", exact: true }).inputValue(), "applied");
  assert.match(await submitted.textContent(), /投递时的 JD 版本不详/);
  checks.push("unknown kept time and channel, newer material required confirmation, JD marked unknown, recorded once");
  await navigate("home");
  await page.getByText(/回访 Payments · 逾期核查/).first().waitFor();
  await screenshot("v90-home");
  checks.push("applied follow-up still visible on home after reopening");
  await page.locator("article[data-kind=job]").filter({ hasText: "回访 Payments · 逾期核查" }).locator(".continuity-inbox-title-btn").first().click();
  await dialog().getByRole("heading", { name: jobA, exact: true }).waitFor();
  await button("记录面试邀约", form).first().click();
  const invite = form.locator("[data-invitation-form]");
  await invite.getByLabel("面试轮次").fill("技术一面 · Payments");
  await invite.getByLabel(/^收到邀约时间/).fill("2025-01-03T11:00");
  await invite.getByLabel("面试时间待定", { exact: true }).check();
  await invite.getByLabel("面试时区").fill("Asia/Shanghai");
  await invite.getByLabel("邀约渠道").fill("邮件");
  await invite.getByLabel("邀约备注").fill("支付幂等与异常恢复");
  await invite.getByLabel(/^结束上一条跟进提醒/).check();
  await invite.getByLabel(/^关联投递/).selectOption({ index: 1 });
  await button("保存面试邀约", invite).click();
  const interview = form.locator("article[data-interview-id]");
  await interview.waitFor();
  assert.match(await interview.innerText(), /技术一面[\s\S]*官网/);
  const roundId = await interview.getAttribute("data-interview-id");
  const futureDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const schedule = interview.locator("[data-round-schedule]");
  await button("确认面试时间", interview).click();
  await schedule.getByLabel("面试时间", { exact: true }).fill(futureDate + "T10:00");
  await button("保存安排", schedule).click();
  await button("更新面试安排", interview).click();
  assert.equal(await schedule.getByLabel("面试时间", { exact: true }).inputValue(), futureDate + "T10:00");
  await schedule.getByLabel("面试时间", { exact: true }).fill(futureDate + "T13:00");
  await button("保存安排", schedule).click();
  assert.equal(await interview.count(), 1);
  assert.equal(await interview.getAttribute("data-interview-id"), roundId);
  assert.match(await interview.textContent(), /10:00/);
  checks.push("same invitation confirmed and rescheduled in place, prior slot preserved");
  assert.equal(await form.getByRole("combobox", { name: "投递阶段", exact: true }).inputValue(), "interview");
  await navigate("opportunities");
  await openJob(jobA);
  await interview.waitFor();
  assert.equal(await form.getByRole("textbox", { name: "下一步", exact: true }).inputValue(), "");
  await screenshot("v93-interview");
  checks.push("follow-up opens the right job, invitation links the submission and closes the old reminder");
}

async function checkEdition() {
  await navigate("opportunities");
  await openJob(jobA);
  const row = dialog().locator("[data-resume-id]").first();
  await button("预览这版", row).click();
  await dialog().locator(".resume-sheet").getByText(marker, { exact: false }).first().waitFor();
  const download = page.waitForEvent("download");
  await button("导出这版", row).click();
  const attachment = await download;
  const extracted = await requireWeb("mammoth").extractRawText({ path: await attachment.path() });
  assert.ok(extracted.value.includes(marker));
  assert.ok(!extracted.value.includes("B-only"));
  await button("去投递", row).click();
  await dialog().getByText(/本次投递材料.*Payments/).first().waitFor();
  await screenshot("v92-pinned");
  await navigate("opportunities");
  await openJob(jobA);
  await dialog().getByText(/本次投递材料.*Payments/).first().waitFor();
  checks.push("preview and parsed DOCX match A, material pinned and reopened while B is active");
}

async function checkPreparation() {
  const task = page.locator(".agent-sidebar .ct-objective-field textarea");
  async function prepare(title) {
    await openJob(title);
    await dialog().getByRole("button", { name: /^(继续准备|准备简历)$/ }).click();
    const sidebar = page.locator(".agent-sidebar");
    const preferences = sidebar.locator("details.ct-task-preferences");
    await preferences.locator("summary").first().waitFor();
    if (await preferences.getAttribute("open") === null) await preferences.locator("summary").first().click();
    await task.waitFor();
    await sidebar.locator(".ct-fields-legend").filter({ hasText: "选择简历材料" }).waitFor();
    const collapsedGroups = sidebar.locator(".ct-fields-card .ct-group-toggle[aria-expanded=false]");
    for (let remaining = await collapsedGroups.count(); remaining > 0; remaining--) {
      // Each click changes the locator's match list, so always open the first
      // remaining collapsed group rather than the old indexed locator.
      await collapsedGroups.first().click();
    }
  }
  await navigate("opportunities");
  await prepare(jobA);
  await task.fill("A-only · 核对支付幂等");
  const choice = page.locator(".agent-sidebar label").filter({ hasText: "XYZ-42" }).locator("input[type=checkbox]").first();
  await choice.check();
  await button("收起 BetterMe Agent").click();
  await prepare(jobB);
  assert.ok(!(await task.inputValue()).includes("A-only"));
  assert.equal(await choice.count(), 0);
  await task.fill("B-only · 物流调度");
  await screenshot("v91-switched");
  await button("收起 BetterMe Agent").click();
  await navigate("opportunities");
  await prepare(jobA);
  assert.equal(await task.inputValue(), "A-only · 核对支付幂等");
  assert.equal(await choice.isChecked(), true);
  await screenshot("v91-recovered");
  await button("收起 BetterMe Agent").click();
  checks.push("A/B scoped drafts and selections restored across reload with no model request");
}

async function checkInterview() {
  const form = dialog();
  const firstQuestion = "支付回调重复到达怎么办？";
  const secondQuestion = "Redis 验证如何区分压测环境？";
  const questions = form.locator("[data-interview-question-id]");
  await button("记下面试", form).first().click();
  const first = questions.first();
  await first.locator("select option").nth(2).waitFor({ state: "attached" });
  await page.context().setOffline(true);
  await first.getByLabel("面试问题").fill(firstQuestion);
  await first.getByLabel("我的回答").fill("按交易编号去重。");
  await first.getByLabel("待改进").fill("补上并发竞争时唯一约束的作用。");
  await first.locator("select").selectOption({ index: 1 });
  await first.getByLabel("核对重点").selectOption("architecture");
  await button("添加问题", form).click();
  await questions.nth(1).getByLabel("面试问题").fill(secondQuestion);
  await questions.nth(1).locator("select").selectOption({ index: 2 });
  await questions.nth(1).getByLabel("核对重点").selectOption("metrics");
  await page.context().setOffline(false);
  await navigate("opportunities");
  await openJob(jobA);
  await button("继续记录", form).first().click();
  assert.equal(await first.getByLabel("面试问题").inputValue(), firstQuestion);
  assert.equal(await questions.nth(1).getByLabel("面试问题").inputValue(), secondQuestion);
  assert.notEqual(await first.getByLabel("关联简历原句").inputValue(), await questions.nth(1).getByLabel("关联简历原句").inputValue());
  await button("保存面试笔记", form).click();
  assert.equal(await first.locator("blockquote").innerText(), stage === "review" ? revised : marker);
  await navigate("home");
  const reminder = page.locator("article[data-kind=job][data-action=interview]").filter({ hasText: "技术一面 · Payments" });
  await reminder.first().waitFor();
  assert.equal(await reminder.count(), 1);
  await screenshot("v942-early-notes");
  await reminder.locator(".continuity-inbox-title-btn").click();
  const interview = form.locator("article[data-interview-id]");
  await button("更新面试安排", interview).click();
  const schedule = interview.locator("[data-round-schedule]");
  await schedule.getByLabel("更新本轮").selectOption("complete");
  await schedule.getByLabel("实际面试时间").fill("2025-01-04T11:00");
  await button("保存安排", schedule).click();
  assert.match(await interview.innerText(), /已面试/);
  if (await button("查看笔记", form).count()) await button("查看笔记", form).click();
  assert.equal(await first.locator("blockquote").innerText(), stage === "review" ? revised : marker);
  checks.push("committed advance notes kept one appointment, completion retained both original question links");
  await form.getByRole("button", { name: /用本机工作室核对 2 道问题/ }).click();
  await form.getByText(/已核对 2 题/).waitFor();
  await form.getByText(/失败时怎样恢复/).waitFor();
  await form.getByText(/基线和统计口径/).waitFor();
  await screenshot("v94-review");
  checks.push("two offline questions and independent links restored after reload, local Studio verified both");

  const practice = first.locator("[data-question-practice]");
  await button("安排练习", practice).click();
  await practice.getByLabel("达标标准").fill("能解释回调重放如何保证单次入账");
  await practice.locator("input[type=datetime-local]").fill("2025-01-05T12:00");
  await button("保存计划", practice).click();
  await button("记录练习", practice).click();
  await practice.getByLabel("本次回答").fill("按交易号标识重复请求，使用唯一约束。");
  await practice.getByLabel("自评结果").selectOption("met");
  await practice.getByLabel("判断依据").fill("提到唯一约束和交易编号。");
  await button("保存练习", practice).click();
  await button("独立换题复测", practice).waitFor();
  await navigate("home");
  const action = page.getByText(new RegExp(firstQuestion)).first();
  await action.waitFor();
  await action.click();
  await button("独立换题复测", practice).click();
  await practice.getByLabel("新题题面").fill("超时重试与首次请求同时完成，账本里该写几笔？");
  await practice.getByLabel("本次回答").fill("相同交易号的唯一约束限制为一笔，失败方读取首次结果。");
  await practice.getByLabel("自评结果").selectOption("met");
  await practice.getByLabel("判断依据").fill("明确回答单笔入账、竞争条件和重放返回结果。");
  await practice.getByRole("checkbox").check();
  await button("保存复测", practice).click();
  await practice.getByText(/独立复测已达标/).first().waitFor();
  await screenshot("v94-retest");
  await navigate("home");
  await page.locator(".continuity-inbox").first().waitFor();
  assert.equal(await page.getByText(new RegExp(firstQuestion)).count(), 0);
  assert.equal(await reminder.count(), 0);
  checks.push("home opens the question; practice plus independent new-question self-assessment clears the reminder");
}

async function checkApproval() {
  assert.equal(decisions, 0, "Reopening an unsubmitted task cannot authorize it");
  await page.locator('button[aria-label="打开系统设置"]').click();
  await page.locator('nav[aria-label="设置分类"] button:has-text("模型与推理")').click();
  await page.locator('button:has-text("模型与 AI 配置")').click();
  await page.locator('button:has-text("Ollama（本地服务）")').click();
  await page.locator("#ai-base-url").fill(fixtureUrl);
  await page.locator('button:has-text("保存配置")').click();
  await page.locator('dialog.ai-config-modal button:has-text("选择 Agent 来源")').click();
  await page.locator('select[aria-label="统一 Agent 来源"]').selectOption("current");
  await page.locator(".os-settings-window .os-traffic button").first().click();
  await navigate("opportunities");
  await openJob(jobA);
  await button("继续准备", dialog()).click();
  const sidebar = page.locator(".agent-sidebar");
  const consent = sidebar.getByRole("checkbox", { name: /允许本任务将以上资料/ });
  await sidebar.locator(".ct-launch-btn").waitFor();
  if (await consent.count()) await consent.check();
  await sidebar.getByRole("button", { name: /^授权并(启动任务|开始草拟)$/ }).click();
  const confirm = sidebar.getByRole("button", { name: /继续本机起草/ });
  const acknowledge = sidebar.getByRole("checkbox", { name: /我确认本次选材与回答/ });
  await confirm.or(acknowledge).first().waitFor();
  if (await confirm.count()) await confirm.click();
  else {
    await acknowledge.check();
    await consent.check();
    await sidebar.getByRole("button", { name: /确认回答并继续/ }).click();
  }
  const card = sidebar.locator("[data-review-card]").first();
  await card.waitFor();
  assert.ok((await card.innerText()).includes("XYZ-42"));
  await button("修改建议", card).click();
  const editor = card.getByLabel("本人修改后的表述");
  const manual = "协助核对支付接口。参与缓存验证。";
  await editor.fill(manual);
  const confirmLines = card.locator("fieldset input[type=checkbox]");
  assert.equal(await confirmLines.count(), 2);
  for (const control of await confirmLines.all()) await control.check();
  await page.route("**/draft-feedback", route => route.fulfill({
    status: 422, json: { error: "one_sentence_change_per_patch" },
  }), { times: 1 });
  await button("更新待审稿", card).click();
  await card.getByRole("alert").filter({hasText: "拆开"}).waitFor();
  assert.equal(await editor.inputValue(), manual);
  assert.ok(await editor.isEditable());
  await screenshot("editable-rejection");
  await button("取消", card).click();
  checks.push("injected 422 on multi-sentence feedback stays editable and cancellable without reload");
  const ack = card.locator(".ct-alert input[type=checkbox]");
  if (await ack.count()) await ack.check();
  await card.getByRole("checkbox", { name: "批准第 1 条", exact: true }).check();
  await screenshot("v92-approval");
  await button("保存已批准的 1 条为独立版本", sidebar).click();
  await sidebar.getByText(/已保存独立版本/).first().waitFor();
  const download = page.waitForEvent("download");
  await button("导出这版", sidebar).click();
  const file = await download;
  const extracted = await requireWeb("mammoth").extractRawText({ path: await file.path() });
  assert.ok(extracted.value.includes(revised));
  assert.equal(decisions, 2);
  await navigate("opportunities");
  await openJob(jobA);
  await dialog().locator("[data-resume-id]").nth(1).waitFor();
  assert.equal(await dialog().locator("[data-resume-id]").count(), 2);
  const saved = dialog().locator("[data-resume-id]").filter({ hasText: "原批准稿" });
  await button("去投递", saved).click();
  await dialog().getByText(/已选为本次投递材料/).waitFor();
  checks.push("explicit consent, paired Host workflow, synthetic proposal, reviewed save and DOCX readback, one new edition");
}
try {
  browser = await chromium.launch({ executablePath: findChromeExecutable(), headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Shanghai", acceptDownloads: true });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin || !url.protocol.startsWith("http") ? route.continue() : route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("response", res => {
    const { pathname } = new URL(res.url());
    if (pathname.endsWith("/identity/register") || pathname.includes("/feedback/") || pathname.includes("/career-studio/")) {
      console.log(pathname, res.status());
    }
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/?workspace=opportunities", { waitUntil: "domcontentloaded" });
  await page.locator("button.login-mode-switch").click();
  await page.locator('input[name="displayName"]').fill("Journey Tester");
  await page.locator('input[name="username"]').fill("journey_tester");
  await page.locator('input[name="password"]').fill(crypto.randomUUID() + "Ab!");
  await page.locator('.identity-card button[type="submit"]').click();
  await page.locator(".opportunity-workspace").waitFor({ timeout: 20000 });
  const guide = page.locator("dialog.first-run-guide[open]");
  await page.addLocatorHandler(guide, () => button("稍后再说", guide).click());
  await checkCopies();
  if (stage !== "review") await checkEdition();
  await checkPreparation();
  if (stage === "review") await checkApproval();
  await checkDeadline();
  await checkInterview();
  assert.deepEqual(errors, []);
  await writeFile(path.join(output, stage + "-browser.json"), JSON.stringify({ checks, errors }, null, 2));
  console.log({ checks, errors });
} catch (error) {
  console.error(error, errors, checks);
  if (page) {
    await screenshot("failure");
    console.error((await page.locator("body").innerText()).slice(-1400));
  }
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const server of [gateway, host, fixture]) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(folder, { recursive: true, force: true });
}
