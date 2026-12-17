import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Activity, ArrowLeft, ArrowRight, Box, ChartNoAxesColumn, FastForward, GitFork, Layers, Maximize2, Minimize2, Pause, Play, ScanLine, X } from "lucide-react";
import { isCareerTask } from "@better-me/agent-contracts";
import { BranchForm, type AgentInspectorProps, type InspectorTab, type ViewProps } from "./NodeDetails";
import { CoveView } from "./CoveView";
import { TraceView } from "./TraceView";
import { ContextView } from "./ContextView";
import { WorkflowView } from "./WorkflowView";
import { ResizeGrip } from "./ResizeGrip";
import { formatTime, projectTrace, type Trace } from "./trace-model";
import { taskTitle } from "./event-title";
import "./agent-inspector.css";
import "./trace.css";
export type { AgentInspectorProps, InspectorTab } from "./NodeDetails";

const views = { trace: TraceView, context: ContextView, workflow: WorkflowView };

function playbackClock(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(unit => String(unit).padStart(2, "0")).join(":");
}

function Budget({ task, t, trace }: Pick<AgentInspectorProps, "task" | "t"> & { trace: Trace }) {
  const { usage, budget } = task.rootLedger ?? task;
  function measured(kind: "model" | "tool_call") {
    const calls = trace.rows.filter(row => row.event.kind === kind && row.duration !== undefined);
    return calls.length ? formatTime(calls.reduce((sum, row) => sum + row.duration!, 0)) : "—";
  }
  return <div className="ai-budget">
    <strong>{task.rootLedger ? t("共享额度", "Shared budget") : t("任务额度", "Task budget")} · {task.runtimeBinding.label}</strong>
    <span>{t("模型", "Model")} {usage.modelCalls}/{budget.maxModelCalls}</span>
    <span>{t("工具", "Tools")} {usage.toolCalls}/{budget.maxToolCalls}</span>
    <span>{t("执行", "Active")} {formatTime(usage.activeMs)} / {formatTime(budget.maxActiveMs)}</span>
    <span>{t("本次模型耗时", "Recorded model time")} {measured("model")}</span>
    <span>{t("本次工具耗时", "Recorded tool time")} {measured("tool_call")}</span>
  </div>;
}

function InspectorSheet(props: AgentInspectorProps & { visibleTab: InspectorTab; anchor: RefObject<HTMLSpanElement | null> }) {
  const { task, selected, tab, visibleTab, t, busy, onClose, onTab, onSelect, onReturnToReview, onBranch, canBranch, anchor } = props;
  const [wide, setWide] = useState(Boolean(props.initialCove));
  const normalWidth = useCallback(() => setWide(false), []);
  const surfaceId = useId();
  const [showBudget, setShowBudget] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [cursor, setCursor] = useState<number | null>(null);
  const [restoreId, setRestoreId] = useState<number | undefined>(props.initialRestore);
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const open = tab !== null;
  const { events } = task;
  const last = events.length - 1;
  const position = cursor === null ? last : Math.min(cursor, last);
  const complete = useMemo(() => projectTrace(events), [events]);
  const trace = useMemo(() => position === last ? complete : projectTrace(events.slice(0, position + 1)), [complete, events, last, position]);
  const elapsed = Math.max(0, (trace.rows.at(-1)?.at ?? complete.start) - complete.start);
  const current = (cursor === null ? trace.byId.get(selected) : undefined) ?? trace.rows.at(-1);
  const sequence = current?.event.sequence;
  const restore = restoreId === undefined ? undefined : trace.byId.get(restoreId)?.event;

  useLayoutEffect(() => {
    const sheet = root.current;
    const host = anchor.current?.closest(".agent-sidebar") ?? document.querySelector('.agent-sidebar[data-state="open"]')
      ?? anchor.current?.closest(".career-task-panel");
    if (!sheet || !host) return;
    const measure = () => {
      const rect = host.getBoundingClientRect();
      const sidebar = host.classList.contains("agent-sidebar") && rect.width > 0 && rect.height > 0;
      sheet.style.setProperty("--ai-host", `${Math.min(860, Math.max(580, Math.round(rect.width)))}px`);
      sheet.style.setProperty("--ai-offset", `${sidebar ? Math.max(0, window.innerWidth - rect.right) : 0}px`);
      sheet.style.setProperty("--ai-top", `${sidebar ? Math.max(0, rect.top) : 0}px`);
      sheet.style.setProperty("--ai-bottom", `${sidebar ? Math.max(0, window.innerHeight - rect.bottom) : 0}px`);
    };
    measure();
    const observer = window.ResizeObserver ? new window.ResizeObserver(measure) : undefined;
    observer?.observe(host);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [anchor]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = document.activeElement;
    const sheet = root.current;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof window.HTMLElement && trigger.isConnected &&
        (sheet?.contains(document.activeElement) || document.activeElement === document.body)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // A replay control or a selected node can disappear while it has keyboard focus.
    const closeIfFocusLost = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || document.activeElement !== document.body) return;
      if (restore) setRestoreId(undefined);
      else onClose();
    };
    document.addEventListener("keydown", closeIfFocusLost);
    return () => document.removeEventListener("keydown", closeIfFocusLost);
  }, [open, onClose, restore]);

  useLayoutEffect(() => {
    const panel = body.current;
    if (panel && visibleTab !== "trace") panel.scrollTop = 0;
  }, [sequence, visibleTab]);

  useEffect(() => {
    if (!playing || !open) return;
    const timer = window.setTimeout(() => {
      if (position + 1 >= last) setPlaying(false);
      setCursor(Math.min(position + 1, last));
    }, 950 / speed);
    return () => window.clearTimeout(timer);
  }, [open, last, playing, position, speed]);

  useLayoutEffect(() => {
    if (restore) root.current?.querySelector<HTMLElement>(".ai-fork textarea, .ai-fork .ai-action")?.focus({ preventScroll: true });
  }, [restoreId, restore]);

  // Keep the optional 3D surface local to the sheet. Existing links still open
  // their original trace, context or workflow route.
  const [cove, setCove] = useState(Boolean(props.initialCove));
  useEffect(() => {
    if (props.initialCove) {
      setCove(true);
      setWide(true);
    }
  }, [props.initialCove]);
  const surface = cove ? "cove" : visibleTab;
  const tabs: [InspectorTab | "cove", string, typeof Activity][] = [
    ["trace", t("轨迹", "Trace"), Activity], ["context", t("上下文", "Context"), Layers], ["workflow", t("工作流", "Workflow"), GitFork],
    ["cove", t("3D 工位", "3D desk"), Box],
  ];
  const View = views[visibleTab];
  function select(id: number) {
    setPlaying(false);
    setCursor(cursor !== null && trace.byId.has(id) ? trace.byId.get(id)!.index : null);
    setRestoreId(undefined);
    onSelect(id);
  }
  function togglePlay() {
    if (!playing && position >= last) setCursor(0);
    setPlaying(!playing);
  }
  const viewProps: ViewProps | undefined = current && {
    task, t, trace, complete, current, onSelect: select, onTab, canBranch: !!canBranch, busy, playing,
    tab: visibleTab, showRestore: !!onBranch || !!props.onRequestRestore, restoreForEvent: props.restoreForEvent, onParent: props.onParent, branches: props.branches, traceMode: props.traceMode,
    onRestore: event => {
      setPlaying(false);
      if (props.onRequestRestore) props.onRequestRestore(event.sequence);
      else setRestoreId(event.sequence);
    },
  };
  const playLabel = playing ? t("暂停回放", "Pause") : t("按事件回放", "Replay by event");
  const sizeLabel = wide ? t("恢复宽度", "Restore width") : t("展开面板", "Expand panel");

  return <aside role="dialog" aria-modal="false" aria-label={t("Agent 透视", "Agent inspector")}
    className="agent-inspector" ref={root} data-view={surface} data-wide={wide} data-open={open} inert={!open}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.stopPropagation();
      if (restore) setRestoreId(undefined);
      else onClose();
    }}>
    <ResizeGrip kind="panel" controls={surfaceId} label={t("调整透视面板宽度", "Resize inspector")} t={t} onCustomize={normalWidth}/>
    <div className="ai-surface" id={surfaceId}>
    <header className="ai-top">
      <div className="ai-between">
        {props.onBack && <button className="ai-icon" type="button" aria-label={t("返回全部任务", "Back to tasks")} onClick={props.onBack}><ArrowLeft size={16}/></button>}
        <h2><ScanLine size={17}/>{t("Agent 透视", "Agent inspector")}</h2>
        <span className="ai-runtime" title={task.runtimeBinding.label}>{props.title ?? taskTitle(task, t)}</span>
        {props.runAction}
        <button type="button" className="ai-icon ai-expand" title={sizeLabel} aria-label={sizeLabel} onClick={() => setWide(!wide)}>
          {wide ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
        </button>
        <button type="button" ref={closeButton} className="ai-icon" aria-label={t("关闭透视面板", "Close inspector")} onClick={onClose}><X size={17}/></button>
      </div>
      <nav aria-label={t("透视视图", "Inspector views")} style={{ "--ai-tab": tabs.findIndex(([id]) => id === surface) } as CSSProperties}>
        {tabs.map(([id, label, Icon]) => <button key={id} type="button" aria-pressed={id === surface} onClick={() => {
          setRestoreId(undefined);
          setCove(id === "cove");
          if (id !== "cove") onTab(id);
        }}><Icon size={15}/>{label}</button>)}
      </nav>
    </header>
    {props.notice && <div role="status" className="ai-notice" data-task-status={task.status}>{props.notice}</div>}
    <div key={surface} ref={body} className="ai-body" data-tab={surface}>
      {cove && viewProps ? open && <CoveView task={task} trace={trace} t={t} latest={cursor === null} atEnd={position === last} initialRoundtable={props.initialRoundtable}/> : viewProps ? <View {...viewProps}/> : <p className="ai-sub">{t("等待首条执行记录。", "Waiting for the first event.")}</p>}
    </div>
    {showBudget && !restore && <Budget task={task} t={t} trace={trace}/>}
    {restore && onBranch ? <BranchForm key={restore.sequence} event={restore} task={task} t={t} busy={busy} canBranch={canBranch} restoreForEvent={props.restoreForEvent}
      onCancel={() => setRestoreId(undefined)} onBranch={(id, note, rerun) => {
        setRestoreId(undefined);
        if (!props.onBack) onClose();
        onBranch(id, isCareerTask(task) ? note : "", rerun);
      }}/>
      : <footer className="ai-footer">
        <button type="button" className="ai-action ai-budget-toggle" aria-pressed={showBudget}
          aria-label={t("用量与耗时", "Usage and duration")} title={t("用量与耗时", "Usage and duration")}
          onClick={() => setShowBudget(!showBudget)}><ChartNoAxesColumn size={15}/><span>{t("用量与耗时", "Usage")}</span></button>
        {last > 0 && <div className="ai-player">
          <button type="button" className="ai-icon" aria-label={playLabel} title={playLabel} onClick={togglePlay}>
            {playing ? <Pause size={13} fill="currentColor"/> : <Play size={13} fill="currentColor"/>}
          </button>
          <span className="ai-play-clock" title={t(`按事件回放 · ${position + 1}/${events.length}`, `Event replay · ${position + 1}/${events.length}`)}>
            {complete.span ? <>{playbackClock(elapsed)} <small>/ {playbackClock(complete.span)}</small></> : `#${events[position]?.sequence}`}
          </span>
          <input type="range" min={0} max={last} step={1} value={position} aria-label={t("回放至事件", "Replay through event")}
            style={{ "--ai-progress": `${position / last * 100}%` } as CSSProperties}
            aria-valuetext={`#${events[position]?.sequence}`} onChange={event => { setPlaying(false); setCursor(Number(event.target.value)); }}/>
          <button type="button" className="ai-speed" aria-label={t(`回放速度 ${speed} 倍`, `Playback speed ${speed}×`)}
            onClick={() => setSpeed(speed === 4 ? 1 : speed * 2)}>{speed}×</button>
          {(cursor !== null || sequence !== events[last]?.sequence) &&
            <button type="button" className="ai-icon" title={t("回到最新", "Jump to latest")} aria-label={t("回到最新", "Jump to latest")}
              onClick={() => { setCursor(null); setPlaying(false); setRestoreId(undefined); onSelect(events[last]!.sequence); }}><FastForward size={14}/></button>}
        </div>}
        {props.onOpenSource && <button type="button" className="ai-action ai-return" onClick={props.onOpenSource}>
          {props.sourceLabel ?? t("打开任务", "Open task")}<ArrowRight size={14}/>
        </button>}
        {!props.onOpenSource && onReturnToReview && (!isCareerTask(task) || task.draft) && <button type="button" className="ai-action ai-return" onClick={onReturnToReview}>
          {t("返回审阅", "Review")}<ArrowRight size={14}/>
        </button>}
      </footer>}
    </div>
  </aside>;
}

export function AgentInspector(props: AgentInspectorProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [retained, setRetained] = useState(props.tab);
  const { tab } = props;
  if (tab && tab !== retained) setRetained(tab);
  useEffect(() => {
    if (tab || !retained) return;
    const timer = window.setTimeout(() => setRetained(null), 190);
    return () => window.clearTimeout(timer);
  }, [tab, retained]);
  return <>
    <span ref={anchor} hidden/>
    {retained && typeof document !== "undefined" &&
      createPortal(<InspectorSheet {...props} key={props.task.id} anchor={anchor} visibleTab={retained}/>, document.body)}
  </>;
}
