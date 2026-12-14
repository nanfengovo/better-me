/**
 * pnpm exec tsx apps/agent-host/scripts/eval-local-resume-context.ts --window=4096
 * --followup runs a targeted next turn against the same synthetic task.
 * --history=24 preloads 24 synthetic pairs before the whole-résumé question.
 * --estimate withholds tokenizer metadata to exercise conservative paging.
 * --natural forwards /api/ps unchanged. Add --window only to assert a specific result.
 * --cold first unloads the test alias if it is resident and its local digest matches.
 * Model outputs and kernel state are real in both modes.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import {
  AgentChatContextSchema, careerRuntimeBinding, compactResumeContext, compileLocalChatContext, conversationActivities,
  FreeChatTaskSchema, type ChatMessage, type FreeChatTask,
} from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import { createLocalOllamaClient } from "../src/privacy/local-ollama.js";
import type { AgentRouting } from "../src/routing/service.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";

const { values } = parseArgs({ options: {
  window: { type: "string" },
  natural: { type: "boolean" },
  cold: { type: "boolean" },
  followup: { type: "boolean" },
  history: { type: "string", default: "0" },
  estimate: { type: "boolean" },
  long: { type: "boolean" },
} });
const windowTokens = Number(values.window ?? 4096);
assert.ok([4096, 8192, 12288, 16384].includes(windowTokens));
const history = Number(values.history);
assert.ok(Number.isInteger(history) && history >= 0 && history <= 40);
const origin = "http://127.0.0.1:11434";
const model = "betterme-eval-gemma4-e2b-ctx65536-20261112:latest";
const question = "根据当前的简历有什么建议";
const firstConstraint = "请始终用中文交流，保留预发布压测与线上指标的区别。生产部署由平台组负责。";
const referenceDate = "2026-12-11";
const samples = [
  ["澄湾软件", "支付回调", [
    "我负责支付回调接口，用 PostgreSQL 唯一约束防止重复入账。",
    "调整对账索引后，预发布环境压测的 P95 延迟从 480 ms 降至 190 ms。",
    "协助验证 Redis 缓存，生产部署由平台组负责。",
    "我为重复通知和乱序回调编写集成测试。",
    "和新加坡测试同事复现网关超时并整理英文排查记录。",
    "维护商户对账单的字段映射和异常订单清单。",
    "参与讨论签名校验失败时的补单策略，整理商户接入说明。",
  ]],
  ["远帆物流", "库存盘点", [
    "维护仓库库存导出工具，支持按库区生成 CSV 文件。",
    "核对扫码枪上传的盘点记录，保留离线重传时的原始批次号。",
    "给库存差异列表增加分页，协助排查重复拣货的问题。",
    "编写夜间补货任务的失败告警，接入仓库值班群。",
    "与仓库主管确认批次冻结和解冻流程，补充操作文档。",
    "为多仓调拨接口补写异常分支的单元测试。",
    "参与库位编码迁移，协助业务同事抽查历史条码。",
  ]],
  ["雨杉零售", "优惠券核销", [
    "负责优惠券过期检查和退款后返券功能。",
    "用本地测试数据排查门店重复核销，尚无线上收益统计。",
    "编写活动名单去重脚本，处理跨门店重复会员。",
    "为前台收银员增加优惠规则冲突的错误说明。",
    "协助审查满减金额四舍五入的计算方式。",
    "整理促销批次归档规范并参与节假日演练。",
  ]],
  ["山谷数据", "指标看板", [
    "参与数据看板开发，维护渠道明细的筛选功能。",
    "用 SQL 追踪导入脚本中时区转换导致的日报差异。",
    "为财务同事补充下载历史报表的权限校验。",
    "编写隔离环境下的模拟数据生成工具，覆盖空值和负数。",
    "整理数据字典，标注订单日期与入账日期的区别。",
    "配合同事完成图表组件升级前的兼容性检查。",
  ]],
  ["青舟教育", "课程排期", [
    "维护课程排期 API，支持讲师按周查看授课计划。",
    "协助教务核对调课时发生的教室资源冲突。",
    "为课程签到功能增加跨日异常处理。",
    "使用日志定位课表缓存过期后展示旧数据的问题。",
    "编写导入学生名单时的错误行定位逻辑。",
    "参与学期结束后的报表归档和数据清理演练。",
  ]],
  ["星港服务", "工单检索", [
    "参与开发工单检索原型，支持按客户编号和状态查询。",
    "在测试库对比前缀搜索和全文检索的匹配情况。",
    "协助客服梳理工单关闭原因并补充分类标签。",
    "维护工单转派记录，展示变更前后的处理小组。",
    "在导师指导下修复附件名称含特殊字符时的下载问题。",
    "编写工单超时提醒的沙盒演示脚本，尚未投入生产。",
  ]],
] as const;
const sections = samples.map(([org, project, rows]) => [org, project, rows.map((row, i) =>
  values.long ? row + " 这部分在" + project + "迭代中分阶段验证。复盘记录保留了测试输入、预期现象、操作步骤和当时负责的范围，未确认的信息仍需要团队补证。" +
    (i % 2 ? "仅在测试环境复现，没有生产环境测量结果。" : "验证由团队完成，我整理对应模块的反馈。") : row,
)] as const);
const claims = sections.flatMap(([, , rows]) => [...rows]);
assert.equal(new Set(claims).size, 38);
function conversation(): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let i = 0; i < history; i++) {
    const [, topic] = sections[i % sections.length]!;
    const content = i === 0
      ? firstConstraint
      : `继续梳理${topic}，只按我实际负责的部分检查简历表述。这一轮先看动词和职责边界，请告诉我下一步要准备什么证据。`;
    messages.push({ role: "user", id: "history-user-" + i, content },
      { role: "assistant", id: "history-assistant-" + i,
        content: `第 ${i + 1} 轮先核实本人负责的动作、使用的工具以及${topic}的验证方法。请准备可复核的工作记录，并区分本人和团队的贡献。涉及指标的材料应包含时间范围、对照组与运行环境。` });
  }
  messages.push({ id: "user-1", role: "user", content: question });
  return messages;
}
const skills = ["C#", "ASP.NET Core", "PostgreSQL", "Redis"];
const headline = "后端工程师";
const experiences = sections.map(([organization, projectName, rows], i) => {
  const id = "synthetic-project-" + (i + 1);
  return {
    id, type: "work", organization, title: headline, projectName,
    start: (2025 - i) + "-01", end: i ? (2025 - i) + "-12" : null,
    claims: rows.map((text, j) => ({
      targetRef: { kind: "claim_text", experienceId: id, claimId: id + "-claim-" + (j + 1), locale: "zh" },
      kind: "action", text, tags: [], ownership: "team-slice",
      ...(i === 0 && j === 1 ? { metricConfirmed: true } : {}),
    })),
  };
});
const context = AgentChatContextSchema.parse({
  resumeSummary: {
    headline, skills, recentExperience: experiences.map(e => [
      `${e.organization} · ${e.title} (${e.start} – ${e.end ?? "Now"})`,
      ...e.claims.map(c => "- " + c.text),
    ].join("\n")).join("\n\n"),
  },
  resumeEditContext: {
    locale: "zh", profile: { skills, headline: { targetRef: { kind: "profile_headline", locale: "zh" }, text: headline } },
    experiences, diagnostics: { referenceDate, yearsOfExperience: 6, estimatedPages: 3 },
  },
});

async function metadata(endpoint: "tags" | "ps") {
  const response = await fetch(origin + "/api/" + endpoint, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  const { models } = await response.json() as { models: {
    name: string; digest: string; remote_host?: string; remote_model?: string; context_length?: number;
    runner?: string; engine?: string;
  }[] };
  const entry = models.find(row => row.name === model);
  if (entry) assert.ok(!entry.remote_host && !entry.remote_model, "The evaluation must use a local model");
  return entry;
}
const installed = await metadata("tags");
assert.ok(installed, "Expected the installed local Gemma E2B tag");
const { digest } = installed;
const guard = createLocalOllamaClient({ model, expectedDigest: digest, metadataTimeoutMs: 15_000 });
await guard.binding();

if (values.cold) {
  const active = await metadata("ps");
  if (active) {
    assert.equal(active.digest, digest);
    await guard.binding();
    const response = await fetch(origin + "/api/generate", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, keep_alive: 0, stream: false }),
    });
    assert.equal(response.status, 200);
    const receipt = await response.json() as { done: boolean; model: string };
    assert.ok(receipt.done && receipt.model === model, "Unexpected unload receipt");
    const deadline = performance.now() + 15_000;
    while (await metadata("ps")) {
      assert.ok(performance.now() < deadline, "Test alias stayed resident after cold preparation");
      await delay(150);
    }
    await guard.binding();
  }
  console.log(JSON.stringify({ cold: true, unloaded: Boolean(active), residentBeforeStart: false }));
}

const exec = promisify(execFile);
const mib = (bytes: number) => Math.round(bytes / 1048576 * 100) / 100;
async function swapBytes() {
  if (process.platform === "darwin") {
    const { stdout } = await exec("/usr/sbin/sysctl", ["-n", "vm.swapusage"], { timeout: 2000 });
    const used = stdout.match(/\bused\s*=\s*([\d.]+)\s*([KMGT])/);
    if (used) return Number(used[1]) * 1024 ** ("KMGT".indexOf(used[2]!) + 1);
  }
  if (process.platform === "linux") {
    const mem = await readFile("/proc/meminfo", "utf8");
    const total = mem.match(/^SwapTotal:\s+(\d+)/m);
    const free = mem.match(/^SwapFree:\s+(\d+)/m);
    if (total && free) return (Number(total[1]) - Number(free[1])) * 1024;
  }
  return null;
}

// Sum the Ollama daemon and its runner processes. This includes other resident
// models and can double-count shared pages. It measures neither VRAM nor the
// memory attributable to a particular model. Never log the process list.
async function ollamaRss() {
  const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,rss=,comm="], { timeout: 2000 });
  const rows = [...stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([^\n]+)$/gm)];
  const daemons = new Set(rows.filter(row => /(?:^|\/)ollama$/.test(row[4]!)).map(row => row[1]));
  if (!daemons.size) return null;
  return rows.reduce((sum, row) => sum + (daemons.has(row[1]) || daemons.has(row[2]) ? Number(row[3]) * 1024 : 0), 0);
}

async function startMeter() {
  const initialSwap = await swapBytes().catch(() => null);
  let samples = 0;
  let peak = 0;
  let pending: Promise<void> | undefined;
  function sample() {
    if (pending) return pending;
    pending = ollamaRss().then(rss => {
      if (rss === null) return;
      samples++;
      peak = Math.max(peak, rss);
    }).catch(() => {}).finally(() => { pending = undefined; });
    return pending;
  }
  await sample();
  const timer = setInterval(sample, 500);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await sample();
    const endSwap = await swapBytes().catch(() => null);
    console.log(JSON.stringify({ resources: {
      samplePeriodMs: 500, samples, ollamaPeakRssMiB: samples ? mib(peak) : null,
      systemSwapStartMiB: initialSwap === null ? null : mib(initialSwap),
      systemSwapEndMiB: endSwap === null ? null : mib(endSwap),
      systemSwapDeltaMiB: endSwap === null || initialSwap === null ? null : mib(endSwap - initialSwap),
    } }));
  };
}

const access = { session: "synthetic-context-session", valid: async () => true };
const directory = await mkdtemp(join(tmpdir(), "betterme-resume-window-"));
const kernel = new AgentTaskKernel({ ownerId: "synthetic-context-owner", directory });
const resolveRuntime = createCareerTaskRuntimeResolver({
  nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {},
});
let turn = 1;
let started = performance.now();
const seen = new Set<string>();
const elapsed = () => Math.round(performance.now() - started);
let firstReadingMs: number | undefined;
let networkError: unknown;
let calls = 0;
let actualWindow = windowTokens;
let readingCalls = 0;
let constrainedReads = 0;
let cachedTokens = 0;
let cacheReports = 0;
const proxy = createServer(async (req, res) => {
  try {
    res.setHeader("content-type", "application/json");
    if (!values.natural && req.method === "GET" && req.url === "/api/ps") {
      // Only control the preflight window, then independently read the actual live window below.
      res.end(JSON.stringify({ models: [{ name: model, model, digest, context_length: windowTokens }] }));
      return;
    }
    if (values.estimate && req.url === "/api/show") {
      res.writeHead(404).end();
      return;
    }
    const metadataRequest = req.method === "GET" && ["/api/tags", "/api/version", "/api/ps"].includes(req.url ?? "");
    if (!metadataRequest && (req.method !== "POST" || !["/api/chat", "/api/show"].includes(req.url ?? ""))) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const input = metadataRequest ? undefined : JSON.parse(body);
    if (input) assert.equal(input.model ?? input.name, model);
    const chat = req.url === "/api/chat";
    if (chat) {
      if (!values.natural || values.window) assert.equal(input.options.num_ctx, windowTokens);
      assert.ok(Number.isInteger(input.options.num_ctx) && input.options.num_ctx > 0 && input.options.num_ctx <= 16384);
      assert.equal(input.truncate, false);
      assert.equal(input.shift, false);
      await guard.binding();
    }
    const then = performance.now();
    const response = await fetch(origin + req.url, {
      method: req.method, headers: { "content-type": "application/json" }, body: body || undefined,
      redirect: "error", signal: AbortSignal.timeout(180_000),
    });
    const data = await response.text();
    assert.equal(response.status, 200, "Local Ollama " + req.url + " returned " + response.status);
    if (chat) {
      const ms = Math.round(performance.now() - then);
      const output = JSON.parse(data);
      const active = await metadata("ps");
      assert.ok(active, "Test alias is missing from live /api/ps");
      assert.equal(active.context_length, input.options.num_ctx, "Unexpected live Ollama context");
      actualWindow = input.options.num_ctx;
      assert.equal(active.digest, digest);
      assert.equal(output.model, model);
      assert.ok(output.done && output.prompt_eval_count > 0 && output.eval_count > 0);
      assert.ok(output.prompt_eval_count + output.eval_count <= actualWindow);
      const text = input.messages.map((m: { content: string }) => m.content).join("\n");
      const included = claims.filter(s => text.includes(s));
      if (typeof output.prompt_eval_cached_count === "number") {
        cachedTokens += output.prompt_eval_cached_count;
        cacheReports++;
      }
      if (input.format?.properties?.findings || input.format?.properties?.sources) {
        readingCalls++;
        // The same phrase also appears in one résumé bullet. Check the original
        // user constraint in the JSON history, including on scoped follow-ups.
        const prompt = input.messages.at(-1).content as string;
        const payload = JSON.parse(prompt.slice(prompt.indexOf("{")));
        if (payload.userConstraints?.some((row: { content?: string }) => row.content === firstConstraint)) constrainedReads++;
      }
      if (input.format?.properties?.operation) {
        const { operation, count, languages, topics, action, read } = JSON.parse(output.message.content);
        console.log(JSON.stringify({ operation, count, languages, topics: topics?.length, action, read }));
      }
      for (const claim of included) seen.add(claim);
      const timings = { load: output.load_duration, prefill: output.prompt_eval_duration, decode: output.eval_duration };
      console.log(JSON.stringify({
        turn, call: ++calls, elapsedMs: elapsed(), ms, window: active.context_length,
        backend: active.runner ?? active.engine ?? null,
        cachedInputTokens: output.prompt_eval_cached_count ?? null,
        input: output.prompt_eval_count, output: output.eval_count, reserve: input.options.num_predict,
        finish: output.done_reason, included: included.length, distinct: seen.size,
        timingMs: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v / 1e6)])),
      }));
    }
    res.end(data);
  } catch (error) {
    networkError = error;
    res.writeHead(502).end();
  }
});

async function settle(id: string) {
  while (elapsed() < 600_000) {
    if (networkError) throw networkError;
    const task = FreeChatTaskSchema.parse(await kernel.readTask(id));
    const progress = conversationActivities(task.events).find(step => step.stage === "validating" && step.reading?.covered);
    if (progress && firstReadingMs === undefined) firstReadingMs = elapsed();
    if (task.status !== "running") return task;
    await delay(120);
  }
  throw Error("Kernel did not settle within 10 minutes");
}

function command(task: FreeChatTask) {
  return { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
    runtimeBinding: task.runtimeBinding, consent: true as const };
}

function check(task: FreeChatTask) {
  const answer = task.reply?.content ?? "";
  const quotes = claims.filter(s => answer.includes(s.slice(0, 10)));
  const references = [...answer.matchAll(/\bE(\d+)\.(\d+)\b/g)];
  const validIds = references.every(([, section, row]) => sections[Number(section) - 1]?.[2][Number(row) - 1]);
  const progress = conversationActivities(task.events).flatMap(step =>
    step.stage === "validating" && step.reading ? [step.reading] : []);
  const last = progress.at(-1);
  const scoped = turn > 1;
  // Match a substantive phrase in the advice itself to the cited source.
  // A fixed vocabulary would miss valid statements, or pass on the quote alone.
  const groundedDetail = [...answer.matchAll(/\*\*(E\d+\.\d+)\*\*\s*「(.+?)」\s*([\s\S]*?)(?=\n\n\*\*E\d+\.|$)/g)]
    .some(([, id, quote, body]) => {
      const [i, j] = id!.slice(1).split(".").map(Number);
      const source = sections[i! - 1]?.[2][j! - 1];
      if (!source?.startsWith(quote!.replace(/…$/, ""))) return false;
      const fragments = [...source.matchAll(/(?=([\p{L}\p{N}]{3}))/gu)];
      return fragments.some(match => body!.includes(match[1]!));
    });
  const checks = {
    delivered: task.status === "awaiting_answer" && answer.length >= 40,
    covered: scoped ? seen.has(claims.at(-1)!) : seen.size === claims.length,
    progress: scoped ? last?.total === sections.at(-1)![2].length : (last?.total === claims.length && last.covered === claims.length && (!values.long || actualWindow > 4096 || last.pages > 1)),
    historyConstraint: history < 24 || (readingCalls > 0 && constrainedReads === readingCalls),
    attribution: !/(?:升级|改|换|替换|调整)(?:为|成)[\s:：*“"‘「']*(?:我)?(?:独立|主导|负责|牵头)/u.test(answer),
    cited: validIds && (quotes.length > 0 || references.length > 0),
    focused: !scoped || (/工单|星港/.test(answer) && references.length === 1 && references[0]?.[1] === "6"
      && seen.size === sections.at(-1)![2].length && !/主导开发|独立负责/.test(answer)),
    noPlaceholderMetrics: !/[XYZ]%/i.test(answer),
    concrete: groundedDetail,
    actionable: /建议|突出|补充|改为|明确|改成|修改|精简|添加|量化|保留|强调|避免|增加|写成|区分|说明|合并|删减/.test(answer),
  };
  const budget = task.reply?.meta?.runTrace?.contextBudget;
  console.log(JSON.stringify({ turn, status: task.status, error: task.error, totalMs: elapsed(), firstReadingMs, budget,
    progress, calls, readingCalls, constrainedReads, cacheReports, cachedTokens: cacheReports ? cachedTokens : null,
    coverage: seen.size, checks, sample: answer.slice(0, 1400) }));
  assert.ok(Object.values(checks).every(Boolean), "Acceptance failed: " +
    Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k).join(", "));
}

const stopMeter = await startMeter();
try {
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  assert.ok(address && typeof address === "object");
  const config = { kind: "model" as const, modelSettings: {
    provider: "ollama" as const, model, baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "", temperature: 0,
  } };
  const messages = conversation();
  const preview = compileLocalChatContext({ messages, context: compactResumeContext(context), referenceDate, windowTokens }).budget;
  const rawEstimate = compileLocalChatContext({ messages, context, referenceDate, windowTokens }).budget.estimatedInputTokens;
  console.log(JSON.stringify({ model, mode: values.natural ? "natural" : "controlled",
    windowTokens: values.natural && !values.window ? null : windowTokens, question, preview, rawEstimate, history, claims: claims.length,
    tokenizerAvailable: !values.estimate }));
  started = performance.now();
  const task = await kernel.createTask({
    kind: "free_chat", workspaceKey: "synthetic-resume", objective: question,
    runtimeBinding: careerRuntimeBinding(config), consent: true, idempotencyKey: "synthetic-local-resume",
    conversation: { context, messages },
  }, access);
  await kernel.run(task.id, "start", command(task), await resolveRuntime(config, access, task, async () => {}), access);
  const first = await settle(task.id);
  check(first);
  if (values.followup) {
    turn++;
    calls = 0;
    readingCalls = 0;
    constrainedReads = 0;
    cachedTokens = 0;
    cacheReports = 0;
    seen.clear();
    firstReadingMs = undefined;
    started = performance.now();
    const message = { id: "user-2", role: "user" as const, content: "只看最后一段工单检索经历，给我一条有原文依据的具体修改建议。" };
    await kernel.run(first.id, "answer", { ...command(first), message },
      await resolveRuntime(config, access, first, async () => {}), access);
    check(await settle(task.id));
  }
} finally {
  await stopMeter();
  await kernel.close();
  resolveRuntime.close();
  proxy.closeAllConnections();
  await new Promise<void>(resolve => proxy.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
}
