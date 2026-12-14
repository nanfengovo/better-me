import { useEffect, useRef, useState } from "react";
import { CorrectionFocus, type CareerTask, type CorrectionMemoryCommand, type CorrectionMemoryItem,
  type TaskMemoryReference, type TaskMemoryScope } from "@better-me/agent-contracts";
import { writingTargetKey } from "../lib/resume-copilot";
import type { CareerTaskClient } from "../services/career-task-client";
import { useUiPreferences } from "../lib/ui-preferences";

type Props = {
  scope?: TaskMemoryScope;
  client: CareerTaskClient;
  task?: CareerTask;
  selected?: TaskMemoryReference;
  fields?: CareerTask["resume"]["fields"];
  onSelect?: (reference: TaskMemoryReference | undefined, carryFieldId?: string) => void;
  disabled: boolean;
};

export function CorrectionMemoryPanel({ scope, client, task, selected, fields, onSelect, disabled }: Props) {
  const { t } = useUiPreferences();
  const [items, setItems] = useState<CorrectionMemoryItem[]>();
  const [answer, setAnswer] = useState("");
  const [focus, setFocus] = useState<CorrectionMemoryItem["focus"]>("environment");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  const labels = {
    environment: t("执行环境", "Execution environment"),
    ownership: t("本人分工", "Personal contribution"),
    metric: t("指标口径", "Metric definition"),
  };
  const answers = task?.evidence.filter(item => item.kind === "user_statement" && item.sourceId.startsWith("answer:")
    && !item.revokedSource) ?? [];

  async function perform(command?: CorrectionMemoryCommand) {
    if (!client.listCorrections || !client.changeCorrection || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setWorking(true);
    setError(false);
    if (command?.action === "revoke" && selected?.id === command.reference.id) onSelect?.(undefined);
    try {
      if (command) await client.changeCorrection(command, controller.signal);
      const current = await client.listCorrections(scope, controller.signal);
      if (!controller.signal.aborted) {
        setItems(current);
        if (selected && items?.some(item => item.reference.id === selected.id)
          && !current.some(item => item.status === "active" && item.source
          && item.reference.id === selected.id && item.reference.revision === selected.revision)) onSelect?.(undefined);
      }
    } catch {
      if (!controller.signal.aborted) {
        setItems(undefined);
        setError(true);
      }
    } finally {
      if (active.current === controller) active.current = undefined;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  if (!client.listCorrections || !client.changeCorrection) return null;
  return <details className="ct-material-item">
    <summary>{t("更正记忆", "Correction memory")}</summary>
    <fieldset disabled={disabled || working}>
      <legend>{t("重新核对上次更正的要点", "Recheck a point corrected previously")}</legend>
      {task && answers.length > 0 && <>
        <label>{t("本轮已确认的回答", "Answer confirmed in this task")}
          <select value={answer} onChange={event => setAnswer(event.target.value)}>
            <option value="">{t("选择一项回答", "Select an answer")}</option>
            {answers.map(item => <option key={item.id} value={item.id}>{item.excerpt}</option>)}
          </select>
        </label>
        <label>{t("未来需要核对", "What to recheck next time")}
          <select value={focus} onChange={event => setFocus(CorrectionFocus.parse(event.target.value))}>
            {CorrectionFocus.options.map(option => <option key={option} value={option}>{labels[option]}</option>)}
          </select>
        </label>
        <button type="button" disabled={!answers.some(item => item.id === answer)} onClick={() => void perform({
          action: "prepare", sourceTaskId: task.id, expectedRevision: task.revision, evidenceId: answer, focus,
        })}>{t("准备更正记忆", "Prepare correction memory")}</button>
      </>}
      <button type="button" onClick={() => void perform()}>
        {scope ? t("读取当前简历的更正记忆", "Load correction memory for this resume") : t("读取更正记忆", "Load correction memory")}
      </button>
      {working && <p role="status">{t("正在核对记忆…", "Checking memory…")}</p>}
      {error && <p role="alert">{t("更正记忆未能确认。请刷新任务和记忆，核对回答、来源和剩余空间。",
        "Correction memory could not be confirmed. Refresh the task and memory, then check the answer, source, and available space.")}</p>}
      {items && items.length === 0 && <p>{t("当前原稿暂无更正记忆。", "This source has no correction memory yet.")}</p>}
      {items?.map(item => {
        const target = item.source?.target;
        const field = target && (fields?.find(candidate => writingTargetKey(candidate.targetRef) === writingTargetKey(target)) ??
          fields?.find(candidate => target.kind === "claim_text" && candidate.targetRef.kind === "claim_text" &&
            candidate.targetRef.experienceId === target.experienceId && candidate.targetRef.claimId === target.claimId));
        const changed = field && target?.kind === "profile_headline" && field.originalText !== item.source?.field;
        const picked = selected?.id === item.reference.id && selected?.revision === item.reference.revision;
        return <div className="ct-diff" key={item.reference.id}>
        <strong>{labels[item.focus]} · {item.status === "pending" ? t("待审阅", "Pending review") : item.status === "revoked"
          ? t("已撤回", "Revoked") : item.activation === "direct" ? t("已从审阅中记住", "Remembered from review") : t("已启用", "Active")}</strong>
        {item.updatedAt && <p>{new Date(item.updatedAt).toLocaleString()} · {item.scope?.sourceFingerprint.slice(0, 10)}</p>}
        {item.source ? <>
          <p>{t("原句", "Source text")} · {item.source.field}</p>
          {item.source.previousProposal && <details><summary>{t("查看修改前的建议", "View previous suggestion")}</summary>
            <p>{item.source.previousProposal}</p>
          </details>}
          <blockquote>{item.source.quote}</blockquote>
        </> : item.status !== "revoked" && <p role="status">{t("原回答已失效。", "The original answer is no longer available.")}</p>}
        {changed && <p>{t("当前原句", "Current text")} · {field.originalText}</p>}
        {fields && target && !field && item.source && <p>{t("选中原经历字段后可引用。", "Select the original experience field to recall this item.")}</p>}
        <div className="ct-actions">
          {item.status === "pending" && item.source && <button type="button" onClick={() => void perform({
            action: "approve", reference: item.reference, consent: true,
          })}>{t("启用为后续核对提示", "Enable as a future check")}</button>}
          {item.status === "active" && item.source && onSelect && (!target || field) && <label className="ct-check">
            <input type="checkbox" checked={picked}
              onChange={event => onSelect(event.target.checked ? item.reference : undefined, changed ? field.id : undefined)} />
            {changed ? t("原句已更新，确认沿用核对主题", "Confirm the check for the updated field")
              : t("本任务使用这个核对提示", "Use this check in the task")}
          </label>}
          {item.status !== "revoked" && <button type="button" onClick={() => void perform({ action: "revoke", reference: item.reference, consent: true })}>
            {item.status === "pending" ? t("舍弃", "Discard") : t("撤回", "Revoke")}
          </button>}
        </div>
      </div>;
      })}
    </fieldset>
  </details>;
}
