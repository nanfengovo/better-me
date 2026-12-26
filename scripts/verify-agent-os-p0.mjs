// Run after pnpm desktop:build:
// node scripts/verify-agent-os-p0.mjs --web
// node scripts/verify-agent-os-p0.mjs --web --wire=bm-ui   (JSX compatibility)
// node scripts/verify-agent-os-p0.mjs --app /path/to/BetterMe.app
// node scripts/verify-agent-os-p0.mjs --app C:\path\to\win-unpacked\BetterMe.exe
// node scripts/verify-agent-os-p0.mjs --packaged           (Windows x64 CI build)
// All interactions are performed through the login, Settings, chat and Studio
// UI, with fresh private profiles and a loopback-only synthetic model.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { launchApplication, resolveBundle, root, until } from "./fixtures/agent-os-p0-runtime.mjs";
import { scenarios, startProvider } from "./fixtures/agent-os-p0-provider.mjs";

const { values } = parseArgs({ options: {
  web: { type: "boolean" }, app: { type: "string" }, packaged: { type: "boolean" },
  wire: { type: "string", default: "bm-form" },
} });
const bundle = resolveBundle(values);
const { wire } = values;
assert.ok(["bm-ui", "bm-form"].includes(wire), "Expected --wire=bm-ui or --wire=bm-form");
const base = path.join(root, "output/verification/p0-1226/dual");
await fs.mkdir(base, { recursive: true, mode: 0o700 });
const out = await fs.mkdtemp(path.join(base, bundle ? "packaged-" : "web-"));
console.log("P0 evidence", path.relative(root, out));
const report = {
  surface: bundle ? "packaged" : "web", wire, synthetic: true, started: new Date().toISOString(),
  passed: false, steps: [], pageErrors: [], taskWrites: [], timing: {},
};
const cleanup = [];
let page, provider, composer, capture;
async function snapshot(name) {
  const file = path.join(out, name + ".png");
  const secrets = page.locator('input[name="password"],input[type="password"],#ai-api-key');
  if (capture && name !== "failure" && !await secrets.count()) {
    const png = await capture();
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    await fs.writeFile(file, png, { mode: 0o600 });
    return;
  }
  await page.screenshot({ path: file, animations: "disabled", mask: [secrets] });
}
function checkpoint(step) {
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(provider.failures, []);
  report.steps.push(step);
  console.log("PASS", step);
}
function activity() {
  return { providerCalls: provider.calls.length, taskWrites: report.taskWrites.length };
}

async function activateDockButton(name) {
  const button = page.getByRole("button", { name, exact: true });
  // The dock auto-hides after the pointer leaves the screen edge. Keyboard
  // focus holds it open even during a reload or Electron window animation.
  await button.focus();
  if (await button.getAttribute("aria-expanded") !== "true") await button.press("Enter");
}

async function readyWorkspace() {
  await page.locator("#resume-editor-panel").waitFor({ timeout: 45_000 });
  await page.locator("section.workspace-boot").waitFor({ state: "detached" });
}

async function signUpAndConfigure() {
  await page.locator("button.login-mode-switch").click();
  await page.locator('input[name="displayName"]').fill("交互验证");
  await page.locator('input[name="username"]').fill("fixture_" + randomBytes(5).toString("hex"));
  await page.locator('input[name="password"]').fill("T9!" + randomBytes(16).toString("hex"));
  await page.locator('.identity-card button[type="submit"]').click();
  const guide = page.locator("dialog.first-run-guide[open]");
  await page.addLocatorHandler(guide, () =>
    guide.getByRole("button", { name: /关闭并跳过引导|跳过引导|稍后再说/ }).first().click());
  await readyWorkspace();
  checkpoint("isolated local account registered");
  await page.locator('button[aria-label="打开系统设置"]').click();
  await page.locator('nav[aria-label="设置分类"] button:has-text("模型与推理")').click();
  await page.locator('button:has-text("模型与 AI 配置")').click();
  const dialog = page.locator("dialog.ai-config-modal");
  await dialog.locator('button:has-text("OpenAI 官方")').click();
  await dialog.locator("#ai-base-url").fill(provider.origin + "/v1");
  await dialog.locator("#ai-api-key").fill(provider.apiKey);
  const manual = dialog.getByText("手动输入", { exact: true });
  if (await manual.isVisible()) await manual.click();
  await dialog.locator("input#ai-model").fill(provider.model);
  await dialog.getByRole("button", { name: "保存配置", exact: true }).click();
  await dialog.getByText("已保存「" + provider.model + "」的连接配置", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  const source = page.locator('select[aria-label="统一 Agent 来源"]');
  if (await source.isVisible()) await source.selectOption("current");
  await page.locator(".os-settings-window .os-traffic button").first().click();
  assert.equal(provider.calls.length, 0);
  checkpoint("model profile saved, no inference");
}

async function openConversation() {
  if (!await composer.isVisible()) {
    await activateDockButton("切换 BetterMe Agent 伴写助手栏");
    await page.getByRole("tab", { name: "伴写对话" }).click();
  }
  const free = page.getByRole("group", { name: "对话上下文" }).getByRole("button", { name: "自由对话" });
  if (await free.isVisible() && await free.getAttribute("aria-pressed") !== "true") await free.click();
  await composer.waitFor();
  const separator = page.getByRole("separator", { name: "调节 Agent 面板宽度" });
  if (await separator.isVisible()) await separator.press("End");
}

// Time from the real Enter event to the first rendering opportunities after
// visibility and hit-testing. The initial body is held open by the fixture
// until the real live preview is visible. Report that deliberate hold separately.
// Read the final message separately from the first enabled control because
// a verified control may be usable before the thread leaves streaming mode.
async function markSend() {
  await composer.evaluate(element => {
    element.addEventListener("keydown", () => {
      performance.clearMarks("p0-start");
      performance.mark("p0-start");
    }, { once: true });
  });
}

async function finalDisplay(control) {
  await page.getByTestId("agent-companion-live-stream").waitFor({ state: "hidden" });
  const answer = page.locator("article.agent-companion-chat-message.is-assistant").last();
  await answer.waitFor();
  return renderedAfterSend(answer.locator(control));
}

async function sendFirstTurn() {
  await composer.fill(scenarios.reading.prompt);
  const release = provider.expect("reading", true);
  const live = page.getByTestId("agent-companion-live-stream");
  try {
    await markSend();
    await composer.press("Enter");
    const first = live.getByText(scenarios.reading.prose, { exact: false }).first();
    await provider.waitForUi(first.waitFor());
    report.timing.proseMs = await renderedAfterSend(first);
    assert.deepEqual(provider.calls.map(c => [c.name, c.released]), [["reading", false]]);
    assert.doesNotMatch(await live.innerText(), /bm-ui|bm-form|"answer"|<Radio|useState|const \[choice/);
    assert.equal(await page.getByRole("radio", { name: "Thursday", disabled: false }).count(), 0);
    await snapshot("00-live");
    report.timing.releaseMs = await page.evaluate(() => performance.measure("p0-release", "p0-start").duration);
  } finally {
    release();
  }
  const choice = page.getByRole("radio", { name: "Thursday", disabled: false });
  await provider.waitForUi(choice.waitFor());
  report.timing.interactiveMs = await renderedAfterSend(choice);
  report.timing.finalMs = await finalDisplay(choice);
  report.timing.afterReleaseMs = report.timing.interactiveMs - report.timing.releaseMs;
  assert.ok(report.timing.afterReleaseMs >= 0);
  assert.ok(report.timing.finalMs >= report.timing.interactiveMs);
  assert.equal(await choice.isEnabled(), true);
  assert.equal(provider.calls.length, 1);
  checkpoint("safe prose reached live preview before terminal; first real control enabled");
}

async function renderedAfterSend(locator) {
  return locator.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = element.getBoundingClientRect();
    const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
    const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
    // Inert provisional Markdown deliberately does not receive pointer hits.
    const hitTarget = element.closest("[inert]")?.parentElement ?? element;
    if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      || !hitTarget.contains(document.elementFromPoint(x, y))) throw Error("Rendered control or safe prose is obscured");
    return performance.measure("p0-display", "p0-start").duration;
  });
}

async function assertConversationLength(expectedTurns) {
  assert.equal(await page.locator("article.agent-companion-chat-message.is-user").count(), expectedTurns, "Duplicate or missing user turn");
  assert.equal(await page.locator("article.agent-companion-chat-message.is-assistant").count(), expectedTurns, "Duplicate or missing reply");
}

async function reading() {
  await sendFirstTurn();
  const before = activity();
  const form = provider.calls.at(-1).format === "bm-form";
  const submit = page.getByRole("button", { name: form ? /^(?:提交答案|Check answers)$/ : /^Check answer$/ });
  const reset = page.getByRole("button", { name: /^(?:重新作答|Start again)$/ });
  const evidence = page.getByText("“The update ships Friday.”", { exact: true });
  if (form) assert.equal(await evidence.count(), 0, "Do not disclose the answer before submission");
  assert.ok(await submit.isDisabled());
  await page.getByRole("radio", { name: "Thursday" }).click();
  await submit.click();
  const wrong = page.getByText(form ? /^(?:正确答案为|Correct answer is) Friday$/ : /^Try again\. Thursday is for testing\.$/);
  await wrong.waitFor();
  if (form) await evidence.waitFor();
  await snapshot("01-feedback");
  await reset.click();
  await wrong.waitFor({ state: "hidden" });
  if (form) await evidence.waitFor({ state: "hidden" });
  assert.ok(await submit.isDisabled());
  await page.getByRole("radio", { name: "Friday" }).click();
  await submit.click();
  const right = page.getByText(wire === "bm-form" ? /^(?:回答正确|Correct)$/ : /^Correct\. The note says Friday\.$/);
  await right.waitFor();
  assert.deepEqual(activity(), before);
  checkpoint("incorrect and correct answers, evidence and reset isolated from model and task writes");
  await page.reload({ waitUntil: "domcontentloaded" });
  await readyWorkspace();
  await openConversation();
  await right.waitFor();
  assert.equal(await right.count(), 1);
  await assertConversationLength(1);
  assert.deepEqual(activity(), before);
  await snapshot("02-restored");
  checkpoint("refresh retained one accepted answer with no resubmission");
}

async function newThread() {
  const before = activity();
  await page.getByTestId("agent-companion-new-chat").click();
  await page.locator("article.agent-companion-chat-message.is-user").first().waitFor({ state: "detached" });
  assert.equal(await composer.inputValue(), "");
  assert.deepEqual(activity(), before);
}

async function dispatch(name, action, visible) {
  const before = provider.calls.length;
  provider.expect(name);
  await action();
  await provider.waitForUi(visible.waitFor({ timeout: 35_000 }));
  await page.getByTestId("agent-companion-live-stream").waitFor({ state: "hidden" });
  assert.equal(provider.calls.length, before + 1);
  assert.ok(provider.calls.at(-1).released);
  assert.deepEqual(provider.failures, []);
}

async function writing() {
  await newThread();
  const editor = page.getByRole("textbox", { name: "Code review comment" });
  await composer.fill(scenarios.writing.prompt);
  await markSend();
  await dispatch("writing", () => composer.press("Enter"), editor);
  report.timing.writingFinalMs = await finalDisplay(editor);
  const form = provider.calls.at(-1).format === "bm-form";
  const stage = page.getByRole("button", { name: form ? /^(?:放入聊天草稿|Prepare review)$/ : /^Prepare feedback$/ });
  assert.equal(await editor.inputValue(), "", "a practice instruction must never prefill the answer");
  assert.ok(await stage.isDisabled());
  const before = activity();
  const draft = "Could we include the tenant identifier?\nThat would prevent sharing an entry across users.";
  await editor.fill("First draft");
  if (form) {
    await page.locator("article.agent-companion-chat-message.is-assistant").getByRole("button", { name: /^(?:重置|Reset)$/ }).click();
    await until(async () => await editor.inputValue() === "" && await stage.isDisabled(), "clear local draft");
  }
  await editor.fill(draft);
  await composer.fill("Unsent private draft");
  await stage.click();
  assert.equal(await composer.inputValue(), "Unsent private draft");
  await composer.fill("");
  await stage.click();
  const prefixes = form ? [
    "请结合上面的任务，点评我的原稿并说明修改理由。\n\n",
    "Please review my draft for the task above and explain any changes.\n\n",
  ] : ["Review my draft.\n"];
  await until(async () => {
    const staged = await composer.inputValue();
    return prefixes.some(prefix => staged === prefix + draft);
  }, "exact staged draft");
  await composer.fill(await composer.inputValue() + "\n" + scenarios.review.requiredInput);
  await snapshot("03-manual-approval");
  assert.deepEqual(activity(), before, "Editing and staging must not dispatch");
  await dispatch("review", () => composer.press("Enter"), page.getByText(scenarios.review.prose, { exact: false }).first());
  assert.equal(await editor.inputValue(), draft);
  await assertConversationLength(2);
  await snapshot("04-reviewed");
  checkpoint("editable multiline draft preserved; only explicit Send triggered the follow-up");
}

async function partialRecovery() {
  await newThread();
  const notice = page.locator('[data-document-status="partial"]');
  await composer.fill(scenarios.partial.prompt);
  await dispatch("partial", () => composer.press("Enter"), notice);
  const preserved = page.getByText(scenarios.partial.prose, { exact: false }).first();
  const retained = page.getByText(scenarios.partial.retainedText, { exact: true });
  await preserved.waitFor();
  await retained.waitFor();
  const details = await notice.getByRole("status").innerText();
  report.partial = {
    rejectedPosition: Number(details.match(/\d+/g)?.[0] ?? 0),
    retainedCount: Number(details.match(/\d+/g)?.[1] ?? 0),
  };
  assert.doesNotMatch(await page.locator("body").innerText(), /REJECTED_UI_MUST_STAY_HIDDEN/);
  await snapshot("05-partial");
  const repair = notice.getByRole("button", { name: /补齐未通过组件|Retry rejected components/i });
  const slider = page.getByRole("slider", { name: "Boxes" });
  await dispatch("recovery", () => repair.click(), slider);
  const before = activity();
  await slider.press("End");
  await page.getByText("18 labels", { exact: true }).waitFor();
  await preserved.waitFor();
  assert.equal(await page.getByText(scenarios.partial.prose, { exact: false }).count(), 1);
  assert.equal(await retained.count(), 1, "The valid sibling should be preserved exactly once");
  assert.doesNotMatch(await page.locator("body").innerText(), /REJECTED_UI_MUST_STAY_HIDDEN/);
  assert.deepEqual(activity(), before);
  await assertConversationLength(2);
  await snapshot("06-recovered");
  checkpoint("explicit recovery preserved the previous prose and accepted sibling");
}

async function history() {
  const before = activity();
  await page.getByTestId("agent-companion-thread-history").click();
  const past = page.locator('[data-testid^="thread-history-item-"]').filter({ hasText: "阅读这段虚构通知" });
  await past.click();
  const right = page.getByText(wire === "bm-form" ? /^(?:回答正确|Correct)$/ : /^Correct\. The note says Friday\.$/);
  await right.waitFor();
  assert.equal(await right.count(), 1);
  await assertConversationLength(1);
  await snapshot("07-history");
  assert.deepEqual(activity(), before);
  checkpoint("history restored prior interaction without a duplicate task");
}

async function failuresAndTextOnly() {
  await newThread();
  const banner = page.getByRole("alert");
  for (const code of [402, 429, 503]) {
    const before = activity();
    const name = "http" + code;
    const { prompt } = scenarios[name];
    provider.expect(name);
    await composer.fill(prompt);
    await composer.press("Enter");
    await provider.waitForUi(banner.locator(".agent-companion-banner-code").filter({ hasText: "· " + code }).waitFor());
    await page.getByTestId("agent-companion-live-stream").waitFor({ state: "hidden" });
    await until(async () => await composer.inputValue() === prompt, "Retained draft for HTTP " + code);
    assert.doesNotMatch(await page.locator("body").innerText(), /SYNTH_PRIVATE_UPSTREAM/);
    await snapshot(name);
    await banner.getByRole("button", { name: "关闭提示" }).click();
    assert.equal(await composer.inputValue(), prompt);
    assert.equal(activity().providerCalls, before.providerCalls + 1);
    assert.equal(activity().taskWrites, before.taskWrites + 2);
    assert.deepEqual(provider.failures, []);
    await composer.fill("");
    if (await page.getByTestId("agent-companion-new-chat").isEnabled()) await newThread();
    checkpoint("HTTP " + code + " retained the prompt without an automatic retry");
  }

  const verify = async container => {
    assert.doesNotMatch(await container.innerText(), /bm-form|bm-ui|HIDDEN_INPUT|\x60\x60\x60/);
    assert.equal(await container.locator("textarea, [role=radio], [role=slider]").count(), 0);
  };
  const release = provider.expect("textOnly", true);
  try {
    await composer.fill(scenarios.textOnly.prompt);
    await composer.press("Enter");
    const live = page.getByTestId("agent-companion-live-stream");
    await provider.waitForUi(live.getByText(scenarios.textOnly.prose, { exact: false }).first().waitFor());
    await verify(live);
    assert.equal(provider.calls.at(-1).released, false);
    await snapshot("text-live");
  } finally { release(); }
  const answer = page.locator("article.agent-companion-chat-message.is-assistant").last();
  await provider.waitForUi(answer.getByText(scenarios.textOnly.prose, { exact: false }).first().waitFor());
  await page.getByTestId("agent-companion-live-stream").waitFor({ state: "hidden" });
  await verify(answer);
  assert.equal(await page.locator('[data-document-status="partial"]').count(), 0);
  assert.deepEqual(provider.calls.slice(5).map(c => c.name), ["http402", "http429", "http503", "textOnly"]);
  assert.deepEqual(report.taskInputs.slice(3), Array(4).fill({ kind: "free_chat", location: "cloud", contextKeys: [] }));
  assert.deepEqual(report.taskWrites.slice(8), [4, 5, 6, 7].flatMap(n => ["create", "T" + n + "/start"]));
  await snapshot("text-final");
  checkpoint("text-only stayed free of controls and field data through preview and final delivery");
}

async function studio() {
  const before = activity();
  await page.getByRole("button", { name: "收起 BetterMe Agent", exact: true }).click();
  await composer.waitFor({ state: "hidden" });
  await activateDockButton("自动化");
  await page.getByTestId("open-design-studio").click();
  const workspace = page.locator(".ds-workspace");
  const preview = workspace.locator("[data-design-preview]");
  const globalTheme = await page.locator("html").getAttribute("data-theme");
  await workspace.locator('[data-design-component="Slider"]').click();
  await workspace.locator('[data-design-appearance="dark"]').click();
  await workspace.getByRole("button", { name: "320", exact: true }).click();
  const range = preview.getByRole("slider", { name: "Guests" });
  const progress = preview.getByRole("progressbar", { name: "Capacity" });
  const settled = async expected => until(async () =>
    await range.inputValue() === String(expected) && await progress.getAttribute("aria-valuenow") === String(expected),
    "slider and progress in sync at " + expected);
  await range.waitFor();
  await settled(5);
  assert.equal(await preview.getAttribute("data-preview-appearance"), "dark");
  assert.equal(await preview.evaluate(element => element.style.width), "320px");
  await range.press("End");
  await settled(12);
  await range.press("ArrowLeft");
  await settled(11);
  await range.scrollIntoViewIfNeeded();
  const box = await range.boundingBox();
  assert.ok(box && box.width > 60);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.9, y);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x + box.width * 0.15, y, { steps: 36 });
  } finally {
    await page.mouse.up();
  }
  const start = performance.now();
  const final = Number(await range.inputValue());
  assert.ok(final >= 2 && final <= 4);
  await settled(final);
  report.timing.dragReleaseObservedMs = Math.round(performance.now() - start);
  report.slider = { pointerEnd: final, width: 320, theme: "dark" };
  await snapshot("08-slider");
  await workspace.getByRole("button", { name: "重置示例状态" }).click();
  await settled(5);
  assert.equal(await page.locator("html").getAttribute("data-theme"), globalTheme);
  assert.deepEqual(activity(), before);
  checkpoint("Studio keyboard, pointer, linked state and reset in a 320 px dark preview");
}

try {
  provider = await startProvider(wire);
  cleanup.push(() => provider.close());
  ({ page, capture } = await launchApplication({ bundle, provider, cleanup, report }));
  composer = page.locator('textarea[aria-label="发送给 Agent"]');
  await signUpAndConfigure();
  await openConversation();
  await reading();
  await writing();
  await partialRecovery();
  await history();
  assert.deepEqual(provider.calls.map(c => c.name), ["reading", "writing", "review", "partial", "recovery"]);
  assert.deepEqual(provider.calls.map(c => c.format), [wire, wire, "text", "bm-ui", "bm-ui"]);
  assert.deepEqual(report.taskInputs, Array(3).fill({ kind: "free_chat", location: "cloud", contextKeys: [] }));
  assert.deepEqual(report.taskWrites, [
    "create", "T1/start",
    "create", "T2/start", "T2/answer",
    "create", "T3/start", "T3/answer",
  ], "Three conversations, explicit follow-ups on the same task, no hidden writes");
  assert.deepEqual(report.partial, { rejectedPosition: 2, retainedCount: 1 },
    "The partial notice must identify the rejected second component and one retained sibling");
  checkpoint("partial notice reported the correct positions and retained count");
  await failuresAndTextOnly();
  await studio();
  report.passed = true;
} catch (error) {
  process.exitCode = 1;
  // Playwright errors can include browser content, command lines or input
  // values. Keep CI diagnostics limited to the failed step and source line.
  report.failedAt = error.stack?.match(/(?:verify-agent-os-p0|agent-os-p0-runtime)\.mjs:\d+:\d+/)?.[0];
  console.error("P0 failure", error.name, report.failedAt, "after", report.steps.at(-1) ?? "launch");
  if (page) await snapshot("failure").catch(() => {});
} finally {
  for (const close of cleanup.reverse()) {
    try { await close(); } catch (error) {
      report.passed = false;
      process.exitCode = 1;
      console.error("Cleanup failed", error.name, error.code);
    }
  }
  report.providerCalls = provider?.calls;
  if (report.passed && (report.pageErrors.length || provider.failures.length)) {
    report.passed = false;
    process.exitCode = 1;
  }
  report.protocolErrors = provider?.failures;
  report.finished = new Date().toISOString();
  await fs.writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({
    surface: report.surface, wire, passed: report.passed, timing: report.timing,
    calls: report.providerCalls?.length, pageErrors: report.pageErrors.length, protocolErrors: report.protocolErrors?.length,
  }));
}
