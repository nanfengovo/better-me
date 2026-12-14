import type { AgentTask, CareerTask, CareerTaskEvent, ConversationTask } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { eventTitle } from "./event-title";
import { nodeState } from "./TraceGlyph";
import { relatedRequest, traceKpis, type Trace, type TraceRow } from "./trace-model";

/** The run projected as a DSH-style interactive workflow DAG: typed multi-field cards,
 * explicit channel sockets, parallel fan-out / fan-in, and retry feedback rails. */
export type WfKind = "entry" | "agent" | "lead" | "condition";
export type WfState = "idle" | "running" | "done" | "failed" | "waiting" | "stopped";
export type WfChannel = "prompt" | "structured" | "session" | "pass" | "fail";

export type WfField = {
  label: string;
  value: string;
  style?: "meta" | "box";
  tone?: "accent" | "good" | "warn" | "dim";
};
export type WfBranch = { id: "pass" | "fail"; label: string; matched: boolean };

export type WfNode = {
  id: string;
  kind: WfKind;
  /** Primary event selected when the card is clicked. */
  sequence: number;
  /** Every event folded into this card (request, receipt, lifecycle, confirmation). */
  sequences: number[];
  title: string;
  state: WfState;
  fields: WfField[];
  branches?: WfBranch[];
  /** Output sockets, in display order. */
  ports: WfChannel[];
  /** Output channels with at least one connected wire. */
  connectedOut: WfChannel[];
  /** Number of incoming wires (for `in` vs `in ×N`). */
  inCount: number;
  /** Optional source/reference badge count (`参考×N`) shown in the card header. */
  refCount?: number;
  durationMs?: number;
  at?: number;
  turn?: number;
  attempt: number;
  checkpoint: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type WfEdge = { id: string; from: string; to: string; channel: WfChannel; live: boolean };
export type WfLoop = {
  id: string;
  members: string[];
  fromId: string;
  toId: string;
  rounds: number;
  exhausted: boolean;
};
export type WfGraph = {
  nodes: WfNode[];
  edges: WfEdge[];
  loops: WfLoop[];
  width: number;
  height: number;
  summary: {
    elapsedMs: number;
    done: number;
    total: number;
    failed: number;
    tokens: number;
    outputTokens: number;
  };
};
export type Direction = "horizontal" | "vertical";
export type WfTaskInput = Pick<AgentTask, "status" | "runtimeBinding"> & Partial<AgentTask>;

export const CARD = {
  width: 248,
  gapX: 78,
  gapY: 28,
  header: 36,
  bodyPad: 8,
  rowGap: 5,
  metaRow: 24,
  boxRow: 54,
  footerPad: 8,
  portRow: 20,
} as const;

const clip = (text: string | undefined, max = 88) => {
  const value = (text ?? "").replace(/\s+/gu, " ").trim();
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
};

const isCareerLike = (task: WfTaskInput): task is CareerTask =>
  Boolean((!task.kind || task.kind === "resume_tailor") && "job" in task && task.job && "resume" in task && task.resume);

const isConvLike = (task: WfTaskInput): task is ConversationTask =>
  Boolean((task.kind === "free_chat" || task.kind === "experience_refine") && "conversation" in task && task.conversation);

const shortRuntime = (label: string) => {
  const clean = label.trim();
  const parts = clean.split(/\s*·\s*/u);
  return parts.length > 1 ? parts[parts.length - 1]! : clean;
};

function overlap(
  leftNode: Pick<WfNode, "at" | "durationMs">,
  leftRow: TraceRow,
  rightNode: Pick<WfNode, "at" | "durationMs">,
  rightRow: TraceRow,
): boolean {
  // Monotonic log order: if one step's receipt arrived before the other step started, they ran sequentially.
  if (leftRow.result && leftRow.result.sequence < rightRow.event.sequence) return false;
  if (rightRow.result && rightRow.result.sequence < leftRow.event.sequence) return false;
  if (leftNode.at === undefined || rightNode.at === undefined || !leftNode.durationMs || !rightNode.durationMs) return false;
  return Math.max(leftNode.at, rightNode.at) < Math.min(leftNode.at + leftNode.durationMs, rightNode.at + rightNode.durationMs);
}

function stateOf(row: TraceRow, isLast: boolean, task: WfTaskInput): WfState {
  // Free-chat holds `awaiting_answer` between completed turns; that is a finished turn, not a blocked HITL gate.
  const effectiveStatus = task.kind === "free_chat" && task.status === "awaiting_answer" ? "completed" : task.status;
  const state = nodeState(row, isLast, effectiveStatus);
  switch (state) {
    case "failed": return "failed";
    case "waiting": return "waiting";
    case "running": return "running";
    case "stopped": return "stopped";
    case "recorded":
      return row.event.kind === "model" || row.event.kind === "tool_call"
        ? (row.result ? "done" : "idle")
        : "done";
    default: return "done";
  }
}

type DecisionRole =
  | { action: "fold_criteria"; count: number }
  | { action: "fold_reuse"; call: number }
  | { action: "skills"; skills: string }
  | { action: "condition"; passed: boolean; note: string }
  | { action: "delivery"; note: string };

function classifyDecision(event: CareerTaskEvent, t: UiTranslator): DecisionRole {
  const { detail, chatActivity, trace } = event;
  const criteria = /^Recorded delivery criteria for this turn:\s*(\d+)/u.exec(detail);
  if (criteria) return { action: "fold_criteria", count: Number(criteria[1]) };
  const reuse = /^Reused exact pinned observation from tool call\s*(\d+)/u.exec(detail);
  if (reuse) return { action: "fold_reuse", call: Number(reuse[1]) };

  if (chatActivity?.stage === "skills" || /^Loaded conversation guidance:/u.test(detail)) {
    const loaded = chatActivity?.skills?.join(" · ") || /^Loaded conversation guidance:\s*(.+)/u.exec(detail)?.[1] || "";
    return { action: "skills", skills: loaded || t("按需对话技能", "Conversation skills") };
  }
  if (/^Conversation reply ready/u.test(detail) || /^已完成本轮只读核对/u.test(detail) || /^Waiting for user input/u.test(detail)) {
    return {
      action: "delivery",
      note: /^Waiting for user input/u.test(detail)
        ? t("等待你的下一轮输入", "Waiting for your next input")
        : t("已通过核对并交付回复；未越权写入简历或事实库", "Validated and delivered reply without resume or fact writes"),
    };
  }
  const failed = trace?.outcome === "failed" || trace?.outcome === "incomplete"
    || /^Rejected /u.test(detail) || /^Incomplete /u.test(detail) || /^Context budget exceeded/u.test(detail)
    || chatActivity?.reason !== undefined || chatActivity?.assessment === "invalid_evidence" || chatActivity?.assessment === "replan";
  const note = trace?.digest?.output
    || (/^Rejected conversational output:\s*([\w-]+)/u.exec(detail) ? t("回复未通过验收标准，打回重新生成", "Reply failed validation, sent back for retry")
      : /^Rejected decision:\s*([\w-]+)/u.exec(detail) ? t("模型输出格式或证据引用未通过校验，打回重做", "Decision rejected by Host guard, sent back for retry")
      : /^Validated read-only/u.test(detail) || /^Delivery evidence checked/u.test(detail) ? t("交付内容与只读证据引用一致", "Delivery verified against read-only evidence")
      : /^All four labeled job fields passed/u.test(detail) ? t("四个岗位字段全部通过原文核对", "All four job fields verified against source")
      : /^Qualified task-local/u.test(detail) ? t("任务内沙箱工具通过冻结用例核验", "Task-local tool passed frozen test cases")
      : chatActivity?.stage === "validating"
        ? t(`核验回复完整性${chatActivity.criteriaCount ? `及 ${chatActivity.criteriaCount} 项交付标准` : ""}`,
          `Verify reply completeness${chatActivity.criteriaCount ? ` and ${chatActivity.criteriaCount} criteria` : ""}`)
        : clip(detail) || t("执行 Host 确定性校验", "Run deterministic Host guard"));
  return { action: "condition", passed: !failed, note };
}

function turnUserPrompt(task: WfTaskInput, turn: number | undefined): string | undefined {
  if (isConvLike(task)) {
    const users = task.conversation.messages.filter(msg => msg.role === "user");
    const picked = (turn && turn >= 1 ? users[turn - 1] : undefined) ?? users[users.length - 1];
    if (picked?.content) return picked.content;
  }
  return task.objective;
}

function turnAssistantReply(task: WfTaskInput, turn: number | undefined): string | undefined {
  if (isConvLike(task)) {
    const assistants = task.conversation.messages.filter(msg => msg.role === "assistant");
    const picked = (turn && turn >= 1 ? assistants[turn - 1] : undefined) ?? task.reply ?? assistants[assistants.length - 1];
    if (picked?.content) return picked.content;
    if (task.partialOutput?.text) return task.partialOutput.text;
  }
  return undefined;
}

function refCountOf(row: TraceRow, trace: Trace, task: WfTaskInput, kind: WfKind): number | undefined {
  if (kind === "entry") {
    if (isCareerLike(task)) return 1 + (task.resume.fields.length ? 1 : 0) + task.materials.length + task.directories.length;
    if (isConvLike(task)) {
      const ctx = task.conversation.context;
      const count = (ctx?.resumeSummary || ctx?.resumeEditContext ? 1 : 0)
        + (ctx?.currentJob ? 1 : 0)
        + (ctx?.harvestedProjects?.length ?? 0)
        + (ctx?.investigation?.projects.length ?? 0);
      return count > 0 ? count : undefined;
    }
    return undefined;
  }
  const direct = row.result?.trace?.sourceIds ?? row.event.trace?.sourceIds;
  if (direct?.length) return new Set(direct).size;
  const req = relatedRequest(trace, row.event.sequence);
  const parts = req?.trace?.context?.parts;
  if (!parts?.length) return undefined;
  const unique = new Set(parts.flatMap(part => part.sourceIds));
  return unique.size > 0 ? unique.size : undefined;
}

function stageLabel(row: TraceRow, t: UiTranslator): string {
  const { event } = row;
  const activity = event.chatActivity;
  const effort = event.trace?.localTiming ? t("本地推理", "Local") : undefined;
  let stage: string;
  if (activity?.stage === "generating") {
    stage = activity.delivery === "plan" ? t("需求规划", "Plan")
      : activity.delivery === "draft" ? t("正文起草", "Draft")
      : activity.delivery === "review" ? t("正文复核", "Review")
      : t("对话推理", "Generate");
  } else if (activity?.stage === "retry" || (event.trace?.attempt ?? 1) > 1) {
    stage = t(`回环修复 #${event.trace?.attempt ?? 2}`, `Retry #${event.trace?.attempt ?? 2}`);
  } else if (event.kind === "tool_call") {
    stage = t("受控取证", "Evidence read");
  } else {
    switch (event.trace?.phase) {
      case "resume_text_plan": stage = t("选材规划", "Material plan"); break;
      case "resume_text_draft": stage = t("草稿生成", "Drafting"); break;
      case "resume_sentence_target": stage = t("原句定位", "Locate target"); break;
      case "resume_sentence_polish": stage = t("逐句改写", "Sentence polish"); break;
      case "decision": stage = t("行动规划", "Action plan"); break;
      case "studio_committee": stage = t("角色评审", "Role review"); break;
      case "jd_match": stage = t("匹配评估", "JD match"); break;
      default: stage = t("结构化推理", "Reasoning");
    }
  }
  return effort ? `${effort} · ${stage}` : stage;
}

function capabilityLabel(row: TraceRow, task: WfTaskInput, t: UiTranslator): string {
  const { event } = row;
  const activity = event.chatActivity;
  if (activity?.skills?.length) return `${t("技能", "Skills")} · ${activity.skills.join(", ")}`;
  if (activity?.skillCatalog === "offered") return t("standard (技能目录按需加载)", "standard (skill catalog)");
  if (activity?.skillCatalog === "using_loaded") return t("standard (复用已加载技能)", "standard (loaded skills)");
  if (activity?.skillCatalog === "context_budget" || activity?.skillCatalog === "model_budget") {
    return t("minimal (紧凑上下文模式)", "minimal (compact budget)");
  }
  if (event.kind === "tool_call") {
    const code = event.detail.split(/[\s:·]/u)[0] || "read";
    return /use_tool|build_tool/u.test(code)
      ? t(`quickjs-wasm (${code})`, `quickjs-wasm (${code})`)
      : t(`readonly (${code})`, `readonly (${code})`);
  }
  if (isCareerLike(task)) {
    return task.writingPolicy === "source_rewrite"
      ? t("strict (仅改措辞·禁编造)", "strict (source rewrite)")
      : t("standard (授权取证+补丁)", "standard (evidence + patch)");
  }
  return t("minimal (只读推理)", "minimal (read-only)");
}

function memoryField(row: TraceRow, trace: Trace, task: WfTaskInput, t: UiTranslator): WfField {
  const req = relatedRequest(trace, row.event.sequence);
  const mem = row.event.trace?.memory ?? req?.trace?.memory;
  const comp = row.event.trace?.compaction ?? req?.trace?.compaction;
  const ctx = row.event.trace?.context ?? req?.trace?.context;
  const savedPct = comp && comp.beforeBytes > comp.afterBytes
    ? Math.round((1 - comp.afterBytes / comp.beforeBytes) * 100)
    : ctx && ctx.beforeBytes > ctx.afterBytes
      ? Math.round((1 - ctx.afterBytes / ctx.beforeBytes) * 100)
      : 0;
  const compSuffix = savedPct > 0 ? ` · ${t(`压缩 −${savedPct}%`, `compact −${savedPct}%`)}` : "";

  if (mem && mem.recalled > 0) {
    return {
      label: t("记忆", "Mem"),
      value: `${t("开", "On")} · ${t(`召回 ${mem.recalled} 条`, `${mem.recalled} recalled`)}${compSuffix}`,
      style: "meta",
      tone: "good",
    };
  }
  const hasMount = ("memoryMount" in task && Boolean(task.memoryMount))
    || (isCareerLike(task) && Boolean(task.writingMemory));
  if (hasMount) {
    return {
      label: t("记忆", "Mem"),
      value: `${t("开 · 已挂载约束", "On · mounted")}${compSuffix}`,
      style: "meta",
      tone: "good",
    };
  }
  return {
    label: t("记忆", "Mem"),
    value: savedPct > 0 ? `${t("关", "Off")}${compSuffix}` : t("关", "Off"),
    style: "meta",
    tone: savedPct > 0 ? "accent" : "dim",
  };
}

function agentWorkSummary(row: TraceRow, task: WfTaskInput, t: UiTranslator): { label: string; value: string } {
  const digest = row.event.trace?.digest;
  const receipt = row.result?.trace?.digest;
  if (digest?.change) {
    const prefix = digest.change.field ? `${digest.change.field}：` : "";
    return {
      label: t("改写", "Edit"),
      value: clip(`${prefix}${digest.change.before} → ${digest.change.after}`, 110),
    };
  }
  const out = receipt?.output ?? digest?.output;
  if (out) return { label: t("产出", "Out"), value: clip(out, 110) };
  if (digest?.input || digest?.intent) {
    return { label: t("分工", "Work"), value: clip(digest.input ?? digest.intent, 110) };
  }

  const { event } = row;
  if (event.chatActivity?.delivery === "plan") {
    const count = event.chatActivity.criteriaCount ?? event.chatActivity.expectedItems;
    return {
      label: t("分工", "Work"),
      value: count
        ? t(`拆解用户意图并锁定 ${count} 项交付验收条件`, `Analyze intent and lock ${count} acceptance criteria`)
        : t("识别问题边界、所需技能目录与本轮交付条件", "Identify request scope, skills, and acceptance criteria"),
    };
  }
  if (event.chatActivity?.delivery === "draft" || event.trace?.phase === "free_chat") {
    const reply = turnAssistantReply(task, event.trace?.turn);
    if (reply) return { label: t("产出", "Out"), value: clip(reply, 110) };
  }
  if (isCareerLike(task)) {
    if (event.trace?.phase === "resume_text_plan" && task.writingPlan) {
      const picked = task.writingPlan.selections.filter(item => item.include).length;
      return {
        label: t("产出", "Out"),
        value: t(`选中 ${picked}/${task.writingPlan.selections.length} 条经历，提出 ${task.writingPlan.questions.length} 个核实问题`,
          `Selected ${picked}/${task.writingPlan.selections.length} items, ${task.writingPlan.questions.length} questions`),
      };
    }
    if ((event.trace?.phase === "resume_text_draft" || event.trace?.phase === "resume_sentence_polish") && task.draft?.patches.length) {
      const first = task.draft.patches[0]!;
      return {
        label: t("改写", "Edit"),
        value: clip(`${clip(first.originalText, 38)} → ${clip(first.proposedText, 52)}`, 110),
      };
    }
    const ids = row.result?.trace?.sourceIds ?? event.trace?.sourceIds;
    if (ids?.length && task.evidence?.length) {
      const found = task.evidence.find(item => ids.includes(item.id));
      if (found) return { label: t("证据", "Read"), value: clip(`${found.label}：「${found.excerpt}」`, 110) };
    }
  }
  return {
    label: t("分工", "Work"),
    value: clip(event.detail, 110) || eventTitle(event, t),
  };
}

function buildFields(node: WfNode, row: TraceRow, trace: Trace, task: WfTaskInput, t: UiTranslator): WfField[] {
  const runtime = shortRuntime(task.runtimeBinding?.label ?? "—");
  const effort = task.runtimeBinding && "effort" in task.runtimeBinding ? task.runtimeBinding.effort : undefined;
  const digest = row.event.trace?.digest;
  const receipt = row.result?.trace?.digest;

  if (node.kind === "entry") {
    const out: WfField[] = [
      { label: t("模型", "Model"), value: effort ? `${runtime} · ${effort}` : runtime, style: "meta" },
    ];
    if (isCareerLike(task)) {
      out.push({
        label: t("材料", "Refs"),
        value: t(`岗位 1 · 简历 ${task.resume.fields.length} 条${task.materials.length ? ` · 材料 ${task.materials.length}` : ""}`,
          `1 JD · ${task.resume.fields.length} fields`),
        style: "meta",
        tone: "accent",
      });
    }
    const prompt = digest?.intent ?? digest?.output ?? turnUserPrompt(task, row.event.trace?.turn);
    out.push({
      label: t("任务", "Task"),
      value: clip(prompt || (isCareerLike(task) ? `${task.job.title} · ${task.objective}` : eventTitle(row.event, t)), 112),
      style: "box",
    });
    return out;
  }

  if (node.kind === "condition") {
    const verifier = /^Local semantic/u.test(row.event.detail) && isCareerLike(task) && task.draft?.semanticReview?.verifier
      ? task.draft.semanticReview.verifier.model
      : row.event.kind === "model" ? runtime : t("Host 确定性守卫", "Host guard");
    const rule = receipt?.output ?? digest?.output ?? digest?.input ?? digest?.intent
      ?? (/^Local semantic/u.test(row.event.detail) && isCareerLike(task) && task.draft?.semanticReview
        ? t(`核验 ${task.draft.semanticReview.findings.length} 句改写：需逐条确认 ${task.draft.semanticReview.flaggedPatchIds.length} 处`,
          `Checked ${task.draft.semanticReview.findings.length} sentences, ${task.draft.semanticReview.flaggedPatchIds.length} flagged`)
        : clip(row.event.detail, 110) || t("核验上游输出完整性与证据一致性", "Verify output completeness and evidence entailment"));
    return [
      { label: t("校验", "Judge"), value: verifier, style: "meta" },
      { label: t("条件", "Rule"), value: clip(rule, 112), style: "box" },
    ];
  }

  if (node.kind === "lead") {
    const out: WfField[] = [];
    if (row.event.kind === "question") {
      const ask = digest?.output ?? digest?.input ?? (isCareerLike(task) ? task.question : undefined)
        ?? (isCareerLike(task) && task.writingPlan
          ? t(`请你确认 ${task.writingPlan.selections.filter(s => s.include).length} 条选材并回答 ${task.writingPlan.questions.length} 个问题`,
            `Confirm ${task.writingPlan.selections.filter(s => s.include).length} selections`)
          : clip(row.event.detail, 110));
      out.push({ label: t("待决", "Gate"), value: clip(ask || t("等待你的确认或补充", "Waiting for your confirmation"), 112), style: "box" });
      return out;
    }
    if (row.event.kind === "draft" && isCareerLike(task) && task.draft) {
      const flagged = task.draft.semanticReview?.flaggedPatchIds.length ?? 0;
      out.push({
        label: t("待审", "Draft"),
        value: t(`共 ${task.draft.patches.length} 处改写建议${flagged ? `（${flagged} 处需逐条确认）` : ""}`,
          `${task.draft.patches.length} patches ready for review`),
        style: "meta",
        tone: flagged ? "warn" : "accent",
      });
      const first = task.draft.patches[0];
      out.push({
        label: t("分工", "Review"),
        value: first
          ? clip(`${clip(first.originalText, 38)} → ${clip(first.proposedText, 52)}`, 112)
          : clip(digest?.output ?? t("逐条审阅批准后另存新版本，不覆盖原稿", "Approve item by item before saving"), 112),
        style: "box",
      });
      return out;
    }
    const summary = receipt?.output ?? digest?.output ?? turnAssistantReply(task, row.event.trace?.turn) ?? clip(row.event.detail, 110);
    out.push({
      label: t("交付", "Deliver"),
      value: clip(summary || eventTitle(row.event, t), 112),
      style: "box",
    });
    return out;
  }

  // Subagent / Tool worker card ("agent")
  const out: WfField[] = [
    {
      label: t("模型", "Model"),
      value: row.event.kind === "tool_call" ? t("Host 受控沙箱", "Host sandbox") : (effort ? `${runtime} · ${effort}` : runtime),
      style: "meta",
    },
    { label: t("阶段", "Stage"), value: stageLabel(row, t), style: "meta" },
    { label: t("能力", "Scope"), value: capabilityLabel(row, task, t), style: "meta", tone: "accent" },
    memoryField(row, trace, task, t),
  ];
  const meta = row.result?.trace ?? row.event.trace;
  if (meta?.inputTokens !== undefined || meta?.outputTokens !== undefined) {
    out.push({
      label: t("令牌", "Tokens"),
      value: `${(meta.inputTokens ?? 0).toLocaleString()} → ${(meta.outputTokens ?? 0).toLocaleString()}`,
      style: "meta",
    });
  }
  const work = agentWorkSummary(row, task, t);
  out.push({ label: work.label, value: work.value, style: "box" });
  return out;
}

/** Distinct turn numbers present in the trace (sorted ascending). */
export function workflowTurns(trace: Trace): number[] {
  const set = new Set<number>();
  for (const row of trace.rows) {
    if (row.event.trace?.turn !== undefined) set.add(row.event.trace.turn);
  }
  return [...set].sort((a, b) => a - b);
}

/** Fold the trace into DSH-style cards, parallel fan-out/fan-in edges, and retry loops. */
export function buildWorkflowGraph(
  trace: Trace,
  task: WfTaskInput,
  t: UiTranslator,
): Omit<WfGraph, "width" | "height"> {
  const nodes: WfNode[] = [];
  const owner = new Map<number, string>();
  const rowOf = new Map<string, TraceRow>();
  const startedAnchors = new Set<number>();
  const lastSeq = trace.rows[trace.rows.length - 1]?.event.sequence;
  const checkpoints = new Set<number>();
  if (isCareerLike(task)) {
    for (const point of task.checkpoints ?? []) checkpoints.add(point.sequence);
  }
  for (const row of trace.rows) {
    if (row.event.trace?.restartFrom !== undefined) checkpoints.add(row.event.trace.restartFrom);
  }

  for (const row of trace.rows) {
    const { event } = row;
    if (event.trace?.resultOf !== undefined) {
      const home = owner.get(event.trace.resultOf);
      if (home) {
        owner.set(event.sequence, home);
        continue;
      }
    }

    if (event.kind === "started") {
      const anchor = nodes[nodes.length - 1];
      if (anchor) {
        anchor.sequences.push(event.sequence);
        owner.set(event.sequence, anchor.id);
        startedAnchors.add(event.sequence);
        continue;
      }
    }

    if (event.kind === "budget") {
      if (!/exceeds remaining|Deferred investigation/u.test(event.detail) && nodes.length > 0) {
        const prev = nodes[nodes.length - 1]!;
        prev.sequences.push(event.sequence);
        owner.set(event.sequence, prev.id);
        continue;
      }
    }

    if (event.kind === "answer") {
      const question = [...nodes].reverse().find(
        item => item.kind === "lead" && rowOf.get(item.id)?.event.kind === "question" && !item.fields.some(f => f.label === t("拍板", "Confirm")),
      );
      if (question) {
        question.sequences.push(event.sequence);
        owner.set(event.sequence, question.id);
        question.state = "done";
        const confirmed = event.trace?.digest?.output
          ?? (isCareerLike(task) && task.writingConfirmation
            ? t(`已确认 ${task.writingConfirmation.selectedFieldIds.length} 条选材，回答 ${task.writingConfirmation.answers.length} 题`,
              `Confirmed ${task.writingConfirmation.selectedFieldIds.length} items`)
            : clip(event.detail, 96));
        if (confirmed) {
          question.fields.push({ label: t("拍板", "Confirm"), value: clip(confirmed, 96), style: "meta", tone: "good" });
        }
        continue;
      }
    }

    if (event.kind === "decision") {
      const role = classifyDecision(event, t);
      if (role.action === "fold_criteria") {
        const prev = [...nodes].reverse().find(item => item.kind === "agent");
        if (prev) {
          prev.sequences.push(event.sequence);
          owner.set(event.sequence, prev.id);
          prev.fields.splice(Math.max(0, prev.fields.length - 1), 0, {
            label: t("验收", "Rules"),
            value: t(`${role.count} 条本轮交付标准`, `${role.count} delivery criteria`),
            style: "meta",
            tone: "good",
          });
          continue;
        }
      }
      if (role.action === "fold_reuse") {
        const prev = [...nodes].reverse().find(item => item.kind === "agent");
        if (prev) {
          prev.sequences.push(event.sequence);
          owner.set(event.sequence, prev.id);
          continue;
        }
      }
    }

    // Standalone semantic review tool_result (no resultOf) acts as a Condition gate.
    const standaloneSemantic = event.kind === "tool_result" && /^Local semantic/u.test(event.detail);
    if (event.kind === "tool_result" && !standaloneSemantic) {
      const prev = nodes[nodes.length - 1];
      if (prev) {
        prev.sequences.push(event.sequence);
        owner.set(event.sequence, prev.id);
      }
      continue;
    }

    let kind: WfKind = "agent";
    let title = eventTitle(event, t);
    let customBranches: WfBranch[] | undefined;
    let customFields: WfField[] | undefined;

    if (event.kind === "created" || (event.kind === "answer" && !nodes.some(n => rowOf.get(n.id)?.event.kind === "question"))) {
      kind = "entry";
      if (event.kind === "answer") {
        title = event.trace?.turn ? t(`本轮输入 · 第 ${event.trace.turn} 轮`, `Turn ${event.trace.turn} input`) : t("本轮对话输入", "User input");
      } else {
        title = isConvLike(task) ? t("对话入口 (Lead)", "Lead (Conversation)") : t("任务入口 (Lead)", "Lead (Task entry)");
      }
    } else if (event.kind === "started") {
      kind = "entry";
    } else if (standaloneSemantic) {
      kind = "condition";
      title = t("语义核验门禁", "Semantic gate");
      const flagged = isCareerLike(task) ? (task.draft?.semanticReview?.flaggedPatchIds.length ?? 0) : 0;
      customBranches = [
        { id: "pass", label: t("通过", "Pass"), matched: flagged === 0 },
        { id: "fail", label: flagged > 0 ? t(`待确认 ${flagged}`, `Flagged ${flagged}`) : t("打回修复", "Retry"), matched: flagged > 0 },
      ];
    } else if (event.kind === "budget") {
      kind = "condition";
      title = t("额度保护门禁", "Budget guard");
      customBranches = [
        { id: "pass", label: t("继续", "Continue"), matched: false },
        { id: "fail", label: t("收束保护", "Guard stop"), matched: true },
      ];
    } else if (event.kind === "decision") {
      const role = classifyDecision(event, t);
      if (role.action === "skills") {
        kind = "agent";
        title = t("加载对话技能", "Load skills");
        customFields = [
          { label: t("执行", "Host"), value: t("技能装载器", "Skill loader"), style: "meta" },
          { label: t("能力", "Skills"), value: role.skills, style: "meta", tone: "accent" },
          { label: t("分工", "Work"), value: t(`注入技能规范：${role.skills}`, `Injected skills: ${role.skills}`), style: "box" },
        ];
      } else if (role.action === "delivery") {
        kind = "lead";
        title = t("Lead 终审交付", "Lead delivery");
        const reply = turnAssistantReply(task, event.trace?.turn);
        customFields = [
          { label: t("状态", "Gate"), value: t("校验通过 · 可继续对话", "Verified · ready"), style: "meta", tone: "good" },
          { label: t("交付", "Output"), value: clip(reply || role.note, 112), style: "box" },
        ];
      } else if (role.action === "condition") {
        kind = "condition";
        title = event.chatActivity?.stage === "validating" ? t("质量与验收门禁", "Validation gate") : title;
        customBranches = [
          { id: "pass", label: t("通过", "Pass"), matched: role.passed },
          { id: "fail", label: t("打回修复", "Retry"), matched: !role.passed },
        ];
        customFields = [
          { label: t("校验", "Judge"), value: t("Host 验收守卫", "Host validator"), style: "meta" },
          { label: t("条件", "Rule"), value: clip(role.note, 112), style: "box" },
        ];
      }
    } else if (event.trace?.phase === "verify") {
      kind = "condition";
      const outcome = (row.result ?? event).trace?.outcome;
      customBranches = [
        { id: "pass", label: t("通过", "Pass"), matched: outcome === "ok" },
        { id: "fail", label: t("打回修复", "Retry"), matched: outcome === "failed" || outcome === "incomplete" },
      ];
    } else if (event.kind === "question" || event.kind === "draft" || event.kind === "receipt" || event.kind === "stopped" || event.kind === "fact") {
      kind = "lead";
      if (event.kind === "question") title = t(`Lead 拍板 · ${title}`, `Lead gate · ${title}`);
      else if (event.kind === "draft") title = t("Lead 审阅 · 改写草稿", "Lead review · Draft");
      else if (event.kind === "receipt" && event.trace?.resultOf === undefined) title = t(`Lead 交付 · ${title}`, `Lead · ${title}`);
    }

    const state = stateOf(row, event.sequence === lastSeq, task);
    const attempt = event.chatActivity?.stage === "retry"
      ? Math.max(2, event.trace?.attempt ?? 2)
      : (event.trace?.attempt ?? 1);
    const ports: WfChannel[] = kind === "condition"
      ? []
      : kind === "lead"
        ? ["prompt", "structured"]
        : ["prompt", "structured", "session"];

    const node: WfNode = {
      id: `n${event.sequence}`,
      kind,
      sequence: event.sequence,
      sequences: [event.sequence],
      title,
      state,
      fields: [],
      branches: customBranches,
      ports,
      connectedOut: [],
      inCount: 0,
      refCount: refCountOf(row, trace, task, kind),
      durationMs: row.duration,
      at: row.at,
      turn: event.trace?.turn,
      attempt,
      checkpoint: checkpoints.has(event.sequence),
      x: 0,
      y: 0,
      w: CARD.width,
      h: 0,
    };
    if (row.result) node.sequences.push(row.result.sequence);
    node.fields = customFields ?? buildFields(node, row, trace, task, t);
    if (kind === "condition" && !node.branches) {
      const outcome = (row.result ?? event).trace?.outcome;
      node.branches = [
        { id: "pass", label: t("通过", "Pass"), matched: outcome !== "failed" && outcome !== "incomplete" },
        { id: "fail", label: t("打回修复", "Retry"), matched: outcome === "failed" || outcome === "incomplete" },
      ];
    }

    owner.set(event.sequence, node.id);
    rowOf.set(node.id, row);
    nodes.push(node);
  }

  // Build DAG edges with true parallel fan-out and fan-in (`in ×N`).
  const edges: WfEdge[] = [];
  const seen = new Set<string>();
  const byId = new Map(nodes.map(node => [node.id, node]));
  let anchorId: string | undefined;
  let leaves: string[] = [];
  const targetsInAnchor = new Set<string>();

  const channelBetween = (source: WfNode, target: WfNode, targetRow: TraceRow): WfChannel => {
    if (source.kind === "condition") {
      const failed = source.branches?.find(b => b.id === "fail")?.matched;
      return target.attempt > 1 || failed ? "fail" : "pass";
    }
    if (target.attempt > 1 && source.ports.includes("session")) return "session";
    const srcRow = rowOf.get(source.id);
    const structured = srcRow?.event.chatActivity?.delivery === "plan"
      || srcRow?.event.trace?.phase === "resume_text_plan"
      || srcRow?.event.trace?.phase === "decision"
      || srcRow?.event.trace?.phase === "career_coach"
      || srcRow?.event.kind === "question"
      || targetRow.event.kind === "draft";
    if (structured && source.ports.includes("structured")) return "structured";
    return "prompt";
  };

  const connect = (fromId: string, toNode: WfNode, toRow: TraceRow) => {
    if (fromId === toNode.id || seen.has(`${fromId}>${toNode.id}`)) return;
    const source = byId.get(fromId);
    if (!source) return;
    seen.add(`${fromId}>${toNode.id}`);
    const channel = channelBetween(source, toNode, toRow);
    if (!source.connectedOut.includes(channel)) source.connectedOut.push(channel);
    toNode.inCount += 1;
    edges.push({ id: `${fromId}>${toNode.id}`, from: fromId, to: toNode.id, channel, live: toNode.state === "running" });
  };

  nodes.forEach((node, index) => {
    const row = rowOf.get(node.id)!;
    if (index === 0) {
      anchorId = node.id;
      leaves = [node.id];
      return;
    }
    if (node.kind === "entry") {
      // Multi-turn view: a new turn's Entry connects from previous turn's leaves, then resets the turn anchor.
      for (const leaf of leaves) connect(leaf, node, row);
      anchorId = node.id;
      leaves = [node.id];
      targetsInAnchor.clear();
      return;
    }

    const rawParent = row.parent;
    const parentIsContainer = rawParent !== undefined && startedAnchors.has(rawParent);
    const explicitParentId = rawParent !== undefined && !parentIsContainer ? owner.get(rawParent) : undefined;
    const convergesAll = node.kind === "lead" || node.kind === "condition";

    if (convergesAll) {
      for (const leaf of leaves) connect(leaf, node, row);
      if (row.event.kind === "question") {
        anchorId = node.id;
        targetsInAnchor.clear();
      }
      leaves = [node.id];
      return;
    }

    if (explicitParentId && explicitParentId !== node.id && byId.has(explicitParentId)) {
      const pos = leaves.indexOf(explicitParentId);
      if (pos >= 0) {
        connect(explicitParentId, node, row);
        leaves.splice(pos, 1, node.id);
        return;
      }
      const parallelBatchFromExplicit = row.event.kind === "tool_call"
        && leaves.some(id => rowOf.get(id)?.event.kind === "tool_call" && rowOf.get(id)?.parent === rawParent);
      const parallelOverlapFromExplicit = leaves.some(id => {
        const peer = byId.get(id);
        const peerRow = rowOf.get(id);
        return Boolean(peer && peerRow && peerRow.parent === rawParent && overlap(peer, peerRow, node, row));
      });
      if (parallelBatchFromExplicit || parallelOverlapFromExplicit) {
        connect(explicitParentId, node, row);
        leaves.push(node.id);
        return;
      }
    }

    // Check if this step is a parallel sibling branching directly from the turn/stage anchor.
    const phase = row.event.trace?.phase;
    const parallelTarget = phase === "resume_sentence_target" && targetsInAnchor.size > 0 && anchorId !== undefined;
    if (phase === "resume_sentence_target") targetsInAnchor.add(node.id);

    const parallelToolBatch = row.event.kind === "tool_call"
      && leaves.length > 0
      && leaves.every(id => {
        const peer = rowOf.get(id);
        return peer?.event.kind === "tool_call" && peer.parent === row.parent;
      });

    const parallelOverlap = anchorId !== undefined
      && leaves.some(id => {
        const peerNode = byId.get(id);
        const peerRow = rowOf.get(id);
        return Boolean(peerNode && peerRow && peerRow.parent === row.parent && overlap(peerNode, peerRow, node, row));
      });

    const parallelCommittee = phase === "studio_committee"
      && node.attempt === 1
      && anchorId !== undefined
      && leaves.length > 0
      && leaves.every(id => rowOf.get(id)?.event.trace?.phase === "studio_committee" && byId.get(id)?.attempt === 1);

    if ((parallelTarget || parallelToolBatch || parallelOverlap || parallelCommittee) && anchorId) {
      const fanSource = parallelToolBatch
        ? (edges.find(e => e.to === leaves[0])?.from ?? anchorId)
        : anchorId;
      connect(fanSource, node, row);
      leaves.push(node.id);
      return;
    }

    for (const leaf of leaves) connect(leaf, node, row);
    if (row.event.kind === "question") {
      anchorId = node.id;
      targetsInAnchor.clear();
    }
    leaves = [node.id];
  });

  // Detect controlled retry loops (`↺ ×N`) and bind their feedback return rail endpoints.
  const loops: WfLoop[] = [];
  nodes.forEach((node, index) => {
    const row = rowOf.get(node.id)!;
    const isRetry = node.attempt >= 2 || row.event.chatActivity?.stage === "retry";
    if (!isRetry) return;
    const phase = row.event.trace?.phase;
    const earlier = nodes
      .slice(0, index)
      .reverse()
      .find(item => item.kind === "agent" && item.turn === node.turn && (rowOf.get(item.id)?.event.trace?.phase === phase || item.attempt === node.attempt - 1));
    if (!earlier) return;
    const startIdx = nodes.indexOf(earlier);
    // Prefer the failed Condition judge between the previous attempt and this retry as the return-rail origin.
    const between = nodes.slice(startIdx, index);
    const failedJudge = [...between]
      .reverse()
      .find(item => item.kind === "condition" && item.branches?.some(b => b.id === "fail" && b.matched));
    const nextNode = nodes[index + 1];
    const trailingFailedJudge = nextNode?.kind === "condition" && nextNode.branches?.some(b => b.id === "fail" && b.matched)
      ? index + 1
      : index;
    const slice = nodes.slice(startIdx, trailingFailedJudge + 1);
    const judge = (trailingFailedJudge > index ? nextNode : undefined) ?? failedJudge ?? node;
    const members = slice.map(item => item.id);
    const rounds = Math.max(1, node.attempt - 1);
    const existing = loops.find(loop => loop.members.includes(earlier.id));
    if (existing) {
      existing.members = [...new Set([...existing.members, ...members])];
      existing.fromId = judge.id;
      existing.rounds = Math.max(existing.rounds, rounds);
      existing.exhausted = existing.exhausted || node.state === "failed";
    } else {
      loops.push({
        id: `loop-${earlier.id}`,
        members,
        fromId: judge.id,
        toId: earlier.id,
        rounds,
        exhausted: node.state === "failed" || (judge.kind === "condition" && Boolean(judge.branches?.find(b => b.id === "fail")?.matched) && trailingFailedJudge === nodes.length - 1),
      });
    }
  });

  // Reflect retry feedback count on the loop entry node's `in ×N` badge, matching DSH.
  for (const loop of loops) {
    const target = byId.get(loop.toId);
    if (target) target.inCount += loop.rounds;
  }

  const kpis = traceKpis(trace);
  return {
    nodes,
    edges,
    loops,
    summary: {
      elapsedMs: trace.span,
      done: nodes.filter(node => node.state === "done").length,
      total: nodes.length,
      failed: nodes.filter(node => node.state === "failed").length,
      tokens: kpis.inputTokens,
      outputTokens: kpis.outputTokens,
    },
  };
}

export function footerHeight(node: Pick<WfNode, "branches" | "ports">): number {
  const rows = Math.max(1, node.branches ? node.branches.length : node.ports.length);
  return CARD.footerPad * 2 + rows * CARD.portRow;
}

export function heightOf(node: Pick<WfNode, "fields" | "branches" | "ports">): number {
  const list = node.fields.length ? node.fields : [{ label: "·", value: "—", style: "meta" as const }];
  const bodyRows = list.reduce((sum, field) => sum + (field.style === "box" ? CARD.boxRow : CARD.metaRow), 0)
    + Math.max(0, list.length - 1) * CARD.rowGap;
  return CARD.header + CARD.bodyPad * 2 + bodyRows + footerHeight(node);
}

/** Layered DAG layout: longest-path depth on the main axis, centred sibling stacks on the cross axis. */
export function layoutWorkflow(graph: Omit<WfGraph, "width" | "height">, direction: Direction): WfGraph {
  const depth = new Map<string, number>();
  const parents = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const list = parents.get(edge.to) ?? [];
    list.push(edge.from);
    parents.set(edge.to, list);
  }
  for (const node of graph.nodes) {
    node.h = heightOf(node);
    const p = parents.get(node.id) ?? [];
    depth.set(node.id, p.length ? Math.max(...p.map(id => (depth.get(id) ?? 0) + 1)) : 0);
  }
  const layers = new Map<number, WfNode[]>();
  for (const node of graph.nodes) {
    const level = depth.get(node.id) ?? 0;
    const list = layers.get(level) ?? [];
    list.push(node);
    layers.set(level, list);
  }

  const horizontal = direction === "horizontal";
  const padX = graph.loops.length ? 34 : 12;
  const padY = graph.loops.length ? 48 : 12;
  const extent = (list: WfNode[]) =>
    list.reduce((sum, node) => sum + (horizontal ? node.h : node.w), 0) + Math.max(0, list.length - 1) * CARD.gapY;
  const widest = Math.max(0, ...[...layers.values()].map(extent));
  let main = horizontal ? padX : padY;
  let totalWidth = 0;
  let totalHeight = 0;

  for (const level of [...layers.keys()].sort((a, b) => a - b)) {
    const list = layers.get(level)!;
    let cross = (horizontal ? padY : padX) + (widest - extent(list)) / 2;
    const layerMain = horizontal ? CARD.width : Math.max(...list.map(node => node.h));
    for (const node of list) {
      if (horizontal) {
        node.x = main;
        node.y = cross;
        cross += node.h + CARD.gapY;
      } else {
        node.x = cross;
        node.y = main;
        cross += node.w + CARD.gapY;
      }
    }
    main += layerMain + (horizontal ? CARD.gapX : CARD.gapY + 34);
  }

  for (const node of graph.nodes) {
    totalWidth = Math.max(totalWidth, node.x + node.w + padX);
    totalHeight = Math.max(totalHeight, node.y + node.h + (graph.loops.length ? 24 : 12));
  }
  return { ...graph, width: totalWidth, height: totalHeight };
}

export type Point = { x: number; y: number };

/** Exact center of the n-th output socket (or branch socket on a Condition card). */
export function outPoint(node: WfNode, direction: Direction, channel: WfChannel): Point {
  if (direction === "vertical") {
    if (node.branches) {
      const idx = Math.max(0, node.branches.findIndex(b => b.id === channel));
      const offset = (idx - (node.branches.length - 1) / 2) * 36;
      return { x: node.x + node.w / 2 + offset, y: node.y + node.h };
    }
    return { x: node.x + node.w / 2, y: node.y + node.h };
  }
  const fTop = node.y + node.h - footerHeight(node);
  if (node.branches) {
    const idx = Math.max(0, node.branches.findIndex(branch => branch.id === channel));
    return { x: node.x + node.w, y: fTop + CARD.footerPad + idx * CARD.portRow + CARD.portRow / 2 };
  }
  const normalized = channel === "fail" || channel === "pass" ? "prompt" : channel;
  const idx = Math.max(0, node.ports.indexOf(normalized));
  return { x: node.x + node.w, y: fTop + CARD.footerPad + idx * CARD.portRow + CARD.portRow / 2 };
}

/** Exact center of the `in` socket in the card footer (or top edge in vertical layout). */
export function inPoint(node: WfNode, direction: Direction): Point {
  if (direction === "vertical") return { x: node.x + node.w / 2, y: node.y };
  const fTop = node.y + node.h - footerHeight(node);
  return { x: node.x, y: fTop + CARD.footerPad + CARD.portRow / 2 };
}

export function wirePath(from: Point, to: Point, direction: Direction): string {
  if (direction === "vertical") {
    const bend = Math.max(26, Math.abs(to.y - from.y) * 0.5);
    return `M ${from.x} ${from.y} C ${from.x} ${from.y + bend}, ${to.x} ${to.y - bend}, ${to.x} ${to.y}`;
  }
  const bend = Math.max(36, Math.abs(to.x - from.x) * 0.48);
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
}

export function loopRect(graph: WfGraph, loop: WfLoop, margin = 12) {
  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const id of new Set(loop.members)) {
    const node = nodeById.get(id);
    if (!node) continue;
    count += 1;
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.w);
    maxY = Math.max(maxY, node.y + node.h);
  }
  if (!count) return undefined;
  return { x: minX - margin, y: minY - margin, w: maxX - minX + margin * 2, h: maxY - minY + margin * 2 };
}

/** Top (horizontal) or side (vertical) feedback return rail path + `↺ ×N` pill center. */
export function loopRail(graph: WfGraph, loop: WfLoop, direction: Direction): { path: string; badge: Point } | undefined {
  const box = loopRect(graph, loop, 12);
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const from = byId.get(loop.fromId);
  const to = byId.get(loop.toId);
  if (!box || !from || !to) return undefined;
  const out = outPoint(from, direction, from.branches ? "fail" : "session");
  const inp = inPoint(to, direction);
  const r = 12;

  if (direction === "vertical") {
    const rx = box.x + box.w + 16;
    const path = [
      `M ${out.x} ${out.y}`,
      `L ${out.x} ${out.y + 10}`,
      `Q ${out.x} ${out.y + 18} ${out.x + r} ${out.y + 18}`,
      `L ${rx - r} ${out.y + 18}`,
      `Q ${rx} ${out.y + 18} ${rx} ${out.y + 18 - r}`,
      `L ${rx} ${inp.y - 14 + r}`,
      `Q ${rx} ${inp.y - 14} ${rx - r} ${inp.y - 14}`,
      `L ${inp.x + r} ${inp.y - 14}`,
      `Q ${inp.x} ${inp.y - 14} ${inp.x} ${inp.y - 4}`,
      `L ${inp.x} ${inp.y}`,
    ].join(" ");
    return { path, badge: { x: rx, y: (out.y + inp.y) / 2 } };
  }

  const rx = Math.max(out.x, box.x + box.w) + 14;
  const lx = Math.min(inp.x, box.x) - 14;
  const topY = box.y - 18;
  const path = [
    `M ${out.x} ${out.y}`,
    `L ${rx - r} ${out.y}`,
    `Q ${rx} ${out.y} ${rx} ${out.y - r}`,
    `L ${rx} ${topY + r}`,
    `Q ${rx} ${topY} ${rx - r} ${topY}`,
    `L ${lx + r} ${topY}`,
    `Q ${lx} ${topY} ${lx} ${topY + r}`,
    `L ${lx} ${inp.y - r}`,
    `Q ${lx} ${inp.y} ${lx + r} ${inp.y}`,
    `L ${inp.x} ${inp.y}`,
  ].join(" ");
  return { path, badge: { x: (lx + rx) / 2, y: topY } };
}

/** Zoom and pan offset that fit 100% of the graph inside the viewport (used by the Fit button). */
export function fitView(
  graph: Pick<WfGraph, "width" | "height">,
  viewport: { width: number; height: number },
  padding = 20,
) {
  if (!graph.width || !graph.height || !viewport.width || !viewport.height) return { k: 1, x: 0, y: 0 };
  const availH = Math.max(120, viewport.height - 36);
  const k = Math.max(0.22, Math.min(1, (viewport.width - padding * 2) / graph.width, (availH - padding * 2) / graph.height));
  return {
    k,
    x: Math.round((viewport.width - graph.width * k) / 2),
    y: Math.round(Math.max(12, (availH - graph.height * k) / 2)),
  };
}

/** Readable initial camera: fits the whole graph when `k >= 0.56`; on very wide pipelines inside
 * a narrow side sheet, keeps text legible (`k >= 0.62`) and centres on the selected/active step. */
export function initialView(
  graph: Pick<WfGraph, "width" | "height" | "nodes">,
  viewport: { width: number; height: number },
  focusSequence?: number,
  padding = 20,
) {
  const full = fitView(graph, viewport, padding);
  if (full.k >= 0.56 || !graph.nodes.length) return full;
  const availH = Math.max(140, viewport.height - 38);
  const crossFit = graph.width >= graph.height
    ? (availH - padding * 2) / Math.min(graph.height, 480)
    : (viewport.width - padding * 2) / Math.min(graph.width, 620);
  const k = Math.min(0.82, Math.max(0.62, crossFit));
  const focus = (focusSequence !== undefined ? graph.nodes.find(n => n.sequences.includes(focusSequence)) : undefined)
    ?? graph.nodes[graph.nodes.length - 1]!;

  const x = graph.width * k <= viewport.width - padding * 2
    ? Math.round((viewport.width - graph.width * k) / 2)
    : Math.round(Math.max(viewport.width - padding - graph.width * k, Math.min(padding, viewport.width / 2 - (focus.x + focus.w / 2) * k)));

  const y = graph.height * k <= availH - padding * 2
    ? Math.round(Math.max(12, (availH - graph.height * k) / 2))
    : Math.round(Math.max(availH - padding - graph.height * k, Math.min(12, availH / 2 - (focus.y + focus.h / 2) * k)));

  return { k, x, y };
}
