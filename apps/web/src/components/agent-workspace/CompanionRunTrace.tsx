/** @jsxRuntime automatic */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Activity, AlertCircle, Check, ChevronDown, LoaderCircle, Wrench } from "lucide-react";
import type { AgentToolCallRecord, ConversationActivity, ConversationRunTrace, LocalChatBudgetReceipt, TaskAgUiProjection } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { ChatMessage } from "../../services/agent-client";
import { inspectAgent, RunLauncher } from "../agent-runs/RunLauncher";
import { formatTime } from "../agent-inspector/trace-model";
import "./companion-activity.css";

function activityLabel(stage: TaskAgUiProjection["chatStage"], t: UiTranslator): string | undefined {
  switch (stage) {
    case "accepted": return t("Agent Host 已接收请求", "Agent Host accepted the request");
    case "resumed": return t("原任务已恢复", "Saved task resumed");
    case "generating": return t("模型正在生成回复", "Model is generating a reply");
    case "validating": return t("正在检查回复格式与权限", "Checking reply format and permissions");
    case "skills": return t("正在加载所选技能", "Loading selected skills");
    case "retry": return t("回复校验未通过，准备重试", "Reply validation failed. Preparing to retry.");
    case "stopped": return t("本次执行已停止", "Execution stopped");
    case "ready": return t("回复已就绪", "Reply ready");
    default: return undefined;
  }
}

function stopLabel(reason: ConversationActivity["reason"], t: UiTranslator): string {
  switch (reason) {
    case "incomplete": return t("模型输出不完整", "Incomplete model output");
    case "invalid_reply": return t("回复未通过校验", "Reply validation failed");
    case "budget": return t("已达到任务额度", "Task budget reached");
    case "cancelled": return t("执行已暂停", "Execution paused");
    case "interrupted": return t("任务执行中断", "Execution interrupted");
    case "provider": return t("模型连接或请求失败", "Model connection or request failed");
    default: return t("本次执行已停止", "Execution stopped");
  }
}

const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function readingLabel(step: ConversationActivity, t: UiTranslator) {
  const reading = step.reading;
  if (!reading) return;
  const { page, pages, covered, total } = reading;
  if (step.stage === "generating") {
    return t(`正在阅读简历 · 第 ${page}/${pages} 批`, `Reading resume · Batch ${page}/${pages}`);
  }
  if (step.stage === "validating") {
    return t(`已读 ${covered}/${total} 条原句 · 第 ${page}/${pages} 批`, `Read ${covered}/${total} statements · Batch ${page}/${pages}`);
  }
}

function modelCallLabel(step: ConversationActivity, t: UiTranslator) {
  if (step.delivery === "plan" && step.skillCatalog === "offered") {
    return t("判断下一步 · 已提供技能目录", "Choose next action · Skill catalog offered");
  }
  if (step.delivery === "plan" && !step.skillCatalog) return t("识别本轮需求与验收条件", "Identify requirements and acceptance criteria");
  if (step.delivery && step.delivery !== "plan") {
    const labels = [step.delivery === "draft"
      ? t("按需求生成正文", "Draft from requirements")
      : t("对照用户要求复核", "Review against user requirements")];
    if (step.expectedItems) labels.push(t(`目标 ${step.expectedItems} 项`, `Target items: ${step.expectedItems}`));
    if (step.criteriaCount) labels.push(t(`验收条件 ${step.criteriaCount} 条`, `Criteria: ${step.criteriaCount}`));
    if (step.skillCatalog === "using_loaded") labels.push(t("使用已加载技能", "Using selected skills"));
    return labels.join(" · ");
  }
  switch (step.skillCatalog) {
    case "offered": return t("调用模型 · 已提供技能目录", "Model called · Skill catalog offered");
    case "model_budget": return t("调用模型 · 本轮调用预算保留给当前回复，未加载技能目录", "Model called · Turn call budget reserved for reply; skills omitted");
    case "context_budget": return t("调用模型 · 上下文余量不足，未提供技能目录", "Model called · Too little context left to offer skills");
    case "using_loaded": return t("调用模型 · 使用本轮已加载技能", "Model called · Using selected skills");
    default: return t("调用模型", "Model called");
  }
}

function assessmentLabel(step: ConversationActivity, t: UiTranslator) {
  switch (step.assessment) {
    case "needs_input": return t("等待补充材料或回答", "Waiting for input");
    case "replan": return t("交付有缺口，重新选择下一步", "Delivery incomplete, reconsidering the next action");
    case "invalid_evidence": return t("证据无法核对，重新复核", "Evidence could not be verified, reviewing again");
    case "verified": return t(`已核对 ${step.criteriaCount} 条要求的正文引文`, `Checked excerpts for ${step.criteriaCount} requirements`);
  }
}

function RunTimeline({ taskId, activity, replyAt, live, t }: {
  taskId?: string;
  activity: readonly ConversationActivity[];
  replyAt?: string;
  live?: boolean;
  t: UiTranslator;
}) {
  const rows = live ? activity.slice(-5) : activity;
  const offered = activity.some(step => step.skillCatalog === "offered");
  return <ol className="agent-companion-run-timeline" aria-label={t("执行阶段", "Execution stages")}>
    {rows.map(step => {
      const label = readingLabel(step, t) ?? (step.stage === "skills" && step.skills?.length
        ? (offered ? t("模型选择并加载", "Model selected and loaded") : t("已加载技能", "Loaded skills")) + " · " + step.skills.join(" + ")
        : step.stage === "stopped" ? stopLabel(step.reason, t)
        : step.stage === "generating" ? modelCallLabel(step, t)
        : step.assessment ? assessmentLabel(step, t)
        : step.stage === "validating" ? t("检查回复格式与权限", "Check reply format and permissions")
        : step.stage === "retry" ? t("校验失败，准备自动重试", "Validation failed. Preparing to retry automatically.")
        : activityLabel(step.stage, t));
      const current = live && step === rows.at(-1);
      const warning = step.stage === "stopped" || step.stage === "retry";
      const content = <><i aria-hidden="true">{!current && !warning && <Check size={10}/>}</i><span>{label}</span><time dateTime={step.at}>{time(step.at)}</time></>;
      return <li key={step.sequence} data-active={current} className={warning ? "is-warning" : undefined}>
        {taskId ? <button type="button" className="bm-chat-step" onClick={() => inspectAgent({ taskId, sequence: step.sequence })}>{content}</button>
          : <div className="bm-chat-step">{content}</div>}
      </li>;
    })}
    {replyAt && activity.at(-1)?.assessment !== "needs_input" && <li><div className="bm-chat-step"><i><Check size={10}/></i><span>{t("回复就绪", "Reply ready")}</span><time dateTime={replyAt}>{time(replyAt)}</time></div></li>}
  </ol>;
}

function RunOutcome({ trace, actions = [], adaptive = [], t }: {
  adaptive?: ChatMessage["adaptive"];
  trace: ConversationRunTrace;
  actions: ChatMessage["actions"];
  t: UiTranslator;
}) {
  // Earlier offers may have led to a rejected or interrupted attempt.
  const catalog = trace.activity?.filter(step => step.stage === "generating" && step.skillCatalog).at(-1)?.skillCatalog;
  const controls = adaptive.filter(block=>block.type!=="text").length;
  if (controls) return <div className="agent-companion-run-usage">
    <span>{t(`交互组件 ${controls} 个`, `Interactive components: ${controls}`)}</span>
    {adaptive.some(block=>block.type==="app") && <span>{t("沙箱微应用","Sandbox app")}</span>}
  </div>;
  if (!catalog && !adaptive.length) return null;
  const direct = catalog === "offered" && !trace.activity?.some(step => step.skills?.length || step.delivery || step.assessment);
  const choices = actions.flatMap(card => card.type === "clarification_bundle" ? card.questions ?? [] : [])
    .filter(question => question.options?.length).length;
  return <div className="agent-companion-run-usage">
    {direct && <span>{t("模型选择直接回答", "Model replied without loading skills")}</span>}
    <span>{actions.length ? t(`回复卡片 ${actions.length} 张`, `Response cards: ${actions.length}`) : t("纯文字回复", "Text-only reply")}</span>
    {choices > 0 && <span>{t(`可选问题 ${choices} 个`, `Questions with choices: ${choices}`)}</span>}
  </div>;
}

function RunTools({ tools, t, live = false }: { tools: readonly AgentToolCallRecord[]; t: UiTranslator; live?: boolean }) {
  if (!tools.length) return <div className="agent-companion-tool-empty"><Wrench size={12} aria-hidden="true" />
    {live ? t("暂未调用工具", "No tools called yet") : t("本次未记录工具调用", "No tool calls recorded")}
  </div>;
  const status: Record<AgentToolCallRecord["status"], string> = {
    pending: t("等待中", "Pending"), in_progress: t("运行中", "Running"), completed: t("已完成", "Completed"),
    failed: t("失败", "Failed"), denied: t("已拒绝", "Denied"),
  };
  return <ul className="agent-companion-run-tools" aria-label={t("工具调用", "Tool calls")}>
    {tools.map(tool => <li key={tool.toolCallId} data-tool-status={tool.status}>
      <Wrench size={12} aria-hidden="true" /><span>{tool.name}</span><strong>{status[tool.status]}</strong>
    </li>)}
  </ul>;
}

export function CompanionLiveRun({ progress, recovering, tools, readingPreview, t }: {
  progress?: TaskAgUiProjection;
  recovering: boolean;
  readingPreview?: ReactNode;
  tools?: readonly AgentToolCallRecord[];
  t: UiTranslator;
}) {
  const stage = progress?.chatStage;
  const activity = progress?.chatActivity ?? [];
  const current = activity.at(-1);
  const reading = current && stage === current.stage && readingLabel(current, t);
  const activeTool = tools?.find(tool => tool.status === "in_progress");
  return <div className="agent-companion-live-run">
    <div className="agent-companion-live-run-head" role="status" aria-live="polite">
      {stage === "ready" ? <Check size={14} aria-hidden="true" /> : <LoaderCircle size={14} aria-hidden="true" className="is-spinning" />}
      <span>{progress?.clarification ? t(`有 ${progress.clarification.questionCount} 个问题待确认`, `${progress.clarification.questionCount} questions ready`)
        : activeTool && stage === "generating" ? t(`正在调用 ${activeTool.name}`, `Running ${activeTool.name}`)
        : reading || (stage === "generating" && current?.delivery ? modelCallLabel(current, t)
        : activityLabel(stage, t) ?? (recovering ? t("正在恢复原任务…", "Resuming the saved task…") : t("正在发送请求…", "Sending the request…")))}</span>
    </div>
    {progress?.taskId && <RunLauncher taskId={progress.taskId}/>}
    {readingPreview || <>
      {activity.length > 0 && <RunTimeline taskId={progress?.taskId} activity={activity} t={t} live />}
      <RunTools tools={tools ?? []} t={t} live />
    </>}
  </div>;
}

export function CompanionStoppedRun({ progress, tools, t }: { progress: TaskAgUiProjection; tools?: readonly AgentToolCallRecord[]; t: UiTranslator }) {
  return <details className="agent-companion-run-trace agent-companion-stopped-run">
    <summary>
      <AlertCircle size={13} aria-hidden="true" />
      <span>{t("本轮执行记录", "Current turn execution")}</span>
      <span>{stopLabel(progress.chatActivity?.at(-1)?.reason, t)}</span>
      <ChevronDown size={13} aria-hidden="true" className="agent-companion-run-chevron" />
    </summary>
    <RunLauncher taskId={progress.taskId}/>
    <RunTimeline taskId={progress.taskId} activity={progress.chatActivity ?? []} t={t} />
    <RunTools tools={tools ?? []} t={t} />
  </details>;
}

function RuntimeWindow({ budget, t }: { budget: LocalChatBudgetReceipt; t: UiTranslator }) {
  const { runtime, windowTokens } = budget;
  const windowLabel = t("运行窗口", "Runtime window") + " " + windowTokens.toLocaleString() + " tokens";
  if (!runtime) return <span>{windowLabel}</span>;
  const source = {
    loaded: t("已加载模型", "Loaded model"),
    fallback: t("保守默认值", "Conservative default"),
    adaptive: t("自动调节", "Adaptive"),
  }[runtime.source];
  const pressure = {
    normal: t("内存压力正常", "Normal memory pressure"),
    warning: t("内存压力偏高", "Elevated memory pressure"),
    critical: t("内存压力过高", "Critical memory pressure"),
  }[runtime.pressure];
  const backend = runtime.backend && { llamacpp: "llama.cpp", mlx: "MLX", other: t("其他后端", "Other backend") }[runtime.backend];
  return <>
    <span>{windowLabel} · {source}</span>
    {backend && <span>{backend}</span>}
    <span>{pressure}</span>
    {runtime.recommended !== windowTokens && <span>{t("建议窗口", "Recommended window")} {runtime.recommended.toLocaleString()} tokens</span>}
  </>;
}

export function CompanionRunTrace({ message, readTrace, tools, t, historical }: {
  message: ChatMessage;
  historical?: boolean;
  readTrace: (taskId: string, messageId: string, signal: AbortSignal) => Promise<ConversationRunTrace | undefined>;
  tools?: readonly AgentToolCallRecord[];
  t: UiTranslator;
}) {
  const [loaded, setLoaded] = useState<ConversationRunTrace>();
  const [loadStatus, setLoadStatus] = useState<"idle" | "loading" | "empty" | "error">("idle");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const trace = message.meta?.runTrace ?? loaded;
  const acceptedAt = trace?.activity?.find(step => step.stage === "accepted")?.at;
  const recovered = trace?.activity?.some(step => step.stage === "resumed");
  const replyAt = trace ? Date.parse(trace.replyAt) : undefined;
  const duration = trace && replyAt !== undefined ? Math.max(0, replyAt - Date.parse(acceptedAt ?? trace.startedAt)) : undefined;
  const resumedDuration = recovered && acceptedAt && trace && replyAt !== undefined
    ? Math.max(0, replyAt - Date.parse(trace.startedAt))
    : undefined;
  const durationLabel = recovered && !acceptedAt ? t("最近一次耗时", "Latest attempt") : t("总耗时", "Total time");

  async function load() {
    const taskId = message.meta?.taskId;
    if (!taskId || trace || request.current || loadStatus === "empty") return;
    const controller = new AbortController();
    request.current = controller;
    setLoadStatus("loading");
    try {
      const result = await readTrace(taskId, message.id, controller.signal);
      if (controller.signal.aborted) return;
      setLoaded(result);
      setLoadStatus(result ? "idle" : "empty");
    } catch {
      if (!controller.signal.aborted) setLoadStatus("error");
    } finally {
      request.current = null;
    }
  }

  const taskId = message.meta?.taskId;
  const latest = trace?.activity?.at(-1)?.sequence;
  const draftBudget = trace?.activity?.some(step => step.delivery === "draft");
  const reading = trace?.contextBudget?.reading;
  const timing = trace?.localTiming;
  return <div className="bm-chat-trace">
    {taskId && <RunLauncher taskId={taskId} sequence={latest}/>}
    <details className="agent-companion-run-trace" onToggle={event => {
      const panel = event.currentTarget;
      if (!panel.open) return;
      void load();
      const reveal = () => {
        if (!panel.open || !panel.isConnected) return;
        const reduced = document.documentElement.dataset.reduceMotion === "true" ||
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        panel.scrollIntoView?.({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
      };
      // Measure after the disclosure grows so the composer doesn't mask the last rows.
      const transitions = panel.getAnimations?.().filter(animation => animation.playState === "running") ?? [];
      void Promise.allSettled(transitions.map(animation => animation.finished)).then(reveal);
    }}>
    <summary>
      <Activity size={13} aria-hidden="true" />
      <span>{historical ? t("历史回复执行记录", "Earlier reply execution") : t("执行记录", "Execution record")}</span>
      {recovered && <span className="agent-companion-run-recovered">{t("已恢复", "Recovered")}</span>}
      {duration !== undefined && <span className="agent-companion-run-duration">{durationLabel} {(duration / 1000).toFixed(1)} s</span>}
      <ChevronDown size={13} aria-hidden="true" className="agent-companion-run-chevron" />
    </summary>
    {trace ? <>
      {trace.activity?.length ? <RunTimeline taskId={taskId} activity={trace.activity} replyAt={trace.replyAt} t={t} /> : <ol className="agent-companion-run-timeline">
        <li><span>{t("开始执行", "Execution started")}</span><time dateTime={trace.startedAt}>{time(trace.startedAt)}</time></li>
        {trace.modelAt && <li><span>{t("调用模型", "Model called")}</span><time dateTime={trace.modelAt}>{time(trace.modelAt)}</time></li>}
        <li><span>{t("回复就绪", "Reply ready")}</span><time dateTime={trace.replyAt}>{time(trace.replyAt)}</time></li>
      </ol>}
      <RunOutcome trace={trace} actions={message.actions} adaptive={message.adaptive} t={t} />
      {taskId && <div className="bm-chat-inspect-links">
        <RunLauncher taskId={taskId} sequence={latest} placement="context" tab="context" label={t("上下文", "Context")}/>
        <RunLauncher taskId={taskId} sequence={latest} placement="context" tab="workflow" label={t("工作流", "Workflow")}/>
      </div>}
      <RunTools tools={tools ?? []} t={t} />
      {trace.contextBudget && <div className="agent-companion-run-usage">
        <RuntimeWindow budget={trace.contextBudget} t={t} />
        <span>{reading ? t(`第 ${reading.page}/${reading.pages} 批预计输入`, `Estimated batch ${reading.page}/${reading.pages} input`)
          : draftBudget ? t("成稿预计输入", "Estimated draft input") : t("发送前预计输入", "Estimated input at dispatch")} {trace.contextBudget.estimatedInputTokens.toLocaleString()} / {trace.contextBudget.inputLimit.toLocaleString()} tokens</span>
        {trace.contextBudget.counting && <span>{trace.contextBudget.counting === "tokenizer"
          ? t("按模型词表计数", "Model tokenizer") : t("按文本大小估算", "Text-size estimate")}</span>}
        <span>{t("回复预留", "Reply reserve")} {trace.contextBudget.replyTokens.toLocaleString()} tokens</span>
        {trace.contextBudget.foldedTurns && <span>{t(`本轮精简了 ${trace.contextBudget.foldedTurns} 条历史提问`, `Compacted ${trace.contextBudget.foldedTurns} earlier requests`)}</span>}
        {trace.contextBudget.foldedReplies > 0 && <span>{t(`折叠旧回复 ${trace.contextBudget.foldedReplies} 条`, `Folded ${trace.contextBudget.foldedReplies} older replies`)}</span>}
      </div>}
      <div className="agent-companion-run-usage">
        {trace.modelCalls > 0 && <span>{t(`模型调用 ${trace.modelCalls} 次`, `Model calls: ${trace.modelCalls}`)}</span>}
        {resumedDuration !== undefined && <span>{t("恢复后耗时", "Time after resume")} {(resumedDuration / 1000).toFixed(1)} s</span>}
        {trace.modelCalls > 1 && (timing || trace.inputTokens !== undefined || trace.outputTokens !== undefined) && <span>{t("最后一次调用实耗", "Latest call usage")}</span>}
        {trace.inputTokens !== undefined && <span>{t("输入", "Input")} {trace.inputTokens.toLocaleString()} tokens</span>}
        {trace.outputTokens !== undefined && <span>{t("输出", "Output")} {trace.outputTokens.toLocaleString()} tokens</span>}
        {timing?.cachedTokens !== undefined && <span>{t("缓存命中", "Cached")} {timing.cachedTokens.toLocaleString()} tokens</span>}
        {timing && <span>{t("排队", "Queued")} {formatTime(timing.queuedMs)}</span>}
        {timing?.loadMs !== undefined && <span>{t("加载", "Load")} {formatTime(timing.loadMs)}</span>}
        {timing?.prefillMs !== undefined && <span>{t("预填充", "Prefill")} {formatTime(timing.prefillMs)}</span>}
        {timing?.decodeMs !== undefined && <span>{t("生成", "Decode")} {formatTime(timing.decodeMs)}</span>}
      </div>
    </> : <p role="status">{loadStatus === "empty" ? t("这条回复没有保存可用的执行阶段。", "No execution stages were saved for this reply.")
      : loadStatus === "error" ? t("执行记录暂不可读，收起后可重新展开。", "The record could not be loaded. Close and reopen to retry.")
      : t("正在读取执行记录…", "Loading execution record…")}</p>}
    </details>
  </div>;
}
