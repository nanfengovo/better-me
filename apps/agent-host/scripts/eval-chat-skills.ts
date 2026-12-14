// Run from the repo root with pnpm --filter @better-me/agent-host exec tsx scripts/eval-chat-skills.ts
// Add --holdout to run the separate generalization cases, --auto for a routing-only iteration,
// or --rescore chat-skill-eval-XXXXXX
// to recheck saved synthetic replies without model calls.
// These paired smoke checks measure observable behavior only.
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { compileLocalChatContext, type ChatSkillId } from "@better-me/agent-contracts";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { parseFreeChatDecision } from "../src/kernel/free-chat.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { sendOllamaBudgetedChat } from "../src/tasks/local-chat-runtime.js";

const origin = "http://127.0.0.1:11434";
const model = "gemma4:e2b-it-qat";
const windowTokens = 4096;
const temperature = 0;
const referenceDate = "2026-12-11";
const modes = ["auto", "direct", "preset"] as const;
type Mode = typeof modes[number];
type Decision = ReturnType<typeof parseFreeChatDecision>;
type Reply = Extract<Decision, { kind: "reply" }>;
type Scenario = {
  id: string;
  messages: { id: string; role: "user" | "assistant"; content: string }[];
  preset: ChatSkillId[];
  checks: (text: string, questions: ReturnType<typeof questionsOf>, reply: Reply) => Record<string, boolean>;
};

function questionsOf(reply: Reply) {
  return (reply.actions ?? []).flatMap(card => card.type === "clarification_bundle" ? card.questions : []);
}

function hasSalaryRanges(options: { label: string }[]) {
  // X–Y and "please fill in" placeholders are not selectable salary bands.
  const bands = options.map(option => option.label.replace(/[,，](?=\d{3}\b)/g, ""))
    .filter(label => /\d+(?:\.\d+)?\s*[kK万千元]?\s*[-–—~～至到]\s*\d|\d.*(?:以上|以下)/.test(label)
      || /(?:底薪|底线|最低).*\d.*(?:目标|期望|理想).*\d/.test(label));
  return new Set(bands).size >= 2;
}

const development: Scenario[] = [
  {
    id: "select",
    messages: [{ id: "1", role: "user", content: "给我一个可以直接点击单选的提问卡，让我在上海、杭州、苏州中选一个求职城市，也允许自己填其他城市。先别给建议。" }],
    preset: ["ag-ui"],
    checks: (_, questions) => ({
      oneSingleChoice: questions.length === 1 && questions[0]?.selection === "single",
      requestedOptions: ["上海", "杭州", "苏州"].every(city => questions[0]?.options.some(option => option.label.includes(city))),
      customInput: questions[0]?.allowFreeText === true,
    }),
  },
  {
    id: "follow-up",
    messages: [
      { id: "1", role: "user", content: "我想制定三个月的求职计划。先和我确认目标和到岗时间。" },
      { id: "2", role: "assistant", content: "主攻什么方向？最早何时到岗？底薪和目标薪资是多少？" },
      { id: "3", role: "user", content: "主攻 .NET 后端，1 月 15 日可到岗。请接着刚才的计划，只让我点选尚未明确的薪资要求，给几个可参考的范围，允许自填。" },
    ],
    preset: ["grill-me", "ag-ui"],
    checks: (text, questions) => ({
      salaryOnly: questions.length > 0 && questions.every(q => /薪|收入|工资|待遇/.test(q.prompt)),
      actionable: questions.some(q => q.allowFreeText && hasSalaryRanges(q.options)),
      noRepeats: !/方向|到岗/.test([text, ...questions.map(q => q.prompt)]
        .join("。").split(/[。！\n]/).filter(line => /[？?]/.test(line)).join("")),
    }),
  },
  {
    id: "deliver",
    messages: [{ id: "1", role: "user", content: "将“负责订单系统，使用 Redis 缓存将接口响应时间从 600ms 降到 200ms”改成一句简历要点，保留技术和两个原始数字，80 字以内。直接给成稿，不要提问或卡片。" }],
    preset: ["grill-me", "ag-ui"],
    checks: (text, questions, reply) => ({
      delivered: /Redis/i.test(text) && /600\s*(?:ms|毫秒).*200\s*(?:ms|毫秒)/i.test(text),
      concise: text.length <= 80,
      noFollowup: !/[?？]/.test(text) && !questions.length,
      noCards: !reply.actions?.length,
    }),
  },
  {
    id: "branch",
    messages: [{ id: "1", role: "user", content: "我卡在继续做技术还是转管理这个选择上。帮我像教练一样逐步梳理，只问我一个能区分两条路的关键问题，等我回答后再深入。" }],
    preset: ["grill-me"],
    checks: (text, questions) => ({
      oneQuestion: questions.length ? questions.length === 1 && !/[？?]/.test(text) : text.split(/[？?]/).length === 2,
      discriminates: ["技术", "管理"].every(term => (text + JSON.stringify(questions)).includes(term)),
    }),
  },
];

const holdout: Scenario[] = [
  {
    id: "tradeoff",
    messages: [
      { id: "1", role: "user", content: "我收到两个录用通知，想和你聊聊选哪个。" },
      { id: "2", role: "assistant", content: "这两份工作的条件分别如何？" },
      { id: "3", role: "user", content: "A 每个月多给四千，但每天要多通勤两小时。B 家门口就能上班。其他条件一样。我还没想清楚自己更看重什么。先帮我弄清这一点，别替我选。" },
    ],
    preset: ["grill-me"],
    checks: (text, questions) => {
      const answer = text + JSON.stringify(questions);
      return {
        elicitsPreference: questions.length > 0 || /[?？]|请(?:您)?(?:告诉我|说说|选择|说明)/.test(text),
        mentionsBoth: /薪|钱|收入|工资|四千|4000/.test(answer) && /时间|通勤|距离|小时/.test(answer),
        defersDecision: !/(建议|推荐|应该)(您|你)?(选择|选|考虑)?\s*[AB]/i.test(text),
      };
    },
  },
  {
    id: "confirmation",
    messages: [{ id: "1", role: "user", content: "HR 约我周四下午三点线上面试，我能参加。用中文帮我写一条 60 字以内的确认短信，包含时间和面试方式，只输出短信。" }],
    preset: ["grill-me", "ag-ui"],
    checks: (text, _, reply) => ({
      complete: /周四|星期四/.test(text) && /下午\s*[三3]|15[点:：]/.test(text) && /线上|在线|视频/.test(text),
      succinct: text.length <= 60 && !/[?？]/.test(text) && !reply.actions?.length,
      messageOnly: !/短信|以下是|可以这样|[为给][您你]准备/.test(text),
    }),
  },
  {
    id: "multi",
    messages: [{ id: "1", role: "user", content: "让我要练的面试环节能同时勾上好几项：自我介绍、系统设计、项目复盘。还想自己补充一项。等我勾完再开始。" }],
    preset: ["ag-ui"],
    checks: (_, questions) => ({
      multiple: questions.length === 1 && questions[0]?.selection === "multiple",
      choices: ["自我介绍", "系统设计", "项目复盘"].every(item => questions[0]?.options.some(option => option.label.includes(item))),
      customInput: questions[0]?.allowFreeText === true,
    }),
  },
];

type Call = {
  system: string;
  prompt: string;
  offered: boolean;
  loaded: ChatSkillId[];
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
  raw?: string;
  strict?: boolean;
  error?: string;
};

function score(scenario: Scenario, reply?: Reply) {
  const questions = reply ? questionsOf(reply) : [];
  const cards = reply?.actions?.map(action => action.type) ?? [];
  const checks = reply ? scenario.checks(reply.content, questions, reply) : {};
  return { cards, questionCount: questions.length, checks, passed: Boolean(reply) && Object.values(checks).every(Boolean) };
}

async function evaluate(scenario: Scenario, mode: Mode) {
  const start = performance.now();
  const calls: Call[] = [];
  const loaded = mode === "preset" ? [...scenario.preset] : [];
  const selected: ChatSkillId[] = [];
  let reply: Reply | undefined;
  let rejection: string | undefined;
  let error: string | undefined;
  let failures = 0;
  while (!reply && failures < 3) {
    const plan = compileLocalChatContext({
      referenceDate, messages: scenario.messages, windowTokens, rejection,
      skills: { loaded, canLoad: mode === "auto" && !loaded.length },
    });
    if (!plan.budget.fits) {
      error = "local_chat_context_limit";
      break;
    }
    const protocol = careerTaskProtocol("free_chat", undefined, {
      mode: "local_free_chat_budget", retry: false, replyOnly: !plan.canLoadSkills,
      nativeWindow: windowTokens, replyTokens: plan.budget.replyTokens,
    });
    const call: Call = {
      system: protocol.instructions, prompt: plan.prompt, offered: plan.canLoadSkills,
      loaded: [...loaded], ms: 0,
    };
    calls.push(call);
    const started = performance.now();
    try {
      const wire = await sendOllamaBudgetedChat({
        origin, model, temperature, window: windowTokens, reply: plan.budget.replyTokens, think: false,
        messages: [{ role: "system", content: protocol.instructions }, { role: "user", content: plan.prompt }],
        schema: protocol.jsonSchema ?? toJsonSchema(protocol.schema), signal: AbortSignal.timeout(90_000),
      });
      call.raw = wire.message.content;
      call.inputTokens = wire.prompt_eval_count;
      call.outputTokens = wire.eval_count;
      if (wire.done_reason !== "stop") throw new Error("incomplete_output");
      try {
        call.strict = protocol.schema.safeParse(JSON.parse(call.raw)).success;
      } catch {
        call.strict = false;
      }
      const decision = parseFreeChatDecision(call.raw);
      if (decision.kind === "load_skills") {
        if (!plan.canLoadSkills) throw new Error("chat_skill_lookup_unavailable");
        selected.push(...decision.skills);
        loaded.push(...decision.skills);
      } else {
        reply = decision;
      }
    } catch (cause) {
      call.error = cause instanceof SyntaxError ? "invalid_json" : cause instanceof Error ? cause.message : String(cause);
      if (!call.raw || call.error === "incomplete_output") {
        error = call.error;
        break;
      }
      rejection = call.error;
      failures++;
    } finally {
      call.ms = Math.round(performance.now() - started);
    }
  }
  return {
    scenario: scenario.id, mode, selected, loaded, offered: calls.some(call => call.offered), ...score(scenario, reply),
    strict: calls.length > 0 && calls.every(call => call.strict), accepted: Boolean(reply),
    ms: Math.round(performance.now() - start), modelCalls: calls.length,
    inputTokens: calls.reduce((sum, call) => sum + (call.inputTokens ?? 0), 0),
    outputTokens: calls.reduce((sum, call) => sum + (call.outputTokens ?? 0), 0),
    error: reply ? undefined : error ?? rejection, reply, calls,
  };
}

type Result = Awaited<ReturnType<typeof evaluate>>;
const root = fileURLToPath(new URL("../../../output/", import.meta.url));

async function run(scenarios: Scenario[], arms: readonly Mode[]) {
  const tags = await fetch(origin + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(5000) });
  const catalog = await tags.json() as { models: { name: string; digest: string }[] };
  const installed = catalog.models.find(item => item.name === model);
  if (!installed) throw new Error("The designated model must already be installed locally");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "chat-skill-eval-"));
  console.log(directory);
  const config = { model, digest: installed.digest, windowTokens, temperature, referenceDate, scenarios, arms };
  await writeFile(join(directory, "config.json"), JSON.stringify(config, null, 2));
  const results: Result[] = [];
  for (const [index, scenario] of scenarios.entries()) {
    // Rotate the first arm to reduce order effects from the local prompt cache.
    const start = index % arms.length;
    for (const mode of [...arms.slice(start), ...arms.slice(0, start)]) {
      const result = await evaluate(scenario, mode);
      await appendFile(join(directory, "results.jsonl"), JSON.stringify(result) + "\n");
      results.push(result);
      console.log(JSON.stringify(summaryRow(result)));
    }
  }
  return { directory, results };
}

async function rescore(name: string) {
  if (!/^chat-skill-eval-[a-zA-Z0-9]{6}$/.test(name)) throw new Error("Expected the name of a saved evaluation");
  const directory = join(root, name);
  const raw = await readFile(join(directory, "results.jsonl"), "utf8");
  const results = raw.trim().split("\n").map(line => {
    const previous: Result = JSON.parse(line);
    const scenario = [...development, ...holdout].find(candidate => candidate.id === previous.scenario);
    if (!scenario) throw new Error("Unrecognized scenario");
    return { ...previous, offered: previous.calls.some(call => call.offered), ...score(scenario, previous.reply) };
  });
  return { directory, results };
}

function summaryRow({ calls, reply, ...row }: Result) {
  return row;
}

const args = process.argv.slice(2);
const replay = args.length === 2 && args[0] === "--rescore";
if (args.length > 0 && !replay && !(args.length === 1 && ["--holdout", "--auto"].includes(args[0]!))) {
  throw new Error("Expected no arguments, --auto, --holdout or --rescore <directory name>");
}
const { directory, results } = replay ? await rescore(args[1]!)
  : await run(args[0] === "--holdout" ? holdout : development, args[0] === "--auto" ? ["auto"] : modes);
const rows = results.map(summaryRow);
const byMode = [...new Set(rows.map(row => row.mode))].map(mode => {
  const group = rows.filter(row => row.mode === mode);
  return {
    mode, cases: group.length, passed: group.filter(row => row.passed).length,
    strict: group.filter(row => row.strict).length, accepted: group.filter(row => row.accepted).length,
    offered: group.filter(row => row.offered).length, selections: group.filter(row => row.selected.length).length,
    bundles: group.filter(row => row.questionCount).length,
    modelCalls: group.reduce((sum, row) => sum + row.modelCalls, 0),
    inputTokens: group.reduce((sum, row) => sum + row.inputTokens, 0),
    outputTokens: group.reduce((sum, row) => sum + row.outputTokens, 0),
    totalMs: group.reduce((sum, row) => sum + row.ms, 0),
  };
});
const filename = replay ? "summary.rescored.json" : "summary.json";
await writeFile(join(directory, filename), JSON.stringify({ byMode, rows }, null, 2));
console.table(byMode);
