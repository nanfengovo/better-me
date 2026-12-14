import { useEffect, useRef, useState } from "react";
import { isProjectMemoryFieldScope, type ProjectMemoryCommand, type ProjectMemoryItem, type ResumeProposalTarget,
  type TaskMemoryReference, type TaskMemoryScope, type UnderstandingSession } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { defaultCareerTaskClient, type CareerTaskClient } from "../services/career-task-client";

type Handoff = Pick<TaskMemoryScope, "workspaceKey" | "resumeId"> & {
  fields: { id: string; targetRef: ResumeProposalTarget }[];
  selected?: TaskMemoryReference;
  onSelect: (reference?: TaskMemoryReference, fieldId?: string) => void;
};

export function ProjectMemoryPanel({ session, client = defaultCareerTaskClient, handoff, disabled = false }: {
  session?: UnderstandingSession; client?: CareerTaskClient; handoff?: Handoff; disabled?: boolean;
}) {
  const { t } = useUiPreferences();
  const [records, setRecords] = useState<ProjectMemoryItem[]>([]);
  const [results, setResults] = useState<ProjectMemoryItem[]>();
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const [evidenceId, setEvidenceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const lease = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => lease.current?.abort(), []);
  const handoffField = (item: ProjectMemoryItem) => handoff?.fields.find(field => isProjectMemoryFieldScope(item.scope, handoff, field.targetRef));
  const projects = [...new Map(records.filter(item => item.status === "active" && (!handoff || handoffField(item))).map(item => [
    JSON.stringify(item.scope), { scope: item.scope, label: item.label },
  ])).entries()];
  const scope = session ? { workspaceKey: session.workspaceKey, projectKey: session.projectKey }
    : projects.find(([id]) => id === project)?.[1].scope;
  const excerpts = session?.evidence.filter(item => item.grantId !== "conversation" && !item.revokedSource
    && session.grants.some(grant => grant.id === item.grantId && !grant.revokedAt)) ?? [];

  async function perform(command?: ProjectMemoryCommand) {
    if (lease.current || !client.projectMemory) return;
    const controller = new AbortController();
    lease.current = controller;
    setBusy(true);
    setResults(undefined);
    setStatus("");
    try {
      const rows = await client.projectMemory(command, controller.signal);
      if (controller.signal.aborted) return;
      if (command?.action === "search") setResults(rows);
      else if (!command) setRecords(rows);
      else {
        setRecords(previous => [...rows, ...previous.filter(old => rows.every(row => row.reference.id !== old.reference.id))]);
        setStatus(command.action === "save" ? t("项目证据引用已保存。", "Project evidence reference saved.") : t("已撤回。", "Revoked."));
      }
    } catch {
      if (!controller.signal.aborted) setStatus(t("操作未确认，请刷新项目与来源。", "The operation could not be confirmed. Refresh the project and its sources."));
    } finally {
      lease.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (!client.projectMemory) return null;
  return <details className="ct-material-item">
    <summary>{handoff ? t("用项目记忆核对经历", "Check experience with project memory") : t("项目记忆", "Project memory")}</summary>
    <fieldset disabled={busy || disabled}>
      <legend>{t("按项目查找已保存的证据", "Find saved evidence by project")}</legend>
      {session?.phase === "confirmed" && excerpts.length > 0 && <>
        <label>{t("从已确认的项目选取证据", "Choose evidence from the confirmed project")}
          <select value={evidenceId} onChange={event => setEvidenceId(event.target.value)}>
            <option value="">{t("选择原文", "Select source text")}</option>
            {excerpts.map(item => <option key={item.id} value={item.id}>{item.path} · {item.startLine}–{item.endLine}</option>)}
          </select>
        </label>
        {excerpts.find(item => item.id === evidenceId) && <blockquote>{excerpts.find(item => item.id === evidenceId)?.excerpt}</blockquote>}
        <button type="button" disabled={!excerpts.some(item => item.id === evidenceId)} onClick={() => void perform({
          action: "save", sourceTaskId: session.id, expectedRevision: session.revision, evidenceId, consent: true,
        })}>{t("保存证据引用", "Save evidence reference")}</button>
      </>}
      {!session && <>
        <button type="button" onClick={() => void perform()}>{handoff ? t("查找所选经历的项目记忆", "Find project memory for selected fields") : t("读取项目目录", "Load saved projects")}</button>
        <label>{t("项目范围", "Project scope")}<select value={project} onChange={event => { setProject(event.target.value); setResults(undefined); }}>
          <option value="">{t("选择项目", "Choose a project")}</option>
          {projects.map(([id, item]) => <option key={id} value={id}>{item.label} · {item.scope.projectKey}</option>)}
        </select></label>
      </>}
      <label>{t("查找项目证据", "Find project evidence")}
        <input value={query} maxLength={300} onChange={event => setQuery(event.target.value)} />
      </label>
      <button type="button" disabled={!scope} onClick={() => { if (scope) void perform({ action: "search", scope, query }); }}>
        {t("核对并读取原文", "Verify and read original text")}
      </button>
      {status && <p role="status">{status}</p>}
      {handoff && records.length > 0 && projects.length === 0 && <p>{t("所选字段暂无同一简历版本的项目记忆。", "No project memory for the selected fields in this résumé edition.")}</p>}
      {results && !results.length && <p role="status">{t("当前没有可回读的证据。", "No currently readable evidence.")}</p>}
      {results?.some(item => item.drift) && <p className="ct-memory-drift" role="status">{t("原文已变化或暂时无法核对，请回到项目理解更新依据。", "A source changed or could not be checked. Review it in the project.")}</p>}
      {results?.map(item => item.source && <article className="ct-diff" key={item.reference.id}>
        <strong>{item.source.path} · {item.source.startLine}–{item.source.endLine}</strong>
        <blockquote>{item.source.excerpt}</blockquote>
        {handoff ? <label className="ct-check"><input type="checkbox" checked={handoff.selected?.id === item.reference.id &&
          handoff.selected.revision === item.reference.revision} onChange={event => handoff.onSelect(event.target.checked ? item.reference : undefined, handoffField(item)?.id)} />
          {t("本次用来核对本人贡献", "Use to check my contribution for this task")}</label>
          : <button type="button" onClick={() => void perform({ action: "revoke", reference: item.reference, consent: true })}>{t("撤回引用", "Revoke reference")}</button>}
      </article>)}
      {!results && !session && !handoff && scope && records.filter(item => item.status === "active" &&
        item.scope.workspaceKey === scope.workspaceKey && item.scope.projectKey === scope.projectKey).map(item =>
          <article className="ct-diff" key={item.reference.id}>
            <span>{item.label} · {new Date(item.updatedAt).toLocaleString()}</span>
            <button type="button" onClick={() => void perform({ action: "revoke", reference: item.reference, consent: true })}>{t("撤回引用", "Revoke reference")}</button>
          </article>)}
    </fieldset>
  </details>;
}
