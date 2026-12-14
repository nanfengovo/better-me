import { isCareerTask, type AgentTask, type CareerTaskEvent } from "@better-me/agent-contracts";
import { identifyBoundPetAgent } from "../../lib/pet-agent-identity";
import { getAgentPetCharacter, modelFamily } from "../../lib/agent-pet-characters";
import type { UiTranslator } from "../../lib/ui-preferences";
import { eventCodeTitle } from "./event-title";
import { eventTime, projectTrace, type Trace } from "./trace-model";

export type CoveActor = {
  name: string;
  status: "working" | "waiting" | "done" | "error";
  events: Array<{ time: string; title: string }>;
};

export function canPresent(task: AgentTask) {
  return task.status !== "revoked" && !(isCareerTask(task) && (task.sourceHistoryRevoked || task.archivedAt));
}

function statusFor(status: AgentTask["status"], last: CareerTaskEvent, atEnd: boolean): CoveActor["status"] {
  if (!atEnd) {
    if (last.trace?.outcome === "failed") return "error";
    return ["question", "created", "stopped"].includes(last.kind) ? "waiting" : "working";
  }
  if (status === "running") return "working";
  if (status === "completed") return "done";
  if (["failed", "interrupted", "budget_exhausted"].includes(status)) return "error";
  return "waiting";
}

/** Only static family names, translated operation codes and clock times cross the frame boundary. */
export function coveActor(task: AgentTask, trace: Trace, t: UiTranslator, atEnd: boolean): CoveActor | undefined {
  const last = trace.rows.at(-1)?.event;
  if (!last || !canPresent(task)) return;
  const binding = task.runtimeBinding;
  const family = identifyBoundPetAgent(binding)?.family ?? modelFamily(binding.label.split(" · ").at(-1));
  const { name } = getAgentPetCharacter(family ?? (binding.location === "local" ? "local" : "betterme"));
  const events = trace.rows.slice(-60)
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.index - b.index)
    .map(({ event }) => ({ time: eventTime(event.at), title: eventCodeTitle(event, t) }));
  return { name: t(name.zh, name.en), status: statusFor(task.status, last, atEnd), events };
}

export type CoveLink = {
  id: string;
  from: number;
  to: number;
  kind: "handoff" | "message" | "reply" | "meeting";
  time: string;
  title: string;
};

export type CoveRoster = {
  peers: CoveActor[];
  links: CoveLink[];
  active: number;
  total: number;
  fresher?: { revision: number; actor: CoveActor };
};

// The Host can assign parentTaskId for budget accounting alone. Require a
// second, explicit record of what passed between the two tasks.
function handoff(parent: AgentTask, child: AgentTask, t: UiTranslator): string | undefined {
  if (child.parentTaskId !== parent.id || child.id === parent.id) return;
  if (child.kind === "mock_interview" && parent.kind === "jd_match" &&
      child.interview.parentSourceFingerprint === parent.sourceFingerprint) {
    return t("岗位匹配资料交接至模拟面试", "Job match handed to mock interview");
  }
  if (child.workspaceKey !== parent.workspaceKey) return;
  if (isCareerTask(child)) {
    if (isCareerTask(parent) && child.branch && parent.checkpoints?.some(c => c.sequence === child.branch?.checkpointSequence)) {
      return t("从已记录的检查点创建分支", "Branched from a saved checkpoint");
    }
  } else if ("replay" in child && child.replay && parent.kind === child.kind && parent.events.some(e => e.sequence === child.replay?.eventSequence)) {
    return child.replay.mode === "rerun" ? t("从执行记录创建重跑任务", "Created rerun from event") : t("从执行记录恢复", "Restored from an event");
  } else if (child.kind === "free_chat" && parent.kind === "free_chat" && child.handoffHistoryCount !== undefined && !child.replay) {
    return child.handoffHistoryCount > 0 ? t("交接已确认的对话记录", "Confirmed conversation handed off")
      : t("切换执行者，未携带历史消息", "Agent changed without message history");
  }
}

// Session-local aliases avoid sending IDs or stable cross-session fingerprints.
export function linkAliases() {
  const codes = new Map<string, string>();
  return (taskId: string) => {
    if (!codes.has(taskId)) codes.set(taskId, "transfer-" + (codes.size + 1));
    return codes.get(taskId)!;
  };
}

export function coveRoster(task: AgentTask, members: AgentTask[], t: UiTranslator, alias: ReturnType<typeof linkAliases>): CoveRoster | undefined {
  if (!canPresent(task) || !task.rootScopeKey || !task.rootLedger) return;
  const root = task.rootLedger.rootTaskId;
  const eligible = members.filter(m => m.ownerId === task.ownerId && m.rootScopeKey === task.rootScopeKey &&
    (m.rootTaskId ?? m.id) === root && (!m.rootLedger || m.rootLedger.rootTaskId === root) && canPresent(m));
  const byId = new Map(eligible.map(m => [m.id, m]));
  const selected = byId.get(task.id);
  if (!selected || !byId.has(root) || selected.workspaceKey !== task.workspaceKey || selected.kind !== task.kind) return;

  const others = [...byId.values()].filter(m => m.id !== task.id && m.events.length);
  const priority = (m: AgentTask) => handoff(selected, m, t) || handoff(m, selected, t) ? 2 : m.status === "running" ? 1 : 0;
  // Prefer actual transfers involving the selected task, then running work.
  // Preserve task ordering for ongoing updates to the same set of seats.
  const chronological = (a: AgentTask, b: AgentTask) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  const seats = [selected, ...others.sort((a, b) => priority(b) - priority(a) || chronological(b, a)).slice(0, 5).sort(chronological)];
  const names = new Map<string, number>();
  const actors = seats.map(m => {
    const actor = coveActor(m, projectTrace(m.events), t, true);
    if (!actor) return;
    const n = (names.get(actor.name) ?? 0) + 1;
    names.set(actor.name, n);
    return n === 1 ? actor : { ...actor, name: actor.name + " · " + n };
  });
  const links: CoveLink[] = [];
  for (const [to, child] of seats.entries()) {
    const from = seats.findIndex(m => m.id === child.parentTaskId);
    const parent = seats[from];
    if (!parent) continue;
    const title = handoff(parent, child, t);
    if (!title) continue;
    const at = child.events.find(e => e.kind === "created")?.at ?? child.createdAt;
    links.push({ from, to, title, kind: "handoff", time: eventTime(at), id: alias(child.id) });
  }
  links.sort((a, b) => chronological(seats[a.to]!, seats[b.to]!));
  return {
    peers: actors.slice(1).filter((a): a is CoveActor => !!a), links, total: others.length + 1,
    active: Math.max(0, actors.findIndex(actor => actor?.status === "working")),
    fresher: actors[0] && selected.revision > task.revision ? { revision: selected.revision, actor: actors[0] } : undefined,
  };
}
