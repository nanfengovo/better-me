// End-to-end, static synthetic prompt only. Run --web or --app ../BetterMe.app.
// No fixture program, mock engine or provider substitution is sent to BetterMe.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { launchApplication, resolveBundle, root, until } from "./fixtures/agent-os-p0-runtime.mjs";
import { motionFixtures } from "./fixtures/program-ui-motion-qa.mjs";
import { watchMessages, getMessages, exercisePlot } from "./fixtures/local-linked-visual.mjs";
import { launchLinkedWeb } from "./fixtures/local-linked-web.mjs";

const prompt = motionFixtures.projectile.prompt;
const model = "gemma4:e2b-it-qat";
const origin = "http://127.0.0.1:11434";
const endpoint = origin + "/v1";
const expectedBinding = "model:ollama:" + model + ":" + createHash("sha256").update(endpoint).digest("hex");
const { values } = parseArgs({ options: { web: { type: "boolean" }, app: { type: "string" } } });
const bundle = resolveBundle({ ...values, web: values.web ?? !values.app });
const base = path.join(root, "output/verification/local-linked");
await fs.mkdir(base, { recursive: true, mode: 0o700 });
const out = await fs.mkdtemp(path.join(base, bundle ? "packaged-" : "web-"));
console.log("Linked visual evidence", path.relative(root, out));
const report = {
  surface: bundle ? "packaged" : "web", syntheticResume: true, simulatedProvider: false,
  model, origin, expectedBinding, started: new Date().toISOString(), passed: false,
  nonLocal: [], steps: [], pageErrors: [], taskWrites: [], blocked: [],
};
const cleanup = [];
const provider = { origin, model, setBrowserOrigin(value) { report.gateway = value; } };
const save = (name, data) => fs.writeFile(path.join(out, name),
  typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
let page, composer, capture, current;
const errorText = error => String(error?.message ?? error).slice(0, 500);
const checkpoint = step => report.steps.push(step);
async function snapshot(name) {
  const file = path.join(out, name + ".png");
  const secrets = page.locator('input[name="password"],input[type="password"],#ai-api-key');
  if (capture && !await secrets.count()) {
    const png = await capture();
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    await fs.writeFile(file, png, { mode: 0o600 });
    return;
  }
  await page.screenshot({ path: file, animations: "disabled", mask: [secrets] });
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
  await dialog.locator('button:has-text("Ollama（本地服务）")').click();
  await dialog.locator("#ai-base-url").fill(provider.origin + "/v1");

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

const tasksRoute = /\/api\/v1\/agent\/tasks(?:\/|$)/;
async function protectDispatch(route) {
  const request = route.request();
  if (request.method() !== "POST") return route.fallback();
  const pathname = new URL(request.url()).pathname;
  const data = request.postDataJSON();
  const runtime = data?.runtime?.modelSettings;
  const create = pathname.endsWith("/tasks");
  const start = pathname.endsWith("/start");
  const user = data?.conversation?.messages?.at(-1);
  const keys = Object.keys(data?.conversation?.context ?? {});

  const valid = current && (create || start) && data?.runtimeBinding?.location === "local"
    && data.runtimeBinding.id === expectedBinding && (create
      ? data.kind === "free_chat" && user?.content === current.prompt && user?.role === "user"
        && data.conversation.messages.length === 1 && !keys.length && !user.references?.length && !user.attachments?.length
      : runtime?.provider === "ollama" && runtime.model === model && runtime.baseUrl?.replace(/\/+$/, "") === endpoint);
  if (!valid) {
    report.blocked.push({ path: pathname, location: data?.runtimeBinding?.location, case: current?.name });
    if (current) current.blocked = true;
    return route.abort("blockedbyclient");
  }
  if (create) current.request = { contextKeys: keys, binding: data.runtimeBinding.id,
    uiMode: user.uiMode, adaptiveUi: user.adaptiveUi, userId: user.id };
  if (start) current.starts.push({ provider: runtime.provider, model: runtime.model, endpoint });
  return route.fallback();
}

async function observeResponse(response) {
  const row = current;
  if (!row || !response.headers()["content-type"]?.includes("application/json")) return;
  const url = new URL(response.url());
  if (!tasksRoute.test(url.pathname)) return;
  const json = await response.json().catch(() => null);
  if (!json || row !== current) return;
  const t = json.task ?? json.data?.task ?? json.data ?? json;
  if (!t?.id || !row.request?.userId || !t.conversation?.messages?.some(m => m.id === row.request.userId && m.role === "user")) return;
  if (row.taskId && t.id !== row.taskId) return;
  row.taskId = t.id;
  if (row.revision >= t.revision) return;
  row.revision = t.revision;
  row.runtimeBinding = t.runtimeBinding?.id;
  row.location = t.runtimeBinding?.location;
  row.usage = { modelCalls: t.usage?.modelCalls, toolCalls: t.usage?.toolCalls };
  row.status = t.status;
  row.error = t.error;
  row.events = t.events?.map(e => ({ kind: e.kind, detail: e.detail, stage: e.stage, reason: e.reason }));
  row.failures = t.reply?.documentFailure?.rejected;
  row.replyKinds = t.reply?.blocks?.map(b => b.kind);
  row.actions = t.reply?.actions?.map(a => a.type);
  row.partial = t.partialOutput?.kind;
  row.receipts.push({ revision: t.revision, status: t.status, ms: Date.now() - row.startedMs, calls: t.usage?.modelCalls });
  if (t.reply?.role === "assistant") {
    row.assistant = { id: t.reply.id, status: t.reply.meta?.status, source: t.reply.meta?.source,
      provider: t.reply.meta?.provider, model: t.reply.meta?.model,
      finishReason: t.reply.meta?.finishReason, completeness: t.reply.meta?.completeness,
      modelDurationMs: t.reply.meta?.runTrace?.modelDurationMs, inputTokens: t.reply.meta?.runTrace?.inputTokens,
      outputTokens: t.reply.meta?.runTrace?.outputTokens, content: t.reply.content, adaptive: t.reply.adaptive ?? [], blocks: t.reply.blocks ?? [] };
  }
}

function check(row, name, pass, detail) {
  row.checks.push({ name, pass: Boolean(pass), detail });
}
try {
  const response = await fetch(origin + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(7000) });
  assert.ok(response.ok);
  const installed = (await response.json()).models.find(m => m.name === model);
  assert.ok(installed?.digest && !installed.remote_model && !installed.remote_host, "Exact on-device Ollama model required");
  report.localModel = { digest: installed.digest, details: installed.details, name: installed.name };
  ({ page, capture } = await (bundle
    ? launchApplication({ bundle, provider, cleanup, report })
    : launchLinkedWeb({ provider, cleanup, report, out })));
  composer = page.locator('textarea[aria-label="发送给 Agent"]');
  await page.route(tasksRoute, protectDispatch);
  page.on("response", response => void observeResponse(response).catch(error => report.pageErrors.push(error.name)));
  await signUpAndConfigure();
  await openConversation();
  const share = page.locator(".agent-companion-resume-share[aria-pressed]").first();
  if (await share.getAttribute("aria-pressed") === "true") await share.click();
  assert.equal(await share.getAttribute("aria-pressed"), "false");
  const row = report.turn = { prompt, checks: [], starts: [], receipts: [], name: "linked" };
  await composer.fill(prompt);
  await snapshot("request");
  if (bundle) report.asarSha256 = createHash("sha256").update(await fs.readFile(path.join(bundle, "Contents/Resources/app.asar"))).digest("hex");
  page.on("request", request => {
    const u = new URL(request.url());
    if (["http:", "https:"].includes(u.protocol) && ![origin,report.gateway].includes(u.origin)) report.nonLocal.push(u.hostname);
  });
  current = row;
  await watchMessages(page);
  row.startedMs = Date.now();
  await composer.press("Enter");
  const terminal = ["awaiting_answer", "completed", "failed", "interrupted", "budget_exhausted", "paused", "cancelled"];
  console.log("Submitted local synthetic prompt");
  await until(async () => {
    if (row.blocked || terminal.includes(row.status)) return true;
    const rendered = await getMessages(page);
    if (rendered.raw && !row.observedRaw) {
      row.observedRaw = rendered.raw;
      await snapshot("unexpected-output");
    }
    if (!row.preview && rendered.phases.some(item => item.phase === "plot/preview")) {
      row.preview = true;
      await snapshot("preview");
    }
    if (!row.early && Date.now() - row.startedMs > 2500) {
      row.early = true;
      await snapshot("progress").catch(() => {});
    }
    return false;
  }, "terminal task receipt", 180000);
  row.durationMs = Date.now() - row.startedMs;
  await save("receipt.json", row);
  console.log("Receipt", row.status, row.error, row.usage, row.replyKinds, row.assistant?.adaptive.map(b=>b.type), row.assistant?.completeness);
  await page.getByTestId("agent-companion-live-stream").waitFor({ state: "hidden", timeout: 12000 });
  const answer = page.locator(".agent-companion-chat-thread article.is-assistant").last();
  if (row.assistant) await answer.waitFor({ timeout: 12000 });
  await snapshot("result");
  await save("thread.txt", await page.locator(".agent-companion-chat-thread").innerText());
  const running = (await (await fetch(origin+"/api/ps")).json()).models.find(m => m.name === model);
  row.runner = running && { name: running.name, digest: running.digest, context: running.context_length };
  check(row,"installed runner", running?.digest === installed.digest);
  check(row,"source-free local model", row.location === "local" && row.runtimeBinding === expectedBinding &&
    row.starts.length === 1 && !row.request?.contextKeys.length && row.usage?.modelCalls > 0 && !row.blocked);
  check(row,"Host response ready", row.status === "awaiting_answer" && row.assistant?.status === "ready" && row.assistant?.source === "agent-host");
  check(row,"Host response complete", row.assistant?.completeness === "complete");
  check(row,"Ollama receipt", row.assistant?.provider === "ollama");
  const linked = row.assistant?.adaptive?.find(b => b.type === "plot");
  check(row, "Host returned an interactive plot", linked);
  if (linked) {
    try {
      await exercisePlot({ answer, row, snapshot, check });
    } catch (error) {
      row.plotError = errorText(error);
      check(row, "plot interaction completed", false, row.plotError);
      await snapshot("interaction-failure");
    }
  }
  row.rendered = await getMessages(page, true);
  check(row, "no raw document exposed by the UI", !row.rendered.raw);
  check(row, "no tool calls or non-local renderer requests", row.usage?.toolCalls === 0 && !report.nonLocal.length && !row.actions?.length);
  check(row, "one isolated submission without follow-up dispatch", report.taskWrites.join(",") === "create,T1/start");
  report.passed = row.checks.every(c => c.pass) && !report.pageErrors.length && !report.blocked.length;
} catch (error) {
  report.failure = errorText(error);
  console.error("Verification failed", report.failure);
  if (page) await snapshot("failure").catch(() => {});
} finally {
  for (const close of cleanup.reverse()) {
    try { await close(); }
    catch (error) { report.passed = false; report.cleanupError = error.name; }
  }
  if (!bundle) {
    report.ollamaRequests = [];
    for (const file of (await fs.readdir(out)).filter(f => /^ollama-\d+-request\.json$/u.test(f))) {
      const event = JSON.parse(await fs.readFile(path.join(out,file),"utf8"));
      report.ollamaRequests.push({ route:event.route, model:event.model, stream:event.stream, synthetic:event.synthetic });
    }
    console.log("Observed local dispatches", report.ollamaRequests);
  }
  report.finished = new Date().toISOString();
  await save("report.json", report);
  if (!report.passed) process.exitCode = 1;
  console.log("Linked visual report", path.join(out, "report.json"), report.passed ? "PASS" : "FAIL");
}
