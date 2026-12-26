import { z } from "zod";
import { A2uiCardSchema, A2uiSubmissionSchema, validA2uiSubmission, FreeChatTaskSchema, FreeChatTaskCreateSchema, ChatMessageSchema, AgentChatContextSchema, canContinueStoppedFreeChat, careerRuntimeBinding, freeChatAgUiProjection, taskAgUiInterruptId, type AgentExecutionEvent, type FreeChatTask, type AgentChatContext } from "@better-me/agent-contracts";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch } from "../lib/identity";
import { recordPetChatProgress } from "../lib/pet-task-activity";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { supportsEmployerDiscoveryRuntime, type TaskAgUiProjection } from "@better-me/agent-contracts";
import { observeTaskAgUi } from "./task-ag-ui-events";
import type { UnderstandingRuntime } from "./understanding-client";
import type { ChatMessage } from "./agent-client";
import { assertTaskScope, taskCreatePayload } from "./agent-task-scope";
import { AgentTaskClientError as FreeChatTaskError, createTaskTransport, describeTaskStatus, sha256Json, taskIssueText as issueText } from "./agent-task-transport";
import { streamTaskExecutionEvents } from "./acp-client";
import { bmuiStaticPreviewExperimentEnabled,type BmuiTransportScope } from "../lib/bmui-static-preview";
import {offlineHtmlPreviewExperimentEnabled,type OfflineHtmlTransportScope} from "../lib/offline-html-preview-transport";

export { AgentTaskClientError as FreeChatTaskError } from "./agent-task-transport";

const investigationIssues: Record<string, string> = {
  investigation_selection_changed: "本轮资料已变化。请重新选择目录再发送。",
  investigation_project_scope_changed: "所选目录不属于当前会话。请重新选择本轮资料。",
  project_context_changed: "项目或文件已变化。请刷新「本轮资料」，核对授权后再发送。",
  grant_unavailable: "目录授权已失效。请在「本轮资料」中重新选择。",
  invalid_investigation_summary: "本机模型未能生成可核对的结论。请缩小问题范围，重新选择本轮资料后再试。",
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Never attach unrelated references, images, actions or model metadata.
 * An optional property whose value is undefined is absent from the JSON wire. */
const isInterruptAnswerMessage = (message: object) => Object.entries(message).every(([key, value]) =>
  value === undefined || ["id", "role", "content", "createdAt", "uiMode", "adaptiveUi"].includes(key));

/** The strict AG-UI continuation endpoint can be older than a hot-reloaded
 * composer. Its text answer needs no adaptive-view capability. Ordinary
 * /answer messages keep it. Do not probe support by resubmitting a POST. */
function interruptAnswer({ id, role, content, createdAt, uiMode }: z.infer<typeof ChatMessageSchema>) {
  return { id, role, content, ...(createdAt !== undefined ? { createdAt } : {}), ...(uiMode ? { uiMode } : {}) };
}
function latestUserMessageId(task: FreeChatTask) {
  const messages = task.conversation.messages;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role === "user") return message.id;
  }
}

const resumeFields = AgentChatContextSchema.pick({ resumeEditContext: true, resumeSummary: true });

/** Recheck the fields that were actually shared, including legacy summary-only
 * turns. Tenure and timeline warnings are derived from the calendar date. */
export function matchesSharedResume(saved: AgentChatContext, current: AgentChatContext | undefined) {
  if (!saved.resumeEditContext && !saved.resumeSummary) return true;
  const allowed = resumeFields.safeParse(current);
  if (!allowed.success) return false;
  const original = resumeFields.parse(saved);
  if (original.resumeSummary && !same(original.resumeSummary, allowed.data.resumeSummary)) return false;
  if (!original.resumeEditContext) return true;
  const comparable = (resume: AgentChatContext["resumeEditContext"]) => JSON.stringify(resume,
    (key, value) => ["referenceDate", "tenureMonths", "timelineSignals"].includes(key) ? undefined : value);
  return comparable(original.resumeEditContext) === comparable(allowed.data.resumeEditContext);
}

function matchesRecoveryContext(saved: AgentChatContext | undefined, current: AgentChatContext | undefined) {
  if (!saved?.resumeEditContext || !matchesSharedResume(saved, current)) return false;
  return same({ ...saved, resumeEditContext: undefined }, { ...current, resumeEditContext: undefined });
}

/** Reject stale or combined card actions before touching the composer or the local Agent. */
export function currentA2uiReply(previous: ChatMessage | undefined, options: { a2ui?: ChatMessage["a2ui"] }) {
  const parsed = A2uiSubmissionSchema.safeParse(options.a2ui);
  if (!parsed.success || !previous?.meta?.taskId || Object.keys(options).some(key => key !== "a2ui")) return false;
  const card = previous.actions?.[parsed.data.actionIndex];
  return A2uiCardSchema.safeParse(card).success && validA2uiSubmission(previous, parsed.data);
}

const inputIdentity = (message: z.infer<typeof ChatMessageSchema>) => ({
  id: message.id,
  role: message.role,
  content: message.content,
  attachments: message.attachments,
  references: message.references,
  interviewBriefing: message.interviewBriefing,
  requestedAction: message.requestedAction,
  a2ui: message.a2ui,
});
const one = z.object({ task: FreeChatTaskSchema });
const textIdentity = ({ id, role, content }: Pick<ChatMessage, "id" | "role" | "content">) => ({ id, role, content });

export function chatHandoffKey(taskId: string, runtime: UnderstandingRuntime, preferredRuntimeId: string | undefined, text: string) {
  return sha256Json(["handoff", taskId, careerRuntimeBinding(runtime, preferredRuntimeId), text]);
}

/** One task is one append-only conversation. Reads/reconnects never grant another model dispatch. */
export function createFreeChatTaskClient(options: { fetch?: typeof fetch; baseUrl?: string; pollMs?: number } = {}) {
  const { request, read, resolveInterrupt, pause, listOwnedTasks, observeUntilSettled } = createTaskTransport(FreeChatTaskSchema, options);

  function list(workspaceKey: string, signal?: AbortSignal) {
    return listOwnedTasks({ kind: "free_chat", workspaceKey, signal, queryFiltered: true, includeReplay: true, invalidMessage: "任务列表无法核对，未新建或执行。" });
  }

  function observe(
    task: FreeChatTask,
    signal?: AbortSignal,
    onTask?: (task: FreeChatTask) => void,
    onRegisterWake?: (wake: () => void) => void,
    pollDelayMs?: () => number,
  ) {
    return observeUntilSettled(task, signal, onTask, { emitInitial: true, onRegisterWake, pollDelayMs, reconcileReads: true });
  }

  /** Reconcile an unknown create using the original stable message ID. GET only. */
  async function find(workspaceKey: string, messageId: string, signal?: AbortSignal) {
    const matches = (await list(workspaceKey, signal)).filter(task => !task.replay && task.conversation.messages[0]?.id === messageId);
    if (matches.length > 1) throw new FreeChatTaskError("无法唯一核对原任务，未新建或执行。", "conversation_task_unresolved");
    return matches[0];
  }

  async function observeWithStream(
    task: FreeChatTask,
    signal?: AbortSignal,
    onTask?: (task: FreeChatTask) => void,
    onExecutionEvent?: (event: AgentExecutionEvent) => void,
    onAgUiState?: (state: TaskAgUiProjection) => void,
  ): Promise<FreeChatTask> {
    if ((!onExecutionEvent && !onAgUiState) || task.status !== "running") {
      if (task.status !== "running" && task.status !== "ready") {
        onAgUiState?.(freeChatAgUiProjection(task));
        if (onExecutionEvent) {
          // The task can finish while its window is closed. Its observation
          // socket is absent, but its already committed execution recap is not.
          const deadline = AbortSignal.timeout(1500);
          await streamTaskExecutionEvents(task.id, onExecutionEvent, {
            signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
            baseUrl: options.baseUrl,
            fetch: options.fetch,
          });
        }
      }
      return observe(task, signal, onTask);
    }
    const streamAbort = new AbortController();
    const streamSignal = signal ? AbortSignal.any([signal, streamAbort.signal]) : streamAbort.signal;
    // A terminal frame may precede the Host commit. Wake only the current
    // wait; if the next snapshot is still running, resume normal polling.
    let wakePoll: (() => void) | null = null;
    if (onExecutionEvent) {
      const owner = captureIdentityLease();
      const latest=task.conversation.messages.at(-1);
      // This first static slice intentionally accepts only an exact running,
      // source-free start snapshot. Later-revision recoveries safely remain
      // ordinary observation until the Host supplies an explicit turn ID.
      const bmuiScope:BmuiTransportScope|undefined=bmuiStaticPreviewExperimentEnabled()&&
        owner.ownerId&&owner.ownerId===task.ownerId&&task.rootScopeKey&&!task.responseContract&&!task.replay&&!task.conversation.context&&
        latest?.role==="user"&&!latest.attachments?.length&&!latest.references?.length&&!latest.actions?.length&&!latest.requestedAction&&!latest.a2ui
        ?{taskId:task.id,turnRevision:task.revision,ownerId:owner.ownerId,rootScopeKey:task.rootScopeKey}:undefined;
      const offlineScope:OfflineHtmlTransportScope|undefined=offlineHtmlPreviewExperimentEnabled()&&
        owner.ownerId&&owner.ownerId===task.ownerId&&task.rootScopeKey&&!task.responseContract&&!task.replay&&!task.conversation.context&&
        latest?.role==="user"&&!latest.attachments?.length&&!latest.references?.length&&!latest.actions?.length&&!latest.requestedAction&&!latest.a2ui
        ?{taskId:task.id,turn:task.turn,ownerId:owner.ownerId,rootScopeKey:task.rootScopeKey,latestUserId:latest.id}:undefined;
      void (async () => {
        let cursor = 0;
        let settled = false;
        let attempt = 0;
        while (!settled && !streamSignal.aborted) {
          owner.assert();
          await streamTaskExecutionEvents(task.id, event => {
            cursor = Math.max(cursor, event.seq);
            attempt = 0;
            onExecutionEvent(event);
            if (event.type === "completed" || event.type === "error") {
              settled = true;
              wakePoll?.();
            }
          }, {
            after: cursor,
            bmuiStaticPreview:bmuiScope,
            offlineHtmlPreview:offlineScope,
            onHistoryReset: () => { cursor = 0; wakePoll?.(); },
            signal: streamSignal,
            baseUrl: options.baseUrl,
            fetch: options.fetch,
          });
          if (settled || streamSignal.aborted) return;
          // While task state polling remains alive, recover transport without
          // restarting the task or replaying any POST.
          const backoff = Math.min(3000, 400 * 2 ** Math.min(attempt++, 3));
          await new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); streamSignal.removeEventListener("abort", done); resolve(); };
            const timer = setTimeout(done, backoff);
            streamSignal.addEventListener("abort", done, { once: true });
            if (streamSignal.aborted) done();
          });
        }
      })().catch(() => undefined);
    }
    let receivingState = false;
    if (onAgUiState) {
      const lease = captureIdentityLease();
      const origin = options.baseUrl ?? agentOrigin();
      const cursor = task.events.at(-1)?.sequence ?? 0;
      void ownedFetch(`${origin}/api/v1/agent/tasks/${encodeURIComponent(task.id)}/ag-ui?after=${cursor}`, {
        headers: { Accept: "text/event-stream", Authorization: `Bearer ${readRuntimeConnection()?.agentToken ?? "better-me-agent-token"}` },
        signal: streamSignal,
      }, options.fetch ?? fetch).then(async response => {
        if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
          void response.body?.cancel().catch(() => undefined);
          return;
        }
        await observeTaskAgUi(response.body, task.id, lease.assert, async state => {
          if (streamSignal.aborted) return;
          receivingState = state.status === "running";
          recordPetChatProgress(state);
          onAgUiState(state);
          if (state.status !== "running") wakePoll?.();
        });
      }).catch(() => undefined).finally(() => {
        if (!receivingState || streamSignal.aborted) return;
        receivingState = false;
        wakePoll?.();
      });
    }
    try {
      const settled = await observe(task, signal, onTask, (wake) => {
        wakePoll = wake;
      }, () => receivingState ? 3000 : 400);
      onAgUiState?.(freeChatAgUiProjection(settled));
      return settled;
    } finally {
      wakePoll = null;
      streamAbort.abort();
    }
  }

  /** Recover only the already accepted turn. A lost recovery response is read
   * back by task id. No retry of any POST, no new message or task. */
  async function observeRecoverably(initial: FreeChatTask, runtime: UnderstandingRuntime, messageId: string,
    signal?: AbortSignal, onTask?: (task: FreeChatTask) => void,
    onExecutionEvent?: (event: AgentExecutionEvent) => void, onAgUiState?: (state: TaskAgUiProjection) => void) {
    const owner = captureIdentityLease();
    const investigation = initial.conversation.context?.investigation;
    if (initial.runtimeBinding.location !== "local" || investigation?.messageId !== messageId ||
      investigation.allowComputation || investigation.allowExternalModel || runtime.kind !== "model" ||
      runtime.modelSettings.provider !== "ollama" || !same(initial.runtimeBinding, careerRuntimeBinding(runtime))) {
      return observeWithStream(initial, signal, onTask, onExecutionEvent, onAgUiState);
    }
    const matches = (task: FreeChatTask) => task.ownerId === initial.ownerId && task.id === initial.id
      && task.workspaceKey === initial.workspaceKey && task.rootScopeKey === initial.rootScopeKey
      && task.sourceFingerprint === initial.sourceFingerprint
      && latestUserMessageId(task) === messageId;
    let task = initial;
    let attempted = false;
    let readBackoffs = 0;
    const disconnectCodes = new Set(["outcome_unknown", "host_stopped", "task_request_failed", "invalid_response"]);
    const reconnectDelays = [400, 800, 1600, 2400, 3200] as const;
    const readAfterDisconnect = async (error: unknown) => {
      if (!(error instanceof FreeChatTaskError) || !disconnectCodes.has(error.code ?? "")) throw error;
      while (readBackoffs < reconnectDelays.length) {
        const delay = reconnectDelays[readBackoffs++]!;
        await new Promise<void>((resolve, reject) => {
          const stop = () => { clearTimeout(timer); reject(signal?.reason); };
          const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, delay);
          signal?.addEventListener("abort", stop, { once: true });
          if (signal?.aborted) stop();
        });
        owner.assert();
        try { return await read(initial.id, signal); }
        catch (failure) {
          if (!(failure instanceof FreeChatTaskError) || !disconnectCodes.has(failure.code ?? "")) throw failure;
        }
      }
      throw error;
    };
    for (;;) {
      owner.assert();
      signal?.throwIfAborted();
      if (!matches(task)) throw new FreeChatTaskError("原任务已变化，未恢复执行。", "conversation_history_changed", initial.id);
      if (!attempted && task.status === "interrupted" && ["host_stopped", "host_restarted"].includes(task.error ?? "")) {
        attempted = true;
        try {
          task = await read(task.id, signal, {
            expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
            runtimeBinding: task.runtimeBinding, consent: true, runtime,
          }, "/recover");
        } catch {
          owner.assert();
          signal?.throwIfAborted();
          // Kernels already resumed by another observer and requests whose
          // receipt was lost both resolve through the authoritative GET.
          task = await read(initial.id, signal).catch(readAfterDisconnect);
        }
        continue;
      }
      try {
        const observed = await observeWithStream(task, signal, onTask, onExecutionEvent, onAgUiState);
        if (!attempted && matches(observed) && observed.status === "interrupted"
            && ["host_stopped", "host_restarted"].includes(observed.error ?? "") && task.status === "running") {
          task = observed;
          continue;
        }
        return observed;
      } catch (error) {
        task = await readAfterDisconnect(error);
      }
    }
  }

  /** Observe the existing turn on reopen, in the current authenticated scope. */
  async function reattach(params: {
    workspaceKey: string;
    rootScopeKey: string;
    messageId: string;
    taskId?: string;
    runtime: UnderstandingRuntime;
    signal?: AbortSignal;
    onTask?: (task: FreeChatTask) => void;
    onExecutionEvent?: (event: AgentExecutionEvent) => void;
    onAgUiState?: (state: TaskAgUiProjection) => void;
  }) {
    const lease = captureIdentityLease();
    if (!lease.ownerId) return;
    // A saved Host receipt is authoritative for lookup, but still requires
    // owner, scope and the exact user-message ID before observation.
    const candidates = (params.taskId ? [await read(params.taskId, params.signal)] : await list(params.workspaceKey, params.signal)).filter(task =>
      !task.responseContract && !task.replay && task.rootScopeKey === params.rootScopeKey &&
      latestUserMessageId(task) === params.messageId);
    lease.assert();
    params.signal?.throwIfAborted();
    if (candidates.length !== 1) return;
    const [saved] = candidates;
    if (!saved || saved.ownerId !== lease.ownerId || saved.workspaceKey !== params.workspaceKey) return;
    // Reopening or a CAS reconciliation is a read of the already accepted
    // turn, not consent to resume an interrupted investigation. Explicit
    // Resume and the original sender retain their own recovery policy.
    return observeWithStream(saved, params.signal, params.onTask, params.onExecutionEvent, params.onAgUiState);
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
    onAgUiState?: (state: TaskAgUiProjection) => void;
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
      params.onAgUiState,
    );
  }

  async function send(params: {
    messages: ChatMessage[];
    responseContract?: "resume_replacement_v1" | "job_search_comparison_v1" | "employer_discovery_v1";
    context?: AgentChatContext;
    allowContextUpdate?: boolean;
    workspaceKey: string;
    rootScopeKey?: string;
    parentTaskId?: string;
    handoffTaskId?: string;
    clarificationReplyTo?: string;
    runtime: UnderstandingRuntime;
    preferredRuntimeId?: string;
    signal?: AbortSignal;
    onTask?: (task: FreeChatTask) => void;
    onExecutionEvent?: (event: AgentExecutionEvent) => void;
    onAgUiState?: (state: TaskAgUiProjection) => void;
    onFinalReplyReceipt?: (receipt: { taskId: string; replyId: string }) => void;
  }) {
    const lease = captureIdentityLease();
    lease.assert();
    params.signal?.throwIfAborted();
    if (!lease.ownerId) throw new FreeChatTaskError("请先登录 BetterMe 账号；未从浏览器直接调用其他模型。", "identity_required");
    if(params.clarificationReplyTo && params.messages.at(-1) && !isInterruptAnswerMessage(params.messages.at(-1)!)){
      throw new FreeChatTaskError(issueText.invalid_task_request!, "invalid_task_request");
    }
    let messages = z.array(ChatMessageSchema).min(1).parse(params.messages);
    let latest = messages.at(-1)!;
    if (latest.role !== "user") throw new FreeChatTaskError("本次发送必须以用户消息结束。", "user_message_required");
    const submission = latest.a2ui;
    const previous = messages.at(-2);
    if (submission && (!previous?.meta?.taskId || !validA2uiSubmission(previous, submission)
      || params.handoffTaskId || params.parentTaskId || params.responseContract || params.clarificationReplyTo
      || latest.content !== "A2UI" || !Object.keys(latest).every(key => ["id", "role", "content", "a2ui", "createdAt"].includes(key)))) {
      throw new FreeChatTaskError(issueText.task_revision_conflict!, "task_revision_conflict", previous?.meta?.taskId);
    }
    const context = params.context && !params.handoffTaskId ? AgentChatContextSchema.parse(params.context) : undefined;
    const binding = careerRuntimeBinding(params.runtime, params.preferredRuntimeId);
    if (params.responseContract === "employer_discovery_v1" && !supportsEmployerDiscoveryRuntime(binding)) {
      throw new FreeChatTaskError("发现雇主需要关闭模型工具。当前 Antigravity 连接无法保证这一点，请改选纯文本模型。", "employer_discovery_text_only");
    }
    if ((params.context?.investigation && ((binding.location !== "local" && context?.investigation?.allowExternalModel !== true) || context?.investigation?.messageId !== latest.id ||
          params.responseContract || params.handoffTaskId || submission || params.clarificationReplyTo)) ||
        ((binding.location !== "local" || params.handoffTaskId) && params.messages.some(message => message.meta?.localInvestigation))) {
      throw new FreeChatTaskError("目录调查资料仅限本轮明确授权的模型。含受保护回复时，请新建空白对话再使用云端模型。", "local_investigation_scope_changed");
    }
    if (context?.investigation && (latest.attachments?.length || latest.requestedAction)) {
      throw new FreeChatTaskError("目录调查暂时只支持文字。请将其他操作、图片和项目目录分开发送。", "investigation_text_required");
    }
    // Employer decisions are standalone and have their own idempotency key. Listing unrelated
    // chats would also restore their memory schedules before a public-source analysis.
    const candidates = params.responseContract === "employer_discovery_v1" ? [] : await list(params.workspaceKey, params.signal);
    lease.assert();
    const priorId = [...messages].reverse().find(message => message.meta?.taskId)?.meta?.taskId;
    const source = params.handoffTaskId ? candidates.find(task => task.id === params.handoffTaskId) : undefined;
    if (params.handoffTaskId && (!source || params.responseContract || source.responseContract)) {
      throw new FreeChatTaskError("无法核对同一对话的换模型来源，请先同步记录。", "conversation_handoff_source_unavailable", params.handoffTaskId);
    }
    if (source) {
      assertTaskScope(source, params.rootScopeKey);
      if (source.conversation.context?.investigation || source.conversation.messages.some(msg => msg.meta?.localInvestigation)) {
        throw new FreeChatTaskError("这段对话含本机调查资料。请新建空白对话使用其他模型。", "local_investigation_scope_changed", source.id);
      }
      if (same(source.runtimeBinding, binding)) {
        throw new FreeChatTaskError("当前仍选中原模型。可继续原任务，或切换模型后再衔接。", "conversation_handoff_requires_model_change", source.id);
      }
      if (!latest.content.trim() || latest.attachments?.length || latest.references?.length || latest.interviewBriefing) {
        throw new FreeChatTaskError("换模型衔接只接受文字草稿。", "conversation_handoff_requires_text", source.id);
      }
    }
    const key = source
      ? await chatHandoffKey(source.id, params.runtime, params.preferredRuntimeId, latest.content)
      : await sha256Json([params.workspaceKey, messages[0]!.id]);
    if (source) {
      latest = { id: "handoff-" + key, role: "user", content: latest.content };
      messages = [latest];
    }
    const matches = candidates.filter(task => source
      ? task.parentTaskId === source.id && task.handoffHistoryCount !== undefined
        && task.conversation.messages[task.handoffHistoryCount]?.id === latest.id
      : priorId ? task.id === priorId : !task.replay && task.conversation.messages[0]?.id === messages[0]!.id);
    if (matches.length > 1 || (!source && priorId && !matches.length)) {
      throw new FreeChatTaskError("无法唯一核对原对话任务，未通过新建任务重置用量。", "conversation_task_unresolved", priorId);
    }
    let task = matches[0];
    const createdHere = !task;
    // UI results are one-shot answers to a specific live card. A stale card must
    // not create a task, resume a stopped turn, or switch to the latest reply.
    if (submission && (!task || task.id !== previous?.meta?.taskId || task.status !== "awaiting_answer"
        || !validA2uiSubmission(task.reply, submission)
        || !validA2uiSubmission(task.conversation.messages.at(-1), submission)
        || !same(task.reply?.actions?.[submission.actionIndex], previous.actions?.[submission.actionIndex]))) {
      throw new FreeChatTaskError(issueText.task_revision_conflict!, "task_revision_conflict", priorId);
    }
    if (!task && messages.some(message => message.a2ui)) {
      throw new FreeChatTaskError(issueText.task_revision_conflict!, "task_revision_conflict", priorId);
    }
    if (params.clarificationReplyTo && (!task || messages.at(-2)?.id !== params.clarificationReplyTo)) {
      throw new FreeChatTaskError(issueText.task_revision_conflict!, "task_revision_conflict", priorId);
    }
    if (!task && !source && !params.responseContract && messages.length === 1) {
      const pending = candidates.filter(candidate =>
        !candidate.replay && !candidate.conversation.context?.investigation && !context?.investigation &&
        candidate.conversation.messages.length === 1
        && (candidate.error === "model_output_incomplete" || (
          candidate.error === "local_chat_context_limit" && candidate.status === "failed" && !candidate.responseContract
          && candidate.rootScopeKey === params.rootScopeKey && same(candidate.runtimeBinding, binding)
          && matchesRecoveryContext(candidate.conversation.context, context)))
        && same(inputIdentity({ ...candidate.conversation.messages[0]!, id: latest.id }), inputIdentity(latest))
      );
      if (pending.length === 1) {
        assertTaskScope(pending[0]!, params.rootScopeKey);
        throw new FreeChatTaskError("原对话已有这条输入的未完成输出。", pending[0]!.error!, pending[0]!.id);
      }
    }
    if (!task) {
      const created = await request(
        "",
        taskCreatePayload(
          FreeChatTaskCreateSchema.parse({
            kind: "free_chat",
            responseContract: params.responseContract,
            workspaceKey: params.workspaceKey,
            rootScopeKey: params.rootScopeKey,
            parentTaskId: source?.id ?? params.parentTaskId,
            ...(source ? { handoff: { sourceRevision: source.revision } } : {}),
            objective:
              params.responseContract === "employer_discovery_v1" ? "依据公开来源提取雇主线索并建议下一轮检索词。" :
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
    if (contextChanged && (submission || !params.allowContextUpdate || Boolean(task.responseContract))) {
      if (submission && task.conversation.context?.workspaceSignals?.referenceDate !== context?.workspaceSignals?.referenceDate) {
        throw new FreeChatTaskError("对话参考日期已变化。请开启新对话重新生成交互界面，原记录保留，本次结果未发送。", "conversation_scope_changed", task.id);
      }
      throw new FreeChatTaskError("简历授权、简历内容或共享背景已变化，当前对话不能混用旧上下文。请开启新对话继续（旧记录会保留）。", "conversation_scope_changed", task.id);
    }
    const historyIds = new Set(task.conversation.messages.slice(0, task.handoffHistoryCount ?? 0).map(message => message.id));
    if (task.handoffHistoryCount !== undefined) messages = messages.filter(message => message.role !== "system");
    const known = new Map(task.conversation.messages.map(message => [message.id, message]));
    const compareMessage = (message: z.infer<typeof ChatMessageSchema>) => {
      if (historyIds.has(message.id)) return textIdentity(message);
      const identity = inputIdentity(message);
      // Local history keeps the public marker only. Compare any supplied result
      // exactly and never restore a missing payload on the current input.
      if (message.id !== latest.id && !identity.a2ui) identity.a2ui = known.get(message.id)?.a2ui;
      return identity;
    };
    for (const message of messages) {
      const old = known.get(message.id);
      if (old && !same(compareMessage(old), compareMessage(message))) {
        throw new FreeChatTaskError("早期已发送的消息内容与后台记录不一致，未覆盖旧历史。请同步原对话或开启新对话。", "conversation_history_changed", task.id);
      }
    }
    const duplicate = known.get(latest.id);
    if (contextChanged && duplicate) {
      throw new FreeChatTaskError("简历授权、简历内容或共享背景已变化，当前对话不能混用旧上下文。请开启新对话继续（旧记录会保留）。", "conversation_scope_changed", task.id);
    }
    if (!duplicate) {
      const prior = messages.slice(0, -1).filter(message => !historyIds.has(message.id));
      const recordedTail = task.conversation.messages.slice(task.handoffHistoryCount ?? 0);
      const canContinue = canContinueStoppedFreeChat(task);
      if (task.status === "running") {
        throw new FreeChatTaskError("上一轮仍在执行，当前消息已保留。", "chat_turn_running", task.id);
      }
      // Older clients restored the failed input to the composer and assigned a new
      // message ID on send. Offer explicit resume only for the exact saved turn.
      if (task.error === "local_chat_context_limit" && task.status === "failed" && !task.responseContract
        && !task.replay && !source && matchesRecoveryContext(task.conversation.context, context)
        && same(prior.map(compareMessage), recordedTail.slice(0, -1).map(compareMessage))
        && same(inputIdentity({ ...recordedTail.at(-1)!, id: latest.id }), inputIdentity(latest))) {
        throw new FreeChatTaskError(issueText.local_chat_context_limit!, "local_chat_context_limit", task.id);
      }
      const knownHistory = prior.map(compareMessage);
      const matchesSaved = same(knownHistory, recordedTail.map(compareMessage));
      const matchesBeforeStoppedTurn = canContinue && recordedTail.at(-1)?.role === "user"
        && same(knownHistory, recordedTail.slice(0, -1).map(compareMessage));
      if (!matchesSaved && !matchesBeforeStoppedTurn) {
        throw new FreeChatTaskError("当前页面与后台对话记录未对齐，暂未发送。可先同步原对话记录，或开启新对话继续（草稿会保留）。", "conversation_history_changed", task.id);
      }
      if (task.status !== "awaiting_answer" && !canContinue) {
        const statusLabel = describeTaskStatus(task.status, zh => zh);
        throw new FreeChatTaskError(`上一轮对话任务当前处于「${statusLabel}」，请先恢复原任务或开启新对话。`, task.error ?? "task_not_runnable", task.id);
      }
    } else if (duplicate.role !== "user") {
      throw new FreeChatTaskError("消息编号冲突，请开启新对话后重新发送。", "conversation_history_changed", task.id);
    }
    // Diagnostics must observe only a newly accepted send, never history,
    // reattachment, explicit recovery, handoff, or a lost dispatch receipt.
    const wasStoppedTurn = canContinueStoppedFreeChat(task);
    let measureNewSend = false;
    let measured = false;
    const expectedTaskId = task.id;
    const reportFinalReceipt = (observed: FreeChatTask) => {
      if (!measureNewSend || measured || !params.onFinalReplyReceipt) return;
      lease.assert();
      if (params.signal?.aborted || observed.ownerId !== lease.ownerId || observed.id !== expectedTaskId ||
        observed.workspaceKey !== params.workspaceKey || observed.rootScopeKey !== params.rootScopeKey ||
        observed.status !== "awaiting_answer" || !observed.reply || observed.reply.role !== "assistant" ||
        observed.reply.id !== observed.conversation.messages.at(-1)?.id ||
        observed.conversation.messages.at(-2)?.id !== latest.id ||
        observed.reply.meta?.taskId !== observed.id || observed.reply.meta?.source !== "agent-host" ||
        observed.reply.meta.status !== "ready" || observed.replay) return;
      measured = true;
      try { params.onFinalReplyReceipt({ taskId: observed.id, replyId: observed.reply.id }); }
      catch { /* Diagnostics never own or change delivery. */ }
    };
    if (!duplicate || task.status === "ready") {
      const forwardedProps = {
        expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
        runtimeBinding: binding, consent: true, runtime: params.runtime,
        ...(!duplicate && contextChanged ? { contextUpdate: context ?? null } : {}),
      };
      const projection = freeChatAgUiProjection(task);
      const share = !context?.investigation && contextChanged && projection.resumeShare && (context?.resumeEditContext || context?.resumeSummary || !context)
        && isInterruptAnswerMessage(latest);
      const submittedTaskId = task.id;
      const interrupt = Boolean((params.clarificationReplyTo || share) && !duplicate);
      try {
        if (interrupt) {
          const pending = params.clarificationReplyTo ? projection.clarification : projection.resumeShare;
          if (!pending || pending.messageId !== (params.clarificationReplyTo ?? messages.at(-2)?.id)) {
            throw new FreeChatTaskError(issueText.task_revision_conflict!, "task_revision_conflict", task.id);
          }
          task = await resolveInterrupt(task.id, {
            threadId: task.id, runId: crypto.randomUUID(), protocolVersion: "1.0", messages: [], forwardedProps,
            resume: [{
              interruptId: taskAgUiInterruptId(task), status: "resolved",
              payload: { type: params.clarificationReplyTo ? "clarification_answer" : "resume_share_answer", replyId: pending.messageId, message: interruptAnswer(latest) },
            }],
          }, params.signal);
        } else {
          task = await read(submittedTaskId, params.signal, {
            ...forwardedProps, ...(!duplicate ? { message: latest } : {}),
          }, duplicate ? "/start" : "/answer");
          measureNewSend = !source && !context?.investigation && !params.responseContract &&
            !task.replay && !wasStoppedTurn && (!duplicate || createdHere);
        }
      } catch (error) {
        if (params.signal?.aborted || !(error instanceof FreeChatTaskError) ||
            !["outcome_unknown","host_stopped"].includes(error.code) &&
            !(interrupt && ["invalid_response","task_request_failed"].includes(error.code))) throw error;
        // A lost start, answer or AG-UI receipt can still have been accepted. GET
        // only; never issue another POST. A ready/previous turn cannot
        // establish the requested operation was accepted.
        let recovered: FreeChatTask | undefined;
        try { recovered = await read(submittedTaskId, params.signal); }
        catch (readError) {
          if (params.signal?.aborted || readError instanceof IdentityBoundaryError) throw readError;
        }
        lease.assert();
        if (!recovered || recovered.status === "ready" || latestUserMessageId(recovered) !== latest.id ||
            recovered.workspaceKey !== params.workspaceKey || recovered.rootScopeKey !== params.rootScopeKey) {
          throw new FreeChatTaskError("原任务派送回执尚未核对，未重复派送。请同步或暂停原任务。", "task_observation_lost", submittedTaskId);
        }
        task = recovered;
      }
      reportFinalReceipt(task);
      params.onTask?.(task);
      lease.assert();
    }
    task = await observeRecoverably(task, params.runtime, latest.id, params.signal, params.onFinalReplyReceipt ? observed => {
      reportFinalReceipt(observed);
      params.onTask?.(observed);
    } : params.onTask, params.onExecutionEvent, params.onAgUiState);
    lease.assert();
    params.signal?.throwIfAborted();
    if (task.status !== "awaiting_answer" || !task.reply || task.conversation.messages.at(-2)?.id !== latest.id) {
      const investigationError = context?.investigation && task.error
        ? investigationIssues[task.error] : undefined;
      throw new FreeChatTaskError(
        investigationError ?? issueText[task.error ?? ""] ?? `任务处于 ${task.status}，没有完整回复；原始记录仍在任务内，未自动重试。`,
        task.error ?? (task.status === "paused" ? "chat_turn_paused" : "reply_not_ready"),
        task.id,
      );
    }
    return task.reply;
  }

  return { send, get: read, pause, find, observe, resume, reattach };
}

export const defaultFreeChatTaskClient = createFreeChatTaskClient();
export const runFreeChatTask = defaultFreeChatTaskClient.send;

/** An explicit sync is a read only. A form must belong to the same waiting turn. */
export async function readSyncedFreeChatTask(taskId: string, workspaceKey: string, rootScopeKey: string,
  expectedReplyId?: string, signal?: AbortSignal) {
  const lease = captureIdentityLease();
  const task = await defaultFreeChatTaskClient.get(taskId, signal);
  signal?.throwIfAborted();
  lease.assert();
  assertTaskScope(task, rootScopeKey);
  if (!lease.ownerId || task.ownerId !== lease.ownerId || task.id !== taskId || task.workspaceKey !== workspaceKey) {
    throw new FreeChatTaskError("对话归属已变化，未恢复记录。", "conversation_scope_changed", taskId);
  }
  const last = task.conversation.messages.at(-1);
  if (expectedReplyId !== undefined && (task.status !== "awaiting_answer" || task.reply?.id !== expectedReplyId
    || last?.role !== "assistant" || last.id !== expectedReplyId || !task.conversation.messages.at(-2)?.a2ui
    || !last.actions?.some(action => action.type === "a2ui") || !same(last.actions, task.reply.actions))) {
    throw new FreeChatTaskError("该交互界面已过期，请核对原对话或开启新对话。", "task_revision_conflict", taskId);
  }
  return task;
}

/** Rehydrate only the missing slots. Preserve other card indices and local verification. */
export function restoreCurrentA2ui(task: FreeChatTask, visible: ChatMessage[]) {
  const prior = visible.at(-2), current = visible.at(-1);
  const actions = task.reply?.actions;
  if (!prior?.submittedA2ui || prior.role !== "user" || prior.id !== task.conversation.messages.at(-2)?.id
    || current?.role !== "assistant" || current.meta?.taskId !== task.id || current.id !== task.reply?.id
    || !actions || !current.actions?.some(action => action.type === "a2ui" && !action.messages)
    || current.actions.length !== actions.length || current.actions.some((action, i) => action.type !== actions[i]?.type)) return visible;
  const restored = current.actions.map((action, i) => action.type === "a2ui" ? actions[i]! : action);
  return [...visible.slice(0, -1), { ...current, actions: restored }];
}
