import {
  AgentRunPageSchema, AgentTaskListSummarySchema, AgentTaskSchema, isCareerTask,
  type AgentTask, type AgentTaskSummary,
} from "@better-me/agent-contracts";
import { captureIdentityLease, IdentityBoundaryError } from "../../lib/identity";
import { z } from "zod";
import type { UiTranslator } from "../../lib/ui-preferences";
import { createTaskTransport } from "../../services/agent-task-transport";
import { defaultCareerTaskClient } from "../../services/career-task-client";

export type RunFilter = "all" | "active" | "attention";
export type RunKind = AgentTaskSummary["kind"];
const labels: Record<RunKind, [string, string]> = {
  free_chat: ["自由对话", "Free chat"], resume_tailor: ["岗位定制", "Resume tailoring"],
  experience_refine: ["经历改写", "Experience editing"], project_understanding: ["项目理解", "Project analysis"],
  jd_match: ["岗位匹配", "Job matching"], mock_interview: ["模拟面试", "Mock interview"],
  career_coach: ["职业指导", "Career coaching"], jd_intake: ["岗位解析", "Job intake"],
  jd_ocr: ["岗位截图识别", "Job OCR"], studio_analysis: ["工作室分析", "Studio analysis"],
  studio_committee: ["多方评审", "Committee review"], growth_practice: ["成长练习", "Practice"],
  career_inventory: ["职业盘点", "Career inventory"],
};

export function kindName(kind: RunKind, t: UiTranslator) {
  return t(...labels[kind]);
}

export { runStatus } from "../agent-inspector/event-title";

const transport = createTaskTransport(AgentTaskSchema);
const runEnvelope = z.object({ task: AgentTaskSchema });

export async function listRuns(state: RunFilter, text: string, offset: number, signal: AbortSignal) {
  const match = Object.entries(labels).find(([, pair]) => pair.some(label => label.toLowerCase() === text.trim().toLowerCase()));
  const search = new URLSearchParams({ view: "runs", state, q: match?.[0] ?? text.trim(), offset: String(offset) });
  const result = await transport.request("/summary?" + search, undefined, signal);
  const page = AgentRunPageSchema.safeParse(result.raw);
  if (page.success) {
    if (page.data.ownerId !== result.ownerId) throw new IdentityBoundaryError();
    return { ...page.data, legacy: false };
  }
  const old = AgentTaskListSummarySchema.parse(result.raw);
  if (old.ownerId !== result.ownerId) throw new IdentityBoundaryError();
  const recent = [...new Map([...old.tasks, ...old.recentByKind].map(task => [task.id, task])).values()];
  const tasks = recent.filter(task => (!text || [task.title, task.kind, match?.[0] === task.kind ? text : ""]
    .some(field => field.toLowerCase().includes(text.toLowerCase()))) &&
    (state === "all" || (state === "active" ? task.status === "running"
      : ["awaiting_review", "awaiting_answer", "failed", "paused", "interrupted", "budget_exhausted"].includes(task.status))));
  return { ownerId: old.ownerId, total: tasks.length, tasks, legacy: true };
}

export function runTitle(task: AgentTask, t: UiTranslator) {
  if (isCareerTask(task)) return task.job.title;
  if (task.kind === "free_chat") {
    const message = task.conversation.messages.slice().reverse().find(item => item.role === "user");
    const topic = message?.content.trim().replace(/\s+/gu, " ");
    if (topic) return [...topic].slice(0, 72).join("");
  }
  return kindName(task.kind, t);
}

export function pauseRun(task: Pick<AgentTask, "id" | "revision">) {
  return transport.read(task.id, undefined, { expectedRevision: task.revision }, "/pause");
}

/** Only an authenticated Host snapshot can change actionable state. A stream is a read-only wakeup. */
export async function inspectRun(id: string, signal: AbortSignal, show: (task: AgentTask) => void) {
  const lease = captureIdentityLease();
  const refresh = async () => {
    // Looking at a previous run must not change the active desktop companion.
    const result = await transport.request("/" + encodeURIComponent(id), undefined, signal);
    const { task: next } = runEnvelope.parse(result.raw);
    if (next.ownerId !== result.ownerId || next.id !== id) throw new IdentityBoundaryError();
    lease.assert();
    signal.throwIfAborted();
    show(next);
    return next;
  };
  let task = await refresh();
  while (task.status === "running" && !signal.aborted) {
    try {
      await defaultCareerTaskClient.observe?.(id, signal, async state => {
        if (state.revision !== task.revision || state.status !== task.status ||
          state.cursor !== (task.events.at(-1)?.sequence ?? 0)) task = await refresh();
      }, task.events.at(-1)?.sequence ?? 0);
    } catch {
      signal.throwIfAborted();
      lease.assert();
    }
    if (task.status !== "running" || signal.aborted) break;
    await new Promise<void>(resolve => {
      const wake = () => { clearTimeout(timer); signal.removeEventListener("abort", wake); resolve(); };
      const timer = setTimeout(wake, 1400);
      signal.addEventListener("abort", wake, { once: true });
    });
    signal.throwIfAborted();
    task = await refresh();
  }
}
