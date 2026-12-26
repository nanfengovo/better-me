// macOS installed application. Default checks real ACP availability with
// no model prompt. --preflight permits one synthetic call for this campaign.
// --scenario app|growth|voice dispatches 3|2|2 calls respectively.
// --scenario device-check|voice-check never dispatches an inference.
// --scenario plot [--web | --app ../BetterMe.app] allows one synthetic call per surface.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { root, resolveBundle, until } from "./fixtures/agent-os-p0-runtime.mjs";
import { launchPaid, prepareAcpHome } from "./fixtures/paid-adaptive-electron.mjs";
import { launchLinkedWeb } from "./fixtures/local-linked-web.mjs";
import { getMessages, watchMessages } from "./fixtures/local-linked-visual.mjs";
import { cloudPlotPrompt, verifyCloudPlot } from "./fixtures/cloud-linked-visual.mjs";
import { syntheticAudio, verifyVoice } from "./fixtures/paid-adaptive-voice.mjs";
import { verifyVoting, verifyGrowth, introduction } from "./fixtures/paid-adaptive-interactions.mjs";

const { values } = parseArgs({ options: { app: { type: "string" }, web: { type: "boolean" }, preflight: { type: "boolean" }, scenario: { type: "string" } } });
assert(!(values.preflight && values.scenario));
const mode = values.preflight ? "preflight" : values.scenario ?? "connect";
const plot = mode === "plot";
assert(["connect", "preflight", "app", "growth", "voice", "device-check", "voice-check", "plot"].includes(mode));
assert(!values.web || (plot && !values.app));
const bundle = resolveBundle(values.web ? { web: true } : { app: values.app ?? "../BetterMe.app" });
const base = path.join(root, plot ? "output/verification/cloud-linked" : "output/verification/adaptive-multiturn/paid");
await fs.mkdir(base, { recursive: true, mode: 0o700 });
const run = plot ? "plot-" + (bundle ? "app" : "web") : mode;
const out = await fs.mkdtemp(path.join(base, run + "-"));
const report = { mode, pageErrors: [], steps: [], blocks: [], cases: [], plans: [], started: new Date().toISOString() };
const cleanup = [];
const step = s => { report.steps.push(s); console.log(s); };
const markPath = name => path.join(base, name + ".issued");
const shot = name => desktop.snapshot(path.join(out, name + ".png"));
const button = (node, name) => node.getByRole("button", { name, exact: true });
const taskRoute = /\/api\/v1\/agent\/tasks(?:\/|$)/;
let desktop, page, composer, turn;

async function openChat() {
  await page.locator("button.login-mode-switch").click();
  await page.locator('input[name="displayName"]').fill("交互验收");
  await page.locator('input[name="username"]').fill("qa_" + randomBytes(6).toString("hex"));
  await page.locator('input[name="password"]').fill("QA!7" + randomBytes(16).toString("hex"));
  await page.locator('.identity-card button[type="submit"]').click();
  const guide = page.locator("dialog.first-run-guide[open]");
  await page.addLocatorHandler(guide, () => guide.getByRole("button", { name: /关闭并跳过引导|跳过引导|稍后再说/ }).first().click());
  await page.locator("#resume-editor-panel").waitFor({ timeout: 45000 });
  await page.locator("section.workspace-boot").waitFor({ state: "detached" });
  step("temporary account ready");
  composer = page.locator('textarea[aria-label="发送给 Agent"]');
  if (!await composer.isVisible()) {
    const dock = button(page, "切换 BetterMe Agent 伴写助手栏"); await dock.focus();
    if (await dock.getAttribute("aria-expanded") !== "true") await dock.press("Enter");
    await page.getByRole("tab", { name: "伴写对话" }).click();
  }
  const free = button(page.getByRole("group", { name: "对话上下文" }), "自由对话");
  if (await free.isVisible() && await free.getAttribute("aria-pressed") !== "true") await free.click();
  await composer.waitFor();
  const resize = page.getByRole("separator", { name: "调节 Agent 面板宽度" });
  if (await resize.isVisible()) await resize.press("End");
  const share = page.locator(".agent-companion-resume-share[aria-pressed]").first();
  if (await share.getAttribute("aria-pressed") === "true") await share.click();
  assert.equal(await share.getAttribute("aria-pressed"), "false");
  step("free chat with no materials");
}
async function configure() {
  const trigger = page.locator(".chatgpt-composer-trigger:visible").first();
  const picker = page.locator(".bm-model-picker-popover");
  const show = async () => {
    if (!await picker.isVisible()) await trigger.click();
    const tab = picker.locator('[data-provider-tab="antigravity"]');
    if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  };
  await show();
  step("chat model picker");
  const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/antigravity/probe"), { timeout: 45000 });
  await button(picker, "探测刷新 Antigravity 模型目录").click();
  const resp = await response;
  const data = await resp.json();
  const state = data.state ?? data;
  report.catalog = {
    http: resp.status(), installed: state.installed, available: state.available, authenticated: state.authenticated,
    neon: state.models?.some(m => m.id === "gemini-4-neon" && m.supportedEfforts.includes("medium"))
  };
  console.log("ACP", report.catalog);
  assert(state.available && state.authenticated && report.catalog.neon, "ACP not ready");
  await picker.locator('[data-model-id="gemini-4-neon"]').click();
  await show();
  const med = picker.locator('[data-effort-stop="medium"]');
  if (await med.getAttribute("aria-checked") !== "true") await med.click();
  await until(async () => await med.getAttribute("aria-checked") === "true" && await picker.locator('[data-model-id="gemini-4-neon"]').getAttribute("aria-selected") === "true", "medium selected");
  const mode = picker.locator('.bm-picker-perm-btn');
  await mode.click();
  await picker.locator('[data-permission-mode="plan"]').click();
  await mode.click();
  assert.equal(await picker.locator('[data-permission-mode="plan"]').getAttribute("aria-checked"), "true");
  await shot("picker");
  await mode.click();
  if (await picker.isVisible()) await page.keyboard.press("Escape");
  await composer.focus();
  await picker.waitFor({ state: "hidden" });
  step("Gemini 4 Neon Medium selected");
  await shot("configured");
}

async function protectDispatch(route) {
  const req = route.request();
  if (req.method() !== "POST") return route.fallback();
  const payload = req.postDataJSON();
  const pathname = new URL(req.url()).pathname;
  const action = pathname.endsWith("/tasks") ? "create" : pathname.split("/").at(-1);
  const taskId = pathname.split("/").at(-2);
  const user = payload.conversation?.messages?.at(-1) ?? payload.message;
  const runtime = payload.runtime;
  const validUser = user?.role === "user" && user.content === turn?.prompt && user.adaptiveUi === true
    && !user.attachments?.length && !user.references?.length && !user.requestedAction;
  const validBinding = payload.runtimeBinding?.id === "antigravity:gemini-4-neon-medium"
    && payload.runtimeBinding?.location === "cloud";
  const validRuntime = runtime?.kind === "antigravity" && runtime.model === "gemini-4-neon"
    && runtime.effort === "medium" && (!runtime.permissionMode || runtime.permissionMode === "plan");
  const valid = turn && validBinding && !payload.contextUpdate && !payload.conversation?.context && (
    (action === "create" && !turn.previous && !turn.operations.length && validUser &&
      payload.kind === "free_chat" && payload.conversation.messages.length === 1) ||
    (action === "start" && turn.operations.join("") === "create" && validRuntime && !user) ||
    (action === "answer" && turn.previous === taskId && !turn.operations.length && validRuntime && validUser)
  );
  if (!valid) {
    report.blocks.push({
      action, validUser, validBinding, validRuntime, context: !!payload.conversation?.context,
      keys: Object.keys(payload), runtimeKeys: Object.keys(runtime ?? {})
    });
    return route.abort("blockedbyclient");
  }
  if (user?.id) {
    turn.userId = user.id;
    if (plot) turn.request = { binding: payload.runtimeBinding.id, contextKeys: Object.keys(payload.conversation.context ?? {}),
      uiMode: user.uiMode, adaptiveUi: user.adaptiveUi };
  }
  turn.operations.push(action);
  return route.fallback();
}

async function observeResponse(response) {
  const row = turn;
  const url = new URL(response.url());
  if (!response.headers()["content-type"]?.includes("application/json")) return;
  if (url.pathname.includes("/api/v1/agent/plans") && response.request().method() === "POST") {
    const command = response.request().postDataJSON();
    const bundle = (await response.json())?.bundle;
    const plan = bundle?.plan;
    const reviews = bundle?.sprint.actions.filter(a => a.target?.params?.goal === plan.id &&
      !["done", "dropped"].includes(a.status)).map(a => ({ dueDate: a.dueDate, minutes: a.estimatedMinutes }));
    report.plans.push({
      http: response.status(), kind: command.kind ?? "create", source: command.source,
      planId: plan?.id, revision: plan?.revision, history: plan?.replanLog.filter(e => e.growth).length,
      milestone: plan?.milestones[0]?.description, completed: plan?.milestones[0]?.exitGates[0]?.currentValue, reviews
    });
    return;
  }
  if (!row || !taskRoute.test(url.pathname)) return;
  const data = await response.json().catch(() => null);
  const task = data?.task ?? data?.data?.task ?? data?.data ?? data;
  if (!task?.id || !row.userId || !task.conversation?.messages?.some(m => m.id === row.userId && m.role === "user")) return;
  if (row.revision >= task.revision) return;
  row.taskId = task.id;
  row.revision = task.revision;
  row.status = task.status;
  row.error = task.error;
  row.calls = task.usage.modelCalls;
  row.tools = task.usage.toolCalls;
  row.model = task.reply?.meta?.model;
  row.source = task.reply?.meta?.source;
  row.completeness = task.reply?.meta?.completeness ?? null;
  row.finishReason = task.reply?.meta?.finishReason;
  row.replyStatus = task.reply?.meta?.status;
  row.complete = row.completeness === "complete";
  row.modelDurationMs = task.reply?.meta?.runTrace?.modelDurationMs;
  row.types = task.reply?.adaptive?.map(b => b.type);
  if (plot) {
    row.events = task.events?.map(e => ({ kind: e.kind, detail: e.detail }));
    row.assistant = { adaptive: task.reply?.adaptive ?? [], content: task.reply?.content };
    row.actions = task.reply?.actions?.map(a => a.type);
    row.binding = task.runtimeBinding?.id;
  }
  row.spokenLanguages = task.reply?.adaptive?.filter(b => b.type === "speech").map(b => b.lang);
  if (mode === "voice" || row.name === "intro") {
    const blocks = task.reply?.adaptive ?? [];
    const passage = blocks.find(b => b.type === "speech") ?? blocks.find(b => b.type === "text");
    if (passage) row.passagePreview = passage.text.slice(0, 240);
  }
  row.goal = task.reply?.adaptive?.find(b => b.type === "goal");
  row.receipts.push({ ms: Date.now() - row.start, revision: task.revision, status: task.status, completeness: row.completeness });
}

async function send(name, prompt, { activate, previous } = {}) {
  const marker = markPath(name);
  assert(!await fs.stat(marker).catch(() => null), "This inference has already been issued");
  assert.equal(await page.locator(".agent-companion-resume-share[aria-pressed]").first().getAttribute("aria-pressed"), "false");
  const row = { name, prompt, operations: [], receipts: [], previous: previous?.taskId };
  report.cases.push(row);
  if (!activate) await composer.fill(prompt);
  const cards = page.locator('[data-adaptive-status="committed"]');
  const existing = await cards.count();
  turn = row;
  const history = previous ? report.cases.filter(c => c.taskId === previous.taskId).map(c => c.prompt) : [];
  if (plot) {
    await shot("request");
    await watchMessages(page);
  }
  await desktop.permit(prompt, marker, history, plot);
  row.start = Date.now();
  if (activate) await activate();
  else await composer.press("Enter");
  await until(async () => {
    if (report.blocks.length || ["awaiting_answer", "failed", "interrupted", "budget_exhausted", "cancelled", "paused"].includes(row.status)) return true;
    if (!row.firstLayout && await page.locator('[data-adaptive-status="layout"]').first().isVisible()) {
      row.firstLayout = Date.now() - row.start;
      if (plot) await shot("layout");
    }
    if (!row.firstPreview && await page.locator('[data-adaptive-status="preview"]').first().isVisible())
      row.firstPreview = Date.now() - row.start;
    if (!row.operations.length && Date.now() - row.start > 14000) throw Error("No UI dispatch");
  }, "task result", 160000);
  if (plot) {
    row.receiptMs = Date.now() - row.start;
    await fs.writeFile(path.join(out, "receipt.json"), JSON.stringify(row, null, 2) + "\n", { mode: 0o600 });
    console.log("Plot delivery", row.status, row.types, row.completeness, row.calls, row.tools, row.receiptMs);
  }
  assert(!report.blocks.length, "unexpected dispatch");
  assert.equal(row.status, "awaiting_answer");
  assert.equal(row.model, "gemini-4-neon-medium");
  assert.equal(row.source, "agent-host");
  assert.equal(row.replyStatus, "ready");
  if (!row.complete) {
    await shot("incomplete-" + name);
    throw Error("Host delivery incomplete: " + (row.completeness ?? "unreported"));
  }
  assert(row.types?.length, "Missing adaptive response");
  await cards.nth(existing).waitFor();
  row.finalMs = Date.now() - row.start;
  if (plot) row.rendered = await getMessages(page, true);
  await shot("committed-" + name);
  assert.deepEqual(row.operations, previous ? ["answer"] : ["create", "start"]);
  if (previous) assert.equal(row.taskId, previous.taskId);
  assert.equal(row.calls, (previous?.calls ?? 0) + 1);
  assert.equal(row.tools, 0);
  assert(await fs.stat(marker));
  await fs.writeFile(path.join(out, name + ".json"), JSON.stringify(row, null, 2) + "\n", { mode: 0o600 });
  step(name + " verified real call with " + row.types.join(", "));
  if (!plot) turn = undefined;
  return row;
}

try {
  console.log("Output", path.relative(root, out));
  const hasAudio = ["voice", "device-check", "voice-check"].includes(mode);
  const audio = hasAudio ? await syntheticAudio(out, report) : undefined;
  desktop = bundle ? await launchPaid({ bundle, report, cleanup, audio }) :
    await launchLinkedWeb({ report, cleanup, out, prepareAcpHome });
  page = desktop.page;
  if (plot) {
    report.nonLocal = [];
    const origin = new URL(page.url()).origin;
    page.on("request", request => {
      const url = new URL(request.url());
      if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) report.nonLocal.push(url.hostname);
    });
  }
  await page.route(taskRoute, protectDispatch);
  page.on("response", r => void observeResponse(r).catch(e => report.pageErrors.push(e.name)));
  step(bundle ? "isolated packaged Electron" : "isolated Web");
  if (mode === "device-check") {
    assert(report.virtualInput);
    step("virtual device and synthetic WAV verified without recording");
  } else {
    await openChat();
    if (mode !== "voice-check") await configure();
    const context = { desktop, report, shot, step, send, composer, button, page, audio };
    if (mode === "preflight") await send("preflight", introduction);
    if (mode === "app") await verifyVoting(context);
    if (mode === "growth") await verifyGrowth(context);
    if (plot) {
      const row = await send(run, cloudPlotPrompt);
      await verifyCloudPlot({ page, row, report, snapshot: shot });
      await fs.writeFile(path.join(out, row.name + ".json"), JSON.stringify(row, null, 2) + "\n", { mode: 0o600 });
      turn = undefined;
    }
    if (["voice", "voice-check"].includes(mode)) await verifyVoice(context, mode === "voice-check");
  }
  report.passed = true;
} catch (e) {
  report.passed = false;
  report.error = e.name;
  report.failureSite = String(e.stack).match(/(?:paid-adaptive-[a-z-]+|(?:local|cloud)-linked-visual|verify-adaptive-desktop-paid)\.mjs:\d+:\d+/)?.[0];
  if (plot && turn && page && !turn.rendered) turn.rendered = await getMessages(page, true).catch(() => null);
  if (turn) await fs.writeFile(path.join(out, turn.name + ".json"), JSON.stringify(turn, null, 2) + "\n", { mode: 0o600 });
  console.log("Verification failed", e.name, String(e.message).split("\n").slice(0, 3).join(" ").slice(0, 220));
  if (page && report.steps.includes("temporary account ready")) await shot("failure").catch(() => { });
} finally {
  for (const close of cleanup.reverse()) { try { await close(); } catch (e) { report.cleanupError = e.name; report.passed = false; } }
  report.passed &&= !report.pageErrors.length && !report.guard?.length && !report.blocks.length;
  report.finished = new Date().toISOString();
  await fs.writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({ passed: report.passed, guard: report.guard, blocks: report.blocks, cases: report.cases.map(c => ({ model: c.model, status: c.status, error: c.error, completeness: c.completeness, types: c.types })) }));
  if (!report.passed) process.exitCode = 1;
}
