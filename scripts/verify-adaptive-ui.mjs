// BETTERME_TEST_OLLAMA_MODEL=<installed-tag> node scripts/verify-adaptive-ui.mjs [--web | --app ../BetterMe.app]
// ADAPTIVE_CASE=1|2|3|intro|calc|app, optionally ADAPTIVE_PROMPT for a single case.
// ADAPTIVE_PROMPT_1 .. _3 override individual prompts. Use synthetic inputs only.
// Custom calculator: ADAPTIVE_INDEX (zero-based), ADAPTIVE_VALUE, ADAPTIVE_EXPECT.
// Custom app: ADAPTIVE_ACTION and optionally ADAPTIVE_RESET (visible button text).
// No synthetic provider. This runner uses only the local Ollama model below.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { launchApplication, resolveBundle, root, until } from "./fixtures/agent-os-p0-runtime.mjs";

const env = process.env;
const model = env.BETTERME_TEST_OLLAMA_MODEL;
assert.ok(model?.trim(), "Set BETTERME_TEST_OLLAMA_MODEL to an exact locally installed Ollama tag including its version.");
const origin = "http://127.0.0.1:11434";
const endpoint = origin + "/v1";
const expectedBinding = "model:ollama:" + model + ":" + createHash("sha256").update(endpoint).digest("hex");
const { values } = parseArgs({ options: { web: { type: "boolean" }, app: { type: "string" } } });
const bundle = resolveBundle({ ...values, web: values.web ?? !values.app });
const cases = [
  { name: "intro", share: true, prompt: "帮我准备一下英文自我介绍和英语口语，书面语的突击训练" },
  { name: "calc", share: false, prompt: "做一个中文装箱计算器。初始 6 箱，每箱 8 件。箱数和每箱件数都能直接输入修改，自动显示总件数，并可恢复初始值。" },
  { name: "app", share: false, prompt: "给我做一个中文的现场投票微应用。甲、乙两个方案各有一个加票按钮，分别标为“投甲”“投乙”，独立显示甲乙的累计票数，初始都是 0。再放一个“清零”按钮让两个票数同时归零。需要能连续点击的自定义界面。" },
].map((item, i) => ({ ...item, number: i + 1 })).filter(item =>
  !env.ADAPTIVE_CASE || [item.name, String(item.number)].includes(env.ADAPTIVE_CASE));
assert.ok(cases.length && (!env.ADAPTIVE_PROMPT || cases.length === 1), "Choose a single valid ADAPTIVE_CASE for ADAPTIVE_PROMPT");
const base = path.join(root, "output/verification/adaptive-ui/live");
await fs.mkdir(base, { recursive: true, mode: 0o700 });
const out = await fs.mkdtemp(path.join(base, bundle ? "packaged-" : "web-"));
console.log("Adaptive evidence", path.relative(root, out));
const report = {
  surface: bundle ? "packaged" : "web", syntheticResume: true, simulatedProvider: false,
  model, origin, expectedBinding, started: new Date().toISOString(), passed: false,
  cases: [], steps: [], pageErrors: [], taskWrites: [], blocked: [],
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
  if (capture && name !== "failure" && !await secrets.count()) {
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

// The page is observed before Enter. Report DOM insertion/transition times
// separately from model receipt times. These are not provider token latencies.
async function observeTurn() {
  await composer.evaluate(input => {
    window.__adaptiveRun?.observer.disconnect();
    const selector = "[data-adaptive-type][data-adaptive-status]";
    const root = document.querySelector('[data-testid="agent-companion-chat-thread"]');
    if (!root) throw Error("Missing conversation thread");
    let start, seq = 0;
    const timeline = [], seen = new WeakMap();
    function record(element) {
      if (start == null) return;
      const type = element.getAttribute("data-adaptive-type");
      const status = element.getAttribute("data-adaptive-status");
      const previous = seen.get(element);
      if (!type || !status || (previous?.type === type && previous?.status === status)) return;
      const node = previous?.node ?? ++seq;
      seen.set(element, { type, status, node });
      const rect = element.getBoundingClientRect();
      timeline.push({ node, type, status, ms: +(performance.now() - start).toFixed(1),
        connected: element.isConnected, inViewport: rect.height > 0 && rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight });
    }
    const observer = new MutationObserver(records => {
      for (const mutation of records) {
        if (mutation.type === "attributes") record(mutation.target);
        for (const child of mutation.addedNodes) {
          if (!(child instanceof Element)) continue;
          if (child.matches(selector)) record(child);
          child.querySelectorAll(selector).forEach(record);
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-adaptive-type", "data-adaptive-status"] });
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") start = performance.now();
    }, { capture: true, once: true });
    window.__adaptiveRun = { observer, timeline, elapsed: () => start == null ? null : Math.round(performance.now() - start) };
  });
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
  const hasResume = keys.some(key => key === "resumeSummary" || key === "resumeEditContext");
  const valid = current && (create || start) && data?.runtimeBinding?.location === "local"
    && data.runtimeBinding.id === expectedBinding && (create
      ? data.kind === "free_chat" && user?.content === current.prompt && user?.role === "user"
        && data.conversation.messages.length === 1 && current.share === hasResume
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
  if (!tasksRoute.test(url.pathname) && !url.pathname.includes("/api/v1/agent/plans")) return;
  const json = await response.json().catch(() => null);
  if (!json || row !== current) return;
  if (url.pathname.includes("/api/v1/agent/plans")) {
    if (response.request().method() === "POST") {
      const plan = json.bundle?.plan;
      row.planWrites.push({ status: response.status(), revision: plan?.revision,
        counts: plan?.milestones?.flatMap(ms => ms.exitGates.map(gate => gate.currentValue)),
        actions: json.bundle?.sprint?.actions?.map(a => ({ status: a.status, dueDate: a.dueDate })) });
    }
    return;
  }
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
  row.receipts.push({ revision: t.revision, status: t.status, ms: Date.now() - row.startedMs, calls: t.usage?.modelCalls });
  if (t.reply?.role === "assistant") {
    row.assistant = { id: t.reply.id, status: t.reply.meta?.status, source: t.reply.meta?.source,
      provider: t.reply.meta?.provider, model: t.reply.meta?.model,
      finishReason: t.reply.meta?.finishReason, completeness: t.reply.meta?.completeness,
      modelDurationMs: t.reply.meta?.runTrace?.modelDurationMs, inputTokens: t.reply.meta?.runTrace?.inputTokens,
      outputTokens: t.reply.meta?.runTrace?.outputTokens, content: t.reply.content, adaptive: t.reply.adaptive ?? [] };
  }
}

function check(row, name, pass, detail) {
  row.checks.push({ name, pass: Boolean(pass), detail });
}
async function probe(row, name, action) {
  try { await action(); check(row, name, true); }
  catch (error) { check(row, name, false, errorText(error)); }
}
const committed = type => page.locator('[data-adaptive-status="committed"][data-adaptive-type="' + type + '"]').first();
const textButton = (parent, name) => parent.getByRole("button", { name, exact: true });
const ready = async locator => { await locator.waitFor({ state: "visible", timeout: 6000 }); await locator.scrollIntoViewIfNeeded(); };
const snap = async (row, suffix, locator) => {
  if (locator) await ready(locator);
  const name = row.name + "-" + suffix;
  await snapshot(name);
  row.screenshots.push(name + ".png");
};

async function checkIntro(row) {
  const speech = committed("speech");
  await probe(row, "English speech block and an explicit recording control", async () => {
    const block = row.assistant?.adaptive.find(b => b.type === "speech");
    assert.match(block?.lang ?? "", /^en\b/i);
    assert.ok((block.text.match(/[a-zA-Z]+/g) ?? []).length >= 8);
    await snap(row, "speech", textButton(speech, "开始录音"));
    const range = speech.getByLabel("跟读范围");
    if(await range.count()){
      await range.selectOption("1");
      const line = await speech.locator(".bm-adaptive-prose").innerText();
      assert.ok(line.length > 0 && line.length < block.text.length && block.text.includes(line));
      row.segmentSelection = true;
      await range.selectOption("0");
    }
  });
  await probe(row, "sandbox draft accepts writing and displays the actual word count", async () => {
    assert.ok(row.types.includes("draft"), "No draft block in the Host reply");
    const draft = committed("draft");
    const input = draft.locator("textarea.bm-iui-textarea").first();
    await ready(input);
    const text = "The test failed. I will check the logs.";
    await input.fill(text);
    await draft.getByText(/8 词/).first().waitFor({ timeout: 4000 });
    assert.equal(await input.inputValue(), text);
    await snap(row, "writing", input);
  });
  await probe(row, "explicitly create a goal and record one completion", async () => {
    assert.ok(row.types.includes("goal"), "No goal block in the Host reply");
    const goal = committed("goal");
    const join = textButton(goal, "加入成长计划");
    await snap(row, "goal-before", join);
    assert.equal(row.planWrites.length, 0);
    await join.click();
    const record = textButton(goal, "记录完成一次");
    await ready(record);
    await record.click();
    await ready(goal.getByText("本次已记录", { exact: false }).first());
    await until(() => row.planWrites.some(w => w.counts?.includes(1)), "goal evidence receipt", 5000);
    await snap(row, "goal-after", goal);
    await textButton(goal,"安排复习").click();
    const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
    await goal.locator('input[type=date]').fill(tomorrow);
    await goal.locator('input[type=number]').fill("15");
    await textButton(goal,"确认安排").click();
    await until(()=>row.planWrites.some(w=>w.actions?.some(a=>a.dueDate===tomorrow)), "planned action receipt",6000);
    await snap(row,"review",goal);
    if (env.ADAPTIVE_DIFFICULTY) {
      assert.ok(["hard","steady","easy"].includes(env.ADAPTIVE_DIFFICULTY));
      await textButton(goal,"调整下一步").click();
      await goal.getByLabel("这次感受").selectOption(env.ADAPTIVE_DIFFICULTY);
      await goal.getByLabel("单次可用分钟").fill("12");
      row.adjustedNext = await goal.getByLabel("调整后的下一步").inputValue();
      const before = row.planWrites.length;
      await textButton(goal,"确认调整").click();
      await until(()=>row.planWrites.length === before+1 && row.planWrites.at(-1).counts?.includes(1), "adjusted plan receipt",6000);
      await ready(goal.locator(".bm-goal-history summary"));
      await snap(row,"adjusted",goal);
    }
  });
}

async function checkCalc(row) {
  const calc = committed("calculator");
  const fields = calc.locator("input.bm-iui-input");
  const result = calc.locator(".bm-iui-metric dd > span").first();
  await ready(result);
  const values = await fields.evaluateAll(nodes => nodes.map(node => node.value));
  const index = Number(env.ADAPTIVE_INDEX ?? (row.custom ? 0 : values.indexOf("6")));
  const before = (await result.innerText()).trim();
  const value = env.ADAPTIVE_VALUE ?? "9";
  const expected = env.ADAPTIVE_EXPECT ?? (row.custom ? undefined : "72");
  row.calculator = { values, index, before, value, expected };
  await snap(row, "calc-before", result);
  if (!row.custom) {
    assert.equal(Number(before), 48);
    assert.equal(values.length, 2);
    assert.ok(values.includes("8"));
  }
  assert.ok(Number.isInteger(index) && index >= 0 && index < values.length);
  await fields.nth(index).fill(value);
  await until(async () => (await result.innerText({ timeout: 1200 })).trim() !== before, "calculator output changes", 4500);
  const after = (await result.innerText()).trim();
  row.calculator.after = after;
  await snap(row, "calc-after", result);
  assert.equal(await fields.nth(index).inputValue(), value);
  assert.ok(Number.isFinite(Number(after)));
  if (expected !== undefined) assert.equal(Number(after), Number(expected));
  else check(row, "custom formula independent expected value supplied", false, "Supply ADAPTIVE_EXPECT to verify arithmetic");
  await textButton(calc, "恢复初始值").click({ timeout: 2500 });
  await until(async () => (await result.innerText()).trim() === before && await fields.nth(index).inputValue() === values[index], "calculator reset", 4000);
}

async function checkApp(row) {
  const body = committed("app").locator(".bm-iui-body").first();
  await snap(row, "app-before", body);
  const sample = async () => (await body.innerText({ timeout: 1600 })).trim();
  const buttons = body.getByRole("button");
  const labels = await buttons.allInnerTexts();
  const initial = await sample();
  row.app = { labels, states: [initial] };
  const press = async (label, expected) => {
    const button = buttons.filter({ hasText: label }).first();
    const before = await sample();
    await button.click({ timeout: 3000 });
    await until(async () => {
      const observed = await sample();
      return observed !== before && (!expected || expected(observed));
    }, "app state after " + label, 4000);
    row.app.states.push(await sample());
  };
  if (row.custom) {
    assert.ok(env.ADAPTIVE_ACTION || labels[0], "No app action available");
    await press(env.ADAPTIVE_ACTION ?? labels[0]);
    await snap(row, "app-changed", body);
    if (env.ADAPTIVE_RESET) await press(env.ADAPTIVE_RESET, state => state === initial);
    return;
  }
  const counts = (a, b) => text => {
    const values = text.split("\n").filter(line => !labels.includes(line.trim())).join(" ").match(/\d+/g)?.map(Number);
    return values?.length === 2 && values[0] === a && values[1] === b;
  };
  assert.ok(counts(0, 0)(initial), "Expected two counters initially at zero");
  await press("投甲", counts(1, 0));
  await press("投甲", counts(2, 0));
  await press("投乙", counts(2, 1));
  await snap(row, "app-voted", body);
  await press("清零", counts(0, 0));
  await snap(row, "app-reset", body);
}

async function runCase(item) {
  const custom = env.ADAPTIVE_PROMPT ?? env["ADAPTIVE_PROMPT_" + item.number];
  const row = { ...item, prompt: custom || item.prompt, custom: Boolean(custom), checks: [], receipts: [],
    starts: [], planWrites: [], screenshots: [], passed: false, realLocalModel: false };
  report.cases.push(row);
  const writeOffset = report.taskWrites.length;
  const pageErrorOffset = report.pageErrors.length;
  try {
    if (report.cases.length > 1) {
      await page.getByTestId("agent-companion-new-chat").click({ timeout: 12000 });
      await page.locator(".agent-companion-chat-thread article").first().waitFor({ state: "detached", timeout: 6000 });
    }
    const share = page.locator(".agent-companion-resume-share[aria-pressed]").first();
    await ready(share);
    if (await share.getAttribute("aria-pressed") !== String(item.share)) await share.click();
    assert.equal(await share.getAttribute("aria-pressed"), String(item.share));
    if(item.name==="resumeGoal"){
      const goal=report.cases[0].assistant.adaptive.find(b=>b.type==="goal");
      const previous = await composer.inputValue();
      if (previous) {
        assert.equal(previous,report.cases.at(-2).prompt);
        row.priorSyntheticDraftKept = true;
        await composer.fill("");
      }
      const picker=page.locator(".agent-companion-chat-empty .bm-growth-goal").first();
      await textButton(picker,"继续成长").click({timeout:6000});
      const stage=textButton(picker,"起草继续请求");
      await ready(stage);
      await stage.click();
      await until(async()=> (await composer.inputValue()).includes(goal.title),"staged growth prompt",5000);
      row.prompt=await composer.inputValue();
      assert.ok(row.prompt.includes("1/"+goal.target));
      const data=JSON.parse(row.prompt.split("\n\n[Goal feedback]\n")[1]);
      assert.equal(data.next,report.cases[0].adjustedNext ?? goal.next);
      if (env.ADAPTIVE_DIFFICULTY) {
        assert.equal(data.feedback,env.ADAPTIVE_DIFFICULTY);
        assert.equal(data.preferredMinutes,12);
      }
      assert.ok(!row.prompt.includes("The test failed."));
      await snap(row,"staged",picker);
    } else await composer.fill(row.prompt);
    await observeTurn();
    current = row;
    row.startedMs = Date.now();
    console.log("START", row.name, "resume", row.share);
    await composer.press("Enter");
    const terminal = ["awaiting_answer", "completed", "failed", "interrupted", "budget_exhausted", "paused", "cancelled"];
    await until(async () => {
      if (row.blocked || terminal.includes(row.status)) return true;
      if (!row.earlyShot && await page.locator('[data-adaptive-status="layout"], [data-adaptive-status="preview"]').first().isVisible()) {
        row.earlyShot = true;
        await snap(row, "progress").catch(() => {});
      }
      return false;
    }, "terminal task receipt", Number(env.ADAPTIVE_TIMEOUT_MS || 150000));
    assert.ok(!row.blocked, "Non-local, non-isolated or unexpected task request refused");
    const answer = page.locator(".agent-companion-chat-thread article.is-assistant").last();
    await page.getByTestId("agent-companion-live-stream").waitFor({ state: "hidden", timeout: 10000 });
    if (row.assistant) {
      await answer.waitFor({ timeout: 10000 });
      if (row.assistant.adaptive.length) await page.locator('[data-adaptive-status="committed"]').first().waitFor({ timeout: 8000 });
      await save(row.name + "-answer.txt", await answer.innerText());
    }
    row.finalVisibleMs = await page.evaluate(() => window.__adaptiveRun.elapsed());
    await snap(row, "result");
    const types = row.assistant?.adaptive.map(b => b.type) ?? [];
    row.types = types;
    if(row.name==="calc" && !row.custom)check(row,"no unrequested quiz or goal",!types.includes("choice")&&!types.includes("goal"));
    check(row, "Host assistant ready", row.status === "awaiting_answer" && row.assistant?.status === "ready" && row.assistant.source === "agent-host", row.error);
    check(row, "adaptive assistant blocks", types.length > 0, types);
    check(row, "Host marked delivery complete", row.assistant?.completeness === "complete", row.assistant?.completeness);
    if (row.name === "resumeGoal") {
      const previous = JSON.parse(row.prompt.split("\n\n[Goal feedback]\n")[1]);
      const revised = row.assistant?.adaptive.find(b => b.type === "goal");
      check(row, "identity and cumulative goal retained with a revised step", revised && revised.title === previous.title &&
        revised.objective === previous.objective && (
          (revised.target === previous.target && revised.next.trim() !== previous.next.trim()) ||
          (revised.target > previous.target && Number(previous.progress.split("/")[0]) >= previous.target)
        ));
      if (row.assistant?.completeness === "complete") {
        const review = textButton(committed("goal"), "查看 Agent 建议");
        await ready(review);
        await review.click();
        const step = committed("goal").getByLabel("调整后的下一步");
        check(row, "proposal ready to review before a write", await step.inputValue() === revised.next && row.planWrites.length === 0);
        await snap(row, "proposal", step);
      }
    }
    check(row, "Ollama assistant source", row.assistant?.provider === "ollama", row.assistant?.provider);
    check(row, "one model call, no tool calls", row.usage?.modelCalls === 1 && row.usage?.toolCalls === 0, row.usage);
    const localPs=await (await fetch(origin+"/api/ps")).json();
    const running=localPs.models.find(entry=>entry.name===model);
    row.observedRunner=running && {name:running.name,digest:running.digest,context_length:running.context_length};
    check(row,"Ollama runner digest matches installed model",running?.digest===report.localModel.digest);
    const beforeInteractions = report.taskWrites.length;
    if (row.name === "intro") await checkIntro(row);
    else if (row.name === "calc") await probe(row, "calculator inputs, result and reset", () => checkCalc(row));
    else if(row.name==="app") await probe(row, "custom sandbox state transitions", () => checkApp(row));
    check(row, "interaction did not launch another task operation", report.taskWrites.length === beforeInteractions);
  } catch (error) {
    row.failure = errorText(error);
    check(row, "case completed", false, row.failure);
  } finally {
    if (current === row) {
      row.timeline = await page.evaluate(() => {
        window.__adaptiveRun.observer.disconnect();
        return window.__adaptiveRun.timeline;
      }).catch(() => []);
      row.firstMs = Object.fromEntries(["layout", "preview", "committed"].map(status =>
        [status, row.timeline.find(event => event.status === status)?.ms ?? null]));
      const firstPending = row.timeline.find(event => event.status === "layout" || event.status === "preview");
      check(row, "progressive DOM before committed", firstPending && row.firstMs.committed !== null && firstPending.ms < row.firstMs.committed);
      check(row, "resume scope", row.share === Boolean(row.request?.contextKeys.includes("resumeSummary")));
      check(row, "committed DOM for each assistant block type", !!row.assistant?.adaptive.length &&
        row.assistant.adaptive.every(block => row.timeline.some(event => event.status === "committed" && event.type === block.type)));
      if (row.share) check(row, "no private content preview", row.firstMs.preview === null);
      row.realLocalModel = row.runtimeBinding === expectedBinding && row.location === "local"
        && row.starts.length === 1 && row.usage?.modelCalls > 0 && Boolean(report.localModel?.digest) && !row.blocked;
      check(row, "real local binding and Host model usage", row.realLocalModel);
      current = undefined;
    }
    row.taskWrites = report.taskWrites.slice(writeOffset);
    row.pageErrors = report.pageErrors.slice(pageErrorOffset);
    row.passed = row.checks.length > 0 && row.checks.every(c => c.pass) && !row.pageErrors.length && row.realLocalModel;
    if (!row.passed) await snap(row, "failure").catch(() => {});
    await save(row.name + ".json", row);
    await save("report.json", report);
    console.log(JSON.stringify({ name: row.name, passed: row.passed, real: row.realLocalModel, usage: row.usage,
      types: row.types, firstMs: row.firstMs, failures: row.checks.filter(c => !c.pass) }));
  }
}

try {
  const response = await fetch(origin + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(7000) });
  assert.ok(response.ok);
  const installed = (await response.json()).models.find(m => m.name === model);
  assert.ok(installed?.digest && !installed.remote_model && !installed.remote_host, "Exact on-device Ollama model required");
  report.localModel = { digest: installed.digest, details: installed.details, name: installed.name };
  ({ page, capture } = await launchApplication({ bundle, provider, cleanup, report }));
  composer = page.locator('textarea[aria-label="发送给 Agent"]');
  await page.route(tasksRoute, protectDispatch);
  page.on("response", response => void observeResponse(response).catch(error => report.pageErrors.push(error.name)));
  await signUpAndConfigure();
  await openConversation();
  for (const item of cases) await runCase(item);
  if(report.cases[0].name==="intro" && report.cases[0].planWrites.some(w=>w.counts?.includes(1)) && !env.SKIP_GOAL) await runCase({name:"resumeGoal",share:false,number:4});
  report.passed = report.cases.every(item => item.passed) && !report.pageErrors.length && !report.blocked.length;
} catch (error) {
  report.failure = errorText(error);
  console.error("Setup failed", report.failure);
  if (page) await snapshot("failure").catch(() => {});
} finally {
  for (const close of cleanup.reverse()) {
    try { await close(); }
    catch (error) { report.passed = false; report.cleanupError = error.name; }
  }
  report.finished = new Date().toISOString();
  await save("report.json", report);
  if (!report.passed) process.exitCode = 1;
  console.log("Adaptive report", path.join(out, "report.json"), report.passed ? "PASS" : "FAIL");
}
