import { useState } from "react";
import { useUiPreferences } from "../lib/ui-preferences";
import { Activity, CheckCircle2, CircleAlert, LoaderCircle, FileText, MessageSquare } from "lucide-react";
import { describeTaskIssue } from "../services/agent-task-transport";
import "./agent-execution-log.css";

const MAX_INITIAL_GROUPS = 40;
const MAX_INITIAL_SUB_ENTRIES = 50;

export type ExecutionEntry = { id: string; at: string; kind: string; label: string; detail?: string; important?: boolean };

const EVENT_LABELS: Record<string, [string, string]> = {
  created: ["已创建任务", "Task created"],
  started: ["开始执行", "Started"],
  model: ["调用模型", "Model request"],
  decision: ["收到模型回复", "Model replied"],
  tool_call: ["调用工具", "Tool call"],
  tool_result: ["工具返回", "Tool result"],
  stopped: ["执行中止", "Stopped"],
  paused: ["已暂停", "Paused"],
  completed: ["执行完成", "Completed"],
  cancelled: ["已取消", "Cancelled"],
  error: ["执行出错", "Error"],
  budget: ["额度记录", "Budget"],
  receipt: ["结果回执", "Receipt"],
};

function localizeEventLabel(label: string, t: (zh: string, en: string) => string): string {
  const mapped = EVENT_LABELS[label];
  if (mapped) return t(mapped[0], mapped[1]);
  if (label === "Bounded execution started.") return t("已核对授权，开始执行", "Bounded execution started");
  if (label === "Runtime, source fingerprint and consent checked before continuing.") {
    return t("已复核模型、来源与授权，继续执行", "Runtime, source and consent checked");
  }
  if (label === "Exact project source granted; no filesystem read, model send or personal claim confirmed.") {
    return t("已授权本机项目范围（暂未读文件或发模型）", "Project source granted (no read or send yet)");
  }
  if (label === "User granted an exact source scope; no source content read or model dispatched.") {
    return t("已授权资料范围（暂未读取或发模型）", "Source scope granted (no read or send yet)");
  }
  const remoteGrantMatch = /^User granted remote source (.+?); no source content read or model dispatched\.$/.exec(label);
  if (remoteGrantMatch) {
    return t(`已授权远端仓库 ${remoteGrantMatch[1]}（暂未拉取）`, `Granted remote source ${remoteGrantMatch[1]}`);
  }
  const projectListEntriesMatch = /^project list: (\d+) entries; returned(.*)$/.exec(label);
  if (projectListEntriesMatch) {
    return t(`浏览项目目录：发现 ${projectListEntriesMatch[1]} 项${projectListEntriesMatch[2]}`, label);
  }
  const projectOpMatch = /^project (\w+): (\d+) evidence records; (\w+)(.*)$/.exec(label);
  if (projectOpMatch) {
    const [, op, count, outcome, rest] = projectOpMatch;
    if (op === "list" && count === "0" && outcome === "returned") {
      return t(`浏览项目目录：已完成（暂未摘录正文证据）${rest}`, label);
    }
    const opName = op === "read" ? "读取文件" : op === "search" ? "搜索代码" : op === "list" ? "浏览目录" : op;
    const statusText = outcome === "returned" ? "已返回" : outcome;
    return t(`${opName}：${count} 段证据（${statusText}）${rest}`, label);
  }
  const modelCallMatch = /^调用 https?:\/\/[^·]+·\s*([^·]+?)\s*·\s*第\s*(\d+)\s*次模型请求(.*)$/.exec(label);
  if (modelCallMatch) {
    const [, model, num, rest] = modelCallMatch;
    const compactRest = (rest ?? "").replace(/（非供应商实报）|\(非供应商实报\)/g, "").trim();
    return t(`第 ${num} 次请求 · ${model}${compactRest ? `（${compactRest.replace(/^·\s*/, "")}）` : ""}`, label);
  }
  return label;
}

function localizeEventDetail(detail: string | undefined, t: (zh: string, en: string) => string): string | undefined {
  if (!detail) return undefined;
  const knownIssue = describeTaskIssue(detail, t);
  if (knownIssue) return `${knownIssue} (${detail})`;
  if (detail === "Conversation and exact context granted; no fabricated JD, model request, tool or record write.") {
    return t("已确认本次授权范围与原文（未附带简历、岗位或额外历史）。", detail);
  }
  if (detail === "Bounded execution started.") {
    return t("已启动受控执行。", detail);
  }
  if (detail === "Conversation reply ready; no tool, resume write or fact adoption executed. Next turn requires explicit user input.") {
    return t("模型已返回答复（未修改简历或写入任何记录）。", detail);
  }
  const sendMatch = /^free_chat send (\d+\/\d+); same root\/runtime\/ledger\.$/.exec(detail);
  if (sendMatch) {
    return t(`已向模型发出第 ${sendMatch[1]} 次调用请求（沿用当前工作区额度）。`, detail);
  }
  return detail;
}
export function groupExecutionEntries(entries: ExecutionEntry[]) {
  const groups: { key: string; entries: ExecutionEntry[] }[] = [];
  for (const entry of entries) {
    const last = groups.at(-1), previous = last?.entries.at(-1);
    if (previous && !entry.important && !previous.important && previous.kind === entry.kind && previous.label === entry.label && previous.detail === entry.detail) last!.entries.push(entry);
    else groups.push({ key: entry.id, entries: [entry] });
  }
  return groups;
}
function GroupedRecordSublist({ entries, t }: { entries: ExecutionEntry[]; t: (zh: string, en: string) => string }) {
  const [showAll, setShowAll] = useState(false);
  const hiddenCount = !showAll && entries.length > MAX_INITIAL_SUB_ENTRIES ? entries.length - MAX_INITIAL_SUB_ENTRIES : 0;
  const visible = hiddenCount > 0 ? entries.slice(-MAX_INITIAL_SUB_ENTRIES) : entries;
  return (
    <ul>
      {hiddenCount > 0 && (
        <li>
          <button type="button" className="agent-execution-more" onClick={() => setShowAll(true)}>
            {t(`展开更早的 ${hiddenCount} 条记录`, `Show ${hiddenCount} earlier records`)}
          </button>
        </li>
      )}
      {visible.map(entry => (
        <li key={entry.id}>
          <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time> {localizeEventLabel(entry.label, t)}
        </li>
      ))}
    </ul>
  );
}

/** Presentation-only aggregation. Original order and every receipt remain expandable. */
export function AgentExecutionLog({ entries, live, running, uncertain, status }: { entries: ExecutionEntry[]; live?: boolean; running?: boolean; uncertain?: boolean; status?: string }) {
  const { t } = useUiPreferences();
  const [showAllGroups, setShowAllGroups] = useState(false);
  if (live) {
    const latest = entries.at(-1);
    const icon = (kind: string) => ["reading", "tool_call", "tool_result"].includes(kind) ? <FileText size={14} /> : ["waiting", "question", "answer"].includes(kind) ? <MessageSquare size={14} /> : ["error", "stopped", "cancelled"].includes(kind) ? <CircleAlert size={14} /> : ["completed", "receipt", "decision"].includes(kind) ? <CheckCircle2 size={14} /> : <Activity size={14} />;
    return <section className="agent-activity" aria-label={t("Agent 执行动态", "Agent activity")} data-running={Boolean(running && !uncertain)}>
      <header><span className="agent-activity-icon">{uncertain ? <CircleAlert size={18} /> : running ? <LoaderCircle className="agent-activity-spinner" size={18} /> : <Activity size={18} />}</span><div><strong>{t("Agent 执行动态", "Agent activity")}</strong><p role="status" aria-live="polite">{uncertain ? t("连接状态待核实 · 请刷新", "Connection unconfirmed · refresh") : status || (running ? t("正在等待执行回执", "Waiting for execution receipts") : t("等待下一步", "Waiting for next step"))}</p></div><span className="agent-activity-count">{entries.length} {t("条回执", "events")}</span></header>
      {latest && <ol>{entries.slice(-3).map(entry => { const label = localizeEventLabel(entry.label, t); const detail = localizeEventDetail(entry.detail, t); return <li key={entry.id} data-latest={entry === latest}><span className="agent-activity-event-icon">{icon(entry.kind)}</span><div><strong>{label}</strong>{detail && <p>{detail}</p>}<time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time></div></li>; })}</ol>}
      {!latest && <p className="agent-activity-empty">{t("尚未收到执行事件。不会显示未经记录的命令或文件操作。", "No execution event has been received. Unrecorded commands or file operations will not be shown.")}</p>}
      {entries.length > 3 && <AgentExecutionLog entries={entries.slice(0, -3)} />}
    </section>;
  }
  if (!entries.length) return null;
  const groups = groupExecutionEntries(entries);
  const hiddenGroups = !showAllGroups && groups.length > MAX_INITIAL_GROUPS ? groups.length - MAX_INITIAL_GROUPS : 0;
  const visibleGroups = hiddenGroups > 0 ? groups.slice(-MAX_INITIAL_GROUPS) : groups;
  return <details className="agent-execution-log"><summary>{t("执行过程", "Execution details")} · {entries.length} {t("条记录", "records")} · {groups.length} {t("组", "groups")}</summary>
    {hiddenGroups > 0 && (
      <button type="button" className="agent-execution-more" onClick={() => setShowAllGroups(true)}>
        {t(`展开更早的 ${hiddenGroups} 组记录`, `Show ${hiddenGroups} earlier groups`)}
      </button>
    )}
    <ol>{visibleGroups.map(group => { const first = group.entries[0]!, last = group.entries.at(-1)!; const label = localizeEventLabel(first.label, t); const detail = localizeEventDetail(first.detail, t); return <li key={group.key} data-important={first.important || undefined}>
      <span>{label}{group.entries.length > 1 && <b> × {group.entries.length}</b>}</span>{detail && <p>{detail}</p>}
      {group.entries.length === 1 ? <time dateTime={first.at}>{new Date(first.at).toLocaleTimeString()}</time> : <details><summary>{new Date(first.at).toLocaleTimeString()}–{new Date(last.at).toLocaleTimeString()} · {t("查看逐条记录", "Show each record")}</summary><GroupedRecordSublist entries={group.entries} t={t} /></details>}
    </li>; })}</ol>
  </details>;
}
