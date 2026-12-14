import {
  AgentTaskReplaySchema, AgentTaskSchema, agentReplayPlan, agentTaskSourceFingerprint, careerRuntimeBinding,
  isCareerTask, type AgentTask, type AgentTaskReplayInput, type FreeChatTask,
} from "@better-me/agent-contracts";
import { z } from "zod";
import { captureIdentityLease, IdentityBoundaryError } from "../lib/identity";
import { assertTaskScope } from "./agent-task-scope";
import { AgentTaskClientError, createTaskTransport, type TaskClientOptions } from "./agent-task-transport";
import type { UnderstandingRuntime } from "./understanding-client";

export { agentReplayPlan };
export type AgentReplayRequest = {
  task: AgentTask;
  eventSequence: number;
  mode: AgentTaskReplayInput["mode"];
  idempotencyKey: string;
  rootScopeKey: string;
  runtime?: UnderstandingRuntime;
  preferredRuntimeId?: string;
  assertSelected?: () => void;
  signal?: AbortSignal;
  onTask?: (task: AgentTask) => void;
};

const envelope = z.object({ task: AgentTaskSchema });

type ConversationReceiver = (task: FreeChatTask) => boolean;
const receivers = new Set<ConversationReceiver>();

export function receiveReplayConversation(receiver: ConversationReceiver) {
  receivers.add(receiver);
  return () => { receivers.delete(receiver); };
}

/** Call after revealing the companion. Lazy mounting can follow the button
 * event; keep the transfer within this renderer and the original identity. */
export async function openReplayConversation(task: AgentTask, options: TaskClientOptions = {}) {
  if (task.kind !== "free_chat" || task.responseContract || !task.workspaceKey.startsWith("companion:")) return false;
  const lease = captureIdentityLease();
  lease.assert();
  if (task.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
  const current = await createTaskTransport(AgentTaskSchema, options).read(task.id);
  if (current.kind !== "free_chat" || current.responseContract || current.status !== "awaiting_answer" ||
      !current.reply || current.rootScopeKey !== task.rootScopeKey || current.workspaceKey !== task.workspaceKey) return false;
  for (let attempt = 0; attempt < 60; attempt++) {
    lease.assert();
    if (receivers.size) {
      for (const receive of receivers) if (receive(current)) return true;
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return false;
}

/** The Host reconstructs the branch from its private journal. No input,
 * credential or approval is accepted from a trace payload or local snapshot. */
export async function replayAgentTask(params: AgentReplayRequest, options: TaskClientOptions = {}): Promise<AgentTask> {
  const { task, eventSequence, mode, rootScopeKey, idempotencyKey, runtime, signal, onTask } = params;
  const lease = captureIdentityLease();
  lease.assert();
  signal?.throwIfAborted();
  if (task.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
  assertTaskScope(task, rootScopeKey);
  const plan = agentReplayPlan(task, eventSequence);
  if (!(mode === "rerun" ? plan.canRerun : plan.canRestore)) {
    throw new AgentTaskClientError(plan.reason ?? "该节点无法恢复。", "replay_node_unavailable", task.id);
  }
  if (mode === "rerun") {
    params.assertSelected?.();
    const binding = runtime && careerRuntimeBinding(runtime, params.preferredRuntimeId);
    if (!binding || binding.id !== task.runtimeBinding.id || binding.location !== task.runtimeBinding.location ||
        binding.label !== task.runtimeBinding.label) {
      throw new AgentTaskClientError("请切回原任务绑定的底座再重跑。", "runtime_binding_changed", task.id);
    }
  }
  const transport = createTaskTransport(AgentTaskSchema, options);
  const input = AgentTaskReplaySchema.parse({
    eventSequence, mode, rootScopeKey, idempotencyKey, expectedRevision: task.revision,
    sourceFingerprint: agentTaskSourceFingerprint(task), consent: true,
  });
  const result = await transport.request("/" + encodeURIComponent(task.id) + "/replay-node", input, signal);
  lease.assert();
  const parsed = envelope.safeParse(result.raw);
  const branch = parsed.success ? parsed.data.task : undefined;
  if (!branch || isCareerTask(branch) || !("replay" in branch) || branch.kind !== task.kind ||
      branch.parentTaskId !== task.id || branch.workspaceKey !== task.workspaceKey ||
      branch.rootTaskId !== (task.rootTaskId ?? task.id) || branch.rootScopeKey !== rootScopeKey ||
      branch.replay?.eventSequence !== eventSequence || branch.replay.mode !== mode ||
      branch.replay.sourceRevision !== task.revision || branch.replay.turn !== plan.turn) {
    throw new AgentTaskClientError("分支来源与所选节点不匹配，请重新读取任务。", "invalid_response", task.id);
  }
  if (branch.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
  onTask?.(branch);
  if (mode === "restore") return branch;
  lease.assert();
  params.assertSelected?.();
  signal?.throwIfAborted();
  // Reusing the same key after a lost response must not dispatch again.
  let current: AgentTask = branch;
  if (branch.status === "ready" && branch.revision === 1) {
    current = await transport.read(branch.id, signal, {
      expectedRevision: branch.revision, sourceFingerprint: branch.sourceFingerprint,
      runtimeBinding: branch.runtimeBinding, runtime, consent: true,
    }, "/start");
    onTask?.(current);
  }
  const settled = await transport.observeUntilSettled(current, signal, onTask);
  lease.assert();
  params.assertSelected?.();
  signal?.throwIfAborted();
  return settled;
}
