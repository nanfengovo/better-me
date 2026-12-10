import { z } from "zod";
import { StudioCommitteeTaskCreateSchema, StudioCommitteeTaskSchema, careerRuntimeBinding, studioAnalysisRuntime, studioCommitteeOperation,
  type StudioCommitteeTask } from "@better-me/agent-contracts";
import { StudioCommitteeRequestSchema, type StudioContext } from "@better-me/agent-contracts/career-studio";
import { captureIdentityLease, IdentityBoundaryError } from "../lib/identity";
import { assertTaskScope, taskCreatePayload } from "./agent-task-scope";
import { AgentTaskClientError, createTaskTransport, type TaskClientOptions } from "./agent-task-transport";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const resumable = new Set(["ready", "paused", "interrupted", "failed", "budget_exhausted"]);
export const StudioCommitteeFrozenScopeSchema = z.object({
  operationId: z.string().regex(/^ct_[a-f0-9]{32}$/),
  revision: z.number().int().nonnegative(),
  request: StudioCommitteeRequestSchema,
}).strict();
export type StudioCommitteeFrozenScope = z.infer<typeof StudioCommitteeFrozenScopeSchema>;
export type StudioCommitteeRequest = z.infer<typeof StudioCommitteeRequestSchema>;

export function createStudioCommitteeTaskClient(options: TaskClientOptions = {}) {
  const transport = createTaskTransport(StudioCommitteeTaskSchema, options);
  function assertContext(context: StudioContext) {
    const lease = captureIdentityLease();
    lease.assert();
    if (context.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
    if (context.revoked || Date.parse(context.expiresAt) <= Date.now())
      throw new AgentTaskClientError("请重新核对本次资料授权。", "studio_context_stale");
    return lease;
  }
  const check = (task: StudioCommitteeTask, context: StudioContext) => {
    const lease = assertContext(context);
    if (task.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
    assertTaskScope(task, context.workspaceKey);
    if (task.request.contextId !== context.id || task.workspaceKey !== `studio-committee:${context.workspaceKey}`)
      throw new AgentTaskClientError("原审查不属于当前资料授权，未采用或另建任务。", "studio_context_stale", task.id);
    return task;
  };
  async function lookup(context: StudioContext, idempotencyKey: string, signal?: AbortSignal) {
    assertContext(context);
    const rows = await transport.listOwnedTasks({ kind: "studio_committee", workspaceKey: `studio-committee:${context.workspaceKey}`, signal, queryFiltered: true });
    const matches = rows.filter(task => task.request.contextId === context.id && task.request.idempotencyKey === idempotencyKey);
    if (matches.length > 1) throw new AgentTaskClientError("原审查无法唯一核对，未派送。", "studio_task_unresolved");
    return matches[0] ? check(matches[0], context) : undefined;
  }
  async function get(id: string, context: StudioContext, signal?: AbortSignal) {
    let task = check(await transport.read(id, signal), context);
    if (task.status === "completed") task = check(await transport.read(id, signal, undefined, "/committee/current"), context);
    return task;
  }
  async function dispatch(task: StudioCommitteeTask, context: StudioContext, resume: boolean, signal?: AbortSignal) {
    check(task, context);
    if (task.status === "ready" || resume && resumable.has(task.status)) {
      const runtime = studioAnalysisRuntime(task.request.runtime.model), binding = careerRuntimeBinding(runtime);
      if (!same(binding, task.runtimeBinding)) throw new AgentTaskClientError("原模型绑定不一致，未恢复。", "runtime_binding_changed", task.id);
      try {
        task = check(await transport.read(task.id, signal, { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
          runtimeBinding: binding, consent: true, runtime }, task.status === "ready" ? "/start" : "/resume"), context);
      } catch (error) {
        if (error instanceof AgentTaskClientError && !error.taskId)
          throw new AgentTaskClientError(error.message, error.code, task.id);
        throw error;
      }
    }
    return studioCommitteeOperation(task);
  }
  return {
    async start(raw: unknown, context: StudioContext, signal?: AbortSignal) {
      const lease = assertContext(context); signal?.throwIfAborted();
      const request = StudioCommitteeRequestSchema.parse(raw), workspaceKey = `studio-committee:${context.workspaceKey}`;
      if (request.contextId !== context.id) throw new AgentTaskClientError("请重新核对本次资料授权。", "studio_context_stale");
      let task = await lookup(context, request.idempotencyKey, signal);
      if (task && !same(task.request, request)) throw new AgentTaskClientError("同一操作编号对应另一份完整资料，未覆盖。", "idempotency_conflict", task.id);
      const runtimeBinding = careerRuntimeBinding(studioAnalysisRuntime(request.runtime.model));
      if (!task) {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([context.workspaceKey, context.id, request.idempotencyKey]))); lease.assert();
        const key = [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
        task = z.object({ task: StudioCommitteeTaskSchema }).parse((await transport.request("", taskCreatePayload(StudioCommitteeTaskCreateSchema.parse({
          kind: "studio_committee", workspaceKey, rootScopeKey: context.workspaceKey, objective: "委员会审查所选完整资料；每个角色、修复与证据读取使用原根账，结果待人工核对。",
          request, runtimeBinding, consent: true, idempotencyKey: `studio-committee:${key}`,
        })), signal)).raw).task;
      }
      lease.assert(); check(task, context);
      if (!same(task.request, request) || !same(task.runtimeBinding, runtimeBinding)) throw new AgentTaskClientError("回执资料或模型绑定不一致，未启动。", "runtime_binding_changed", task.id);
      // Reconciliation never resumes a paused/failed task. Only the separate
      // explicit resume action can do so, and it retains the original ID/ledger.
      if (task.status === "completed") return studioCommitteeOperation(await get(task.id, context, signal));
      return dispatch(task, context, false, signal);
    },
    async recover(context: StudioContext, idempotencyKey: string, id: string | undefined, signal?: AbortSignal) {
      const task = id ? check(await transport.read(id, signal), context) : await lookup(context, idempotencyKey, signal);
      if (!task) return { operation: null };
      if (task.request.idempotencyKey !== idempotencyKey)
        throw new AgentTaskClientError("回执对应另一份资料，未采用。", "idempotency_conflict", task.id);
      return { operation: studioCommitteeOperation(task) };
    },
    async frozenScope(id: string, context: StudioContext, signal?: AbortSignal): Promise<StudioCommitteeFrozenScope> {
      const task = check(await transport.read(id, signal), context);
      if (!resumable.has(task.status)) throw new AgentTaskClientError("原任务已变更。请刷新任务状态。", "studio_task_unresolved", id);
      return { operationId: task.id, revision: task.revision, request: task.request };
    },
    async get(id: string, context: StudioContext, signal?: AbortSignal) { return studioCommitteeOperation(await get(id, context, signal)); },
    async pause(id: string, context: StudioContext) { check(await transport.read(id), context); return studioCommitteeOperation(check(await transport.pause(id), context)); },
    async resume(id: string, context: StudioContext, selected: unknown, expectedRevision: number, signal?: AbortSignal) {
      const task = check(await transport.read(id, signal), context);
      if (task.revision !== expectedRevision || !resumable.has(task.status))
        throw new AgentTaskClientError("原任务已变更。请重新读取冻结资料并确认。", "task_revision_conflict", id);
      if (!same(task.request.runtime, selected)) throw new AgentTaskClientError("当前选定模型与原审查不同，未恢复或换模型。", "runtime_binding_changed", id);
      return dispatch(task, context, true, signal);
    },
  };
}
