import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowRight, ArrowUpRight, ChevronRight } from "lucide-react";
import type { CareerTaskEvent, CareerTaskEventTrace } from "@better-me/agent-contracts";
import { useReducedMotion, type UiTranslator } from "../../lib/ui-preferences";
import { eventTitle } from "./event-title";
import type { ViewProps } from "./NodeDetails";
import { eventTime, inputDispatchState, relatedRequest, type InputDispatchState } from "./trace-model";
import { SourceList } from "./SourceList";
import { ContextWindow } from "./ContextWindow";

type Context = NonNullable<CareerTaskEventTrace["context"]>;
type Part = Context["parts"][number];
const sections: Record<Part["kind"], [string, string, string]> = {
  rules: ["规则与指令", "Rules", "var(--ai-muted)"],
  job: ["岗位要求", "Job requirements", "var(--ai-blue)"],
  resume: ["简历原文", "Resume", "var(--ai-violet)"],
  evidence: ["取证材料", "Evidence", "var(--ai-mint)"],
  memory: ["记忆与技能", "Memory & skills", "var(--ai-amber)"],
  history: ["历史记录", "History", "var(--ai-violet)"],
  tools: ["工具回执", "Tool receipts", "var(--ai-blue)"],
  answers: ["用户输入", "User input", "var(--ai-mint)"],
  other: ["其他输入", "Other input", "var(--ai-muted)"],
};

function packingReason(reason: string | undefined, t: UiTranslator) {
  switch (reason) {
    case "history_window":
      return t("优先保留当前输入，按窗口预算折叠较早的回复。", "Earlier replies were folded to fit the window while keeping the current input.");
    case "context_projection":
      return t("按本次请求选取相关材料，其余内容可从来源回读。", "Only relevant material was included. Other material can be read from its source.");
    case "source_handles":
      return t("岗位或简历里已有原文，重复摘录改为证据引用。", "The job or resume already contains this text. References replace duplicate excerpts.");
    case "ranked_passages":
      return t("组装时优先保留相关段落，其余内容保留回读索引。", "The most relevant passages were included. The rest can be read using the retained index.");
    case "receipt_reference":
      return t("工具长回执改用摘要和引用，完整记录保存在本次任务中。", "A summary and reference replace the long tool result. The full receipt stays with this task.");
  }
}

export function ByteChange({ before, after }: { before: number; after: number }) {
  const count = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const node = count.current;
    if (!node || before === after || !window.requestAnimationFrame || reduced) return;
    const start = window.performance.now();
    let frame = 0;
    function tick(now: number) {
      if (!node) return;
      const progress = Math.min(1, Math.max(0, (now - start) / 270));
      node.textContent = Math.round(after + (before - after) * (1 - progress) ** 3).toLocaleString();
      if (progress < 1) frame = window.requestAnimationFrame(tick);
    }
    frame = window.requestAnimationFrame(tick);
    return () => { window.cancelAnimationFrame?.(frame); node.textContent = after.toLocaleString(); };
  }, [before, after, reduced]);
  return <strong ref={count}>{after.toLocaleString()}</strong>;
}


function method(part: Part, t: UiTranslator) {
  switch (part.reason) {
    case "source_handles": return t("改用引用", "References");
    case "ranked_passages": return t("选取相关段落", "Relevant passages");
    case "receipt_reference": return t("折叠为引用", "Receipt link");
    case "history_window": return t("折叠历史", "History window");
    case "context_projection": return t("按需选取", "Selected");
    default: return part.beforeBytes === part.afterBytes ? t("原量保留", "Unchanged")
      : part.beforeBytes > part.afterBytes ? t("精简", "Reduced") : t("补充", "Added");
  }
}

function Measures({ context, dispatch, t }: { context: Context; dispatch: InputDispatchState; t: UiTranslator }) {
  const status = {
    blocked_before_dispatch: t("超限，未发送", "Limit exceeded · not sent"),
    response_received: t("模型已返回", "Model response received"),
    unconfirmed: t("发送未确认", "Dispatch unconfirmed"),
  }[dispatch];
  const { beforeBytes, afterBytes, parts, budget } = context;
  const scale = Math.max(beforeBytes, afterBytes, 1);
  const delta = beforeBytes - afterBytes;
  const foldedTurns = budget?.foldedTurns ?? 0;
  const history = budget?.historySelection;
  const labels = [
    { name: t("模型窗口", "Window"), value: budget?.windowTokens, color: "var(--ai-muted)" },
    { name: t("输入上限", "Input limit"), value: budget?.inputLimit, color: "var(--ai-blue)" },
    { name: t("回复预留", "Reply reserve"), value: budget?.replyTokens, color: "var(--ai-violet)" },
    { name: t("预计输入", "Est. input"), value: budget?.estimatedInputTokens, color: "var(--ai-mint)" },
  ].filter(item => item.value !== undefined);
  const limit = budget?.windowTokens || budget?.inputLimit;
  return <section className="ai-measures">
    <div className="ai-between ai-sub">
      <span>{foldedTurns ? t("提示词组装（筛选历史后）", "Prompt assembly after history selection") : t("候选材料 → 已组装", "Candidate material → Prepared")}</span>
      <span data-input-dispatch={dispatch}>{status}</span>
      <span className="ai-context-status">{delta > 0 ? t("已压缩", "Compressed") : delta === 0 ? (foldedTurns ? t("已筛选历史", "History selected") : t("原量保留", "Unchanged")) : t("已补充", "Expanded")}</span>
    </div>
    <div className="ai-delta">
      {beforeBytes.toLocaleString()} <ArrowRight size={19} aria-hidden="true"/>
      <ByteChange before={beforeBytes} after={afterBytes}/>
      <small>{t("字节", "bytes")}</small>
      {delta > 0 && <span title={t(`组装时减少 ${delta.toLocaleString()} 字节`, `${delta.toLocaleString()} fewer prepared bytes`)}>{t("释放", "Saved")} {(delta * 100 / beforeBytes).toFixed(1)}%</span>}
    </div>
    {foldedTurns > 0 && <div className="ai-window ai-inline" data-history-selection>
      <span>{t(`已折叠 ${foldedTurns} 轮较早对话`, `Folded ${foldedTurns} earlier turns`)}</span>
      {history && <span>{t("授权历史正文", "Authorized history text")} <b>{history.candidateTextBytes.toLocaleString()} → {history.selectedTextBytes.toLocaleString()} B</b></span>}
    </div>}
    {foldedTurns > 0 && <div className="ai-sub">{dispatch === "response_received"
      ? t("已送模型的提示词", "Prompt submitted to model") : t("已组装的提示词", "Prepared prompt")} <b>{afterBytes.toLocaleString()} B</b></div>}
    <div className="ai-stack" aria-hidden="true">
      {parts.map(part => <i key={part.kind} data-packed={part.afterBytes < part.beforeBytes}
        style={{ "--ai-tone": sections[part.kind][2], width: `${part.afterBytes * 100 / scale}%`,
          "--ai-factor": Math.min(10, part.beforeBytes / Math.max(1, part.afterBytes)) } as CSSProperties}/>)}
    </div>
    <div className="ai-scale"><span>0</span><span>{t("UTF-8 字节", "UTF-8 bytes")}</span><span>{Math.max(beforeBytes, afterBytes).toLocaleString()}</span></div>
    {!!labels.length && <div className="ai-window">
      <div className="ai-inline">
        {labels.map(item => <span key={item.name}><i style={{ background: item.color }}/>{item.name} <b>{item.value?.toLocaleString()}</b></span>)}
        <span>tokens</span>
      </div>
      {limit !== undefined && limit > 0 && <div className="ai-window-bar">
        {budget?.inputLimit !== undefined && <i style={{ width: `${100 * budget.inputLimit / limit}%` }}/>}
        {budget?.windowTokens && budget.replyTokens !== undefined && <i style={{ width: `${100 * budget.replyTokens / limit}%` }}/>}
        {budget?.estimatedInputTokens !== undefined && <b style={{ left: `${Math.min(100, 100 * budget.estimatedInputTokens / limit)}%` }}/>}
      </div>}
      {budget?.fits === false && <p className="ai-warning">{t("预计输入超出本次预算。", "Estimated input exceeds this request’s budget.")}</p>}
      {!!budget?.foldedReplies && <span>{t(`已折叠 ${budget.foldedReplies} 条历史回复`, `${budget.foldedReplies} earlier replies folded`)}</span>}
    </div>}
  </section>;
}

type HistoryProps = { requests: CareerTaskEvent[]; selected: number; t: UiTranslator; onSelect: (id: number) => void };

function RequestHistory({ requests, selected, t, onSelect }: HistoryProps) {
  const [total, setTotal] = useState(false);
  const index = requests.findIndex(request => request.sequence === selected);
  const start = Math.max(0, Math.min(index - 3, requests.length - 7));
  const recent = requests.slice(start, start + 7);
  const kinds = [...new Set(recent.flatMap(row => row.trace!.context!.parts.map(part => part.kind)))];
  // Each pair of samples is a measured before/after snapshot of one model request.
  const points = recent.flatMap(request => {
    const context = request.trace!.context!;
    return (["beforeBytes", "afterBytes"] as const).map(field => ({
      request, field, value: context[field],
      parts: new Map(context.parts.map(part => [part.kind, part[field]])),
    }));
  });
  const ceiling = Math.max(1, ...points.map(point => point.value));
  const x = (n: number) => n * 500 / (points.length - 1);
  const y = (value: number) => 100 - 100 * value / ceiling;
  const lower = points.map(() => 0);
  const bundles = (total ? ["sum" as const] : kinds).map(kind => {
    const bottom = lower.map((value, i) => `${x(i)},${y(value)}`).reverse();
    const top = points.map((point, i) => {
      const height = kind === "sum" ? point.value : point.parts.get(kind) ?? 0;
      lower[i] = lower[i]! + height;
      return `${x(i)},${y(lower[i]!)}`;
    });
    return { kind, fill: kind === "sum" ? "var(--ai-mint)" : sections[kind][2], top: top.join(" "), area: [...top, ...bottom].join(" ") };
  });
  const active = (index - start) * 2 + 1;
  return <section className="ai-history">
    <div className="ai-between">
      <strong>{t("上下文时间线", "Context history")} <small>{t("候选 / 组装 · 字节", "Before / prepared · bytes")}</small></strong>
      <div className="ai-pair">
        <button type="button" aria-pressed={!total} onClick={() => setTotal(false)}>{t("分项", "Parts")}</button>
        <button type="button" aria-pressed={total} onClick={() => setTotal(true)}>{t("总量", "Total")}</button>
      </div>
    </div>
    <div className="ai-context-chart">
      <svg viewBox="0 0 500 100" preserveAspectRatio="none" aria-hidden="true">
        {[0, 1, 2, 3].map(step => <path key={step} d={`M0 ${step * 100 / 3} H500`} stroke="var(--ai-line)" vectorEffect="non-scaling-stroke"/>)}
        {bundles.map(bundle => <g key={bundle.kind}>
          <polygon points={bundle.area} fill={bundle.fill} fillOpacity={.15}/>
          <polyline points={bundle.top} stroke={bundle.fill} strokeWidth={1.2} opacity={.88} fill="none" vectorEffect="non-scaling-stroke"/>
        </g>)}
        <path d={`M ${x(active)} 0 V100`} stroke="var(--ai-muted)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke"/>
      </svg>
      <b className="ai-active-point" style={{ left: `${x(active) / 5}%`, top: `${y(points[active]!.value)}%` }}/>
      {[0, 1, 2, 3].map(step => {
        const value = Math.round(ceiling * (3 - step) / 3);
        return <span key={step} style={{ top: `${step * 100 / 3}%` }}>{value > 999 ? `${(value / 1000).toFixed(1)}k` : value}</span>;
      })}
      <div className="ai-chart-controls">
        {recent.map(request => {
          const data = request.trace!.context!;
          const label = `#${request.sequence} · ${eventTime(request.at)} · ${data.beforeBytes.toLocaleString()} → ${data.afterBytes.toLocaleString()} B`;
          return <button type="button" key={request.sequence} aria-pressed={request.sequence === selected} aria-label={label}
            title={label} onClick={() => onSelect(request.sequence)}><span>#{request.sequence}</span></button>;
        })}
      </div>
    </div>
  </section>;
}

function Requests({ requests, selected, t, onSelect }: HistoryProps) {
  const first = requests[0];
  if (first && requests.length === 1) return <div className="ai-single-request">
    <span>#{first.sequence}</span><strong>{eventTitle(first, t)}</strong><time dateTime={first.at}>{eventTime(first.at)}</time>
  </div>;
  if (requests.length > 3) return <label className="ai-request">
    {t("上下文记录", "Input record")}
    <select value={selected} onChange={event => onSelect(Number(event.target.value))}>
      {requests.map(item => <option value={item.sequence} key={item.sequence}>#{item.sequence} · {eventTitle(item, t)} · {eventTime(item.at)}</option>)}
    </select>
  </label>;
  return <div className="ai-request-tabs">{requests.map((item, index) =>
    <button type="button" key={item.sequence} aria-pressed={item.sequence === selected} onClick={() => onSelect(item.sequence)}
      title={`#${item.sequence} · ${eventTime(item.at)}`}>
      <strong>{t("输入", "Input")} {String(index + 1).padStart(2, "0")}</strong><span>{eventTitle(item, t)}</span>
    </button>)}</div>;
}

export function ContextView({ current, task, trace, onSelect, onTab, t }: ViewProps) {
  const request = relatedRequest(trace, current.event.sequence);
  const context = request?.trace?.context;
  if (!request || !context) {
    const summary = "reply" in task ? task.reply?.meta?.executionSummary : undefined;
    return <section className="ai-legacy-context">
      <strong>{t("上下文记录", "Context record")}</strong>
      {summary?.contextUsedTokens !== undefined && <div className="ai-delta">{summary.contextUsedTokens.toLocaleString()}
        {summary.contextWindowTokens && <> / {summary.contextWindowTokens.toLocaleString()}</>} <small>tokens</small></div>}
      <p className="ai-sub">{t("此处还没有模型请求的材料清单。", "No model input manifest was recorded at this point.")}</p>
      <button type="button" className="ai-action" onClick={() => onTab("trace")}>{t("查看执行轨迹", "View trace")}<ArrowUpRight size={13}/></button>
    </section>;
  }
  const result = trace.byId.get(request.sequence)?.result;
  const dispatch = inputDispatchState(request, result);
  const foldedTurns = context.budget?.foldedTurns ?? 0;
  const receipt = dispatch === "response_received" ? result?.trace : undefined;
  const history = { requests: trace.requests, selected: request.sequence, t, onSelect };
  return <div className="ai-context">
    <ContextWindow trace={trace} selected={request.sequence} t={t} onSelect={onSelect}/>
    <Requests {...history}/>
    <Measures key={request.sequence} context={context} dispatch={dispatch} t={t}/>
    <div className="ai-between ai-usage">
      <div className="ai-inline">
        {receipt?.inputTokens !== undefined && <span>{t("输入", "Input")} {receipt.inputTokens.toLocaleString()} tokens</span>}
        {receipt?.outputTokens !== undefined && <span>{t("输出", "Output")} {receipt.outputTokens.toLocaleString()} tokens</span>}
        {receipt?.inputTokens === undefined && receipt?.outputTokens === undefined &&
          <span className="ai-sub">{t("尚无模型用量回执", "Model usage unavailable")}</span>}
      </div>
      <button type="button" className="ai-action" onClick={() => { onSelect(request.sequence); onTab("trace"); }}>{t("定位节点", "View node")} #{request.sequence}<ArrowUpRight size={13}/></button>
    </div>
    {history.requests.length > 1 && <RequestHistory {...history}/>}
    <div className="ai-between ai-section-label"><strong>{t("材料清单", "Input materials")}</strong><span className="ai-sub">{t("UTF-8 字节", "UTF-8 bytes")}</span></div>
    <div className="ai-part ai-sub"><span>{t("来源", "Source")}</span><span>{t("处理方式", "Treatment")}</span><span>{t("候选", "Before")}</span><span>{t("已组装", "Prepared")}</span></div>
    <div key={request.sequence}>
      {context.parts.map(part => {
        const [zh, en, color] = sections[part.kind];
        const reason = packingReason(part.reason, t);
        const expandable = reason || part.sourceIds.length > 0;
        const fields = <>
          <span><i style={{ background: color }}/>{t(zh, en)}</span>
          <span>{part.kind === "history" && foldedTurns > 0 && part.beforeBytes === part.afterBytes ? t("已筛选", "Selected") : method(part, t)}</span>
          <span>{part.beforeBytes.toLocaleString()}</span>
          <span data-changed={part.afterBytes < part.beforeBytes}>{part.afterBytes.toLocaleString()}</span>
          {expandable && <ChevronRight size={13}/>}
        </>;
        return expandable ? <details key={part.kind} className="ai-material">
          <summary className="ai-part">{fields}</summary>
          {reason && <p className="ai-reason">{reason}</p>}
          {!!part.sourceIds.length && <SourceList ids={part.sourceIds} task={task} t={t}/>}
        </details> : <div key={part.kind} className="ai-part">{fields}</div>;
      })}
    </div>
  </div>;
}
