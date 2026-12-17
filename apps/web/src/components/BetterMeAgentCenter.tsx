import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Box, Brain } from "lucide-react";
import { CoveLauncher, inspectAgent, MemoryNebulaLauncher, RunLauncher } from "./agent-runs/RunLauncher";
import type { LlmConfig } from "@better-me/core";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { useUiPreferences } from "../lib/ui-preferences";
import { ChatGptAgentControls } from "./ChatGptAgentControls";
import { defaultChatGptClient, type ChatGptClient } from "../services/chatgpt-client";
import { sidebarFailureGuidance } from "../lib/betterme-agent/failure-recovery";
import type { AgentOrigin, AgentTask } from "../lib/betterme-agent/storage";
import "./betterme-agent-center.css";
import { AgentSurface, useAgentSidebar } from "./AgentSidebar";
import { agentStorageIssue } from "../lib/betterme-agent/storage-issue";
import { AgentBackupControls } from "./AgentBackupControls";
import { openProjectSource } from "../lib/agent-navigation";
import { CareerCapabilityTask } from "./CareerCapabilityTask";
import { AgentBaseControls } from "./AgentBaseControls";
import { useAgentRouting } from "../lib/agent-routing";
import {
  formatAntigravitySelectionLabel,
  formatNativeSelectionLabel,
} from "../lib/agent-task-runtime";
import { AgentTaskLedger } from "./AgentTaskLedger";
import { useConfirmOrFallback } from "./ConfirmationDialog";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { emitShellEvent } from "../lib/shell-bus";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { defaultCareerTaskClient } from "../services/career-task-client";
import { CorrectionMemoryPanel } from "./CorrectionMemoryPanel";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { MemoryMaintenancePanel } from "./MemoryMaintenancePanel";
import { MemorySkillPanel } from "./MemorySkillPanel";

const taskClock = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
const origins: Record<AgentOrigin, string> = { writing: "简历伴写", companion: "Agent 伴侣", growth: "职业成长", understanding: "项目理解" };
const statuses: Record<AgentTask["status"], string> = { running: "运行中", waiting: "等待你参与", completed: "已完成", failed: "本轮失败", cancelled: "已停止", interrupted: "已中断 · 待核对" };
export function AgentContinuityButton({ compact = false }: { compact?: boolean } = {}) {
  const { agent, snapshot } = useBetterMeAgent();
  const sidebar = useAgentSidebar();
  if (!agent || !snapshot) return null;
  const running = snapshot.data.tasks.filter(task => task.status === "running").length;
  const label = `BetterMe Agent${running ? ` · ${running} 项运行中` : " · 记忆与进度"}`;
  return <button type="button" className="betterme-agent-entry" aria-label={label} title={compact ? label : undefined} onClick={() => sidebar ? sidebar.show("memory") : agent.setCenterOpen(true)}>{compact ? running ? `${running} 项运行中` : "记忆与进度" : label}</button>;
}
export function AgentMemoryConsent({ scope, checked, onChange }: { scope: "writing" | "companion" | "growth"; checked: boolean; onChange: (value: boolean) => void }) {
  const { snapshot } = useBetterMeAgent();
  const sidebar = useAgentSidebar();
  const { t } = useUiPreferences();
  if (!snapshot) return null;
  const count = snapshot.data.memories.filter(memory => memory.valid && memory.shared).length;
  const available = count || snapshot.data.goal || snapshot.data.tracking && snapshot.data.events.length;
  if (sidebar && scope !== "growth") {
    const label = scope === "writing"
      ? t("使用共享资料（仅简历伴写）", "Use shared context in writing only")
      : t("使用共享资料（仅自由对话）", "Use shared context in free chat only");
    return (
      <label className="betterme-agent-consent agent-memory-access">
        <input type="checkbox" checked={checked} disabled={!available && !checked} onChange={event => onChange(event.target.checked)} />
        <strong>{label}</strong>
        <span>
          {available
            ? t(`开启期间可使用共享共识（${count} 项）、统一目标和已跟踪的近期事件。不授权读取本机文件，也不确认个人贡献。`,
                `While on, includes shared notes (${count}), the shared goal and recent tracked events. Grants no file access and does not confirm personal contributions.`)
            : t("暂无可共享的共识、目标或近期事件。", "No shared notes, goals or recent events are available.")}
        </span>
      </label>
    );
  }
  const scopeLabel = scope === "writing" ? "仅简历伴写" : scope === "companion" ? "仅自由对话" : "仅职业成长";
  return <label className="betterme-agent-consent"><input type="checkbox" checked={checked} disabled={!available} onChange={event => onChange(event.target.checked)} />{scopeLabel}：使用已共享共识与成长上下文（{count} 个项目）<span>只影响此入口，其他入口需单独勾选。包含统一目标和已开启跟踪的近期事件；不授权读取本机文件，也不确认个人贡献。</span></label>;
}
export function AgentModelControls({ config, disabled, client = defaultChatGptClient, editable = false }: { config: LlmConfig; disabled?: boolean; client?: ChatGptClient; editable?: boolean }) {
  const { agent, snapshot } = useBetterMeAgent();
  const routing = useAgentRouting();
  const sidebar = useAgentSidebar();
  if (!agent || !snapshot) return null;
  if (!editable) return <span className="agent-model-summary">{routing?.enabled ? "使用统一 Agent 策略" : snapshot.data.selection.kind === "chatgpt" ? "使用已选 ChatGPT" : snapshot.data.selection.kind === "antigravity" ? formatAntigravitySelectionLabel(snapshot.data.selection.model, snapshot.data.selection.effort) : snapshot.data.selection.kind === "native" ? formatNativeSelectionLabel(snapshot.data.selection) : config.model || "推理尚未配置"}</span>;
  const { selection } = snapshot.data;
  const directSource = selection.kind === "native"
    ? { nativeLabel: formatNativeSelectionLabel(selection) }
    : selection.kind === "antigravity"
      ? { nativeLabel: formatAntigravitySelectionLabel(selection.model, selection.effort) }
      : selection.kind;
  return (
    <div className="betterme-agent-model">
      <AgentBaseControls
        legacy={directSource}
        model={config.model}
        chatGptModel={selection.model}
        inSettings={Boolean(sidebar)}
        active={sidebar?.toolsSettingsActive}
        client={sidebar?.understandingClient}
        disabled={!snapshot.ready || Boolean(snapshot.error) || (!routing?.policy && disabled)}
        onLegacy={kind => agent.setSelection({ kind, profileId: "", model: "" })}
      />
      {!routing?.enabled && selection.kind === "chatgpt" && (
        <ChatGptAgentControls
          context={sidebar ? "settings" : "setup"}
          active={sidebar?.toolsSettingsActive}
          value={selection}
          onChange={choice => agent.setSelection({ kind: "chatgpt", ...choice })}
          onReady={agent.setChatGptReady}
          client={client}
          disabled={disabled}
        />
      )}
    </div>
  );
}
export function BetterMeAgentCenter({ onNavigate }: { onNavigate: (origin: AgentOrigin) => void }) {
  const { agent, snapshot } = useBetterMeAgent();
  const confirmAction = useConfirmOrFallback();
  const sidebar = useAgentSidebar();
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const staticPreview = isStaticPublicPreview();
  const shown = sidebar ? sidebar.open && sidebar.tab === "memory" : snapshot?.centerOpen;
  const [tab, setTab] = useState<"tasks" | "memory" | "history" | "growth">("tasks");
  const [query, setQuery] = useState(""), [limit, setLimit] = useState(30), [tick, setTick] = useState(Date.now());
  const [goalDraft, setGoalDraft] = useState("");
  const [error, setError] = useState("");
  const [recovering, setRecovering] = useState(false);
  const goalEdited = useRef(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sidebar || !snapshot?.centerOpen) return;
    const trigger = document.activeElement;
    close.current?.focus();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, [snapshot?.centerOpen, sidebar]);
  useEffect(() => { if (!goalEdited.current) setGoalDraft(snapshot?.data.goal ?? ""); }, [snapshot?.data.goal]);
  useEffect(() => { if (!shown) return; setTick(Date.now()); const timer = setInterval(() => setTick(Date.now()), 1000); return () => clearInterval(timer); }, [shown]);
  useEffect(() => {
    const win = typeof window !== "undefined" ? (window as Window & { __bettermeOpenTaskLedgerAt?: number }) : undefined;
    const requestedAt = win?.__bettermeOpenTaskLedgerAt;
    if (shown && typeof requestedAt === "number" && Date.now() - requestedAt < 2500) setTab("tasks");
    const onOpenLedger = () => setTab("tasks");
    win?.addEventListener("betterme:open-task-ledger", onOpenLedger);
    return () => { win?.removeEventListener("betterme:open-task-ledger", onOpenLedger); };
  }, [shown]);
  if (!agent || !snapshot || !sidebar && !snapshot.centerOpen) return null;
  const perform = (action: () => void | Promise<void>) => { setError(""); try { void Promise.resolve(action()).catch(failure => setError(agentStorageIssue(failure).message)); } catch (failure) { setError(agentStorageIssue(failure).message); } };
  const issue = snapshot.storageIssue ?? (snapshot.error ? agentStorageIssue(new Error(snapshot.error)) : undefined);
  const recover = async () => { setError(""); setRecovering(true); try { await agent.recoverStorage(); } catch { /* The kernel publishes a classified storage issue. */ } finally { setRecovering(false); } };
  const navigate = (origin: AgentOrigin, targetKey?: string) => { agent.setCenterOpen(false); if (origin !== "growth") sidebar?.show("conversation", origin === "companion" ? "companion" : "writing"); onNavigate(origin); if (targetKey) openProjectSource(targetKey); };
  const messages = snapshot.data.messages.filter(message => !query || message.text.toLowerCase().includes(query.toLowerCase()));
  const exportRecords = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot.data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "betterme-agent-history.json"; link.click(); URL.revokeObjectURL(url);
  };
  return <AgentSurface name="memory"><aside className="betterme-agent-center no-print" role={sidebar ? undefined : "dialog"} aria-label="BetterMe Agent 记忆与进度" onKeyDown={event => { if (!sidebar && event.key === "Escape") agent.setCenterOpen(false); }}>
    <header><div><small>BETTERME / 同一位职业伙伴</small><h2>记忆、对话与进行中的事</h2></div><button ref={close} type="button" aria-label="收起统一 Agent 面板" onClick={() => agent.setCenterOpen(false)}>收起</button></header>
    <p className="betterme-agent-save" data-state={!snapshot.ready || snapshot.saving ? "saving" : snapshot.error ? "error" : "saved"} role="status"><span aria-hidden="true" className="betterme-agent-save-dot" />{!snapshot.ready ? "正在读取本地记录…" : snapshot.saving ? "正在保存 Agent 记录…" : snapshot.error ? "Agent 记录未同步 · 本页内容保留" : snapshot.data.ownerId ? "记录保存在当前账号 · 本机 Agent Host" : "记录保存在当前浏览器"}</p>
    {(issue || error) && <section className="agent-storage-alert" role="alert"><strong>{issue?.title ?? "本次操作未完成"}</strong><p>{issue?.message ?? error}</p><div className="agent-storage-actions">
      {issue?.retryable && <button type="button" disabled={recovering || snapshot.saving} onClick={() => void recover()}>{recovering ? "正在恢复…" : "重连并重试保存"}</button>}
      <button type="button" onClick={exportRecords}>下载本页记录</button>
      <details><summary>其他恢复方式</summary><p>重新读取会用已保存记录替换本页 Agent 状态，并停止本页请求。请先下载备份；不会重发模型请求。</p><button type="button" disabled={recovering || snapshot.saving} onClick={() => { void (async () => { if (await confirmAction("已下载需要保留的本页记录？重新读取会停止本页请求，并载入已保存记录；不会自动重发。", { title: "重新读取已保存记录", confirmLabel: "重新读取" })) perform(() => agent.reload()); })(); }}>重新读取已保存记录</button></details>
    </div></section>}
    <nav aria-label="统一 Agent 视图">{([['tasks', '任务'], ['memory', '共识记忆'], ['history', '对话历史'], ['growth', '持续成长']] as const).map(([id, label]) => <button type="button" key={id} data-agent-guide={id === "tasks" ? "agent-tasks" : undefined} aria-pressed={tab === id} onClick={() => { setTab(id); setLimit(30); }}>{label}</button>)}</nav>
    <div className="betterme-agent-center-body">
      <AgentBackupControls onExport={exportRecords} />
      {shown && tab === "tasks" && <div className="betterme-agent-quick-launchers"><RunLauncher placement="side"/><CoveLauncher placement="side"/><MemoryNebulaLauncher placement="side"/></div>}
      {shown&&tab === "tasks"&&<AgentTaskLedger key={agent.workspaceKey} rootScopeKey={agent.workspaceKey}/>}
      {tab === "tasks" && <CareerCapabilityTask />}
      {tab === "tasks" && <><p className="betterme-agent-task-hint">收起或切页，任务继续。关闭或刷新后请手动核对恢复，不会自动重发计费。</p>{!snapshot.data.tasks.length && <div className="betterme-agent-empty"><strong>还没有进行中的事</strong><p>从简历伴写、自由对话或职业成长开始，任务会保留在这里。</p></div>}<div className="betterme-agent-task-list" aria-label="Agent 任务记录">{[...snapshot.data.tasks].reverse().map(task => {
        const recovery = sidebarFailureGuidance(task);
        return <article className="betterme-agent-task-card" key={task.id}>
        <div className="betterme-agent-task-heading"><strong>{task.label}</strong><span className="betterme-agent-task-status" data-status={task.status} role="status">{statuses[task.status]}</span></div>
        <small className="betterme-agent-task-meta">{origins[task.origin]} · {task.destination}{recovery && Number.isFinite(Date.parse(task.updatedAt)) && <> · <time dateTime={task.updatedAt}>{taskClock.format(Date.parse(task.updatedAt))}</time></>}</small>
        {task.status === "running" && <p className="betterme-agent-task-elapsed">已等待 {Math.max(0, Math.floor((tick - Date.parse(task.at)) / 1000))} 秒</p>}
        {recovery ? <div className="betterme-agent-task-recovery">
          <p className="betterme-agent-task-detail">{recovery.reason}</p>
          <small>{recovery.next}</small>
        </div> : task.detail && <p className="betterme-agent-task-detail">{task.detail}</p>}
        {task.status === "running" && tick - Date.parse(task.updatedAt) > 30000 && <p className="betterme-agent-task-stale">暂未收到新进度，尚不能据此认定失败。可以回到来源查看或停止。</p>}
        <div className="betterme-agent-task-actions"><button type="button" onClick={() => navigate(task.origin, task.targetKey ?? task.remote?.targetKey)}>{recovery && task.origin === "writing" ? "去简历伴写核对" : "回到来源"} <span aria-hidden="true">↗</span></button>{recovery && task.failure?.hostTaskId && <button type="button" onClick={() => inspectAgent({ taskId: task.failure!.hostTaskId, tab: "trace" })}>查看这次执行轨迹</button>}{task.status === "running" && !task.remote && <button type="button" onClick={() => perform(() => agent.stop(task.id))}>停止本轮</button>}</div>
      </article>; })}</div></>}
      {tab === "memory" && <>
        <div className="betterme-agent-memory-hub" aria-label="记忆与多 Agent 可视化入口">
          <button type="button" className="betterme-agent-hub-btn is-nebula" onClick={() => emitShellEvent("betterme:open-memory-network")}>
            <Brain size={16} />
            <span>
              <strong>记忆星云 · 四臂召回与连回原文</strong>
              <small>零依赖本地 RRF 融合 · 遗忘衰减曲线 · 5KB 前缀装配</small>
            </span>
          </button>
          <button type="button" className="betterme-agent-hub-btn is-cove" onClick={() => inspectAgent({ coveMode: "roundtable" })}>
            <Box size={16} />
            <span>
              <strong>3D 多 Agent 工位 · 本地圆桌</strong>
              <small>漫游串门 · 全息共屏 · 2–6 席独立模型圆桌讨论</small>
            </span>
          </button>
        </div>
        {shown && !staticPreview && <div className="betterme-agent-v8-panels">
          <CorrectionMemoryPanel key={identity} client={defaultCareerTaskClient} disabled={false} />
          <ProjectMemoryPanel key={`project:${identity}`} />
          <MemoryMaintenancePanel key={`maintenance:${identity}`} />
          <MemorySkillPanel key={`skill:${identity}`} />
        </div>}
        <h3 className="betterme-agent-section-head">已确认项目共同理解</h3>
        <p>只收录你确认的项目共同理解。跨入口共享需另行开启，每次使用仍会核对源会话和授权；不自动记成个人功劳。</p>{!snapshot.data.memories.length && <p>请先在简历伴写里完成“先对齐项目理解”。</p>}{snapshot.data.memories.map(memory => <article key={memory.id}><strong>{memory.label} · 版本 {memory.revision}</strong><details className="agent-memory-summary"><summary>查看已确认的项目理解</summary><p>{memory.summary}</p></details><p>{memory.valid ? "共同理解已确认 · 不是个人贡献证明" : memory.reason || "需要重新确认"}</p><label><input type="checkbox" checked={memory.shared} disabled={!memory.valid || Boolean(snapshot.error)} onChange={event => perform(() => agent.shareMemory(memory.id, event.target.checked))} />允许伴写、伴侣和职业成长在我逐次授权后复用</label><button type="button" onClick={() => navigate("understanding", memory.targetKey)}>{memory.valid ? "继续认领贡献与旁批" : "回到原文重新核对"}</button></article>)}</>}
      {tab === "history" && <><label>搜索全部文本历史<input value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }} /></label><p>共 {messages.length} 条；历史不会因发送窗口只取近期内容而删除。图片不存入这里；其他入口的历史不会自动发送给模型。</p>{messages.slice(-limit).map(message => <article key={message.id}><small>{origins[message.origin]} · {message.role === "user" ? "你" : message.role === "assistant" ? "Agent" : "事件"} · {new Date(message.at).toLocaleString()}</small><p className="betterme-agent-history-text">{message.text}</p></article>)}{messages.length > limit && <button type="button" onClick={() => setLimit(value => value + 30)}>显示更早 30 条</button>}</>}
      {tab === "growth" && <><label>统一成长目标<textarea rows={3} value={goalDraft} maxLength={4000} onChange={event => { goalEdited.current = true; setGoalDraft(event.target.value); }} /></label><button type="button" disabled={!snapshot.ready || Boolean(snapshot.error)} onClick={() => perform(() => agent.setGoal(goalDraft))}>确认目标（不替换已有计划）</button><label><input type="checkbox" checked={snapshot.data.tracking} disabled={!snapshot.ready || Boolean(snapshot.error)} onChange={event => perform(() => agent.setTracking(event.target.checked))} />跟踪此后在 BetterMe 中确认的成长事件</label><p>只跟踪项目共识、你采用的表达、学习方案和提交；不监视其他应用或业务目录，不自动请求模型、不认证能力。</p>{[...snapshot.data.events].reverse().map(event => <article key={event.id}><small>{new Date(event.at).toLocaleString()} · {origins[event.origin]}</small><p>{event.label}</p><p>{event.kind === "consensus" ? "下一步：补充本人动作与可核对结果，再用于经历表达。" : event.kind === "evidence" ? "下一步：按原验收条件复盘证据，决定是否调整计划；提交不等于掌握。" : event.kind === "plan-adopted" ? "下一步：按方案提交可读证据；仍由你自查成果。" : "这是一项真实操作记录，不是模型能力认证。"}</p></article>)}<button type="button" onClick={() => navigate("growth")}>结合已授权共识进行规划</button></>}
    </div><footer><button type="button" onClick={exportRecords}>下载 Agent 记录</button><span>失败即停止，不自动切换付费 API</span></footer>
  </aside></AgentSurface>;
}
