import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { Activity, ArrowUpRight, Box, Boxes, Brain, ChevronLeft, ChevronRight, FilePenLine, FileSearch, Focus, GitFork, MessagesSquare,
  RefreshCw, Search, Sparkles, X, type LucideIcon } from "lucide-react";
import type { AgentTask, AgentTaskSummary } from "@better-me/agent-contracts";
import { emitShellEvent } from "../../lib/shell-bus";
import { useUiPreferences } from "../../lib/ui-preferences";
import { eventTitle } from "../agent-inspector/event-title";
import { formatTime } from "../agent-inspector/trace-model";
import { inspectRun, kindName, listRuns, runStatus, runTitle, type RunFilter, type RunKind } from "./run-data";
import { RunPauseButton } from "./RunPauseButton";
import { ResizeGrip } from "../agent-inspector/ResizeGrip";

const icons: Partial<Record<RunKind, LucideIcon>> = {
  free_chat: MessagesSquare, resume_tailor: FilePenLine, experience_refine: FilePenLine, project_understanding: Boxes,
  jd_match: Focus, jd_intake: FileSearch, jd_ocr: FileSearch, mock_interview: MessagesSquare, studio_analysis: GitFork,
};

type Page = Awaited<ReturnType<typeof listRuns>>;
type Search = { state: RunFilter; q: string; offset: number };
type OpenRun = (id?: string, sequence?: number, coveMode?: "task" | "roundtable") => void;

function LatestRun({ row, open }: { row: AgentTaskSummary; open: OpenRun }) {
  const { t } = useUiPreferences();
  const [detail, setDetail] = useState<AgentTask>();
  const [pauseIssue, setPauseIssue] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void inspectRun(row.id, controller.signal, next => {
      setDetail(current => current?.id === next.id && current.revision > next.revision ? current : next);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [row.id, row.status]);
  const task = detail?.id === row.id ? detail : undefined;
  const title = row.title === row.kind ? kindName(row.kind, t) : row.title;
  const last = task?.events.at(-1);
  const recent = task?.events.slice(-28) ?? [];
  const status = task?.status ?? row.status;
  return <section className="bm-runs-feature" data-status={status}>
    <div className="bm-runs-feature-top">
      <span className="bm-runs-state" data-status={status}><i/>{runStatus({ kind: row.kind, status }, t)}</span>
      <button type="button" className="bm-runs-cove-chip" onClick={() => open(row.id, undefined, "task")}>
        <Box size={12}/>{t("3D 工位", "3D Cove")}
      </button>
      <span>{task?.runtimeBinding.label.split(" · ").at(-1)}</span>
    </div>
    <button className="bm-runs-current" type="button" onClick={() => open(row.id)}>
      <strong>{task ? runTitle(task, t) : title}</strong><ArrowUpRight size={17}/>
    </button>
    <div className="bm-runs-stage">
      {title}{last && <> · {eventTitle(last, t)}</>}
      {task?.parentTaskId && <span> · {t("分支", "Branch")} {row.id.slice(-6)}</span>}
    </div>
    {recent.length > 0 && <div className="bm-runs-receipts">
      {recent.map((item, index) => {
        const label = `#${item.sequence} · ${eventTitle(item, t)}`;
        return <button type="button" key={item.sequence} title={label} aria-label={label} data-event-kind={item.kind}
          style={{ "--order": Math.min(index, 10) } as CSSProperties}
          data-outcome={item.trace?.outcome} onClick={() => open(row.id, item.sequence)}><i/></button>;
      })}
    </div>}
    {task && <div className="bm-runs-facts">
      <span>{t("累计用时", "Total active time")} <b>{formatTime(task.usage.activeMs)}</b></span>
      <span>{t("模型调用", "Model calls")} <b>{task.usage.modelCalls}</b></span>
      <span>{t("工具调用", "Tool calls")} <b>{task.usage.toolCalls}</b></span>
      <span>{t("事件", "Events")} <b>{task.events.length}</b></span>
    </div>}
    {task?.status === "running" && <RunPauseButton task={task} t={t} onPaused={setDetail} onError={setPauseIssue}/>}
    {pauseIssue && <p role="alert">{pauseIssue}</p>}
  </section>;
}

export function RunIndex({ open, close, closing, query, change }: {
  open: OpenRun; close: () => void; closing: boolean; query: Search; change: (value: Search) => void;
}) {
  const { t, locale } = useUiPreferences();
  const [data, setData] = useState<Page>();
  const [issue, setIssue] = useState("");
  const [nonce, refresh] = useState(0);
  const [updating, setUpdating] = useState(false);
  const panelId = useId();
  const dismiss = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const { q, state, offset } = query;
  useEffect(() => { dismiss.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    if (body.current) body.current.scrollTop = 0;
    async function read() {
      if (controller.signal.aborted) return;
      setUpdating(true);
      try {
        const page = await listRuns(state, q, offset, controller.signal);
        if (controller.signal.aborted) return;
        setIssue("");
        setData(page);
      } catch {
        if (!controller.signal.aborted) setIssue(t("暂时读不到执行记录，请检查 Agent Host 连接。", "Could not load runs. Check the Agent Host connection."));
      } finally {
        if (!controller.signal.aborted) {
          setUpdating(false);
          timeout = setTimeout(read, 5000);
        }
      }
    }
    timeout = setTimeout(read, q ? 180 : 0);
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [state, q, offset, nonce, t]);
  const active = data?.tasks.find(row => row.status === "running");
  const featured = offset === 0 && !q && state !== "attention"
    ? active ?? (state === "all" ? data?.tasks[0] : undefined)
    : undefined;
  const rows = data?.tasks.filter(item => item.id !== featured?.id) ?? [];
  const filters = [["all", t("全部", "All")], ["active", t("进行中", "Active")], ["attention", t("待处理", "Needs attention")]] as const;
  const clock = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  return <aside id={panelId} className="bm-runs-index no-print" role="dialog" aria-label={t("全部执行记录", "All Agent runs")} data-exit={closing}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        if (q) change({ state, offset: 0, q: "" }); else close();
      }
    }}>
    <ResizeGrip kind="panel" controls={panelId} label={t("调整透视面板宽度", "Resize inspector")} t={t}/>
    <header>
      <i><Activity size={18}/></i>
      <h2>{t("Agent 透视", "Agent inspector")}</h2>
      <span>{t("执行记录", "Run history")}</span>
      <button type="button" className="bm-runs-icon" aria-label={t("刷新任务", "Refresh tasks")} onClick={() => refresh(n => n + 1)}
        disabled={updating}><RefreshCw size={15}/></button>
      <button type="button" ref={dismiss} className="bm-runs-icon" aria-label={t("关闭执行记录", "Close runs")} onClick={close}><X size={17}/></button>
    </header>
    <div className="bm-runs-filter">
      <nav aria-label={t("任务状态", "Task status")}>{filters.map(([id, label]) => <button key={id} type="button"
        aria-pressed={id === state} onClick={() => change({ state: id, q, offset: 0 })}>{label}</button>)}</nav>
      <label><Search size={14}/><input type="search" maxLength={160} placeholder={t("搜索任务", "Find tasks")} value={q}
        aria-label={t("搜索任务", "Find tasks")} onChange={event => change({ state, offset: 0, q: event.target.value })}/></label>
    </div>
    <div className="bm-runs-body" ref={body}>
      <div className="bm-runs-hub-grid" aria-label={t("多 Agent 协作与记忆入口", "Multi-Agent & Memory Hub")}>
        <button type="button" className="bm-runs-hub-card is-cove" onClick={() => open(featured?.id, undefined, featured ? "task" : "roundtable")}>
          <i><Box size={17}/></i>
          <div>
            <strong>{t("3D 多 Agent 工位 · 本地圆桌", "3D Multi-Agent Cove")}</strong>
            <small>{t("六席走动 · 串门交接 · 全息共屏 · 2–6 席召集开会", "Walking · Visiting · Shared screen · 2–6 seat roundtable")}</small>
          </div>
          <ArrowUpRight size={14}/>
        </button>
        <button type="button" className="bm-runs-hub-card is-nebula" onClick={() => { close(); emitShellEvent("betterme:open-memory-network"); }}>
          <i><Brain size={17}/></i>
          <div>
            <strong>{t("记忆星云 · 四臂召回", "Memory Nebula")}</strong>
            <small>{t("零依赖本地四臂 · RRF 融合 · 遗忘曲线 · 连回原文", "4-arm RRF recall · Forgetting curve · Source links")}</small>
          </div>
          <ArrowUpRight size={14}/>
        </button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {data?.legacy && <p role="status">{t("当前 Host 提供近期任务，更新 Host 后可查全部记录。", "This Host lists recent tasks. Update it for full history.")}</p>}
      {featured && <LatestRun key={featured.id} row={featured} open={open}/>}
      {data && rows.length > 0 && <h3>{featured ? t("其他执行记录", "Other runs") : t("执行记录", "Runs")}</h3>}
      {rows.map((row, i) => {
        const Icon = icons[row.kind] ?? Sparkles;
        const kind = kindName(row.kind, t);
        const title = row.title === row.kind ? kind : row.title;
        const at = Date.parse(row.updatedAt);
        return <button key={row.id} type="button" className="bm-run-item" style={{ "--order": Math.min(i, 7) } as CSSProperties}
          onClick={() => open(row.id)} data-kind={row.kind}
          title={row.status === "failed" || row.status === "interrupted" ? t("查看停止原因与恢复方式", "Inspect why the run stopped and recovery options") : undefined}>
          <i><Icon size={16}/></i>
          <span className="bm-run-name"><strong>{title}</strong>
            <small>{row.title !== row.kind && <>{kind} · </>}{Number.isFinite(at) && clock.format(at)} · {row.id.slice(-6)}</small>
          </span>
          <span className="bm-runs-state" data-status={row.status}><i/>{runStatus(row, t)}</span><ChevronRight size={14}/>
        </button>;
      })}
      {!issue && !data && <div className="bm-run-quiet" role="status"><Activity size={24}/>{t("正在读取任务", "Loading tasks")}</div>}
      {!issue && data && !data.tasks.length && <div className="bm-run-quiet"><Activity size={24}/>
        {q || state !== "all" ? t("没有匹配的执行记录", "No matching runs") : t("发起一次 Agent 对话或任务后，可在这里查看执行过程。", "Start a conversation or an Agent task to see its execution here.")}
      </div>}
    </div>
    {data && <footer><span>{state === "active"
      ? t(`${data.total} 项正在执行`, `${data.total} running`)
      : t(`共 ${data.total} 条执行记录`, `${data.total} run records`)}</span>
      {data.total > 50 && <>
        <button type="button" className="bm-runs-icon" disabled={!offset} aria-label={t("上一页", "Previous page")} onClick={() => change({ ...query, offset: Math.max(0, offset - 50) })}><ChevronLeft size={15}/></button>
        {Math.floor(offset / 50) + 1} / {Math.ceil(data.total / 50)}
        <button type="button" className="bm-runs-icon" disabled={offset + 50 >= data.total} aria-label={t("下一页", "Next page")} onClick={() => change({ ...query, offset: offset + 50 })}><ChevronRight size={15}/></button>
      </>}
    </footer>}
  </aside>;
}
