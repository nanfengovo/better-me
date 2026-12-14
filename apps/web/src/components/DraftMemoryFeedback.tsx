import { useEffect, useState } from "react";
import { splitCareerSentences, type CareerTask, type CorrectionMemoryItem, type DraftFeedback } from "@better-me/agent-contracts";
import type { CareerTaskClient } from "../services/career-task-client";
import type { ReviewChoice } from "../lib/career-task-review";
import { useUiPreferences } from "../lib/ui-preferences";

export function DraftMemoryFeedback({ proposed, submit, disabled, draft, onChange }: {
  proposed: string; submit: (action: DraftFeedback["action"], text: string, showError: (message: string) => void) => void; disabled: boolean;
  draft?: ReviewChoice["feedback"]; onChange: (draft: ReviewChoice["feedback"]) => void;
}) {
  const { t } = useUiPreferences();
  const [issue, setIssue] = useState("");
  const [verified, setVerified] = useState<number[]>([]);
  function change(next: ReviewChoice["feedback"]) {
    setIssue("");
    setVerified([]);
    onChange(next);
  }
  if (!draft) return <div className="ct-actions">
    <button type="button" disabled={disabled} onClick={() => change({ mode: "edit" })}>{t("修改建议", "Edit suggestion")}</button>
    <button type="button" disabled={disabled} onClick={() => change({ mode: "reject" })}>{t("驳回", "Reject")}</button>
  </div>;
  const { mode } = draft;
  const editing = mode === "edit";
  const text = draft.text ?? (editing ? proposed : "");
  const before = splitCareerSentences(proposed);
  const edits = editing ? splitCareerSentences(text).filter((line, i) => line !== before[i]) : [];
  const multi = edits.length > 1;
  return <fieldset disabled={disabled}>
    <label>{editing ? t("本人修改后的表述", "My revised wording") : t("驳回理由", "Reason for rejection")}
      <textarea value={text} maxLength={4000} aria-invalid={!!issue} onChange={event => change({ mode, text: event.target.value })} />
    </label>
    {issue && <p className="ct-alert" role="alert">{issue}</p>}
    {multi && <div>
      <strong>{t("逐句确认本人修改", "Verify each revised sentence")}</strong>
      {edits.map((line, index) => <label className="ct-check" key={index}>
        <input type="checkbox" checked={verified.includes(index)} onChange={event => {
          setVerified(event.target.checked ? [...verified, index] : verified.filter(i => i !== index));
        }} />{line}
      </label>)}
    </div>}
    <div className="ct-actions">
      <button type="button" disabled={!text.trim() || (multi && verified.length !== edits.length) || editing && (text.trim() === proposed.trim() || text.length > 4000)}
        onClick={() => submit(mode, text, setIssue)}>{editing ? t("更新待审稿", "Update draft") : t("确认驳回", "Confirm rejection")}</button>
      <button type="button" onClick={() => change(undefined)}>{t("取消", "Cancel")}</button>
    </div>
  </fieldset>;
}

export function CapturedNotes({ task, client }: { task: CareerTask; client: CareerTaskClient }) {
  const { t } = useUiPreferences();
  const [items, setItems] = useState<CorrectionMemoryItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void client.listCorrections?.({ workspaceKey: task.workspaceKey, resumeId: task.resume.id,
      sourceFingerprint: task.resume.sourceFingerprint }, controller.signal).then(rows => {
      if (!controller.signal.aborted) setItems(rows.filter(row => row.sourceTaskId === task.id && row.source && row.origin &&
        (row.status === "pending" || row.status === "active" && row.activation === "direct")));
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [client, task.id, task.workspaceKey, task.resume.id, task.resume.sourceFingerprint, task.revision]);
  async function decide(group: CorrectionMemoryItem[], action: "approve" | "revoke") {
    if (!client.changeCorrection || busy) return;
    setBusy(true); setFailed(false);
    try {
      for (const item of group) {
        const next = await client.changeCorrection({ action, reference: item.reference, consent: true });
        setItems(current => current.map(row => row.reference.id === next.reference.id ? next : row));
      }
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  // An edit can correct several things at once. One receipt undoes only the
  // active checks it produced. Ambiguous candidates stay independently reviewable.
  const receipts = new Map<string, CorrectionMemoryItem[]>();
  for (const item of items) {
    if (item.status !== "active" || item.activation !== "direct") continue;
    const group = receipts.get(item.evidenceId) ?? [];
    group.push(item);
    receipts.set(item.evidenceId, group);
  }
  const labels = { environment: t("执行环境", "Environment"), ownership: t("本人分工", "Contribution"), metric: t("指标口径", "Metrics") };
  return <>
    {[...receipts.entries()].map(([id, group]) => <div key={id} className="ct-actions">
      <span role="status">{t("已记住", "Remembered")} · {group.map(row => labels[row.focus]).join(" · ")}</span>
      <details><summary>{t("查看原话", "View correction")}</summary><p>{group[0]?.source?.quote}</p></details>
      <button type="button" disabled={busy} onClick={() => void decide(group, "revoke")}>{t("撤回", "Undo")}</button>
    </div>)}
    {items.filter(row => row.status === "pending" || row.status === "active" && row.activation !== "direct").map(item => <div className="ct-material-item" key={item.reference.id}>
      <span role="status">{item.status === "active" ? t("已记住", "Remembered") : t("发现可复用的更正", "Suggested memory")} · {labels[item.focus]}</span>
      <p>{item.source?.quote}</p>
      {item.status === "pending" && <button type="button" disabled={busy} onClick={() => void decide([item], "approve")}>{t("记住", "Remember")}</button>}
      <button type="button" disabled={busy} onClick={() => void decide([item], "revoke")}>{item.status === "active" ? t("撤回", "Undo") : t("忽略", "Dismiss")}</button>
    </div>)}
    {failed && <p role="status">{t("请在记忆中心刷新更正记录。", "Refresh corrections in Memory.")}</p>}
  </>;
}
