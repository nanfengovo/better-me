import { useUiPreferences } from "../lib/ui-preferences";
import { Activity, CheckCircle2, CircleAlert, LoaderCircle, FileText, MessageSquare } from "lucide-react";
import "./agent-execution-log.css";

export type ExecutionEntry = { id: string; at: string; kind: string; label: string; detail?: string; important?: boolean };
export function groupExecutionEntries(entries: ExecutionEntry[]) {
  const groups: { key: string; entries: ExecutionEntry[] }[] = [];
  for (const entry of entries) {
    const last = groups.at(-1), previous = last?.entries.at(-1);
    if (previous && !entry.important && !previous.important && previous.kind === entry.kind && previous.label === entry.label && previous.detail === entry.detail) last!.entries.push(entry);
    else groups.push({ key: entry.id, entries: [entry] });
  }
  return groups;
}
/** Presentation-only aggregation. Original order and every receipt remain expandable. */
export function AgentExecutionLog({ entries, live, running, uncertain, status }: { entries: ExecutionEntry[]; live?: boolean; running?: boolean; uncertain?: boolean; status?: string }) {
  const { t } = useUiPreferences();
  if (live) {
    const latest = entries.at(-1);
    const icon = (kind: string) => ["reading", "tool_call", "tool_result"].includes(kind) ? <FileText size={14} /> : ["waiting", "question", "answer"].includes(kind) ? <MessageSquare size={14} /> : ["error", "stopped", "cancelled"].includes(kind) ? <CircleAlert size={14} /> : ["completed", "receipt", "decision"].includes(kind) ? <CheckCircle2 size={14} /> : <Activity size={14} />;
    return <section className="agent-activity" aria-label={t("Agent 执行动态", "Agent activity")} data-running={Boolean(running && !uncertain)}>
      <header><span className="agent-activity-icon">{uncertain ? <CircleAlert size={18} /> : running ? <LoaderCircle className="agent-activity-spinner" size={18} /> : <Activity size={18} />}</span><div><strong>{t("Agent 执行动态", "Agent activity")}</strong><p role="status" aria-live="polite">{uncertain ? t("连接状态待核实 · 请刷新", "Connection unconfirmed · refresh") : status || (running ? t("正在等待执行回执", "Waiting for execution receipts") : t("等待下一步", "Waiting for next step"))}</p></div><span className="agent-activity-count">{entries.length} {t("条回执", "events")}</span></header>
      {latest && <ol>{entries.slice(-3).map(entry => <li key={entry.id} data-latest={entry === latest}><span className="agent-activity-event-icon">{icon(entry.kind)}</span><div><strong>{entry.label}</strong>{entry.detail && <p>{entry.detail}</p>}<time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time></div></li>)}</ol>}
      {!latest && <p className="agent-activity-empty">{t("尚未收到执行事件。不会显示未经记录的命令或文件操作。", "No execution event has been received. Unrecorded commands or file operations will not be shown.")}</p>}
      {entries.length > 3 && <AgentExecutionLog entries={entries} />}
    </section>;
  }
  if (!entries.length) return null;
  const groups = groupExecutionEntries(entries);
  return <details className="agent-execution-log"><summary>{t("执行过程", "Execution details")} · {entries.length} {t("条记录", "records")} · {groups.length} {t("组", "groups")}</summary>
    <ol>{groups.map(group => { const first = group.entries[0]!, last = group.entries.at(-1)!; return <li key={group.key} data-important={first.important || undefined}>
      <span>{first.label}{group.entries.length > 1 && <b> × {group.entries.length}</b>}</span>{first.detail && <p>{first.detail}</p>}
      {group.entries.length === 1 ? <time dateTime={first.at}>{new Date(first.at).toLocaleTimeString()}</time> : <details><summary>{new Date(first.at).toLocaleTimeString()}–{new Date(last.at).toLocaleTimeString()} · {t("查看逐条记录", "Show each record")}</summary><ul>{group.entries.map(entry => <li key={entry.id}><time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time> {entry.label}</li>)}</ul></details>}
    </li>; })}</ol>
  </details>;
}
