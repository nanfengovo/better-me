import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronRight, PanelRightOpen, TimerReset, X } from "lucide-react";
import { useReducedMotion } from "../../lib/ui-preferences";
import { eventTitle, runStatus } from "./event-title";
import { NodeDetails, type ViewProps } from "./NodeDetails";
import { ResizeGrip } from "./ResizeGrip";
import { ActivityMap, Axis, intervalLabel, tickStep, TimeBar } from "./TraceActivity";
import { nodeState, StateMark, stateLabel, traceGlyph } from "./TraceGlyph";
import { offsetOf, recovered, traceOutcome, treeEntries } from "./trace-layout";
import { eventTime, formatTime, traceKpis, waitingMs, type Lane, type Trace, type TraceRow } from "./trace-model";
import { digestPreview } from "./DigestPanel";
import "./digest.css";

const pageSize = 48;
const actors: Lane[] = ["human", "task", "model", "tool"];
type Mode = "feed" | "tree" | "sequence";

function retryRows(trace: Trace) {
  const dispatched = trace.rows.filter(({ event }) =>
    (event.trace?.attempt ?? 1) > 1 && (event.kind === "model" || event.kind === "tool_call"));
  return dispatched.length ? dispatched : trace.rows.filter(({ event }) => event.chatActivity?.stage === "retry");
}

function TraceSummary({ trace, complete, task, t, onSelect }: ViewProps) {
  const retries = retryRows(trace);
  const retry = retries.at(-1);
  const latestInput = [...trace.rows].reverse().find(row => row.event.trace?.inputTokens !== undefined)?.event.trace?.inputTokens;
  const full = trace === complete;
  const kpis = traceKpis(trace);
  const model = full ? task.usage.modelCalls : trace.rows.filter(row => row.event.kind === "model").length;
  const tools = full ? task.usage.toolCalls : trace.rows.filter(row => row.event.kind === "tool_call").length;
  return <>
    <div className="ai-trace-title">
      <h3>{t("执行轨迹", "Execution trace")}</h3>
      <span className="ai-run-state" data-status={full ? task.status : "replay"}>
        <i/>{full ? runStatus({ kind: task.kind ?? "resume_tailor", status: task.status }, t) : t("回放", "Replay")}
      </span>
      <span className="ai-event-count">{t(`${trace.rows.length} 个事件`, `${trace.rows.length} events`)}</span>
    </div>
    <div className="ai-numbers">
      <span title={full ? t("Host 记录的活跃执行时间", "Active execution time reported by the Host")
        : t("首末执行记录之间的跨度，包含等待", "Span of recorded events, including waits")}>
        {full ? t("执行耗时", "Active time") : t("记录跨度", "Elapsed")}
        <b>{full ? formatTime(task.usage.activeMs) : Number.isFinite(trace.start) ? formatTime(trace.span) : "—"}</b></span>
      <span>{t("模型调用", "Model calls")}<b>{model}</b></span>
      <span>{t("工具调用", "Tool calls")}<b>{tools}</b></span>
      <span title={t("最近一次回执中的实际输入 tokens", "Input tokens reported on the latest metered response")}>
        {t("最近输入", "Last input")}<b>{latestInput?.toLocaleString() ?? "—"}</b></span>
      <span title={t("本次回执中的输入 / 输出 tokens 合计", "Input / output tokens across receipts")}>
        {t("令牌", "Tokens")}<b>{kpis.inputTokens || kpis.outputTokens ? `${kpis.inputTokens.toLocaleString()}→${kpis.outputTokens.toLocaleString()}` : "—"}</b></span>
      {kpis.failures > 0 && <span className="ai-kpi-fail">{t("失败", "Failed")}<b>{kpis.failures}</b></span>}
      {retry && <button type="button" className="ai-retry" onClick={() => onSelect(retry.event.sequence)}>
        <TimerReset size={12}/>{t("重试", "Retries")}<b>{retries.length}</b>
      </button>}
    </div>
  </>;
}

function SequenceRow({ row, onSelect, current, trace, t }: ViewProps & { row: TraceRow }) {
  const from = row.parent === undefined ? undefined : trace.byId.get(row.parent);
  const origin = row.event.trace?.resultOf !== undefined ? row.lane : from?.lane ?? "task";
  const target = row.event.trace?.resultOf !== undefined ? "task" : row.lane;
  const left = actors.indexOf(origin) * 25 + 12.5;
  const right = actors.indexOf(target) * 25 + 12.5;
  const middle = Math.max(20, Math.min(80, (left + right) / 2));
  return <button type="button" className="ai-exchange" aria-pressed={row === current}
    onClick={() => onSelect(row.event.sequence)}>
    <span>#{row.event.sequence}</span>
    <span className="ai-route">
      <span style={{ left: `${middle}%` }}>{eventTitle(row.event, t)}</span>
      <i data-reverse={left > right} data-point={left === right}
        style={{ left: `${Math.min(left, right)}%`, width: `${Math.abs(left - right)}%` }}/>
    </span>
  </button>;
}

export function TraceView(props: ViewProps) {
  const { current, trace, complete, t, task } = props;
  const [mode, setMode] = useState<Mode>(props.traceMode === "sequence" ? "sequence" : "tree");
  const [detail, setDetail] = useState(true);
  const [nearby, setNearby] = useState<number[]>([]);
  const [preview, setPreview] = useState<number>();
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const tree = useRef<HTMLOListElement>(null);
  const treeId = useId();
  const detailId = useId();
  const positions = useRef(new Map<string, number>());
  const scrollingRef = useRef(false);
  const scrollTimerRef = useRef<number | undefined>(undefined);
  const reduced = useReducedMotion();

  useEffect(() => () => {
    if (scrollTimerRef.current !== undefined) window.clearTimeout(scrollTimerRef.current);
  }, []);

  function handleLogScroll() {
    scrollingRef.current = true;
    setPreview(prev => (prev === undefined ? prev : undefined));
    if (scrollTimerRef.current !== undefined) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      scrollingRef.current = false;
      scrollTimerRef.current = undefined;
    }, 120);
  }
  const slowest = useMemo(() => traceKpis(complete).slowest, [complete]);
  const { entries, ancestors } = useMemo(() => treeEntries(trace, collapsed, current), [trace, collapsed, current]);
  const rows = useMemo(() => mode === "tree" ? entries : trace.rows.map(row => ({ row, guides: [] })),
    [entries, trace, mode]);
  const offset = Math.max(0, Math.floor(rows.findIndex(entry => entry.row === current) / pageSize) * pageSize);
  const before = rows[offset - 1]?.row;
  const after = rows[offset + pageSize]?.row;
  const selected = current.event.sequence;
  const siblingEvents = nearby.includes(selected) ? nearby.flatMap(id => trace.byId.get(id) ?? []) : [];
  function pick(id: number, related: TraceRow[] = []) {
    setDetail(true);
    setNearby(related.map(row => row.event.sequence));
    props.onSelect(id);
  }

  useLayoutEffect(() => {
    const list = tree.current;
    if (!list || reduced) return;
    const next = new Map<string, number>();
    const nodes = [...list.querySelectorAll<HTMLElement>(":scope > li[data-event]")];
    for (const node of nodes) next.set(node.dataset.event!, node.offsetTop);
    for (const node of nodes) {
      const id = node.dataset.event!;
      const from = positions.current.get(id);
      const delta = from === undefined ? 0 : from - next.get(id)!;
      if (!delta || Math.abs(delta) > list.clientHeight || !node.animate) continue;
      node.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
        { duration: 190, easing: "cubic-bezier(.16,1,.3,1)" });
    }
    positions.current = next;
  }, [rows, offset, reduced]);

  useLayoutEffect(() => {
    const list = tree.current;
    const log = list?.parentElement;
    const row = list?.querySelector<HTMLElement>(".ai-selected");
    if (!list || !log || !row) return;
    const reveal = () => {
      const top = list.offsetTop + row.offsetTop;
      if (top < log.scrollTop || top + row.offsetHeight > log.scrollTop + log.clientHeight)
        log.scrollTop = Math.max(0, top - (log.clientHeight - row.offsetHeight) * .48);
    };
    reveal();
    // Opening details can move the selected row while the grid unfolds. Manual
    // resizing should retain the reader's scroll position, even on another row.
    const unfold = log.closest(".ai-trace-layout")?.getAnimations?.().find(animation =>
      "transitionProperty" in animation && (animation.transitionProperty === "grid-template-columns" ||
        animation.transitionProperty === "grid-template-rows"));
    if (!unfold) return;
    let active = true;
    void unfold.finished.then(() => { if (active) reveal(); }, () => {});
    return () => { active = false; };
  }, [selected, mode, detail, offset, collapsed]);

  function toggle(id: number) {
    const next = new Set(collapsed);
    if (next.has(id) && !ancestors.has(id)) next.delete(id);
    else {
      next.add(id);
      if (ancestors.has(id)) pick(id);
    }
    setCollapsed(next);
  }
  const modes: [Mode, string][] = [["feed", t("进度流", "Activity")], ["tree", t("执行树", "Tree")], ["sequence", t("时序图", "Sequence")]];
  const marker = offsetOf(current, complete);
  return <div className="ai-trace-layout" data-detail={detail}>
    <section className="ai-trace" style={{ "--ai-now": `${100 * marker}%`,
      "--ai-tick": complete.span ? `${100 * tickStep(complete.span) / complete.span}%` : "100%" } as CSSProperties}>
      <TraceSummary {...props} onSelect={pick}/>
      <ActivityMap {...props} onPick={pick} preview={preview} onPreview={setPreview}/>
      <div className="ai-between ai-trace-head">
        <h3>{modes.find(([id]) => id === mode)![1]}</h3>
        <div className="ai-pair" role="group" aria-label={t("轨迹显示方式", "Trace display")}>
          {modes.map(([id, label]) => <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}
        </div>
        {!detail && <button type="button" className="ai-icon" aria-label={t("打开节点详情", "Open node details")}
          title={t("打开节点详情", "Open node details")} onClick={() => setDetail(true)}><PanelRightOpen size={15}/></button>}
      </div>
      {mode === "sequence" ? <div className="ai-actors ai-sub"><span>{t("序号", "ID")}</span>
        <div><span>{t("用户", "User")}</span><span>Agent</span><span>{t("模型", "Model")}</span><span>{t("工具", "Tools")}</span></div>
      </div> : mode === "tree" && <div className="ai-tree-columns ai-axis">
        <span className="ai-name-heading">{t("节点名称", "Node")}
          <ResizeGrip kind="names" controls={treeId} label={t("调整节点名称列宽", "Resize node name column")} t={t}/>
        </span><Axis trace={complete}/><span>{t("耗时", "Time")}</span>
      </div>}
      <div className="ai-log" onScroll={handleLogScroll}>
        {before && <button className="ai-action" type="button" onClick={() => pick(before.event.sequence)}>{t("前一组事件", "Previous events")}</button>}
        <ol className="ai-tree" ref={tree} id={treeId} data-mode={mode}>{rows.slice(offset, offset + pageSize).map(({ row, guides }) => {
          const { event, duration } = row;
          const id = event.sequence;
          const isSelected = row === current;
          const expanded = !collapsed.has(id) || ancestors.has(id);
          const title = eventTitle(event, t);
          const state = nodeState(row, id === complete.rows.at(-1)?.event.sequence, task.status);
          const name = `#${id} · ${title} · ${eventTime(event.at)} · ${stateLabel(state, t)}`;
          const Icon = traceGlyph(row);
          const digestLine = digestPreview(event);
          return <li key={id} className={isSelected ? "ai-selected" : undefined} data-event={id}
            data-lane={row.lane} data-outcome={traceOutcome(row)} data-recovered={recovered(row)} data-preview={id === preview}
            onPointerEnter={() => { if (!scrollingRef.current) setPreview(id); }}
            onPointerLeave={() => setPreview(prev => (prev === id ? undefined : prev))}
            style={{ "--ai-depth": guides.length } as CSSProperties}>
            {mode === "sequence" ? <SequenceRow {...props} row={row} onSelect={pick}/> : mode === "feed" ?
              <button type="button" className="ai-feed" aria-pressed={isSelected} aria-label={name} onClick={() => pick(id)}>
                <StateMark state={state}/><span><b>{title}</b><small>#{id} · {stateLabel(state, t)}</small>{digestLine && <small className="ai-digest-preview">{digestLine}</small>}</span><time>{eventTime(event.at)}</time>
              </button> : <div className="ai-row-head">
                {trace.parents.has(id) && <button type="button" aria-label={`${expanded ? t("折叠", "Collapse") : t("展开", "Expand")} ${title}`}
                  className="ai-fold" aria-expanded={expanded} onClick={() => toggle(id)}><ChevronRight size={12}/></button>}
                <button type="button" className="ai-tree-columns" aria-pressed={isSelected} aria-label={name} title={name} onClick={() => pick(id)}>
                  <span className="ai-label">
                    {guides.map((continues, i) => <i key={i} className="ai-twig" aria-hidden="true" data-next={continues}
                      data-end={i === guides.length - 1} style={{ "--ai-level": i } as CSSProperties}/>)}
                    <StateMark state={state}/><Icon size={14} className="ai-kind-glyph"/><span className="ai-name">{title}</span>
                  </span>
                  <TimeBar row={row} trace={complete} wait={waitingMs(complete, row)}/>
                  <span className="ai-value">{id === slowest && <em className="ai-slowest">{t("最慢", "Slowest")}</em>}{duration !== undefined ? formatTime(duration) : state === "running" || state === "waiting" ? stateLabel(state, t) : "—"}</span>
                </button>
                {digestLine && <p className="ai-digest-line">{digestLine}</p>}
              </div>}
          </li>;
        })}</ol>
        {after && <button className="ai-action" type="button" onClick={() => pick(after.event.sequence)}>{t("后一组事件", "Next events")}</button>}
      </div>
    </section>
    {detail && <ResizeGrip kind="detail" controls={detailId} label={t("调整节点详情大小", "Resize node details")} t={t}/>}
    <aside className="ai-node-pane" id={detailId} inert={!detail} aria-hidden={!detail} aria-label={t("所选节点", "Selected node")}>
      <div className="ai-node-pane-head"><span>{t("节点详情", "Node details")}</span>
        <span className="ai-node-id">#{selected}</span>
        <button type="button" className="ai-icon" aria-label={t("收起节点详情", "Hide node details")} title={t("收起节点详情", "Hide node details")}
          onClick={() => { setDetail(false); tree.current?.querySelector<HTMLElement>(".ai-selected button[aria-pressed]")?.focus({ preventScroll: true }); }}><X size={14}/></button>
      </div>
      <div className="ai-node-scroll" key={selected}>
        <NodeDetails {...props} onSelect={pick}/>
        {siblingEvents.length > 1 && <label className="ai-overlap">{t("同一时段的事件", "Events in this interval")}
          <select value={selected} onChange={event => pick(Number(event.target.value), siblingEvents)}>
            {siblingEvents.map(row => <option key={row.event.sequence} value={row.event.sequence}>#{row.event.sequence} · {eventTitle(row.event, t)} · {intervalLabel(row, complete)}</option>)}
          </select>
        </label>}
      </div>
    </aside>
  </div>;
}

