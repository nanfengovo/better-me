import { useEffect, useRef, useState } from "react";
import type { CareerTask } from "@better-me/agent-contracts";
import type { CareerTaskClient } from "../services/career-task-client";
import { useUiPreferences } from "../lib/ui-preferences";

export function WritingMemoryHint({ task, fieldId, client }: {
  task: CareerTask;
  fieldId: string;
  client?: CareerTaskClient;
}) {
  const { t } = useUiPreferences();
  const row = task.memoryMount?.fields.find(item => item.fieldId === fieldId);
  const target = task.resume.fields.find(item => item.id === fieldId)?.targetRef;
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const ref = row?.highlight;
  useEffect(() => {
    setText("");
    setLoading(false);
    return () => controller.current?.abort();
  }, [client, task.id, task.revision, ref?.id, ref?.revision]);
  if (!row || target?.kind !== "claim_text") return null;

  async function inspect() {
    if (text) {
      setText("");
      return;
    }
    if (!ref || !client?.projectMemory || target?.kind !== "claim_text") return;
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    try {
      const [item] = await client.projectMemory({ action: "highlight", reference: ref, workspaceKey: task.workspaceKey,
        resumeId: task.resume.id, projectId: target.experienceId }, request.signal);
      if (!request.signal.aborted) setText(item?.highlight ?? t("原始依据已变化，请重新核对。", "Recheck the changed source."));
    } catch {
      if (!request.signal.aborted) setText(t("未能核对项目依据，请稍后重试。", "Source unavailable. Try again later."));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  return <>
    {row.reusedOwnership && <p className="ct-muted">{t("已沿用你确认过的分工，仅润色原有内容。", "Using your confirmed role for a wording-only edit.")}</p>}
    {row.reviewHint && <p className="ct-memory-drift">{t("这段经历有两条记录需要对照，请核对分工或测量条件。", "Check the scope or measurement conditions against both records.")}</p>}
    {ref && client?.projectMemory && <div className="ct-muted">
      <button type="button" className="ct-inline-btn" disabled={loading} aria-expanded={!!text} onClick={() => void inspect()}>
        {loading ? t("正在核对来源", "Checking source") : text ? t("收起技术亮点", "Hide project detail") : t("查看项目技术亮点", "Review a project highlight")}
      </button>
      {text && <p role="status">{text} <small>#{ref.id.slice(0, 8)} · {t("仅作项目背景，个人贡献需另行确认。", "Project context only. Confirm your own contribution separately.")}</small></p>}
    </div>}
  </>;
}
