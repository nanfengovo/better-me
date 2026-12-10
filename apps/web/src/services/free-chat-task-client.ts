import { z } from "zod";
import { FreeChatTaskSchema, FreeChatTaskCreateSchema, ChatMessageSchema, AgentChatContextSchema, careerRuntimeBinding, type AgentExecutionEvent, type FreeChatTask, type AgentChatContext } from "@better-me/agent-contracts";
import { captureIdentityLease, IdentityBoundaryError } from "../lib/identity";
import type { UnderstandingRuntime } from "./understanding-client";
import type { ChatMessage } from "./agent-client";
import { assertTaskScope, taskCreatePayload } from "./agent-task-scope";
import { AgentTaskClientError as FreeChatTaskError, createTaskTransport, describeTaskStatus, sha256Json, taskIssueText as issueText } from "./agent-task-transport";
import { streamTaskExecutionEvents } from "./acp-client";

export { AgentTaskClientError as FreeChatTaskError } from "./agent-task-transport";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const inputIdentity = (message: z.infer<typeof ChatMessageSchema>) => ({
  id: message.id,
  role: message.role,
  content: message.content,
  attachments: message.attachments,
  references: message.references,
});
const one = z.object({ task: FreeChatTaskSchema });

/** One task is one append-only conversation. Reads/reconnects never grant another model dispatch. */
export function createFreeChatTaskClient(options: { fetch?: typeof fetch; baseUrl?: string; pollMs?: number } = {}) {
  const { request, read, pause, listOwnedTasks, observeUntilSettled } = createTaskTransport(FreeChatTaskSchema, options);

  function list(workspaceKey: string, signal?: AbortSignal) {
    return listOwnedTasks({ kind: "free_chat", workspaceKey, signal, invalidMessage: "任务列表无法核对，未新建或执行。" });
  }

  function observe(
    task: FreeChatTask,
    signal?: AbortSignal,
    onTask?: (task: FreeChatTask) => void,
    onRegisterWake?: (wake: () => void) => void,
  ) {
    return observeUntilSettled(task, signal, onTask, { emitInitial: true, onRegisterWake });
  }

  /** Reconcile an unknown create using the original stable message ID. GET only. */
  async function find(workspaceKey: string, messageId: string, signal?: AbortSignal) {
    const matches = (await list(workspaceKey, signal)).filter(task => task.conversation.messages[0]?.id === messageId);
    if (matches.length > 1) throw new FreeChatTaskError("无法唯一核对原任务，未新建或执行。", "conversation_task_unresolved");
    return matches[0];
  }

  async function observeWithStream(
    task: FreeChatTask,
    signal?: AbortSignal,
    onTask?: (task: FreeChatTask) => void,
    onExecutionEvent?: (event: AgentExecutionEvent) => void,
  ): Promise<FreeChatTask> {
    if (!onExecutionEvent || task.status !== "running") {
      return observe(task, signal, onTask);
    }
    const streamAbort = new AbortController();
    const streamSignal = signal ? AbortSignal.any([signal, streamAbort.signal]) : streamAbort.signal;
    let settledFromStream = false;
    let wakePoll: (() => void) | null = null;
    void streamTaskExecutionEvents(
      task.id,
      (event) => {
        onExecutionEvent(event);
        if (event.type === "completed" || event.type === "error") {
          settledFromStream = true;
          wakePoll?.();
        }
      },
      {
        after: 0,
        signal: streamSignal,
        baseUrl: options.baseUrl,
        fetch: options.fetch,
      },
    ).catch(() => undefined);
    try {
      return await observe(task, signal, onTask, (wake) => {
        wakePoll = wake;
        if (settledFromStream) {
          queueMicrotask(wake);
        }
      });
    } finally {
      wakePoll = null;
      streamAbort.abort();
    }
  }

  /** Explicit reauthorization of the exact saved task, never a new task/budget. */
  async function resume(params: {
    task: FreeChatTask;
    rootScopeKey: string;
    runtime: UnderstandingRuntime;
    preferredRuntimeId?: string;
    signal?: AbortSignal;
    onTask?: (task: FreeChatTask) => void;
    onExecutionEvent?: (event: AgentExecutionEvent) => void;
  }) {
    const lease = captureIdentityLease();
    lease.assert();
    params.signal?.throwIfAborted();
    const binding = careerRuntimeBinding(params.runtime, params.preferredRuntimeId);
    const task = params.task;
    if (task.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
    assertTaskScope(task, params.rootScopeKey);
    if (!same(task.runtimeBinding, binding)) throw new FreeChatTaskError(issueText.runtime_binding_changed!, "runtime_binding_changed", task.id);
    if (!["paused", "interrupted", "budget_exhausted", "failed"].includes(task.status)) {
      throw new FreeChatTaskError("请先读取并核对任务状态；未自动恢复。", "task_not_runnable", task.id);
    }
    return observeWithStream(
      await read(
        task.id,
        params.signal,
        { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: binding, consent: true, runtime: params.runtime },
        "/resume",
      ),
      params.signal,
      params.onTask,
      params.onExecutionEvent,
    );
  }

  async function send(params: {
    messages: ChatMessage[];
    responseContract?: "resume_replacement_v1" | "job_search_comparison_v1";
    context?: AgentChatContext;
    allowContextUpdate?: boolean;
    workspaceKey: string;
    rootScopeKey?: string;
    parentTaskId?: string;
    runtime: UnderstandingRuntime;
    preferredRuntimeId?: string;
    signal?: AbortSignal;
    onTask?: (task: FreeChatTask) => void;
    onExecutionEvent?: (event: AgentExecutionEvent) => void;
  }) {
    const lease = captureIdentityLease();
    lease.assert();
    params.signal?.throwIfAborted();
    if (!lease.ownerId) throw new FreeChatTaskError("请先登录 BetterMe 账号；未从浏览器直接调用其他模型。", "identity_required");
    const messages = z.array(ChatMessageSchema).min(1).parse(params.messages);
    const latest = messages.at(-1)!;
    if (latest.role !== "user") throw new FreeChatTaskError("本次发送必须以用户消息结束。", "user_message_required");
    const context = params.context ? AgentChatContextSchema.parse(params.context) : undefined;
    const binding = careerRuntimeBinding(params.runtime, params.preferredRuntimeId);
    const candidates = await list(params.workspaceKey, params.signal);
    lease.assert();
    const priorId = [...messages].reverse().find(message => message.meta?.taskId)?.meta?.taskId;
    const matches = candidates.filter(task => (priorId ? task.id === priorId : task.conversation.messages[0]?.id === messages[0]!.id));
    if (matches.length > 1 || (priorId && !matches.length)) {
      throw new FreeChatTaskError("无法唯一核对原对话任务，未通过新建任务重置用量。", "conversation_task_unresolved", priorId);
    }
    let task = matches[0];
    if (!task) {
      const key = await sha256Json([params.workspaceKey, messages[0]!.id]);
      const created = await request(
        "",
        taskCreatePayload(
          FreeChatTaskCreateSchema.parse({
            kind: "free_chat",
            responseContract: params.responseContract,
            workspaceKey: params.workspaceKey,
            rootScopeKey: params.rootScopeKey,
            parentTaskId: params.parentTaskId,
            objective:
              params.responseContract === "job_search_comparison_v1"
                ? "按照本次比较指令生成本地岗位排序函数。"
                : params.responseContract === "resume_replacement_v1"
                  ? "从本次岗位要求和可用材料中选择一条可审阅的替换。"
                  : "连续职业对话：回应本轮问题，保留完整授权上下文；所有建议待本人核对。",
            conversation: { messages, context },
            runtimeBinding: binding,
            consent: true,
            idempotencyKey: `chat:${key}`,
          }),
        ),
        params.signal,
      );
      lease.assert();
      const parsed = one.safeParse(created.raw);
      if (!parsed.success) throw new FreeChatTaskError("新任务回执无法核对；未执行模型。", "invalid_response");
      if (parsed.data.task.ownerId !== lease.ownerId) throw new IdentityBoundaryError();
      task = parsed.data.task;
    }
    assertTaskScope(task, params.rootScopeKey);
    params.onTask?.(task);
    lease.assert();
    if (task.responseContract !== params.responseContract) {
      throw new FreeChatTaskError("原任务的回复协议不同，本次未重发资料。", "conversation_scope_changed", task.id);
    }
    if (!same(task.runtimeBinding, binding)) throw new FreeChatTaskError(issueText.runtime_binding_changed!, "runtime_binding_changed", task.id);
    const contextChanged = !same(task.conversation.context ?? {}, context ?? {});
    if (contextChanged && (!params.allowContextUpdate || Boolean(task.responseContract))) {
      throw new FreeChatTaskError("简历授权、简历内容或共享背景已变化，当前对话不能混用旧上下文。请开启新对话继续（旧记录会保留）。", "conversation_scope_changed", task.id);
    }
    const known = new Map(task.conversation.messages.map(message => [message.id, message]));
    for (const message of messages) {
      const old = known.get(message.id);
      if (old && !same(inputIdentity(old), inputIdentity(message))) {
        throw new FreeChatTaskError("早期已发送的消息内容与后台记录不一致，未覆盖旧历史。请同步原对话或开启新对话。", "conversation_history_changed", task.id);
      }
    }
    const duplicate = known.get(latest.id);
    if (contextChanged && duplicate) {
      throw new FreeChatTaskError("简历授权、简历内容或共享背景已变化，当前对话不能混用旧上下文。请开启新对话继续（旧记录会保留）。", "conversation_scope_changed", task.id);
    }
    if (!duplicate) {
      const prior = messages.slice(0, -1);
      if (!same(prior.map(inputIdentity), task.conversation.messages.map(inputIdentity))) {
        throw new FreeChatTaskError("当前页面与后台对话记录未对齐，暂未发送。可先同步原对话记录，或开启新对话继续（草稿会保留）。", "conversation_history_changed", task.id);
      }
      if (task.status !== "awaiting_answer") {
        const statusLabel = describeTaskStatus(task.status, zh => zh);
        throw new FreeChatTaskError(`上一轮对话任务当前处于「${statusLabel}」，请先恢复原任务或开启新对话。`, task.error ?? "task_not_runnable", task.id);
      }
    } else if (duplicate.role !== "user") {
      throw new FreeChatTaskError("消息编号冲突，请开启新对话后重新发送。", "conversation_history_changed", task.id);
    }
    if (!duplicate || task.status === "ready") {
      task = await read(
        task.id,
        params.signal,
        {
          expectedRevision: task.revision,
          sourceFingerprint: task.sourceFingerprint,
          runtimeBinding: binding,
          consent: true,
          runtime: params.runtime,
          ...(!duplicate ? { message: latest } : {}),
          ...(!duplicate && contextChanged ? { contextUpdate: context ?? null } : {}),
        },
        duplicate ? "/start" : "/answer",
      );
      params.onTask?.(task);
      lease.assert();
    }
    task = await observeWithStream(task, params.signal, params.onTask, params.onExecutionEvent);
    lease.assert();
    params.signal?.throwIfAborted();
    if (task.status !== "awaiting_answer" || !task.reply || task.conversation.messages.at(-2)?.id !== latest.id) {
      throw new FreeChatTaskError(
        issueText[task.error ?? ""] ?? `任务处于 ${task.status}，没有完整回复；原始记录仍在任务内，未自动重试。`,
        task.error ?? "reply_not_ready",
        task.id,
      );
    }
    return task.reply;
  }

  return { send, get: read, pause, find, observe, resume };
}

export const defaultFreeChatTaskClient = createFreeChatTaskClient();
export const runFreeChatTask = defaultFreeChatTaskClient.send;
