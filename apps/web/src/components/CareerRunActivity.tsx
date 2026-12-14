import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, ArrowUpRight, ChevronDown, CornerUpLeft, GitBranch } from "lucide-react";
import type { CareerTask, CareerTaskEvent, TaskAgUiProgress } from "@better-me/agent-contracts";
import { useReducedMotion, type UiTranslator } from "../lib/ui-preferences";
import { ByteChange } from "./agent-inspector/ContextView";
import { AgentInspector } from "./agent-inspector/AgentInspector";
import { inspectAgent } from "./agent-runs/RunLauncher";
import { LiveRunStrip } from "./agent-workspace/LiveRunStrip";
import { eventTime, formatTime } from "./agent-inspector/trace-model";
import "./career-run-activity.css";

type Tab = "trace" | "context" | "workflow";
type Props = {
  task: CareerTask;
  initialRestore?: number;
  progress: TaskAgUiProgress[];
  elapsedSeconds?: number;
  busy: boolean;
  canBranch: boolean;
  onBranch: (sequence: number, note: string, rerun: boolean) => void;
  branches: CareerTask[];
  onNavigate: (id: string) => void;
  phase: Record<CareerTask["status"], string>;
  t: UiTranslator;
};

function ContextMeter({ request, open, t }: { request?: CareerTaskEvent; open: () => void; t: UiTranslator }) {
  const context = request?.trace?.context;
  if (!context) return <button type="button" className="cra-meter" onClick={open}>{t("上下文", "Context")}</button>;
  const { beforeBytes, afterBytes, parts } = context;
  const ratio = beforeBytes ? Math.min(afterBytes / beforeBytes, 1) : 1;
  const share = (bytes: number) => (100 * bytes / Math.max(1, afterBytes)).toFixed(1) + "%";
  const names = {
    rules: t("规则", "Rules"), job: t("岗位", "Role"), resume: t("简历", "Resume"),
    evidence: t("证据", "Evidence"), memory: t("记忆", "Memory"), history: t("历史", "History"),
    answers: t("确认", "Answers"), tools: t("工具", "Tools"), other: t("其他", "Other"),
  };
  return <div className="cra-meter-wrap">
    <button type="button" className="cra-meter" onClick={open} aria-label={t("查看本次输入与压缩详情", "Inspect input and compression")}>
      <span className="cra-ring" style={{ background: `conic-gradient(currentColor ${ratio * 360}deg, var(--color-line) 0)` }}/>
      <span>{t("输入 ", "Input ")}<ByteChange key={request?.sequence} before={beforeBytes} after={afterBytes}/> B</span>
      {ratio < 1 && <strong key={request?.sequence}>−{((1 - ratio) * 100).toFixed(1)}%</strong>}
    </button>
    <div className="cra-preview" role="tooltip">
      <b>{t("模型输入", "Model input")} · {beforeBytes.toLocaleString()} → {afterBytes.toLocaleString()} B</b>
      <span className="cra-bar">{parts.map((part, i) => <i key={part.kind} style={{ width: share(part.afterBytes), opacity: 1 - i * .08 }}/>)}</span>
      {parts.filter(part => part.afterBytes > 0).map(part => <span key={part.kind}>{names[part.kind]} <b>{share(part.afterBytes)}</b></span>)}
    </div>
  </div>;
}

export function CareerRunActivity({ task, initialRestore, progress, elapsedSeconds, busy, onBranch, branches, onNavigate, phase, canBranch, t }: Props) {
  const root = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const [tab, setTab] = useState<Tab | null>(initialRestore ? "trace" : null);
  const [selected, setSelected] = useState<number | undefined>(initialRestore);
  const [pendingRestore, setPendingRestore] = useState(initialRestore);
  const [traceMode, setTraceMode] = useState<"tree" | "waterfall" | "sequence">("tree");
  const [expanded, setExpanded] = useState(() => !(task.workflow && task.job.version));
  useLayoutEffect(() => {
    const scroll = root.current?.closest(".ct-scroll");
    if (scroll) scroll.scrollTop = 0;
  }, [task.id]);
  const cursor = task.events.at(-1)?.sequence ?? 0;
  // Streaming rows are a presentation overlay. Only a full Host receipt can authorize a mutation.
  const incoming = task.status === "running" ? progress.filter(p => p.taskId === task.id && p.sequence > cursor) : [];
  const events = incoming.length ? [...task.events, ...incoming.map(item => ({ ...item, detail: "" }))] : task.events;
  const latest = events.at(-1);
  const [observedMs, setObservedMs] = useState(0);
  const running = task.status === "running";
  useEffect(() => {
    if (!running) return;
    const from = performance.now();
    const base = task.usage.activeMs;
    const timer = setInterval(() => setObservedMs(base + performance.now() - from), 1000);
    return () => clearInterval(timer);
  }, [running, task.id, task.usage.activeMs]);
  const elapsed = running ? Math.max(observedMs, task.usage.activeMs, (elapsedSeconds ?? 0) * 1000) : task.usage.activeMs;
  const request = [...events].reverse().find(item => item.trace?.context);
  const open = (next: Tab, event?: CareerTaskEvent) => {
    setPendingRestore(undefined);
    setSelected(event?.sequence);
    setTab(next);
  };
  const returnToReview = () => {
    setTab(null);
    const panel = root.current?.closest(".career-task-panel");
    const review = panel?.querySelector<HTMLElement>("[data-review-card]") ?? panel?.querySelector<HTMLElement>(".ct-draft-review");
    if (review) {
      review.focus({ preventScroll: true });
      review.scrollIntoView?.({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
    }
  };
  const toggle = () => {
    const scroll = root.current?.closest(".ct-scroll");
    if (scroll && root.current && root.current.getBoundingClientRect().top < scroll.getBoundingClientRect().top) {
      scroll.scrollTo({ top: 0, behavior: reduced ? "instant" : "smooth" });
      setExpanded(true);
    } else setExpanded(!expanded);
  };
  return <>
    <header className="cra cra-dock">
      <button type="button" className="cra-heading" aria-expanded={expanded} onClick={toggle}>
        <Activity size={15}/>{t("执行记录", "Execution record")} <span>{formatTime(elapsed)}</span><ChevronDown size={13}/>
      </button>
      <ContextMeter request={request} t={t} open={() => open("context", request)}/>
    </header>
    <section className="cra cra-log" ref={root} aria-label={t("执行追踪", "Run activity")}>
    <div className="cra-expand" data-expanded={expanded} inert={!expanded}>
      <div>
        <LiveRunStrip events={events} running={running} expanded={expanded} failedRun={task.status === "failed" || task.status === "interrupted" || task.status === "budget_exhausted"}
          elapsedMs={elapsed} modelCalls={task.usage.modelCalls} maxModelCalls={task.budget.maxModelCalls} t={t}
          onOpen={sequence => open("trace", events.find(item => item.sequence === sequence))}/>
      </div>
    </div>
    <footer>
      <button type="button" onClick={() => open("trace")}>{t(`全部轨迹 · ${events.length}`, `Trace · ${events.length}`)}<ArrowUpRight size={13}/></button>
      <button type="button" onClick={() => { setTraceMode("waterfall"); open("trace"); }}>{t("瀑布", "Waterfall")}</button>
      <button type="button" onClick={() => { setTraceMode("sequence"); open("trace"); }}>{t("时序", "Sequence")}</button>
      <button type="button" onClick={() => open("workflow")}><GitBranch size={13}/>{t("尝试与回退", "Attempts")}</button>
      {task.branch && task.parentTaskId && <button type="button" disabled={busy} onClick={() => onNavigate(task.parentTaskId!)}>
        <CornerUpLeft size={13}/>{t("父任务", "Parent")} #{task.branch.eventSequence ?? task.branch.checkpointSequence}
      </button>}
    </footer>
    {branches.length > 0 && <details className="cra-branches">
      <summary>{t(`从本任务派生的分支 · ${branches.length}`, `Branches from this task · ${branches.length}`)}</summary>
      {branches.map(child => <button key={child.id} type="button" disabled={busy} onClick={() => onNavigate(child.id)}>
        <GitBranch size={13}/><b>#{child.branch?.eventSequence ?? child.branch?.checkpointSequence}</b>
        <span>{child.branch?.note || phase[child.status]}</span>
        <time dateTime={child.createdAt}>{eventTime(child.createdAt)}</time><ArrowUpRight size={13}/>
      </button>)}
    </details>}
    <AgentInspector task={incoming.length ? { ...task, events } : task} selected={selected ?? latest?.sequence ?? 0}
      initialRestore={pendingRestore} branches={branches} traceMode={traceMode}
      title={task.job.title} onBack={() => { setTab(null); inspectAgent(); }}
      tab={tab} onTab={setTab} onSelect={setSelected} onClose={() => setTab(null)} onReturnToReview={returnToReview}
      t={t} busy={busy} canBranch={canBranch && !incoming.length} onBranch={(sequence, note, rerun) => {
        setTab(null);
        onBranch(sequence, note, rerun);
      }}/>
    </section>
  </>;
}
