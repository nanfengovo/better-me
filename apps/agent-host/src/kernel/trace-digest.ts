import {
  isCareerTask,
  type AgentTask,
  type CareerTask,
  type CareerTaskEvent,
  type CareerTaskEventTrace,
  type CareerTraceCompaction,
  type CareerTraceDigest,
  type CareerTraceMemoryRecall,
} from "@better-me/agent-contracts";
import { workingContextProjection } from "../memory/working-context.js";
import { splitSentences } from "../tasks/evidence.js";
import type { AnyStore } from "./kernel-helpers.js";

/** Owner-visible step summaries. Built deterministically from data the Host
 * already holds when an event is committed: no extra model call, no prompt
 * rules, credentials, provider identifiers or source fingerprints. */

type Phase = CareerTaskEventTrace["phase"];
type Context = NonNullable<CareerTaskEventTrace["context"]>;
type PartKind = Context["parts"][number]["kind"];
type Fact = NonNullable<CareerTraceDigest["facts"]>[number];
type MemoryItem = CareerTraceMemoryRecall["items"][number];
type Row = Record<string, unknown>;

const TEXT = 280;

/** Collapse whitespace and cut at a code point boundary. */
export function clip(text: unknown, max = TEXT): string {
  const flat = String(text ?? "").replace(/\s+/gu, " ").trim();
  const chars = Array.from(flat);
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : flat;
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes}B` : `${(bytes / 1024).toFixed(1)}KB`;
}

const fact = (label: string, value: unknown): Fact => ({ label: clip(label, 60), value: clip(value, 240) });

function compact(digest: CareerTraceDigest): CareerTraceDigest | undefined {
  const out: CareerTraceDigest = {};
  if (digest.title) out.title = clip(digest.title, 120);
  if (digest.intent) out.intent = clip(digest.intent);
  if (digest.input) out.input = clip(digest.input);
  if (digest.output) out.output = clip(digest.output);
  if (digest.change && (digest.change.before || digest.change.after)) {
    out.change = {
      ...(digest.change.field ? { field: clip(digest.change.field, 160) } : {}),
      before: clip(digest.change.before), after: clip(digest.change.after),
    };
  }
  const facts = digest.facts?.filter(item => item.value).slice(0, 12);
  if (facts?.length) out.facts = facts;
  return Object.keys(out).length ? out : undefined;
}

const phaseTitles: Partial<Record<NonNullable<Phase>, string>> = {
  decision: "决定下一步",
  resume_text_plan: "分析岗位与选材",
  resume_text_draft: "按确认生成改写",
  resume_sentence_target: "定位要改写的句子",
  resume_sentence_polish: "逐句改写",
  tool_source: "生成任务内工具源码",
  tool: "调用工具",
  verify: "核验",
  free_chat: "自由对话",
  experience_refine: "打磨经历",
  job_search_comparison: "比较岗位",
  employer_discovery: "发现雇主",
  resume_replacement: "生成简历替换建议",
  resume_candidate: "生成简历候选",
  resume_candidate_bound: "生成简历候选",
  project_understanding: "理解项目",
  jd_match: "岗位匹配分析",
  mock_interview: "模拟面试",
  career_coach: "职业辅导",
  jd_intake: "提取岗位信息",
  jd_ocr: "识别岗位截图",
  studio_analysis: "工作室分析",
  studio_committee: "多角色评审",
  career_inventory: "盘点职业素材",
  growth_practice: "成长练习",
};
export const phaseTitle = (phase: Phase) => (phase && phaseTitles[phase]) || "模型请求";

export const toolTitles: Record<string, string> = {
  discover_tools: "刷新可用工具", decompose_job: "拆解岗位要求", list_evidence: "列出证据", read_evidence: "读取证据",
  read_job: "读取岗位", read_resume: "读取简历", search_materials: "搜索材料", read_material: "读取材料",
  list_directory: "列出目录", search_directory: "搜索目录", read_file: "读取文件", build_tool: "生成任务内工具",
  use_tool: "运行任务内工具", review_evidence: "核对证据",
};

const codeLabels: Record<string, string> = {
  model_call_budget: "模型调用额度用尽",
  tool_call_budget: "工具调用额度用尽",
  active_time_budget: "活动时间额度用尽",
  active_time_budget_estimate: "预计剩余时间不足以完成下一次推理",
  account_model_budget_exhausted: "账户模型额度用尽",
  account_tool_budget_exhausted: "账户工具额度用尽",
  career_closing_budget: "剩余额度不足以完成一次已核验的决定",
  host_restarted: "主机重启，之前的请求不会重放",
  decision_repair_exhausted: "模型连续多次给出无效决定",
  model_output_incomplete: "模型输出被截断",
  local_chat_context_limit: "上下文超过本地模型窗口",
  task_memory_invalidated: "记忆已变化，需要重新开始",
  source_changed_new_comparison_required: "引用来源已变化，需要重新比对",
  checkpoint_source_unavailable: "检查点来源不可用",
  invalid_json: "模型输出不是合法 JSON",
  invalid_decision: "模型决定不符合约定格式",
  read_job_and_resume_first: "需要先读取岗位和简历才能追问",
  question_already_answered: "这个问题已经回答过",
  decision_too_large: "模型输出过大",
  decision_output_budget: "模型输出超过上限",
  tool_not_granted: "工具未获授权",
  material_not_granted: "材料未获授权",
  invalid_source_rewrite: "改写结果格式无效",
  invalid_source_rewrite_target: "定位句子的结果无效",
  writing_draft_changed: "草稿在核验期间发生变化",
  review_not_executed: "核对未执行",
  not_found: "没有找到对应内容",
  interaction_lease_invalid: "交互授权已失效",
  tool_version_revoked: "工具版本已撤回",
  tool_recipe_not_supported: "不支持的工具配方",
  user_paused: "你暂停了任务",
};
export const codeLabel = (code: unknown) => {
  const value = String(code ?? "").trim();
  return codeLabels[value] ?? value;
};

const statusLabels: Record<string, string> = {
  paused: "已暂停", interrupted: "已中断", failed: "失败", budget_exhausted: "额度用尽", revoked: "已撤回",
  awaiting_answer: "等待你回答", awaiting_review: "等待你审阅", completed: "已完成", running: "运行中", ready: "就绪",
};

const focusLabels: Record<string, string> = {
  metric: "数字口径", scope: "范围", ownership: "本人分工", environment: "环境", wording: "措辞", tense: "时态",
};
function limitLabel(limit: string) {
  if (limit.startsWith("Test/staging")) return "仅测试/预发环境，不写生产或上线";
  if (limit.startsWith("Contributor")) return "仅参与者，不升级为负责人";
  if (limit === "Cache scope only.") return "仅限缓存范围";
  if (limit.startsWith("Keep original numbers")) return "保留原始数字、单位与口径";
  const preserve = /^Preserve (\S+)\./u.exec(limit);
  if (preserve) return `保留${focusLabels[preserve[1]!] ?? preserve[1]}，不确定时先确认`;
  return limit;
}

// --- Career resume coordinates --------------------------------------------------

function experienceOf(task: CareerTask, fieldId: string) {
  const field = task.resume.fields.find(item => item.id === fieldId);
  return field?.targetRef.kind === "claim_text" ? field.targetRef.experienceId : undefined;
}

export function fieldLabel(task: AgentTask, fieldId: string): string {
  if (!isCareerTask(task)) return "字段";
  const field = task.resume.fields.find(item => item.id === fieldId);
  if (!field) return "简历字段";
  if (field.targetRef.kind !== "claim_text") return "个人简介";
  const experienceId = field.targetRef.experienceId;
  const experiences = [...new Set(task.resume.fields.flatMap(item => item.targetRef.kind === "claim_text" ? [item.targetRef.experienceId] : []))];
  const claims = task.resume.fields.filter(item => item.targetRef.kind === "claim_text" && item.targetRef.experienceId === experienceId);
  return `经历 ${experiences.indexOf(experienceId) + 1} · 第 ${claims.indexOf(field) + 1} 条`;
}

function experienceCount(task: CareerTask, fieldIds?: Iterable<string>) {
  const ids = fieldIds ? new Set(fieldIds) : undefined;
  return new Set(task.resume.fields.filter(item => !ids || ids.has(item.id))
    .map(item => item.targetRef.kind === "claim_text" ? item.targetRef.experienceId : "profile")).size;
}

/** The first sentence that differs, or the whole field when the split changed. */
export function sentenceChange(before: string, after: string) {
  const a = splitSentences(before);
  const b = splitSentences(after);
  if (a.length === b.length) {
    const index = a.findIndex((sentence, i) => sentence !== b[i]);
    if (index >= 0) return { before: a[index]!, after: b[index]!, index };
  }
  return { before, after };
}

// --- Model request ---------------------------------------------------------------

const partLabels: Record<PartKind, string> = {
  rules: "规则", job: "岗位原文", resume: "简历", evidence: "证据", memory: "记忆", history: "历史",
  answers: "回答", tools: "工具清单", other: "其他",
};
const partOrder: PartKind[] = ["job", "resume", "evidence", "answers", "memory", "history", "tools", "rules", "other"];

export function contextInputSummary(task: AgentTask, context: Context | undefined, memory?: CareerTraceMemoryRecall) {
  if (!context) return;
  const parts = [...context.parts].filter(part => part.afterBytes > 0)
    .sort((a, b) => partOrder.indexOf(a.kind) - partOrder.indexOf(b.kind));
  const labels = parts.map(part => {
    const size = formatBytes(part.afterBytes);
    switch (part.kind) {
      case "resume": {
        if (isCareerTask(task) && part.sourceIds.length) {
          const fields = new Set(task.evidence.filter(item => part.sourceIds.includes(item.id))
            .map(item => item.sourceId.startsWith("resume:") ? item.sourceId.slice(7) : item.sourceId));
          return `简历 ${experienceCount(task, fields) || fields.size} 段经历 ${size}`;
        }
        return `简历 ${size}`;
      }
      case "evidence":
        return part.sourceIds.length ? `证据 ${part.sourceIds.length} 段 ${size}` : `证据 ${size}`;
      case "memory":
        return memory?.recalled ? `记忆 ${memory.recalled} 条 ${size}` : `记忆 ${size}`;
      default:
        return `${partLabels[part.kind]} ${size}`;
    }
  });
  return labels.join(" · ");
}

function latestUserText(task: AgentTask): string | undefined {
  const conversation = (task as { conversation?: { messages?: { role: string; content: string }[] } }).conversation;
  const message = [...(conversation?.messages ?? [])].reverse().find(item => item.role === "user");
  return message?.content;
}

function requestIntent(s: AnyStore, entry: CareerTaskEvent, phase: Phase): string | undefined {
  const task = s.task;
  if (isCareerTask(task)) {
    const cursor = s.rewriteCursors?.[entry.sequence];
    switch (phase) {
      case "decision": {
        const job = task.evidence.some(item => item.kind === "job");
        const resume = task.evidence.some(item => item.kind === "resume");
        const state = !job ? "尚未读取岗位原文" : !resume ? "尚未读取简历" : "已读岗位与简历，可以起草或追问";
        return `根据目标「${clip(task.objective, 80)}」选择下一步：${state}`;
      }
      case "resume_text_plan":
        return `从 ${task.resume.fields.length} 条简历内容中挑选与「${clip(task.job.title, 60)}」相关的经历，并列出需要你补充的问题`;
      case "resume_text_draft": {
        const answers = task.writingConfirmation?.answers.length ?? 0;
        return `按你确认的 ${task.writingConfirmation?.selectedFieldIds.length ?? 0} 条选材生成改写建议${answers ? `，并使用你的 ${answers} 条回答` : ""}`;
      }
      case "resume_sentence_target": {
        if (!cursor) return "在字段中定位最该改写的一句";
        const field = task.resume.fields.find(item => item.id === cursor.fieldId);
        return `在${fieldLabel(task, cursor.fieldId)}的 ${field ? splitSentences(field.originalText).length : 0} 句中定位最该改写的一句`;
      }
      case "resume_sentence_polish": {
        if (!cursor || cursor.sentenceIndex === undefined) return "改写选定的句子";
        const field = task.resume.fields.find(item => item.id === cursor.fieldId);
        const sentence = field ? splitSentences(field.originalText)[cursor.sentenceIndex] : undefined;
        const retry = cursor.attempt === 2 ? `；上次未通过核验（${codeLabel(cursor.issue ?? "retry")}），重写` : "";
        return `改写${fieldLabel(task, cursor.fieldId)}第 ${cursor.sentenceIndex + 1} 句：「${clip(sentence, 160)}」${retry}`;
      }
      case "tool_source":
        return "为材料逐行拆分生成任务内工具源码（不安装）";
      default:
        return `目标：「${clip(task.objective, 160)}」`;
    }
  }
  const text = latestUserText(task);
  if (text) return `回应：「${clip(text, 160)}」`;
  return task.objective ? `目标：「${clip(task.objective, 160)}」` : undefined;
}

function requestTitle(s: AnyStore, entry: CareerTaskEvent, phase: Phase) {
  const cursor = s.rewriteCursors?.[entry.sequence];
  const base = phaseTitle(phase);
  if (phase === "resume_sentence_polish" && cursor?.sentenceIndex !== undefined) {
    return `${cursor.attempt === 2 ? "重写" : "改写"}第 ${cursor.sentenceIndex + 1} 句`;
  }
  return entry.trace?.attempt && entry.trace.attempt > 1 ? `${base}（第 ${entry.trace.attempt} 次）` : base;
}

const memoryFreePhases = new Set<Phase>(["decision", "tool_source", "resume_sentence_target", "tool", "verify"]);

/** Which reviewed memories entered this request. Only the projection that
 * actually compiled the prompt is used, so nothing is re-ranked here. */
export function memoryRecall(task: AgentTask, phase: Phase, fieldId?: string): CareerTraceMemoryRecall | undefined {
  if (memoryFreePhases.has(phase)) return;
  if (!isCareerTask(task) && task.kind !== "mock_interview" && task.kind !== "free_chat") return;
  const context = workingContextProjection(task as never);
  if (!context) return;
  const items: MemoryItem[] = [];
  const career = isCareerTask(task) ? task : undefined;
  const polish = phase === "resume_sentence_polish";
  const targets = new Set(polish && fieldId ? [fieldId]
    : career?.writingConfirmation?.selectedFieldIds ?? career?.resume.fields.map(item => item.id) ?? []);
  const targetExperiences = new Set(career ? [...targets].map(id => experienceOf(career, id)).filter(Boolean) : []);
  const match = (id: string): MemoryItem["match"] =>
    targets.has(id) ? "direct" : career && targetExperiences.has(experienceOf(career, id)) ? "related" : "related";
  const included = new Set(context.includedConstraints.map(rule => JSON.stringify([rule.fieldId, rule.focus, rule.limits])));
  for (const rule of context.constraints) {
    if (polish && rule.fieldId !== fieldId) continue;
    const label = `${fieldLabel(task, rule.fieldId)} · ${focusLabels[rule.focus] ?? rule.focus}：${rule.limits.map(limitLabel).join("；")}`;
    items.push({ kind: "correction", label: clip(label, 240), match: match(rule.fieldId), use: "constraint",
      included: included.has(JSON.stringify([rule.fieldId, rule.focus, rule.limits])), ref: rule.fieldId });
  }
  const localChecks = task.runtimeBinding.location === "local";
  for (const skill of context.guidance) {
    if (polish && (!localChecks || (skill.forFields && fieldId && !skill.forFields.includes(fieldId)))) continue;
    const direct = skill.forFields?.some(id => targets.has(id));
    items.push({ kind: "skill", label: clip(`写作 Skill · ${skill.name}`, 240), match: direct ? "direct" : "related",
      use: "guidance", included: true });
  }
  if (!polish) {
    for (const row of context.preferences) {
      items.push({ kind: "preference", label: clip(`偏好 · ${row.topic}：${row.value ?? ""}`, 240), match: "related", use: "relevance", included: true });
    }
    for (const gap of context.practice) {
      items.push({ kind: "practice", label: clip(`练习线索 · ${gap}`, 240), match: "related", use: "guidance", included: true });
    }
    for (const page of context.pages) {
      items.push({ kind: "project", label: clip(`项目页 · ${page}`, 240), match: "related", use: "guidance", included: true });
    }
    for (const project of context.projects) {
      const check = project.status === "check-contribution" ? "核对本人贡献" : "核对来源";
      items.push({ kind: "project", label: clip(`项目线索 · ${fieldLabel(task, project.fieldId)} · ${check}`, 240),
        match: match(project.fieldId), use: "guidance", included: true, ref: project.fieldId });
    }
  }
  if (!items.length) return;
  const kept = items.slice(0, 40);
  const used = kept.filter(item => item.included);
  return {
    recalled: used.length,
    direct: used.filter(item => item.match === "direct").length,
    related: used.filter(item => item.match === "related").length,
    prefixBytes: context.prefixBytes,
    budgetBytes: context.budgetBytes,
    omitted: kept.length - used.length,
    items: kept,
  };
}

/** What the Host folded, truncated or dropped before this request. */
export function compactionOf(context: Context | undefined, memory?: CareerTraceMemoryRecall): CareerTraceCompaction | undefined {
  if (!context) return;
  const dropped: CareerTraceCompaction["dropped"] = [];
  const budget = context.budget;
  const folded = budget?.foldedReplies ? `折叠 ${budget.foldedReplies} 条较早回复` : undefined;
  let historyFolded = false;
  for (const part of context.parts) {
    const saved = part.beforeBytes - part.afterBytes;
    if (saved <= 0) continue;
    const label = partLabels[part.kind];
    switch (part.reason) {
      case "ranked_passages":
        dropped.push({ kind: part.kind, bytes: saved, reason: "ranked_passages",
          label: `${label}按相关度保留${part.sourceIds.length ? ` ${part.sourceIds.length} 段` : ""}，舍弃 ${formatBytes(saved)}` });
        break;
      case "source_handles":
        dropped.push({ kind: part.kind, bytes: saved, reason: "ranked_passages", label: `${label}改为来源句柄，省去 ${formatBytes(saved)} 原文` });
        break;
      case "receipt_reference":
        dropped.push({ kind: part.kind, bytes: saved, reason: "history_window", label: `较早的工具观察改为回执引用，省去 ${formatBytes(saved)}` });
        break;
      case "history_window":
        historyFolded = true;
        dropped.push({ kind: part.kind, bytes: saved, reason: "history_window", label: `${folded ?? "截断较早历史"}，省去 ${formatBytes(saved)}` });
        break;
      case "context_projection":
        dropped.push({ kind: part.kind, bytes: saved, reason: "other", label: `${label}按需投影，省去 ${formatBytes(saved)}` });
        break;
      default:
        dropped.push({ kind: part.kind, bytes: saved, reason: "other",
          label: part.kind === "rules" ? `使用精简规则，省去 ${formatBytes(saved)}` : `${label}精简，省去 ${formatBytes(saved)}` });
    }
  }
  if (budget?.foldedTurns) {
    const history = budget.historySelection;
    dropped.push({ kind: "history", reason: "history_window",
      bytes: history ? history.candidateTextBytes - history.selectedTextBytes : 0,
      label: `筛选历史：折叠 ${budget.foldedTurns} 轮较早对话` });
  }
  if (folded && !historyFolded) dropped.push({ kind: "history", bytes: 0, reason: "history_window", label: folded });
  if (memory?.omitted) {
    dropped.push({ kind: "memory", bytes: 0, reason: "budget_overflow",
      label: `记忆前缀 ${formatBytes(memory.prefixBytes)}/${formatBytes(memory.budgetBytes)}，溢出 ${memory.omitted} 条约束` });
  }
  if (!dropped.length) return;
  const result: CareerTraceCompaction = {
    beforeBytes: context.beforeBytes, afterBytes: context.afterBytes,
    dropped: dropped.slice(0, 40).map(item => ({ ...item, label: clip(item.label, 240) })),
  };
  const estimate = budget?.estimatedInputTokens;
  if (estimate !== undefined && (!budget?.foldedTurns || context.beforeBytes !== context.afterBytes)) {
    result.afterTokens = estimate;
    result.beforeTokens = context.afterBytes > 0 ? Math.round(estimate * context.beforeBytes / context.afterBytes) : estimate;
  }
  result.summary = budget?.foldedTurns && context.beforeBytes === context.afterBytes
    ? clip(`历史筛选已折叠 ${budget.foldedTurns} 轮；筛选后组装提示词 ${formatBytes(context.afterBytes)}`)
    : clip(`压缩 ${formatBytes(context.beforeBytes)} → ${formatBytes(context.afterBytes)}${
    result.beforeTokens !== undefined ? ` · 约 ${result.beforeTokens} → ${result.afterTokens} tok（按字节比例估算）` : ""}`);
  return result;
}

export function modelRequestTrace(s: AnyStore, entry: CareerTaskEvent, trace: CareerTaskEventTrace) {
  const phase = trace.phase;
  const fieldId = s.rewriteCursors?.[entry.sequence]?.fieldId;
  const memory = trace.memory ?? memoryRecall(s.task, phase, fieldId);
  const facts: Fact[] = [];
  if (trace.call) facts.push(fact("模型调用", `${trace.call}/${s.task.budget.maxModelCalls}`));
  const budget = trace.context?.budget;
  if (budget?.estimatedInputTokens !== undefined) {
    facts.push(fact("输入估算", `${budget.estimatedInputTokens}${budget.inputLimit ? `/${budget.inputLimit}` : ""} tok`));
  }
  if (budget?.reading) facts.push(fact("已读原句", `${budget.reading.covered}/${budget.reading.total}`));
  if (memory) facts.push(fact("记忆", `召回 ${memory.recalled} 条 · 直接 ${memory.direct} · 关联 ${memory.related}${memory.omitted ? ` · 溢出 ${memory.omitted}` : ""}`));
  return {
    digest: compact({
      title: requestTitle(s, entry, phase),
      intent: requestIntent(s, entry, phase),
      input: contextInputSummary(s.task, trace.context, memory),
      facts,
    }),
    memory,
    compaction: trace.compaction ?? compactionOf(trace.context, memory),
  };
}

// --- Model receipt ---------------------------------------------------------------

function stripFence(text: string) {
  return text.trim().replace(/^\x60\x60\x60(?:json)?\s*/iu, "").replace(/\s*\x60\x60\x60$/u, "");
}

function toolArguments(task: AgentTask, request: Row): string {
  const parts: string[] = [];
  const id = typeof request.id === "string" ? request.id : undefined;
  if (request.tool === "read_resume") parts.push(id ? fieldLabel(task, id) : "全部已授权简历字段");
  else if (request.tool === "read_material" && id && isCareerTask(task)) {
    parts.push(`材料「${clip(task.materials.find(item => item.id === id)?.label ?? id, 60)}」`);
  } else if (id && request.tool !== "read_job") parts.push(clip(id, 60));
  if (typeof request.path === "string") parts.push(`文件 ${clip(request.path, 80)}`);
  if (typeof request.query === "string") parts.push(`关键词「${clip(request.query, 60)}」`);
  if (typeof request.startLine === "number") parts.push(`第 ${request.startLine}${typeof request.endLine === "number" ? `–${request.endLine}` : ""} 行`);
  if (typeof request.offset === "number" || typeof request.length === "number") {
    parts.push(`偏移 ${request.offset ?? 0}，长度 ${request.length ?? "默认"}`);
  }
  if (Array.isArray(request.evidenceIds)) parts.push(`${request.evidenceIds.length} 段证据`);
  return parts.join("，");
}

function structuredSummary(task: AgentTask, value: unknown): string {
  if (Array.isArray(value)) return `返回 ${value.length} 项`;
  if (!value || typeof value !== "object") return clip(value, 200);
  const data = value as Row;
  const kind = data.kind;
  if (kind === "tool" && typeof data.tool === "string") {
    const args = toolArguments(task, data);
    return `请求工具：${toolTitles[data.tool] ?? data.tool}${args ? `（${args}）` : ""}`;
  }
  if (kind === "ask_user" && typeof data.question === "string") return `追问：「${clip(data.question, 200)}」`;
  if ((kind === "draft" || kind === "draft_from_anchor") && Array.isArray(data.patches)) {
    const first = data.patches[0] as Row | undefined;
    const unknowns = Array.isArray(data.unknowns) ? data.unknowns.length : 0;
    return `提出 ${data.patches.length} 处改写${unknowns ? `，${unknowns} 项未知` : ""}${
      typeof first?.proposedText === "string" ? `；首条：「${clip(first.proposedText, 140)}」` : ""}`;
  }
  if (Array.isArray(data.selections)) {
    const rows = data.selections as Row[];
    const skipped = rows.filter(row => row.include === false);
    const questions = Array.isArray(data.questions) ? data.questions.length : 0;
    const reason = skipped[0] && typeof skipped[0].reason === "string"
      ? `（跳过${typeof skipped[0].fieldId === "string" ? fieldLabel(task, skipped[0].fieldId) : ""}：${clip(skipped[0].reason, 60)}）` : "";
    return `选中 ${rows.length - skipped.length} 条，跳过 ${skipped.length} 条${reason}${questions ? `；提出 ${questions} 个问题` : ""}`;
  }
  if (Array.isArray(data.rewrites)) {
    const first = data.rewrites[0] as Row | undefined;
    return `改写 ${data.rewrites.length} 句${typeof first?.text === "string" ? `；首句：「${clip(first.text, 160)}」` : ""}`;
  }
  if (Array.isArray(data.selectedIds)) return `选择 ${data.selectedIds.length} 条已确认的补充改写`;
  if (typeof data.sentenceIndex === "number") return `选定第 ${data.sentenceIndex + 1} 句`;
  if (typeof data.text === "string") return `改写为：「${clip(data.text, 200)}」`;
  if (typeof data.verdict === "string") return `结论：${clip(data.verdict, 120)}`;
  for (const key of ["reply", "answer", "content", "message", "summary", "question"]) {
    if (typeof data[key] === "string" && data[key]) return clip(data[key], 200);
  }
  for (const key of ["findings", "items", "proposals", "patches", "questions", "results"]) {
    if (Array.isArray(data[key])) return `返回 ${data[key].length} 条 ${key}`;
  }
  return `结构化输出：${Object.keys(data).slice(0, 6).join("、")}`;
}

/** A readable preview of what the model actually returned. */
export function summarizeModelOutput(task: AgentTask, text: string | undefined): string | undefined {
  if (text === undefined) return;
  const clean = stripFence(text);
  if (!clean) return "空回复";
  if (clean.startsWith("{") || clean.startsWith("[")) {
    try { return structuredSummary(task, JSON.parse(clean)); } catch { /* show raw prefix */ }
  }
  return clip(clean, 200);
}

export function modelReceiptDigest(task: AgentTask, trace: CareerTaskEventTrace, output: string | undefined): CareerTraceDigest | undefined {
  const facts: Fact[] = [];
  if (trace.inputTokens !== undefined) facts.push(fact("输入 tokens", trace.inputTokens));
  if (trace.outputTokens !== undefined) facts.push(fact("输出 tokens", trace.outputTokens));
  if (trace.elapsedMs !== undefined) facts.push(fact("用时", `${(trace.elapsedMs / 1000).toFixed(1)}s`));
  if (trace.outcome === "incomplete") facts.push(fact("状态", "输出被截断"));
  return compact({
    title: `${phaseTitle(trace.phase)} · 模型回复`,
    output: summarizeModelOutput(task, output) ?? (trace.outcome === "incomplete" ? "模型输出被截断" : undefined),
    facts,
  });
}

// --- Tools ---------------------------------------------------------------------

function recentRow(s: AnyStore, call: number | undefined, generation: number | undefined, predicate: (row: Row) => boolean) {
  if (call === undefined) return;
  for (let i = s.recent.length - 1; i >= 0; i--) {
    const row = s.recent[i] as Row | null;
    if (row && typeof row === "object" && row.call === call && (generation === undefined || row.runGeneration === generation) && predicate(row)) return row;
  }
}

function verificationTitle(row: Row) {
  switch (row.check) {
    case "semantic_entailment": return "语义核验";
    case "source_version": return "复核引用文件";
    case "qualification": return "工具资格测试";
    case "actual_input": return "核对工具实际输入";
    default: return "核验";
  }
}

function verificationInput(row: Row) {
  switch (row.check) {
    case "semantic_entailment": return `核验改写第 ${Number(row.sentenceIndex ?? 0) + 1} 句是否有本人证据支撑`;
    case "source_version": return "确认之前引用的文件内容没有变化";
    case "qualification": return `第 ${Number(row.caseIndex ?? 0) + 1} 个冻结测试用例`;
    case "actual_input": return "确认工具读取的是本次授权材料";
    default: return undefined;
  }
}

function toolNameFromDetail(detail: string) {
  const head = detail.split(/[\s:·]/u)[0] ?? "";
  return toolTitles[head] ? head : undefined;
}

function toolCallDigest(s: AnyStore, entry: CareerTaskEvent, trace: CareerTaskEventTrace): CareerTraceDigest | undefined {
  if (trace.phase === "verify") {
    const row = recentRow(s, trace.call, trace.generation, item => item.kind === "career_internal_tool_result");
    return compact({ title: row ? verificationTitle(row) : "核验", input: row ? verificationInput(row) : clip(entry.detail) });
  }
  const row = recentRow(s, trace.call, trace.generation, item => Boolean(item.request && typeof item.request === "object"));
  const request = row?.request as Row | undefined;
  const tool = typeof request?.tool === "string" ? request.tool : toolNameFromDetail(entry.detail);
  const args = request ? toolArguments(s.task, request) : "";
  const facts: Fact[] = [];
  if (trace.call) facts.push(fact("工具调用", `${trace.call}/${s.task.budget.maxToolCalls ?? "?"}`));
  if (trace.attempt && trace.attempt > 1) facts.push(fact("尝试", `第 ${trace.attempt} 次`));
  return compact({
    title: tool ? toolTitles[tool] ?? tool : "调用工具",
    input: args || (request ? undefined : clip(entry.detail)),
    facts,
  });
}

function errorOf(result: unknown) {
  return result && typeof result === "object" && "error" in result ? (result as Row).error : undefined;
}

function toolResultDigest(s: AnyStore, entry: CareerTaskEvent, trace: CareerTaskEventTrace): CareerTraceDigest | undefined {
  const task = s.task;
  if (isCareerTask(task) && /^Local semantic check/u.test(entry.detail)) return semanticDigest(task);
  if (trace.phase === "verify") {
    const row = recentRow(s, trace.call, trace.generation, item => item.kind === "career_internal_tool_result");
    const result = row?.result as Row | undefined;
    return compact({
      title: `${row ? verificationTitle(row) : "核验"} · 结果`,
      output: result?.verified === true ? "通过" : result ? `未通过：${codeLabel(result.error)}` : clip(entry.detail),
    });
  }
  const row = recentRow(s, trace.call, trace.generation, item => item.status === "observed");
  const request = row?.request as Row | undefined;
  const tool = typeof request?.tool === "string" ? request.tool : toolNameFromDetail(entry.detail);
  const title = `${tool ? toolTitles[tool] ?? tool : "工具"} · 结果`;
  if (!row) return compact({ title, output: clip(entry.detail) });
  const error = errorOf(row.result);
  if (error) return compact({ title, output: `失败：${codeLabel(error)}` });
  const ids = Array.isArray(row.evidenceIds) ? row.evidenceIds.filter((id): id is string => typeof id === "string") : [];
  const evidence = isCareerTask(task) ? task.evidence.filter(item => ids.includes(item.id)) : [];
  const first = evidence[0];
  const facts: Fact[] = [fact("证据", `${ids.length} 段`)];
  const sources = [...new Set(evidence.map(item => item.label))].slice(0, 3);
  if (sources.length) facts.push(fact("来源", sources.join("、")));
  const detail = row.result as Row | undefined;
  if (typeof detail?.total === "number") facts.push(fact("总记录", detail.total));
  return compact({
    title,
    output: ids.length ? `返回 ${ids.length} 段证据${first ? `；首段：「${clip(first.excerpt, 120)}」` : ""}` : "已返回，没有新增证据",
    facts,
  });
}

// --- Human-in-the-loop and outcomes ------------------------------------------------

function semanticDigest(task: CareerTask): CareerTraceDigest | undefined {
  const review = task.draft?.semanticReview;
  if (!review) return compact({ title: "语义核验", output: "未运行语义核验，仅有确定性检查" });
  if (review.status === "unavailable") return compact({ title: "语义核验", output: `未运行（${clip(review.reason ?? "不可用", 80)}），仅有确定性检查` });
  const count = (verdict: string) => review.findings.filter(item => item.verdict === verdict).length;
  return compact({
    title: "语义核验",
    output: `核验 ${review.findings.length} 句：有依据 ${count("supported")}，依据不足 ${count("not_supported")}，矛盾 ${count("contradicted")}，未核验 ${count("unchecked")}`,
    facts: [fact("需逐条确认", `${review.flaggedPatchIds.length} 处`)],
  });
}

function draftDigest(task: CareerTask): CareerTraceDigest | undefined {
  const draft = task.draft;
  if (!draft) return compact({ title: "生成改写草稿", output: "草稿就绪，等待你审阅" });
  const patches = draft.patches;
  const changed = new Set(patches.map(patch => patch.fieldId)).size;
  const scope = task.writingConfirmation?.selectedFieldIds.length ?? task.resume.fields.length;
  const kept = Math.max(0, scope - changed);
  const first = patches[0];
  const change = first ? sentenceChange(first.originalText, first.proposedText) : undefined;
  const flagged = draft.semanticReview?.flaggedPatchIds.length ?? 0;
  const facts = [fact("改写", `${patches.length} 处`), fact("保留原文", `${kept} 条`)];
  if (draft.unknowns.length) facts.push(fact("待确认", `${draft.unknowns.length} 项`));
  if (flagged) facts.push(fact("需逐条确认", `${flagged} 处`));
  return compact({
    title: "生成改写草稿",
    intent: "等待你逐条审阅；尚未写入简历",
    output: patches.length ? `改写 ${patches.length} 处，保留原文 ${kept} 条${draft.unknowns.length ? `；未知：${clip(draft.unknowns[0], 80)}` : ""}`
      : `没有可靠改写，保留原文${draft.unknowns.length ? `；未知：${clip(draft.unknowns[0], 120)}` : ""}`,
    change: first && change ? {
      field: `${fieldLabel(task, first.fieldId)}${"index" in change && change.index !== undefined ? ` · 第 ${change.index + 1} 句` : ""}`,
      before: change.before, after: change.after,
    } : undefined,
    facts,
  });
}

function questionDigest(s: AnyStore, entry: CareerTaskEvent): CareerTraceDigest | undefined {
  const task = s.task;
  if (isCareerTask(task) && task.writingPlan && /^Selection and omissions/u.test(entry.detail)) {
    const rows = task.writingPlan.selections;
    const skipped = rows.filter(row => !row.include);
    const facts = task.writingPlan.questions.slice(0, 5).map((row, i) => fact(`问题 ${i + 1}`, `${fieldLabel(task, row.fieldId)}：${row.question}`));
    return compact({
      title: "请你确认选材",
      intent: "核对选材并补充事实；不知道的可以写未知",
      output: `选中 ${rows.length - skipped.length} 条，跳过 ${skipped.length} 条${skipped[0] ? `（${fieldLabel(task, skipped[0].fieldId)}：${clip(skipped[0].reason, 80)}）` : ""}`,
      facts,
    });
  }
  const question = (isCareerTask(task) ? task.question : undefined) ?? entry.detail;
  const facts: Fact[] = [];
  if (isCareerTask(task) && task.questionEvidenceIds?.length) facts.push(fact("依据", `${task.questionEvidenceIds.length} 段证据`));
  return compact({ title: "向你提问", intent: "缺少必要事实，需要你本人回答", output: `「${clip(question, 240)}」`, facts });
}

function answerDigest(s: AnyStore, entry: CareerTaskEvent): CareerTraceDigest | undefined {
  const task = s.task;
  if (isCareerTask(task) && task.writingConfirmation && /^Exact plan/u.test(entry.detail)) {
    const confirmed = task.writingConfirmation;
    const questions = task.writingPlan?.questions ?? [];
    const facts = confirmed.answers.slice(0, 5).map((answer, i) => {
      const question = questions.find(row => row.id === answer.questionId);
      return fact(question ? `回答 ${i + 1}（${fieldLabel(task, question.fieldId)}）` : `回答 ${i + 1}`, answer.text);
    });
    return compact({
      title: "你确认了选材",
      output: `确认 ${confirmed.selectedFieldIds.length} 条选材，回答 ${confirmed.answers.length} 个问题；仅用于本任务，不写入长期事实`,
      facts,
    });
  }
  if (isCareerTask(task)) {
    const answer = [...task.evidence].reverse().find(item => item.sourceId.startsWith("answer:"));
    const row = [...s.recent].reverse().find(item => item && typeof item === "object" && (item as Row).answerEvidence === answer?.id) as Row | undefined;
    const question = typeof row?.question === "string" ? row.question
      : [...task.events].reverse().find(item => item.kind === "question" && item.sequence < entry.sequence)?.detail;
    return compact({
      title: "你回答了问题",
      input: question ? `问题：「${clip(question, 160)}」` : undefined,
      output: answer ? `「${clip(answer.excerpt, 240)}」（本人陈述，未经独立核验）` : clip(entry.detail),
    });
  }
  if (/ended this interview/u.test(entry.detail)) return compact({ title: "你结束了面试", output: "请求生成复盘；不写入职业事实" });
  if (/Complete answer recorded/u.test(entry.detail)) return compact({ title: "你回答了面试题", output: "已记录为未经核验的自述" });
  return compact({ title: "你的回答", output: clip(entry.detail) });
}

function stoppedDigest(task: AgentTask, entry: CareerTaskEvent): CareerTraceDigest | undefined {
  const detail = entry.detail;
  let reason: string;
  if (/^Paused by user/u.test(detail)) reason = "你暂停了任务，之前决定的结果不会被采纳";
  else if (/revoked/u.test(detail)) reason = "你撤回了材料授权和待处理的决定";
  else if (/explicitly stopped/u.test(detail)) reason = "你停止了任务组，已保留历史和用量";
  else if (/^Host restarted/u.test(detail)) reason = codeLabel("host_restarted");
  else if (/^No affordable verified decision/u.test(detail)) reason = "剩余额度不足以完成一次已核验的决定；调整额度后可继续";
  else if (/^Required JD\/resume evidence/u.test(detail)) reason = "仍缺岗位或简历证据，且没有可用的工具额度";
  else if (task.error) reason = codeLabel(task.error);
  else reason = codeLabel(detail);
  return compact({
    title: "已停止",
    output: reason,
    facts: [fact("状态", statusLabels[task.status] ?? task.status)],
  });
}

function budgetDigest(entry: CareerTaskEvent): CareerTraceDigest | undefined {
  const estimate = /Estimated next decision (\d+)ms exceeds remaining active time (\d+)ms/u.exec(entry.detail);
  if (estimate) {
    return compact({ title: "额度保护", output: `预计下一次决定需 ${(Number(estimate[1]) / 1000).toFixed(1)}s，剩余活动时间仅 ${(Number(estimate[2]) / 1000).toFixed(1)}s；已保留证据，未再请求模型` });
  }
  if (/^Deferred investigation/u.test(entry.detail)) return compact({ title: "额度保护", output: "为保证下一次已核验的决定，推迟继续调查；已保留证据和用量" });
  return compact({ title: "额度", output: clip(entry.detail) });
}

const receiptTexts: [RegExp, string][] = [
  [/^Exact source-backed metadata ready/u, "岗位信息已提取，等待你审阅；未保存机会或简历"],
  [/^Complete coaching reference ready/u, "辅导参考已生成；未采纳计划、未写简历"],
  [/^Full screenshot transcription ready/u, "截图转写完成，等待你审阅；未保存岗位或事实"],
  [/^Complete Studio analysis/u, "分析完成，是待审阅的提议，不是已核验事实"],
  [/^Continued existing conversation on a newly selected model/u, "已切换到新模型继续对话，只携带已确认的聊天文本"],
  [/^User reviewed all JD proposals/u, "你已审阅全部岗位提议；未写入简历或事实库"],
  [/^All four frozen checks passed/u, "四项冻结检查全部通过（练习证据，不是生产经验）"],
  [/^Frozen verification failed/u, "冻结核验未通过，不能据此声明能力"],
];

function receiptDigest(task: AgentTask, entry: CareerTaskEvent): CareerTraceDigest | undefined {
  if (isCareerTask(task) && task.receipt && /^Approved job edition/u.test(entry.detail)) {
    const receipt = task.receipt;
    const facts = [fact("采纳改写", `${receipt.approvedPatchIds.length} 处`)];
    if (receipt.acknowledgedSemanticPatchIds?.length) facts.push(fact("逐条确认", `${receipt.acknowledgedSemanticPatchIds.length} 处`));
    return compact({ title: "保存版本", output: `已保存为独立版本 ${receipt.versionId.slice(0, 12)}；原简历未被覆盖`, facts });
  }
  const known = receiptTexts.find(([pattern]) => pattern.test(entry.detail));
  return compact({ title: "回执", output: known?.[1] ?? clip(entry.detail) });
}

const decisionTexts: [RegExp, (match: RegExpExecArray) => string][] = [
  [/^Rejected decision: ([\w-]+)/u, m => `模型决定未通过 Host 校验：${codeLabel(m[1])}；要求重做`],
  [/^Reused exact pinned observation from tool call (\d+)/u, m => `复用第 ${m[1]} 次工具调用的结果，不重复读取`],
  [/^Incomplete output omitted/u, () => "模型输出被截断：只保留已独立校验的改写，其余保留原文"],
  [/^Incomplete model output retained/u, () => "模型输出被截断：需要你手动选择材料"],
  [/^Existing qualified version/u, () => "已有合格的工具版本，直接复用，不再生成"],
  [/^Qualified task-local \S+; (\d+)\/(\d+)/u, m => `任务内工具通过 ${m[1]}/${m[2]} 个冻结用例；未安装`],
  [/^Context budget exceeded before dispatch/u, () => "上下文超过模型窗口，未发送请求"],
  [/^Loaded conversation guidance: (.+)/u, m => `加载对话指导：${m[1]}`],
  [/^Recorded delivery criteria for this turn: (\d+)/u, m => `记录本轮交付标准 ${m[1]} 条`],
  [/^Rejected conversational output: ([\w-]+)/u, m => `回复未通过校验（${codeLabel(m[1])}），已保留完整输出`],
  [/^Waiting for user input/u, () => "等待你的输入"],
  [/^Conversation reply ready/u, () => "回复就绪；未调用工具、未写简历、未采纳事实"],
  [/^Validated read-only résumé evidence/u, () => "已核对只读简历证据"],
  [/^Delivery evidence checked/u, () => "交付依据已与提交内容核对"],
  [/^All four labeled job fields passed/u, () => "四个岗位字段全部通过原文核对，无需模型"],
  [/^Verified immutable original image/u, () => "已核对原始截图未被改动"],
];

function decisionDigest(task: AgentTask, entry: CareerTaskEvent): CareerTraceDigest | undefined {
  for (const [pattern, render] of decisionTexts) {
    const match = pattern.exec(entry.detail);
    if (match) return compact({ title: entry.trace?.outcome === "failed" ? "决定被驳回" : "决定", output: render(match) });
  }
  if (entry.trace?.outcome === "failed") return compact({ title: "决定被驳回", output: clip(entry.detail) });
  if (task.kind !== undefined && task.kind !== "resume_tailor") return compact({ title: "决定", output: clip(entry.detail) });
  return compact({ title: "决定", output: clip(entry.detail) });
}

function createdDigest(task: AgentTask): CareerTraceDigest | undefined {
  const facts: Fact[] = [];
  if (isCareerTask(task)) {
    facts.push(fact("岗位", `${task.job.title}${task.job.company ? ` · ${task.job.company}` : ""}`));
    facts.push(fact("简历", `${task.resume.fields.length} 条 · ${experienceCount(task)} 段经历`));
    if (task.materials.length) facts.push(fact("材料", `${task.materials.length} 份`));
  }
  facts.push(fact("额度", `模型 ${task.budget.maxModelCalls} 次 · 工具 ${task.budget.maxToolCalls ?? 0} 次`));
  return compact({ title: "创建任务", intent: task.objective ? `目标：「${clip(task.objective, 200)}」` : undefined, facts });
}

function latestModelOutput(s: AnyStore): string | undefined {
  for (let i = s.recent.length - 1; i >= 0; i--) {
    const row = s.recent[i] as Row | null;
    if (row && typeof row === "object" && typeof row.output === "string") return row.output;
  }
}

/** Fill digest/memory/compaction on one committed event when it has none yet. */
export function applyTraceDigest(s: AnyStore, entry: CareerTaskEvent, trace: CareerTaskEventTrace): void {
  if (trace.digest) return;
  const task = s.task;
  const startOf = trace.resultOf ? task.events.find(item => item.sequence === trace.resultOf) : undefined;
  let digest: CareerTraceDigest | undefined;
  switch (entry.kind) {
    case "model": {
      const request = modelRequestTrace(s, entry, trace);
      digest = request.digest;
      if (request.memory) trace.memory = request.memory;
      if (request.compaction) trace.compaction = request.compaction;
      break;
    }
    case "receipt":
    case "decision":
      if (startOf?.kind === "model") {
        // Career receipts carry their output from finishModel. Other kernels
        // journal the returned text in the same transaction.
        digest = modelReceiptDigest(task, trace, latestModelOutput(s));
      } else digest = entry.kind === "receipt" ? receiptDigest(task, entry) : decisionDigest(task, entry);
      break;
    case "tool_call": digest = toolCallDigest(s, entry, trace); break;
    case "tool_result": digest = toolResultDigest(s, entry, trace); break;
    case "question": digest = questionDigest(s, entry); break;
    case "answer": digest = answerDigest(s, entry); break;
    case "draft": digest = isCareerTask(task) ? draftDigest(task) : compact({ title: "草稿", output: clip(entry.detail) }); break;
    case "stopped": digest = stoppedDigest(task, entry); break;
    case "budget": digest = budgetDigest(entry); break;
    case "created": digest = createdDigest(task); break;
    case "started":
      digest = compact({
        title: /^Bounded execution started/u.test(entry.detail) ? "开始执行" : "继续执行",
        output: /^Bounded execution started/u.test(entry.detail) ? "已核对授权，开始执行" : "已核对运行时、来源与授权，继续执行",
        facts: [fact("已用", `模型 ${task.usage.modelCalls}/${task.budget.maxModelCalls} · 工具 ${task.usage.toolCalls}/${task.budget.maxToolCalls ?? 0}`)],
      });
      break;
    case "fact": digest = compact({ title: "事实提议", output: clip(entry.detail) }); break;
  }
  if (digest) trace.digest = digest;
}
