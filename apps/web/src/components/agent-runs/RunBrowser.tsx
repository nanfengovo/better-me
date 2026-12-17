import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, ArrowLeft, Box, Maximize2, Minimize2, X } from "lucide-react";
import { isCareerTask, type AgentTask, type CareerTaskEvent } from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import { runFailureGuidance } from "../../lib/betterme-agent/failure-recovery";
import { captureIdentityLease } from "../../lib/identity";
import { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import { DEFAULT_LLM_CONFIG } from "../../lib/llm-config";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useAgentSidebar } from "../agent-sidebar-context";
import { AgentInspector } from "../agent-inspector/AgentInspector";
import { ResizeGrip } from "../agent-inspector/ResizeGrip";
import { CoveRoundtable } from "../agent-inspector/CoveRoundtable";
import { agentReplayPlan, openReplayConversation, replayAgentTask } from "../../services/agent-task-replay";
import { RunIndex } from "./RunIndex";
import { RunPauseButton } from "./RunPauseButton";
import { inspectRun, runTitle, type RunFilter } from "./run-data";
import type { RunDestination } from "./RunLauncher";
import "./run-browser.css";

export default function RunBrowser({ initial, config, onDismiss }: {
  initial: RunDestination; config?: LlmConfig; onDismiss: () => void;
}) {
  const { t } = useUiPreferences();
  const sidebar = useAgentSidebar();
  const reduced = useReducedMotion();
  const selection = useAgentTaskRuntime(config ?? DEFAULT_LLM_CONFIG);
  const [destination, setDestination] = useState(initial);
  const [query, change] = useState({ q: "", state: "all" as RunFilter, offset: 0 });
  const [task, setTask] = useState<AgentTask>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [closing, setClosing] = useState(false);
  const [standaloneWide, setStandaloneWide] = useState(true);
  const normalWidth = useCallback(() => setStandaloneWide(false), []);
  const surfaceId = useId();
  const [revision, retry] = useState(0);
  const pending = useRef<{ id: string; key: string } | undefined>(undefined);
  const dispatch = useRef<AbortController | undefined>(undefined);
  const focus = useRef(document.activeElement);
  const { taskId, sequence, tab = "trace", coveMode } = destination;
  const current = task?.id === taskId ? task : undefined;
  const close = useCallback(() => setClosing(true), []);

  useEffect(() => {
    const trigger = focus.current;
    return () => {
      dispatch.current?.abort();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!closing) return;
    const timeout = window.setTimeout(onDismiss, reduced ? 0 : 185);
    return () => window.clearTimeout(timeout);
  }, [closing, reduced, onDismiss]);
  useEffect(() => {
    if (taskId && current) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !query.q) close();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [taskId, current, close, query.q]);
  useEffect(() => {
    if (!taskId || busy || closing) return;
    const controller = new AbortController();
    void inspectRun(taskId, controller.signal, next => {
      setTask(previous => previous?.id === next.id && previous.revision > next.revision ? previous : next);
      setIssue("");
    }).catch(error => {
      if (!controller.signal.aborted) setIssue(error instanceof Error ? error.message : t("执行记录暂不可读", "Could not read the run"));
    });
    return () => controller.abort();
  }, [taskId, revision, busy, closing, t]);

  const open = (id?: string, event?: number, nextCove?: RunDestination["coveMode"]) => {
    dispatch.current?.abort();
    setBusy(false);
    setIssue("");
    setNotice("");
    setDestination({ taskId: id, sequence: event, coveMode: nextCove });
  };

  function restoreForEvent(event: CareerTaskEvent) {
    if (!current) return;
    const plan = agentReplayPlan(current, event.sequence, t);
    if (!plan.canRestore && !plan.canRerun) return;
    return {
      sequence: event.sequence, manual: !plan.canRerun,
      label: plan.scope === "turn"
        ? t(`恢复第 ${plan.turn} 轮，保留此前对话`, `Restore turn ${plan.turn} with prior messages`)
        : t("以当时的输入重新开始此任务", "Restart with the original input"),
    };
  }

  async function replay(eventSequence: number, rerun: boolean) {
    if (!current || !current.rootScopeKey || busy || dispatch.current) return;
    const controller = new AbortController();
    dispatch.current = controller;
    setBusy(true);
    setNotice(t("正在准备独立分支…", "Preparing a branch…"));
    const mode = rerun ? "rerun" : "restore";
    const id = [current.id, current.revision, eventSequence, mode].join("/");
    if (pending.current?.id !== id) pending.current = { id, key: crypto.randomUUID() };
    try {
      const result = await replayAgentTask({
        task: current, eventSequence, mode, rootScopeKey: current.rootScopeKey,
        runtime: selection.runtime, preferredRuntimeId: selection.preferredRuntimeId,
        assertSelected: selection.assertSelected, idempotencyKey: pending.current.key, signal: controller.signal,
        onTask(next) {
          if (controller.signal.aborted) return;
          setTask(next);
          setDestination({ taskId: next.id, tab: "trace" });
          setNotice(next.status === "running" ? t("正在分支中重跑", "Rerunning on branch") : "");
        },
      });
      if (controller.signal.aborted) return;
      pending.current = undefined;
      setTask(result);
      setNotice(result.status === "failed" ? t("分支执行失败，查看停止节点了解原因。", "Branch failed. Inspect the stop event.")
        : rerun ? t("已在独立分支执行", "Ran on a separate branch") : t("已恢复到独立分支", "Restored on a new branch"));
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : t("未收到分支回执。", "Branch receipt unavailable."));
    } finally {
      if (dispatch.current === controller) { dispatch.current = undefined; setBusy(false); }
    }
  }

  const career = current && isCareerTask(current) ? current : undefined;
  const canChat = current?.kind === "free_chat" && current.workspaceKey.startsWith("companion:") && current.status === "awaiting_answer";
  async function openSource(restoreSequence?: number) {
    if (!current || !sidebar) return;
    if (career) {
      sidebar.requestTask({ job: career.job, inspect: { id: career.id, key: crypto.randomUUID(), restoreSequence } });
      close();
    } else if (canChat) {
      sidebar.show("conversation", "companion");
      try {
        if (await openReplayConversation(current)) close();
        else setNotice(t("请先回到这条对话所属的简历，并等待当前回复结束。", "Open the source resume and wait for the current response to finish."));
      } catch {
        setNotice(t("暂时无法打开原会话，请刷新任务后再试。", "Refresh the task and try opening this conversation again."));
      }
    }
  }
  const ownerId = captureIdentityLease().ownerId;
  if (!taskId && coveMode === "roundtable" && ownerId) {
    return createPortal(
      <aside
        role="dialog"
        aria-modal="false"
        aria-label={t("3D 多 Agent 工位 · 本地圆桌", "3D Multi-Agent Cove & Roundtable")}
        className="agent-inspector"
        data-view="cove"
        data-wide={standaloneWide}
        data-open={!closing}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            close();
          }
        }}
      >
        <ResizeGrip kind="panel" controls={surfaceId} label={t("调整透视面板宽度", "Resize inspector")} t={t} onCustomize={normalWidth}/>
        <div className="ai-surface" id={surfaceId}>
          <header className="ai-top" style={{ paddingBottom: 12 }}>
            <div className="ai-between">
              <button className="ai-icon" type="button" aria-label={t("返回全部任务", "Back to tasks")} onClick={() => open()}>
                <ArrowLeft size={16} />
              </button>
              <h2>
                <Box size={17} />
                {t("3D 多 Agent 工位", "3D Agent Cove")}
              </h2>
              <span className="ai-runtime">
                {t("V3 自由走动 · 串门交接 · 全息共屏 · 2–6 席本地圆桌", "V3 Walking · Visiting · Shared Hologram · 2–6 Seat Local Roundtable")}
              </span>
              <button
                type="button"
                className="ai-icon ai-expand"
                aria-label={standaloneWide ? t("恢复宽度", "Restore width") : t("展开面板", "Expand panel")}
                title={standaloneWide ? t("恢复宽度", "Restore width") : t("展开面板", "Expand panel")}
                onClick={() => setStandaloneWide(v => !v)}
              >
                {standaloneWide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button type="button" className="ai-icon" aria-label={t("关闭", "Close")} onClick={close}>
                <X size={17} />
              </button>
            </div>
          </header>
          <div className="ai-body" data-tab="cove">
            <CoveRoundtable t={t} owner={ownerId} close={() => open()} />
          </div>
        </div>
      </aside>,
      document.body,
    );
  }
  if (!taskId) return createPortal(<RunIndex open={open} close={close} closing={closing} query={query} change={change}/>, document.body);
  if (!current) return createPortal(<aside id={surfaceId} className="bm-runs-index bm-run-pending" role="dialog" aria-label={t("读取执行记录", "Loading run")}>
    <ResizeGrip kind="panel" controls={surfaceId} label={t("调整透视面板宽度", "Resize inspector")} t={t}/>
    <header>
      <button type="button" className="bm-runs-icon" aria-label={t("返回全部任务", "Back to tasks")} onClick={() => open()}><ArrowLeft size={16}/></button>
      <h2>{t("Agent 透视", "Agent inspector")}</h2><span/>
      <button type="button" className="bm-runs-icon" aria-label={t("关闭", "Close")} onClick={close}><X size={16}/></button>
    </header>
    <div className="bm-run-quiet" role="status"><Activity size={21}/>{issue || t("正在读取执行轨迹…", "Loading run…")}
      {issue && <button type="button" onClick={() => { setIssue(""); retry(value => value + 1); }}>{t("重试", "Retry")}</button>}
    </div>
  </aside>, document.body);

  const selected = sequence ?? current.events.at(-1)?.sequence ?? 0;
  const plan = career ? undefined : agentReplayPlan(current, selected, t);
  const reason = plan?.scope === "unavailable" && current.status !== "running" ? plan.reason : undefined;
  return <AgentInspector key={current.id} task={current} t={t} selected={selected} title={runTitle(current, t)}
    busy={busy} tab={closing ? null : tab} initialCove={Boolean(coveMode)} initialRoundtable={coveMode === "roundtable"}
    onClose={close} onBack={() => open()} notice={issue || notice || [runFailureGuidance(current.status, current.error, t), reason].filter(Boolean).join(" ")}
    runAction={current.status === "running" ? <RunPauseButton task={current} t={t}
      onPaused={next => { setTask(next); setIssue(""); }} onError={setIssue}/> : undefined}
    onParent={current.parentTaskId ? () => open(current.parentTaskId) : undefined}
    onSelect={event => setDestination(old => ({ ...old, sequence: event }))}
    onTab={next => setDestination(old => ({ ...old, tab: next, coveMode: undefined }))}
    onOpenSource={career || canChat ? () => void openSource() : undefined}
    onRequestRestore={career ? event => void openSource(event) : undefined}
    sourceLabel={career ? t("打开岗位任务", "Open job task") : t("打开会话", "Open chat")}
    canBranch={!!current.rootScopeKey && current.status !== "running" && !busy}
    restoreForEvent={career ? undefined : restoreForEvent}
    onBranch={career ? undefined : (event, _note, rerun) => void replay(event, rerun)}/>;
}
