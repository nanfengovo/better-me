import { useState } from "react";
import { projectResume } from "@better-me/core";
import type { CareerCheckpoint, CareerTask } from "@better-me/agent-contracts";
import type { DocumentVersion } from "@better-me/storage";
import type { UiTranslator } from "../lib/ui-preferences";

export function CareerCheckpointHistory({ task, busy, t, onFork, onReadVersion, onOpenParent, onPin }: {
  task: CareerTask;
  busy: boolean;
  t: UiTranslator;
  onFork?: (checkpoint: CareerCheckpoint, note: string) => void;
  onReadVersion?: () => Promise<DocumentVersion | undefined>;
  onOpenParent?: () => void;
  onPin?: (sequence: number, pinned: boolean) => void;
}) {
  const [selected, select] = useState<number>();
  const [note, editNote] = useState("");
  const [version, setVersion] = useState<{ label: string; at: string; fields: { id: string; text: string }[] }>();
  const [versionError, setVersionError] = useState(false);
  const [reading, setReading] = useState(false);
  const checkpoints = task.checkpoints ?? [];
  if (!checkpoints.length && !task.branch) return null;
  const checkpoint = checkpoints.find(node => node.sequence === selected);
  const pinned = checkpoint && task.pinnedCheckpoints?.includes(checkpoint.sequence);
  const labels: Record<CareerCheckpoint["kind"], string> = {
    created: t("建立任务", "Task created"),
    question: t("待核对", "Review requested"),
    answer: t("已确认输入", "Input confirmed"),
    draft: t("草稿就绪", "Draft ready"),
    stopped: t("执行停点", "Run stopped"),
    receipt: t("已保存正式版本", "Version saved"),
  };
  async function readVersion() {
    if (!onReadVersion || reading) return;
    setReading(true);
    setVersionError(false);
    try {
      const match = await onReadVersion();
      const view = match?.document.resumeViews.find(row => row.id === task.resume.id);
      if (!match || !view) {
        setVersion(undefined);
        setVersionError(true);
        return;
      }
      const preview = projectResume(match.document.factBase, view);
      const fields = task.resume.fields.map(({ id, targetRef }) => {
        if (targetRef.kind === "profile_headline") return { id, text: preview.profile.headline ?? "" };
        const claim = preview.experiences.find(row => row.id === targetRef.experienceId)?.claims.find(row => row.id === targetRef.claimId);
        return { id, text: claim?.text ?? "" };
      }).filter(field => field.text);
      setVersion({ label: match.label, at: match.createdAt, fields });
    } catch { setVersion(undefined); setVersionError(true); }
    finally { setReading(false); }
  }
  return <details className="ct-section">
    <summary>{t("任务断点", "Task checkpoints")}</summary>
    {task.branch && <div>
      <p>{t("分支起点", "Forked at")} #{task.branch.checkpointSequence}</p>
      {task.branch.note && <blockquote>{task.branch.note}</blockquote>}
      {onOpenParent && <button type="button" disabled={busy} onClick={onOpenParent}>{t("查看父任务", "Open parent task")}</button>}
    </div>}
    <ol className="ct-history">{checkpoints.map(node => <li key={node.sequence}>
      <button type="button" aria-pressed={selected === node.sequence} disabled={busy} onClick={() => { select(node.sequence); editNote(""); }}>
        #{node.sequence} {labels[node.kind]}
      </button>
    </li>)}</ol>
    {checkpoint && <div>
      <p>{checkpoint.parentSequence === undefined ? t("起始断点", "Initial checkpoint") : `${t("上一个断点", "Previous checkpoint")} #${checkpoint.parentSequence}`}</p>
      {onReadVersion && <button type="button" disabled={reading || busy} onClick={() => void readVersion()}>{t("核对关联历史版本", "Check linked version")}</button>}
      {onPin && <button type="button" disabled={busy} onClick={() => onPin(checkpoint.sequence, !pinned)}>{pinned ? t("解除断点保护", "Unpin checkpoint") : t("保留此断点", "Pin checkpoint")}</button>}
      {version && onReadVersion && <div>
        <p role="status">{version.label} · <time dateTime={version.at}>{new Date(version.at).toLocaleString()}</time></p>
        <ul>{version.fields.map(field => <li key={field.id}>{field.text}</li>)}</ul>
      </div>}
      {versionError && <p role="status">{t("无法读取关联版本，请核对原工作区。", "The linked version is unavailable. Check the original workspace.")}</p>}
      {onFork && <>
        <label>{t("为新分支添加批注", "Instructions for the new branch")}
          <textarea rows={2} maxLength={1200} disabled={busy} value={note} onChange={event => editNote(event.target.value)} />
        </label>
        <button type="button" disabled={busy || !note.trim()} onClick={() => onFork(checkpoint, note.trim())}>
          {t("按批注创建分支", "Fork with instructions")}
        </button>
      </>}
    </div>}
  </details>;
}
