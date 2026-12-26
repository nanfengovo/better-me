import { useState, type ReactNode } from "react";
import { ArrowUpRight, GitBranch, Layers, RotateCcw } from "lucide-react";
import { isCareerTask, type AgentTask, type CareerTask, type CareerTaskEvent, type ConversationActivityData } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { eventTitle } from "./event-title";
import { nodeState, StateMark, stateLabel, traceGlyph } from "./TraceGlyph";
import { SourceList } from "./SourceList";
import { CompactionCard, DigestPanel, MemoryRecallCard } from "./DigestPanel";
import "./digest.css";
import { branchLabel, eventOutcome, eventTime, formatTime, relatedRequest, restorePoint, type Trace, type TraceRow } from "./trace-model";

export type InspectorTab = "trace" | "context" | "workflow";

export interface AgentInspectorProps {
  task: AgentTask;
  title?: string;
  onBack?: () => void;
  onOpenSource?: () => void;
  runAction?: ReactNode;
  initialRestore?: number;
  onRequestRestore?: (sequence: number) => void;
  sourceLabel?: string;
  onParent?: () => void;
  notice?: string;
  selected: number;
  tab: InspectorTab | null;
  t: UiTranslator;
  busy: boolean;
  onClose: () => void;
  onTab: (tab: InspectorTab) => void;
  onSelect: (sequence: number) => void;
  onReturnToReview?: () => void;
  onBranch?: (sequence: number, note: string, rerun: boolean) => void;
  canBranch?: boolean;
  restoreForEvent?: (event: CareerTaskEvent) => { sequence: number; label: string; manual?: boolean } | undefined;
  /** Tasks branched from this one, drawn as forks on the attempt timeline. */
  branches?: CareerTask[];
  /** Which trace layout opens first. A waterfall is the tree with its time bars. */
  traceMode?: "tree" | "waterfall" | "sequence";
  /** Open directly on the 3D Cove multi-agent desk tab. */
  initialCove?: boolean;
  /** Start 3D Cove directly in the multi-agent local roundtable room. */
  initialRoundtable?: boolean;
}

export type ViewProps = Pick<AgentInspectorProps, "task" | "t" | "onSelect" | "onTab" | "restoreForEvent" | "onParent" | "branches" | "traceMode"> & {
  trace: Trace;
  complete: Trace;
  current: TraceRow;
  onRestore: (node: CareerTaskEvent) => void;
  canBranch: boolean;
  playing: boolean;
  busy: boolean;
  showRestore: boolean;
  tab: InspectorTab;
};

export function resolveRestore({ task, t, restoreForEvent }: Pick<AgentInspectorProps, "task" | "t" | "restoreForEvent">, event: CareerTaskEvent) {
  if (restoreForEvent) return restoreForEvent(event);
  const checkpoint = restorePoint(task, event);
  if (!checkpoint) return undefined;
  return {
    sequence: checkpoint.sequence, label: branchLabel(event, t),
    manual: event.trace?.restartMode === "answer" || event.trace?.restartMode === "review",
  };
}

function unavailable({ task, t, canBranch, busy, playing }: ViewProps, hasCheckpoint: boolean) {
  if (task.status === "revoked" || isCareerTask(task) && task.sourceHistoryRevoked) return t("授权已撤回。请选用有权访问的资料新建任务。", "Access was revoked. Start a task with authorized sources.");
  if (isCareerTask(task) && task.archivedAt) return t("请先从归档中恢复此任务。", "Unarchive this task first.");
  if (task.status === "running" || busy) return t("当前操作结束后可检查恢复点。", "Check restore points when the current operation finishes.");
  if (isCareerTask(task) && task.directories.length) return t("目录访问需重新授权。请新建任务并重新选择目录。", "Folder access requires new permission. Start a task and select the folders again.");
  if (!hasCheckpoint) return t("这条记录没有可恢复的检查点。可在工作流查看其他节点。", "No restore point was recorded here. Check other workflow nodes.");
  if (playing) return t("暂停回放后可从这个节点回滚。", "Pause replay to restore this node.");
  if (!canBranch) return isCareerTask(task)
    ? t("请核对原稿版本和岗位，并等待任务状态同步后再试。", "Check the source version and job, then retry after the task syncs.")
    : t("请核对当前授权并等待任务状态同步。", "Check access and wait for the task to sync.");
}

function ConversationFields({ step, t }: { step: ConversationActivityData; t: UiTranslator }) {
  const catalog = {
    offered: t("已提供技能目录", "Skill catalog offered"), using_loaded: t("复用已加载的技能", "Loaded skills reused"),
    model_budget: t("本轮调用预算保留给当前回复，已省略技能目录", "Turn call budget reserved for reply; skills omitted"),
    context_budget: t("输入余量不足，已省略技能目录", "Skill catalog omitted due to context limits"),
  };
  const reasons = {
    incomplete: t("模型输出不完整", "Incomplete output"), invalid_reply: t("回复校验未通过", "Validation failed"),
    budget: t("已达到任务额度", "Task budget reached"), cancelled: t("已取消", "Cancelled"),
    interrupted: t("执行中断", "Execution interrupted"), provider: t("模型请求失败", "Model request failed"),
  };
  return <div className="ai-inline ai-activity">
    {step.skillCatalog && <span>{catalog[step.skillCatalog]}</span>}
    {step.skills?.length && <span>{t("技能", "Skills")} · {step.skills.join(" · ")}</span>}
    {step.expectedItems && <span>{t("目标项", "Expected items")} {step.expectedItems}</span>}
    {step.criteriaCount && <span>{t("验收条件", "Criteria")} {step.criteriaCount}</span>}
    {step.reason && <span>{reasons[step.reason]}</span>}
  </div>;
}

export function NodeDetails(props: ViewProps) {
  const { current, task, trace, t, onSelect, onTab, onRestore } = props;
  const { event, result } = current;
  const receipt = result ?? event;
  const context = relatedRequest(trace, event.sequence);
  const meta = event.trace;
  const state = nodeState(current, event.sequence === props.complete.rows.at(-1)?.event.sequence, task.status);
  const status = eventOutcome(receipt, t) || stateLabel(state, t);
  const Icon = traceGlyph(current);
  const checkpoint = props.showRestore ? resolveRestore(props, event) : undefined;
  const reason = props.showRestore && unavailable(props, !!checkpoint);
  const ids = [...new Set(context?.trace?.context?.parts.flatMap(part => part.sourceIds))];
  const toolSources = [...new Set(receipt.trace?.sourceIds ?? meta?.sourceIds)];
  const input = receipt.trace?.inputTokens;
  const output = receipt.trace?.outputTokens;
  const parent = current.parent === undefined ? undefined : trace.byId.get(current.parent);
  const confirmation = isCareerTask(task) && task.checkpoints?.find(point => point.sequence === event.sequence);

  return <section className="ai-detail" data-lane={current.lane} aria-label={t("节点详情", "Node details")}>
    <h3 className="ai-detail-title"><Icon size={18}/>{eventTitle(event, t)}</h3>
    <div className="ai-detail-state" data-state={state}><StateMark state={state}/>{state === "recovered" ? stateLabel(state, t) : status}</div>
    <div className="ai-detail-code"><code>{meta?.phase ?? event.kind}</code>
      {current.duration !== undefined && <span>{formatTime(current.duration)}</span>}</div>
    {event.chatActivity && <ConversationFields step={event.chatActivity} t={t}/>}
    <DigestPanel digest={meta?.digest} t={t}/>
    {receipt !== event && receipt.trace?.digest && <DigestPanel digest={receipt.trace.digest} t={t}/>}
    <MemoryRecallCard memory={meta?.memory ?? context?.trace?.memory} t={t}/>
    <CompactionCard compaction={meta?.compaction ?? context?.trace?.compaction} t={t}/>
    <dl className="ai-detail-facts">
      <div><dt>{t("记录时刻", "Recorded")}</dt><dd><time dateTime={event.at}>{eventTime(event.at)}</time> · #{event.sequence}</dd></div>
      {meta?.turn !== undefined && <div><dt>{t("轮次", "Turn")}</dt><dd>{meta.turn}</dd></div>}
      {meta?.generation !== undefined && <div><dt>{t("执行批次", "Run")}</dt><dd>{meta.generation}</dd></div>}
      {meta?.call !== undefined && <div><dt>{t("模型调用", "Model call")}</dt><dd>#{meta.call}</dd></div>}
      {meta?.attempt !== undefined && <div><dt>{t("尝试次数", "Attempt")}</dt><dd>{meta.attempt}</dd></div>}
      {input !== undefined && <div><dt>{t("输入", "Input")}</dt><dd>{input.toLocaleString()} tokens</dd></div>}
      {output !== undefined && <div><dt>{t("输出", "Output")}</dt><dd>{output.toLocaleString()} tokens</dd></div>}
      {confirmation && <div><dt>{t("检查点", "Checkpoint")}</dt><dd>#{confirmation.sequence}</dd></div>}
    </dl>
    <div className="ai-links">
      {props.tab === "workflow" && <button type="button" onClick={() => onTab("trace")}>{t("查看执行轨迹", "View trace")}<ArrowUpRight size={13}/></button>}
      {parent && <button type="button" onClick={() => onSelect(parent.event.sequence)}>
        {meta?.resultOf !== undefined ? t("原调用", "Request") : t("上游", "Upstream")} #{parent.event.sequence}<ArrowUpRight size={13}/>
      </button>}
      {result && <button type="button" onClick={() => onSelect(result.sequence)}>
        {t("回执", "Receipt")} #{result.sequence}<ArrowUpRight size={13}/>
      </button>}
      {context && context.sequence <= event.sequence && <button type="button" onClick={() => { onSelect(context.sequence); onTab("context"); }}>
        <Layers size={13}/>{t("查看输入", "Input")} #{context.sequence}
      </button>}
    </div>
    {toolSources.length > 0 && <details key={`sources-${receipt.sequence}`}>
      <summary>{t("本次取证", "Evidence collected")} · {toolSources.length}</summary>
      <SourceList ids={toolSources} task={task} t={t}/>
    </details>}
    {context && context.sequence <= event.sequence && ids.length > 0 && <details key={context.sequence}>
      <summary>{t("模型输入来源", "Input sources")} #{context.sequence} · {ids.length}</summary>
      <SourceList ids={ids} task={task} t={t}/>
    </details>}
    <details>
      <summary>{t("执行事件 · 脱敏字段", "Event · safe fields")}</summary>
      <pre>{JSON.stringify({
        sequence: event.sequence, kind: event.kind, at: event.at,
        generation: meta?.generation, parentSequence: meta?.parentSequence, resultOf: meta?.resultOf,
        phase: meta?.phase, attempt: meta?.attempt, call: meta?.call, elapsedMs: meta?.elapsedMs, outcome: meta?.outcome,
        inputTokens: meta?.inputTokens, outputTokens: meta?.outputTokens, restartFrom: meta?.restartFrom,
      }, null, 2)}</pre>
    </details>
    {checkpoint && <div className="ai-between ai-restore-link">
      <span className="ai-sub">{isCareerTask(task) ? <>{t("可恢复至检查点", "Restore checkpoint")} #{checkpoint.sequence}</> : checkpoint.label}</span>
      <button type="button" className="ai-button" disabled={!!reason} onClick={() => onRestore(event)}>
        <GitBranch size={14}/>{t("回滚或重跑", "Restore or rerun")}
      </button>
    </div>}
    {reason && <p className="ai-sub">{reason}</p>}
  </section>;
}

export function BranchForm({ task, event, t, canBranch, busy, onBranch, onCancel, restoreForEvent }: Pick<AgentInspectorProps,
  "task" | "t" | "busy" | "canBranch" | "restoreForEvent"> & { onBranch: NonNullable<AgentInspectorProps["onBranch"]>; event: CareerTaskEvent; onCancel: () => void }) {
  const [note, setNote] = useState("");
  const checkpoint = resolveRestore({ task, t, restoreForEvent }, event);
  if (!checkpoint) return null;
  const manual = checkpoint.manual;
  const disabled = !canBranch || busy;
  return <section className="ai-fork" aria-label={t("回滚或重跑", "Restore or rerun")}>
    <div className="ai-between">
      <strong>#{event.sequence} {eventTitle(event, t)}</strong>
      <button type="button" className="ai-action" onClick={onCancel}>{t("取消", "Cancel")}</button>
    </div>
    <p>{isCareerTask(task) && <>{t("检查点", "Checkpoint")} #{checkpoint.sequence} · </>}{checkpoint.label}</p>
    <p className="ai-sub">{isCareerTask(task)
      ? t("回滚会创建新分支，保留原任务和已保存版本。改写仍需审阅。", "Restoring creates a branch and keeps the original task and saved versions. Edits still require review.")
      : t("回滚会保留原任务，从所选节点创建新分支。", "Restoring keeps the original task and creates a new branch at this node.")}</p>
    {!manual && <p className="ai-sub">{t(
      `分支就绪后，重跑将按当前授权调用 ${task.runtimeBinding.label}，消耗共享额度，可能产生费用。`,
      `Once ready, a rerun uses ${task.runtimeBinding.label} with current permissions and the shared budget. Charges may apply.`,
    )}</p>}
    {isCareerTask(task) && <label>{t("分支批注（可选）", "Branch note (optional)")}
      <textarea rows={2} maxLength={1200} value={note} onChange={e => setNote(e.target.value)} />
    </label>}
    <div className="ai-actions">
      <button type="button" className="ai-button" disabled={disabled} onClick={() => onBranch(event.sequence, note.trim(), false)}>
        <GitBranch size={14}/>{t("回滚到新分支", "Restore in branch")}
      </button>
      {!manual && <button type="button" className="ai-primary" disabled={disabled} onClick={() => onBranch(event.sequence, note.trim(), true)}>
        <RotateCcw size={14}/>{t("新建分支并重跑", "Branch and rerun")}
      </button>}
    </div>
  </section>;
}
