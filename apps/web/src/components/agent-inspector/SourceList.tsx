import { FileText } from "lucide-react";
import type { AgentTask, CareerTask } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";

const excerptLimit = 360;

type Source = Pick<CareerTask["evidence"][number], "label" | "id" | "excerpt" | "pageNumber" | "startLine" | "endLine">;

function authorizedSources(task: AgentTask) {
  const sources = new Map<string, Source>();
  if (task.status === "revoked" || ("sourceHistoryRevoked" in task && task.sourceHistoryRevoked)) return sources;
  if ("evidence" in task) {
    for (const item of task.evidence) if (!item.revokedSource) sources.set(item.id, item);
  } else if (task.kind === "project_understanding") {
    const grants = new Map(task.project.grants.map(grant => [grant.id, grant]));
    for (const item of task.project.evidence) {
      const grant = grants.get(item.grantId);
      if (!grant || grant.revokedAt || grant.purgedAt || item.revokedSource) continue;
      sources.set(item.id, { ...item, label: item.sectionTitle || grant.label });
    }
  }
  return sources;
}

export function SourceList({ ids, task, t }: { ids: string[]; task: AgentTask; t: UiTranslator }) {
  const evidence = authorizedSources(task);
  return <ul className="ai-sources">{[...new Set(ids)].map(id => {
    const item = evidence.get(id);
    if (!item) {
      return <li key={id}>{t("此来源当前不可用", "Source unavailable")}</li>;
    }
    const excerpt = item.excerpt.slice(0, excerptLimit);
    return <li key={id}>
      <details>
        <summary><FileText size={13} aria-hidden="true"/><span>{item.label}</span><code>{item.id.slice(-8)}</code></summary>
        {(item.pageNumber || item.startLine) && <span className="ai-sub">
          {item.pageNumber && t(`第 ${item.pageNumber} 页`, `Page ${item.pageNumber}`)}
          {item.startLine && ` L${item.startLine}${item.endLine ? `–${item.endLine}` : ""}`}
        </span>}
        <blockquote>{excerpt || t("暂无原文摘录", "No excerpt available")}{item.excerpt.length > excerptLimit && "…"}</blockquote>
      </details>
    </li>;
  })}</ul>;
}
