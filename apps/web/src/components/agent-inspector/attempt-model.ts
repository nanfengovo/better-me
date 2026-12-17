import { isCareerTask, type AgentTask, type CareerCheckpoint, type CareerTask, type CareerTaskEvent } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { projectTrace, type Trace, type TraceRow } from "./trace-model";
import { tokensAt, traceUsage, type Counting, type RequestUsage } from "./context-model";

/** Business stage of a step. Several raw events of the same stage share one capsule. */
export type Stage = "plan" | "read" | "decide" | "draft" | "verify" | "reply" | "save";

export type AttemptStep = {
  type: "step"; stage: Stage; label: string; rows: TraceRow[];
  first: number; last: number; duration?: number; failed: boolean; titles: string[];
};
export type AttemptMark = {
  type: "mark"; sequence: number; kind: CareerCheckpoint["kind"] | "fact" | "turn"; label: string;
  /** Committed outside the task. Rewinding never undoes it. */
  locked: boolean;
  /** Event whose restore point is this checkpoint. Only set on the inspected task. */
  rewind?: number;
  manual?: boolean;
};
export type AttemptEnd = { type: "end"; sequence: number; label: string; tone: "failed" | "live" | "waiting" };
export type AttemptItem = AttemptStep | AttemptMark | AttemptEnd;

export type AttemptTokens = { total: number; inherited: number; added: number; dropped: number; counting?: Counting };

export type Attempt = {
  key: string;
  taskId: string;
  /** Belongs to the inspected task. Only these rows can be selected or rewound. */
  current: boolean;
  ordinal: number;
  parent?: string;
  /** Checkpoint sequence, in the parent's numbering, where this attempt starts. */
  forkAt?: number;
  note?: string;
  items: AttemptItem[];
  /** Steps after this checkpoint were superseded by a later attempt. */
  abandonedAfter?: number;
  usage: RequestUsage[];
  tokens: AttemptTokens;
  activeMs: number;
  status: "failed" | "running" | "waiting" | "done";
};

export type AttemptModel = {
  attempts: Attempt[];
  /** Model window shared by the attempts, when any request recorded one. */
  window?: number;
  /** All requests of the inspected task. */
  usage: RequestUsage[];
  /** The inspected task is itself a branch of another task. */
  inherited?: { checkpoint: number; event?: number; note: string };
};

export type RestoreLookup = (event: CareerTaskEvent) => { sequence: number; manual?: boolean } | undefined;

type Options = {
  task: AgentTask;
  trace: Trace;
  t: UiTranslator;
  restore?: RestoreLookup;
  branches?: CareerTask[];
};

function clip(text: string, max = 22) {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function stageOf(event: CareerTaskEvent): Stage | undefined {
  switch (event.trace?.phase) {
    case "resume_text_plan": return "plan";
    case "resume_text_draft": case "resume_sentence_target": case "resume_sentence_polish":
    case "resume_candidate": case "resume_candidate_bound": case "resume_replacement": return "draft";
    case "verify": return "verify";
    case "decision": return "decide";
    case "tool": case "tool_source": return "read";
  }
  switch (event.kind) {
    case "model": return "reply";
    case "tool_call": case "tool_result": return "read";
    case "decision": return "decide";
    case "draft": return "draft";
    default: return undefined;
  }
}

export function stageLabel(stage: Stage, t: UiTranslator) {
  switch (stage) {
    case "plan": return t("选材", "Plan");
    case "read": return t("读取材料", "Read");
    case "decide": return t("规划", "Decide");
    case "draft": return t("起草", "Draft");
    case "verify": return t("核验", "Verify");
    case "save": return t("保存", "Save");
    default: return t("生成回复", "Reply");
  }
}

/** Name a checkpoint by the state it reached, never by its number. */
export function checkpointLabel(point: CareerCheckpoint, task: CareerTask | undefined, draftOrdinal: number, t: UiTranslator) {
  const workflow = !!task?.workflow;
  switch (point.kind) {
    case "created":
      if (point.confirmationHash) return t("选材已确认", "Plan confirmed");
      return task?.branch ? t("分支起点", "Branch start") : t("任务已建立", "Task created");
    case "question": return workflow ? t("选材待确认", "Plan awaiting review") : t("待补充信息", "Input requested");
    case "answer": return workflow ? t("选材已确认", "Plan confirmed") : t("已补充信息", "Input added");
    case "draft": return t(`草稿 v${draftOrdinal}`, `Draft v${draftOrdinal}`);
    case "receipt": {
      const approved = task?.receipt && task.receipt.at <= point.at ? task.receipt.approvedPatchIds.length : 0;
      return approved ? t(`已批准 ${approved} 条 · 已保存`, `${approved} approved · saved`) : t("已保存版本", "Version saved");
    }
    default: return t("已停止", "Stopped");
  }
}

function failed(row: TraceRow) {
  const outcome = row.result?.trace?.outcome ?? row.event.trace?.outcome;
  return outcome === "failed" || outcome === "incomplete" || row.event.chatActivity?.stage === "stopped";
}

/** Prefer the owner-visible digest. Raw details are never shown here, only classified. */
export function failureLabel(row: TraceRow | undefined, t: UiTranslator) {
  const digest = row?.result?.trace?.digest ?? row?.event.trace?.digest;
  if (digest?.output) return clip(digest.output);
  if (digest?.title) return clip(digest.title);
  const reason = row?.event.chatActivity?.reason ?? row?.result?.chatActivity?.reason;
  const detail = `${row?.event.detail ?? ""} ${row?.result?.detail ?? ""}`;
  if (/time(?:d)?\s?out|deadline|超时/i.test(detail)) return t("超时", "Timeout");
  switch (reason) {
    case "budget": return t("额度用尽", "Budget reached");
    case "cancelled": return t("已取消", "Cancelled");
    case "interrupted": return t("执行中断", "Interrupted");
    case "invalid_reply": return t("回复校验未通过", "Validation failed");
    case "incomplete": return t("输出不完整", "Incomplete output");
    case "provider": return t("模型请求失败", "Request failed");
  }
  if ((row?.result?.trace?.outcome ?? row?.event.trace?.outcome) === "incomplete") return t("输出不完整", "Incomplete output");
  return t("执行失败", "Failed");
}

type Run = Attempt & { lastMark?: number };

function newRun(task: AgentTask, current: boolean, key: string, parent?: string, forkAt?: number): Run {
  return {
    key, taskId: task.id, current, ordinal: 0, parent, forkAt, items: [], usage: [],
    tokens: { total: 0, inherited: 0, added: 0, dropped: 0 }, activeMs: 0, status: "done",
  };
}

function runFailed(run: Run) {
  const last = run.items.at(-1);
  return last?.type === "end" ? last.tone === "failed" : last?.type === "step" && last.failed;
}

/** Split one task into attempts. A new run generation after a failure is a retry from the latest checkpoint. */
function taskRuns(task: AgentTask, trace: Trace, t: UiTranslator, current: boolean, restore?: RestoreLookup, skipCreated = false) {
  const career = isCareerTask(task) ? task : undefined;
  const checkpoints = new Map(career?.checkpoints?.map(point => [point.sequence, point]));
  const rows = trace.rows.filter(row => {
    const of = row.event.trace?.resultOf;
    return of === undefined || !trace.byId.has(of);
  });
  const rewindFor = (sequence: number) => {
    if (!current || !restore) return undefined;
    for (const row of trace.rows) {
      if (row.event.sequence < sequence) continue;
      const point = restore(row.event);
      if (point?.sequence === sequence) return { event: row.event.sequence, manual: !!point.manual };
    }
  };
  const runs: Run[] = [newRun(task, current, `${task.id}:1`)];
  let run = runs[0]!;
  let generation: number | undefined;
  let drafts = 0;
  let lastMark: number | undefined;
  for (const row of rows) {
    const { event } = row;
    const next = event.trace?.generation;
    if (next !== undefined && generation !== undefined && next !== generation && runFailed(run)) {
      run = newRun(task, current, `${task.id}:${runs.length + 1}`, run.key, event.trace?.restartFrom ?? lastMark);
      runs.push(run);
    }
    if (next !== undefined) generation = next;
    const point = checkpoints.get(event.sequence);
    if (point && point.kind !== "stopped") {
      if (point.kind === "draft") drafts++;
      lastMark = point.sequence;
      if (skipCreated && point.kind === "created" && point.sequence === checkpoints.keys().next().value) continue;
      const rewind = point.kind === "receipt" ? undefined : rewindFor(point.sequence);
      run.items.push({
        type: "mark", sequence: point.sequence, kind: point.kind, label: checkpointLabel(point, career, drafts, t),
        locked: point.kind === "receipt", rewind: rewind?.event, manual: rewind?.manual,
      });
      continue;
    }
    if (event.kind === "stopped") {
      run.items.push({ type: "end", sequence: event.sequence, label: failureLabel(row, t), tone: "failed" });
      continue;
    }
    if (event.kind === "fact") {
      run.items.push({ type: "mark", sequence: event.sequence, kind: "fact", label: t("事实已确认", "Fact confirmed"), locked: true });
      continue;
    }
    if (event.kind === "receipt" && !career) {
      run.items.push({ type: "mark", sequence: event.sequence, kind: "receipt", label: t("已保存版本", "Version saved"), locked: true });
      continue;
    }
    if (!career && (event.kind === "created" || event.kind === "answer")) {
      const point = restore?.(event);
      if (point) {
        const rewind = current ? { event: event.sequence, manual: !!point.manual } : undefined;
        const turn = event.trace?.turn;
        run.items.push({
          type: "mark", sequence: event.sequence, kind: "turn", rewind: rewind?.event, manual: rewind?.manual, locked: false,
          label: event.kind === "created" ? t("任务起点", "Task start") : turn !== undefined ? t(`第 ${turn} 轮输入`, `Turn ${turn} input`) : t("已确认输入", "Input confirmed"),
        });
        continue;
      }
    }
    const stage = stageOf(event);
    if (!stage) continue;
    const title = row.result?.trace?.digest?.title ?? event.trace?.digest?.title;
    const last = run.items.at(-1);
    if (last?.type === "step" && last.stage === stage) {
      last.rows.push(row);
      last.last = event.sequence;
      last.failed = failed(row);
      if (row.duration !== undefined) last.duration = (last.duration ?? 0) + row.duration;
      if (title && !last.titles.includes(title)) last.titles.push(title);
    } else {
      run.items.push({
        type: "step", stage, label: stageLabel(stage, t), rows: [row], first: event.sequence, last: event.sequence,
        duration: row.duration, failed: failed(row), titles: title ? [title] : [],
      });
    }
  }
  for (const item of runs) {
    const tail = item.items.at(-1);
    if (tail?.type === "step" && tail.failed) {
      const row = tail.rows.at(-1);
      item.items.push({ type: "end", sequence: tail.last, label: failureLabel(row, t), tone: "failed" });
    }
    item.activeMs = item.items.reduce((sum, entry) => sum + (entry.type === "step" ? entry.duration ?? 0 : 0), 0);
    item.status = runFailed(item) ? "failed" : "done";
  }
  const latest = runs.at(-1)!;
  if (latest.status !== "failed") {
    const end = rows.at(-1)?.event.sequence ?? 0;
    if (task.status === "running") {
      latest.items.push({ type: "end", sequence: end, label: t("进行中", "Running"), tone: "live" });
      latest.status = "running";
    } else if (task.status === "awaiting_answer" || task.status === "awaiting_review") {
      latest.items.push({ type: "end", sequence: end, label: task.status === "awaiting_answer" ? t("等你确认", "Waiting for you") : t("等你审阅", "Ready for review"), tone: "waiting" });
      latest.status = "waiting";
    } else if (task.status === "failed") {
      const row = [...rows].reverse().find(failed);
      latest.items.push({ type: "end", sequence: end, label: failureLabel(row, t), tone: "failed" });
      latest.status = "failed";
    }
  }
  const usage = traceUsage(trace);
  for (let i = 0; i < runs.length; i++) {
    const start = i === 0 ? -Infinity : firstSequence(runs[i]!);
    const stop = i + 1 < runs.length ? firstSequence(runs[i + 1]!) : Infinity;
    runs[i]!.usage = usage.filter(entry => entry.sequence >= start && entry.sequence < stop);
  }
  return { runs, usage };
}

function firstSequence(run: Run) {
  const first = run.items[0];
  if (!first) return Infinity;
  return first.type === "step" ? first.first : first.sequence;
}

/** The marks of an attempt, including the inherited fork point of its parent. */
export function marksOf(attempt: Attempt): AttemptMark[] {
  return attempt.items.filter((item): item is AttemptMark => item.type === "mark");
}

export function buildAttempts({ task, trace, t, restore, branches = [] }: Options): AttemptModel {
  const career = isCareerTask(task) ? task : undefined;
  const own = taskRuns(task, trace, t, true, restore);
  const attempts: Attempt[] = [...own.runs];
  const children = branches
    .filter(child => child.parentTaskId === task.id && child.branch && child.id !== task.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const child of children) {
    const fork = child.branch!.checkpointSequence;
    const host = [...own.runs].reverse().find(run => run.items.some(item => item.type === "mark" && item.sequence === fork))
      ?? own.runs.find(run => firstSequence(run) <= fork) ?? own.runs[0]!;
    const { runs } = taskRuns(child, projectTrace(child.events), t, false, undefined, true);
    runs[0]!.parent = host.key;
    runs[0]!.forkAt = fork;
    runs[0]!.note = child.branch!.note || undefined;
    attempts.push(...runs);
  }
  attempts.forEach((attempt, index) => { attempt.ordinal = index + 1; });
  const byKey = new Map(attempts.map(attempt => [attempt.key, attempt]));
  for (const attempt of attempts) {
    const forks = attempts.filter(other => other.parent === attempt.key && other.forkAt !== undefined).map(other => other.forkAt!);
    if (forks.length) attempt.abandonedAfter = Math.min(...forks);
  }
  for (const attempt of attempts) {
    const parent = attempt.parent ? byKey.get(attempt.parent) : undefined;
    // Same-task retries share numbering with their parent; branch tasks restart numbering at their own created event.
    const inherited = parent && attempt.forkAt !== undefined ? tokensAt(parent.usage.length ? parent.usage : own.usage, attempt.forkAt)?.tokens ?? 0 : 0;
    const last = attempt.usage.at(-1);
    const total = last ? Math.max(last.tokens, 0) : inherited;
    const base = Math.min(inherited, total);
    const cut = attempt.abandonedAfter !== undefined ? tokensAt(attempt.usage, attempt.abandonedAfter)?.tokens ?? base : total;
    const dropped = Math.max(0, total - Math.max(base, cut));
    attempt.tokens = { total, inherited: base, added: Math.max(0, total - base), dropped, counting: last?.counting };
  }
  const window = [...own.usage, ...attempts.flatMap(attempt => attempt.usage)].reduce<number | undefined>((max, entry) =>
    entry.window ? Math.max(max ?? 0, entry.window) : max, undefined);
  return {
    attempts, window, usage: own.usage,
    inherited: career?.branch ? { checkpoint: career.branch.checkpointSequence, event: career.branch.eventSequence, note: career.branch.note } : undefined,
  };
}

export type RewindPreview = {
  checkpoint: number;
  event: number;
  manual: boolean;
  label: string;
  droppedTokens: number;
  droppedBytes: number;
  keptTokens: number;
  counting?: Counting;
  droppedRequests: number;
  droppedSteps: string[];
  kept: string[];
  reread: number;
  reauthorize: string[];
  locked: string[];
};

/** What rewinding the inspected task to a checkpoint drops, keeps and cannot undo. */
export function rewindPreview(model: AttemptModel, task: AgentTask, trace: Trace, checkpoint: number): RewindPreview | undefined {
  const own = model.attempts.filter(attempt => attempt.current);
  const marks = own.flatMap(marksOf);
  const mark = marks.find(item => item.sequence === checkpoint && item.rewind !== undefined);
  if (!mark || mark.rewind === undefined) return undefined;
  const last = model.usage.at(-1);
  const at = tokensAt(model.usage, checkpoint);
  const steps = own.flatMap(attempt => attempt.items).filter(item => item.type === "step" ? item.first > checkpoint : item.type === "end" && item.tone === "failed" && item.sequence > checkpoint);
  const droppedSteps = [...new Set(steps.map(item => item.type === "step" ? item.label : `× ${item.label}`))];
  const kept = [...new Set(marks.filter(item => item.sequence <= checkpoint && item.kind !== "fact").map(item => item.label))];
  const reread = new Set(trace.rows.filter(row => row.event.sequence > checkpoint).flatMap(row => row.event.trace?.sourceIds ?? []));
  const career = isCareerTask(task) ? task : undefined;
  const reauthorize = (career?.directories ?? []).map(dir => dir.label);
  const locked = [...new Set(marks.filter(item => item.locked && item.sequence > checkpoint).map(item => item.label))];
  return {
    checkpoint, event: mark.rewind, manual: !!mark.manual, label: mark.label,
    droppedTokens: Math.max(0, (last?.tokens ?? 0) - (at?.tokens ?? 0)),
    droppedBytes: Math.max(0, (last?.bytes ?? 0) - (at?.bytes ?? 0)),
    keptTokens: at?.tokens ?? 0,
    counting: last?.counting,
    droppedRequests: model.usage.filter(entry => entry.sequence > checkpoint).length,
    droppedSteps, kept, reread: reread.size, reauthorize, locked,
  };
}

export const LAYOUT = { inset: 12, step: 114, stepExtra: 18, mark: 108, gap: 8, elbow: 23, row: 81, end: 36 } as const;

export type Placed = { item: AttemptItem; x: number; width: number };
export type PlacedRow = { attempt: Attempt; start: number; y: number; placed: Placed[]; forkX?: number; parentY?: number };

export function stepWidth(duration?: number) {
  if (!duration) return LAYOUT.step;
  return LAYOUT.step + Math.min(LAYOUT.stepExtra, Math.round(Math.log10(1 + duration / 1000) * 10));
}

export function endWidth(label: string) {
  return Math.min(180, Math.max(64, LAYOUT.end + [...label].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 11.5 : 6.5), 0)));
}

/** A shared step axis: a forked attempt starts under the checkpoint it branched from. */
export function layoutAttempts(attempts: Attempt[]) {
  const rows: PlacedRow[] = [];
  const markX = new Map<string, number>();
  const markCenters = new Map<string, number>();
  const rowY = new Map<string, number>();
  let width = 0;
  attempts.forEach((attempt, index) => {
    const y = index * LAYOUT.row;
    const forkX = attempt.parent && attempt.forkAt !== undefined ? markCenters.get(`${attempt.parent}:${attempt.forkAt}`) : undefined;
    const start = forkX !== undefined ? forkX + LAYOUT.elbow : LAYOUT.inset;
    let x = start;
    const placed: Placed[] = [];
    for (const item of attempt.items) {
      const size = item.type === "step" ? stepWidth(item.duration) : item.type === "mark" ? Math.max(LAYOUT.mark, endWidth(item.label)) : endWidth(item.label);
      if (item.type === "mark") {
        markX.set(`${attempt.key}:${item.sequence}`, x);
        markCenters.set(`${attempt.key}:${item.sequence}`, x + size / 2);
      }
      placed.push({ item, x, width: size });
      x += size + LAYOUT.gap;
    }
    rowY.set(attempt.key, y);
    width = Math.max(width, x + LAYOUT.inset);
    rows.push({ attempt, start, y, placed, forkX, parentY: attempt.parent ? rowY.get(attempt.parent) : undefined });
  });
  return { rows, width, height: attempts.length * LAYOUT.row, markX };
}
