import { methodReceipt } from "./investigation-method.js";
import { LOCAL_CHAT_WINDOW, type FreeChatTask, type TokenCounter } from "@better-me/agent-contracts";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { traceModelInput, traceModelReturn } from "./agent-execution-trace.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { publishConversationReply } from "./conversation-reply.js";
import { event, fail } from "./kernel-helpers.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText } from "./model-protocol.js";
import { openChatInvestigationSources, type ChatInvestigationSources, type ChatSourceEvidence } from "./chat-investigation-sources.js";
import { runCalculation } from "./chat-investigation-compute.js";
import { acknowledgesEvidenceLimit, claimsInspection, expectsSourceEvidence, investigationClaimGap } from "./chat-investigation-claims.js";
import { calculationConcerns, parseInvestigation, type InvestigationChoice } from "./chat-investigation-protocol.js";
import { investigationInput, investigationMaterials, observations, type Observation } from "./chat-investigation-context.js";

const key = (e: ChatSourceEvidence) => e.root + ":" + e.path;
const files = (evidence: ChatSourceEvidence[]) => new Set(evidence.map(key)).size;
const clean = (s: string) => s.replace(/[\p{Cc}`<>[\]]/gu, "_");

// Reversible JSON escapes inside Markdown code spans preserve comparisons,
// brackets and literal backticks without letting data close the code span.
const receiptText = (s: string) => JSON.stringify(s).slice(1, -1)
  .replace(/[\x60\p{Cf}\u2028\u2029]/gu, c => c.split("").map(
    unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));

async function observe(source: ChatInvestigationSources, step: Observation, past: Observation[], room: number, goal: string, deepMode = false) {
  const { action, target, input } = step.choice;
  if (action === "answer" || action === "ask" || action === "synthesize" || action === "material" || action === "compute") return;
  if (past.some(s => s.choice.action === action && s.choice.target === target && s.choice.input === input && !s.warning)) {
    step.warning = "该动作已经执行过。换一个检索词、用 survey 抽样或选择其他工具。";
    return;
  }
  const all = past.flatMap(s => s.evidence);
  const anchor = /^S\d+$/.test(target) ? all[Number(target.slice(1)) - 1] : undefined;
  const effectiveTarget = !target && action === "profile" ? "*" : target;
  const [selector, ...segments] = effectiveTarget.split(":");
  const path = anchor?.path ?? segments.join(":").replace(/\/$/u, "");
  const roots = source.roots.filter(r => r.id === (anchor?.root ?? selector) || selector === "*");
  if (!roots.length || (anchor && action !== "read") || (action === "read" && !path)) {
    step.warning = "目标无效。请用给出的根编号或 根编号:相对路径。"; return;
  }
  const startLine = Number(input) || (anchor ? Math.max(1, anchor.startLine - 8) : 1);
  const readWindowLines = deepMode ? 139 : 41;
  const maxExcerptChars = deepMode ? 2600 : 1200;
  const perRoot = Math.max(1, Math.min(deepMode ? (roots.length > 4 ? 3 : 5) : (roots.length > 4 ? 2 : 3), Math.floor((room - roots.length) / (roots.length * 2))));
  const candidates = new Map<string, string[]>();
  const profileTargets: string[] = [];
  for (const root of roots) {
    if (room <= 2) { step.limited = true; break; }
    const result = await source.execute({ root: root.id, operation: action === "survey" ? "search" : action, path,
      ...(action === "survey" ? { sample: true, maxEvidenceFiles: perRoot, query: (input || goal).slice(0,200) } : {}),
      ...(action === "search" ? { query: input } : {}),
      ...(action === "read" ? { startLine, endLine: startLine + readWindowLines } : {}) });
    room--;
    if (result.error) {
      step.result.push(root.id + " " + result.error);
      step.limited = true;
      continue;
    }
    if (result.truncated || result.skipped) step.limited = true;
    if (result.profileLines?.length) {
      for (const line of result.profileLines) {
        step.result.push(line.startsWith(".") ? root.id + line.slice(1) : line);
      }
      for (const suggested of result.suggestedReadTargets ?? []) {
        const normalized = suggested.startsWith(".:") ? root.id + suggested.slice(1) : suggested.includes(":") ? suggested : `${root.id}:${suggested}`;
        if (!profileTargets.includes(normalized) && profileTargets.length < 16) profileTargets.push(normalized);
      }
      continue;
    }
    const entries = result.entries?.map(e => e.path + (e.kind === "directory" ? "/" : ""));
    if (entries) {
      for (const e of result.entries!.slice(0,30)) if (e.kind === "file" && e.path.length < 140) {
        candidates.set(e.path, [...(candidates.get(e.path) ?? []), root.id]);
      }
      if (entries.length > 30) step.limited = true;
      step.result.push(root.id + ": " + entries.slice(0, 30).join(" · "));
    } else if (!result.evidence.length) step.result.push(root.id + " 未命中，检索范围有限");
    for (const e of result.evidence) {
      if (!e.excerpt.trim() || all.some(other => other.id === e.id)) continue;
      if (step.evidence.length >= (action === "survey" ? roots.length * perRoot : deepMode ? 14 : 8) || step.evidence.filter(v => v.root === root.id).length >= (deepMode ? 6 : 4) || room < 2) {
        step.limited = true; break;
      }
      // Keep full lines and their coordinates. Long lines may need a smaller
      // window. Never shorten a quote while keeping the original line range.
      if (e.excerpt.length > maxExcerptChars) {
        const lines = e.excerpt.split("\n");
        let length = 0, n = 0;
        while (n < lines.length && length + lines[n]!.length < maxExcerptChars) length += lines[n++]!.length + 1;
        step.limited = true;
        const excerpt = lines.slice(0, n).join("\n");
        if (!excerpt.trim()) continue;
        step.evidence.push({ ...e, complete: undefined, excerpt, endLine: e.startLine + n - 1 });
      } else step.evidence.push(e);
      room -= 2;
    }
  }
  if (profileTargets.length) step.readTargets = profileTargets;
  else if (candidates.size) step.readTargets = [...candidates].sort((a,b) => b[1].length - a[1].length)
    .slice(0, 8).map(([name, ids]) => (ids.length > 1 ? "*" : ids[0]) + ":" + name);
  if (!step.evidence.length && action !== "list" && action !== "profile") step.warning = action === "search"
    ? "逐字搜索 " + JSON.stringify(input) + " 没有新片段。不能据此推断不存在。可用 survey 或检索单个短词。"
    : "没有新片段。可换查其他来源或结束。";
}

function citedFindings(text: string, visible: ReturnType<typeof investigationInput>["selected"]) {
  const labels = [...new Set(Array.from(text.matchAll(/\[(S\d+)\]/g), m => m[1]!))];
  const refs: typeof visible = [];
  for (const label of labels) {
    const item = visible.find(v => v.key === label);
    if (!item) return;
    refs.push(item);
  }
  return refs;
}

const DEEP_EXTERNAL_INVESTIGATION_WINDOW = 65_536;

// Run inside the existing conversation lease. The referenced project tasks
// supply read grants only, never a second loop, separate budget or permissions.
export async function runChatInvestigation(
  host: ConversationExecutionHost, task: FreeChatTask, window?: number, count?: TokenCounter,
) {
  const binding = task.conversation.context?.investigation;
  const externalAllowed = binding?.allowExternalModel === true && task.runtimeBinding.location !== "local";
  if (!binding || task.responseContract || (task.runtimeBinding.location !== "local" && !externalAllowed)) {
    fail("invalid_chat_investigation", 422);
  }
  const effectiveWindow = window ?? (externalAllowed ? DEEP_EXTERNAL_INVESTIGATION_WINDOW : LOCAL_CHAT_WINDOW);
  const source = await openChatInvestigationSources(host, binding.projects);
  const materials = investigationMaterials(task, host.investigationTrial);
  const needsSource = expectsSourceEvidence(materials.latestRequest);
  const snapshot = await (host.inspectAny ?? host.checkedAny)(() => false);
  const past = observations(snapshot.recent, task.turn);
  const verified: ChatSourceEvidence[] = [];
  for (;;) {
    let left!: Awaited<ReturnType<typeof host.effectiveAvailable>>;
    const state = await (host.inspectAny ?? host.checkedAny)(async current => {
      left = await host.effectiveAvailable(current);
    });
    const held = past.flatMap(x => x.evidence);
    const tools = left.toolCalls ?? Math.max(0, task.budget.maxToolCalls - state.task.usage.toolCalls);
    // A request to synthesize opens a review. Only a real resource or progress
    // limit closes the tool channel. Reserve checks for mounting and publishing.
    const attempts = past.filter(s => s.choice.action !== "synthesize").slice(-2);
    const stalled = attempts.length === 2 && attempts.every(x => x.warning);
    const publicationReads = files(held);
    const available = tools - publicationReads - files(held.filter(item =>
      !verified.some(v => key(v) === key(item) && v.hash === item.hash)));
    const stop = left.modelCalls <= 1 ? "剩余模型额度" : available < 3 ? "预留文件复核额度" :
      stalled ? "连续操作未取得进展" : undefined;
    const close = !!stop;
    const allowComputation = !!binding.allowComputation && available >= 5 && left.modelCalls >= (past.some(s => s.calculation) ? 3 : 4);
    const input = investigationInput(source, materials, past, close, effectiveWindow, count, allowComputation);
    const visible = input.selected.map(row => row.source);
    // Every newly mounted file and every resumed run gets source validation.
    const fresh = visible.filter(e => !verified.some(v => key(v) === key(e) && v.hash === e.hash));
    // Resuming loses the in-memory validation cache. Do not spend the last
    // read on mounting evidence if its mandatory publication check cannot fit.
    const required = files(fresh) + publicationReads;
    if (tools < required) await host.checkedAny(async s => {
      await source.checkInStore(s);
      await host.requireTools(s, required);
      return false as const;
    });
    if (fresh.length) await source.verify(fresh);
    verified.push(...fresh);
    // The first decision was admitted by openChatInvestigationSources. A
    // daemon can change while we are reading files or waiting on a model.
    // Recheck outside the journal lock, then fence grant changes inside it.
    if (past.length) await source.checkExecution();
    await host.checkedAny(async s => {
      await source.checkInStore(s);
      // The shared root budget may have changed during file I/O.
      if (publicationReads) await host.requireTools(s, publicationReads);
      await host.reserve(s, "model");
      event(s.task, "model", close ? "本轮收尾 · " + stop : input.review ? "交叉核对材料与原文，可继续补查" : "依据已获准资料决定下一步", { stage: "generating" });
      traceModelInput(s, input.prompt);
    });
    const start = performance.now();
    const response = await host.reasoner(input.prompt, host.signal, "free_chat", [], undefined, input.contract, undefined, source.check);
    const output = modelOutputText(response);
    const finishReason = modelFinishReason(response);
    const fields = providerJournalFields(response, state.task.usage.modelCalls + 1);
    await host.checkedAny(async s => {
      await source.checkInStore(s);
      traceModelReturn(s, Math.ceil(performance.now() - start), response, input.prompt);
      if (output.length > 126000) return host.preserveOverflow(s, output, s.runGeneration, fields);
      s.recent.push({ kind: "investigation_output", turn: task.turn, output, finishReason,
        methodReceipt: methodReceipt(task.id, materials.trialMethod), ...fields });
    });
    await source.check();
    if (output.length > 126000 || modelOutputIncomplete(response)) fail("model_output_incomplete", 422);
    let parsed;
    try { parsed = parseInvestigation(JSON.parse(output), input.selected, close, input.review, input.canCompute); } catch { /* bounded protocol repair below */ }
    // On the last turn a malformed model reply must never replace a real
    // calculation receipt. Only the Host may publish a partial result.
    const receipts = past.flatMap(s => s.calculation ? [s.calculation] : []);
    if (!parsed?.success && (close || input.review) && !(close && receipts.length)) fail("invalid_investigation_summary", 422);
    const choice: InvestigationChoice = parsed?.success ? parsed.data : { action: "answer", input: "", target: "" };
    choice.input = choice.input.trim();
    choice.target = choice.target.trim();
    const step: Observation = { kind: "investigation_step", turn: task.turn, choice, result: [], evidence: [], limited: false };
    // Only resolve links advertised in this exact input. Direct reads of
    // paths or line ranges never expand their scope.
    // Some providers repeat the search term in both arguments. It can
    // identify a previously advertised reference only in a single root.
    // Never guess a directory between grants, or reinterpret a selector.
    const repeatedTerm = source.roots.length === 1 && choice.target === choice.input &&
      !/^[RSM]\d+$/u.test(choice.target);
    const link = input.links.find(v =>
      (choice.action === "read" && !choice.input && v.ref === choice.target) ||
      (choice.action === "search" && v.search === choice.input && (repeatedTerm || v.ref === choice.target ||
        input.selected.some(row => row.key === v.ref && key(row.source) === choice.target))));
    if (link) {
      step.choice = { action: "search", target: link.root, input: link.search, gap: choice.gap };
      step.result.push("按 " + link.ref + " 的标识 " + link.search + " 查找关联记录。请按原文核对适用范围。");
    }
    if (choice.action === "answer" || choice.action === "ask") {
      // A failed tool attempt is not evidence. If the model stops instead of
      // repairing it, only publish Host receipts, never an improvised result.
      const unresolved = new Map<string, string>();
      for (const item of past) {
        if (item.choice.action !== "compute") continue;
        const target = JSON.stringify([item.choice.target.replaceAll(" ", ""), item.choice.input]);
        if (item.calculation) unresolved.delete(target);
        else if (item.rejectedComputation && item.warning) unresolved.set(target, item.warning);
      }
      const refs = citedFindings(choice.input, input.selected);
      const missing = input.calculations.flatMap(r => r.refs).filter(id => !refs?.some(v => v.key === id));
      // An explicit request to examine sources cannot be fulfilled by
      // a model's unsupported claim that it already checked them.
      const asksForInput = choice.action === "ask" && !claimsInspection(choice.input) && !investigationClaimGap(choice.input, []);
      if (needsSource && !visible.length && !asksForInput) {
        const attemptedRead = past.some(item => ["read", "search", "survey"].includes(item.choice.action));
        if (parsed?.success && (close || (attemptedRead && acknowledgesEvidenceLimit(choice.input)))) {
          await source.verify(held);
          return publishConversationReply(task.id, host, {
            kind: "reply",
            content: /\p{Script=Han}/u.test(materials.latestRequest)
              ? "本轮未取得可用于核对的原文，暂不能确认请求中的结论。你可以指定文件，或调整检索范围后再继续。"
              : "I did not obtain source text that could verify this. You can specify a file or adjust the scope so I can check again.",
          }, { fromHost: true, verificationOutcome: "insufficient_evidence", verifyLocalSources: source.checkInStore });
        }
        step.warning = "本轮缺少可核对的原文。先查询用户指定的信息，再据原文回答；证据不足则明确说明缺口。";
      } else if (parsed?.success && "gap" in parsed && parsed.gap) {
        step.warning = parsed.gap;
      } else if (missing.length) {
        step.warning = "对照计算所用片段并补齐出处 " + [...new Set(missing)].map(id => "[" + id + "]").join(" ");
      } else if (receipts.length && !choice.calculationConcern && /\p{N}/u.test(choice.input.replace(/\[S\d+\]|[A-Za-z][A-Za-z0-9_-]{2,63}/gu, ""))) {
        // A number appearing anywhere in the reply cannot prove what the
        // model associated it with. Keep quantitative output Host-owned.
        step.warning = "Host 会列出工具实际返回的值。引用输入片段，可用 calculationConcern 表明局限，不要复述结果。";
      } else if (!choice.input || !refs || (choice.action === "answer" && visible.length && !refs.length)) {
        step.warning = "回答需引用实际显示的片段编号，如 [S1]，不能引用其他编号。请重写结论。";
      }
      const hostOnly = unresolved.size > 0 || (close && !!step.warning && receipts.length > 0);
      if (!step.warning || hostOnly) {
        // Host receipts are independent of the bounded model window. Restore
        // their exact source labels from this turn, and recheck every file.
        await source.verify(held);
        const cited = new Set(hostOnly || receipts.length ? [] : refs?.map(row => row.key));
        const confirmed = receipts.map(r => {
          for (const ref of r.refs) cited.add(ref);
          const inputs = r.refs.map(ref => "[" + ref + "]").join(" ");
          const unit = r.unit ? " · 声明单位 `" + receiptText(r.unit) + "`" : "";
          return "- `" + receiptText(r.rule) + "` → `" + receiptText(r.value) + "`" + unit + " · " + inputs + " · `" + r.tool + "`";
        });
        const lines = held.flatMap((e, index) => {
          const label = "S" + (index + 1);
          if (!cited.has(label)) return [];
          const root = source.roots.find(r => r.id === e.root)!;
          return ["- [" + label + "] `" + clean(root.label + "/" + e.path) + ":" + e.startLine + "–" + e.endLine + "`"];
        });
        const result = confirmed.length ? ["**计算回执**", confirmed.join("\n")] : [];
        if (unresolved.size) {
          result.push("**计算未完成**。临时工具未通过全部检查，本轮无法交付完整的计算结论。",
            ...[...unresolved.values()].slice(-3).map(reason => "- " + reason),
            "可以重新选择资料后重试，或提供一组可核对的输入和预期结果。");
        } else if (hostOnly) {
          result.push("模型解释未通过交付检查。以上仅为工具返回值，请核对计算规则与单位是否适用。");
        } else {
          if (!confirmed.length) result.push(choice.input);
          else if (choice.calculationConcern) result.push(calculationConcerns[choice.calculationConcern]);
        }
        const used = new Set(held.map(e => e.root)).size;
        const bounds = held.some(e => !e.complete) || past.some(s => s.limited) || input.pages.length !== materials.pages.length || visible.length < held.length;
        const reopened = past.filter(s => s.reopened).length;
        const reason = stop ? "因" + stop + "停止，未覆盖的部分仍待核实。" : "";
        const calculations = receipts.length;
        const note = past.some(s => s.choice.action !== "synthesize" && !["answer","ask"].includes(s.choice.action)) || !!stop ? "\n\n---\n本轮读取到原文的目录 " + used + "/" + source.roots.length +
          "，共 " + files(held) + " 个文件" + (bounds ? "，部分结果受范围或上下文限制" : "") + "。" +
          (reopened ? "综合后请求补查 " + reopened + " 次。" : "") + (calculations ? "隔离计算 " + calculations + " 次，仅针对所选片段，通过样例与复算，规则适用性仍需核对。" : "") + reason + "只读调查，未运行项目测试。" : "";
        return publishConversationReply(task.id, host, {
          kind: "reply", content: result.join("\n\n") + note + (lines.length ? "\n\n" + lines.join("\n") : ""),
        }, { observation: fields.providerObservation, fromHost: hostOnly || receipts.length > 0, finishReason,
          ...(needsSource && !visible.length ? { verificationOutcome: "insufficient_evidence" as const } : {}),
          verifyLocalSources: source.checkInStore });
      }
    } else if (choice.action === "compute") {
      if (!input.canCompute || !binding.allowComputation) fail("invalid_chat_investigation", 422);
      const reuse = past.find(s => s.calculation?.tool === choice.input)?.calculation;
      if (past.some(s => s.calculation && s.choice.input === choice.input && s.choice.target === choice.target)) {
        step.warning = "同一计算已完成，请使用现有结果。";
      } else {
        const result = await runCalculation(host, source, choice, input.selected, task.turn, effectiveWindow, publicationReads, materials.latestRequest, reuse);
        if (typeof result === "string") {
          step.warning = result;
          step.rejectedComputation = true;
        }
        else step.calculation = result;
      }
    } else if (choice.action === "synthesize") {
      // The next pass may resolve a new question before publication.
      choice.input = choice.target = "";
    } else if (choice.action === "material") {
      const prior = past.at(-1)?.choice;
      const shown = input.pages.some(page => page.id === choice.target);
      if (!materials.pages.some(page => page.id === choice.target)) step.warning = "无此材料页。";
      else if (shown && past.some(s => s.choice.action === "material" && s.choice.target === choice.target)) {
        step.warning = "已读材料，不要重复。";
      } else if (!shown && prior?.action === "material" && prior.target === choice.target) {
        step.warning = `材料页 ${choice.target} 上次因上下文不足未能显示。`;
        step.limited = true;
      }
    } else if (choice.input.length > 200) step.warning = "工具参数过长，请使用短关键词。";
    else if (!close) await observe(source, step, past, available, materials.latestRequest, externalAllowed);
    if (close) fail("invalid_investigation_summary", 422);
    if (input.review) step.reopened = true;
    await host.checkedAny(async s => {
      await source.checkInStore(s);
      s.recent.push(step);
      event(s.task, "decision", step.warning ? "本轮观察不足，调整调查方向。" :
        step.calculation ? "临时计算工具通过样例与独立环境复算。" :
        choice.action === "synthesize" ? "开始综合核对，可继续调查。" :
        (step.reopened ? "综合后补查" : "已记录只读观察") + "，新增片段 " + step.evidence.length);
    });
    past.push(step);
  }
}
