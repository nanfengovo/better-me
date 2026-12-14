import { useEffect, useRef, useState } from "react";
import { MemoryPreferenceTopic, type MemoryPreferencesCommand, type MemoryPreferencesView, type MemoryReviewCommand,
  type MemoryReviewView, type MemorySkillView } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { defaultCareerTaskClient, type CareerTaskClient } from "../services/career-task-client";
import type { z } from "zod";
import { MemorySkillPreview } from "./MemorySkillPanel";

export function MemoryMaintenancePanel({ client = defaultCareerTaskClient }: { client?: CareerTaskClient }) {
  const { t } = useUiPreferences();
  const [preferences, setPreferences] = useState<z.output<typeof MemoryPreferencesView>>();
  const [review, setReview] = useState<MemoryReviewView>();
  const [candidates, setCandidates] = useState<MemorySkillView[]>([]);
  const [notice, setNotice] = useState("");
  const [topic, setTopic] = useState<z.infer<typeof MemoryPreferenceTopic>>("cities");
  const [value, setValue] = useState("");
  const [effective, setEffective] = useState("");
  const [known, setKnown] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => ref.current?.abort(), []);
  const topics = { cities: t("目标城市", "Target cities"), role: t("目标岗位", "Target role"), work_mode: t("工作方式", "Work arrangement") };
  const labels = { duplicate: t("重复引用", "Duplicate references"), possible_conflict: t("待核对的差异", "Possible conflict"),
    semantic_conflict: t("语义冲突待确认", "Review a semantic conflict"),
    source_unavailable: t("来源已失效", "Source unavailable") };
  const statuses = { ready: t("待整理", "Ready"), waiting: t("等待空闲", "Waiting for idle"), reviewed: t("建议已生成", "Suggestions ready"),
    cancelled: t("已取消", "Cancelled") };
  const iso = (input: string) => input ? new Date(input).toISOString() : undefined;

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (ref.current) return;
    const controller = new AbortController();
    ref.current = controller;
    setBusy(true); setError(false); setNotice("");
    try { await action(controller.signal); }
    catch {
      if (!controller.signal.aborted) {
        setReview(undefined);
        setCandidates([]);
        setError(true);
      }
    }
    finally {
      ref.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const preferencesAction = (input: MemoryPreferencesCommand) => run(async signal => {
    const next = await client.memoryPreferences?.(input, signal);
    if (!signal.aborted && next) setPreferences(next);
  });
  const reviewAction = (input: MemoryReviewCommand) => run(async signal => {
    const next = await client.memoryReview?.(input, signal);
    if (signal.aborted || !next) return;
    setReview(next);
    if (input.action === "review" && input.recompile) {
      const target = input.recompile;
      const matches = (page: NonNullable<MemoryReviewView["pages"]>[number]) => page.projectId === target.projectId &&
        page.workspaceKey === target.workspaceKey && page.resumeId === target.resumeId;
      const updated = next.pages?.find(matches);
      setNotice(updated && updated.updatedAt !== review?.pages?.find(matches)?.updatedAt
        ? t("已根据当前授权原话重新整理。", "Rebuilt from current authorized sources.")
        : t("档案暂未更新，请在任务空闲时刷新后重试。", "No new version yet. Refresh and retry when idle."));
    }
    const skills = await client.memorySkill?.(undefined, signal);
    if (!signal.aborted) setCandidates(skills?.filter(row => row.status === "candidate" &&
      row.sourceReferences?.length && row.tests.every(test => test.passed)) ?? []);
  });
  const enable = (candidate: MemorySkillView) => run(async signal => {
    const [active] = await client.memorySkill?.({ action: "activate", reference: candidate.reference,
      expectedGroupRevision: candidate.groupRevision, consent: true }, signal) ?? [];
    if (signal.aborted) return;
    if (!active || active.status !== "active" || !active.tests.every(test => test.passed)) throw Error("skill_activation_failed");
    setCandidates(old => old.filter(item => item.group !== active.group));
    setNotice(t("已启用。可在记忆与 Skill 中停用或回退。", "Enabled. Disable or restore a version under Memory skills."));
  });
  return <>
    <details className="ct-material-item">
      <summary>{t("长期偏好", "Long-term preferences")}</summary>
      <fieldset disabled={busy}>
        <legend>{t("记录和回顾长期求职偏好", "Record and review career preferences")}</legend>
        <label>{t("生效时间", "Effective time")}<input type="datetime-local" value={effective} onChange={event => setEffective(event.target.value)} /></label>
        <label>{t("当时已知时间", "Known by")}<input type="datetime-local" value={known} onChange={event => setKnown(event.target.value)} /></label>
        <button type="button" onClick={() => void preferencesAction({ action: "read", effectiveAt: iso(effective), knownAt: iso(known) })}>
          {t("查询偏好", "Read preferences")}
        </button>
        {preferences && <>
          <p>{preferences.current.length ? preferences.current.map(row => `${topics[row.topic]} · ${row.value}`).join(" / ")
            : t("这个时间点没有已确认的偏好。", "No confirmed preferences at this point in time.")}</p>
          <label>{t("偏好类别", "Preference")}<select value={topic} onChange={event => setTopic(MemoryPreferenceTopic.parse(event.target.value))}>
            {MemoryPreferenceTopic.options.map(option => <option key={option} value={option}>{topics[option]}</option>)}
          </select></label>
          <label>{t("新的长期偏好", "New long-term preference")}<input value={value} maxLength={500} onChange={event => setValue(event.target.value)} /></label>
          <button type="button" disabled={!value.trim()} onClick={() => void preferencesAction({
            action: "save", topic, value, expectedRevision: preferences.revision, effectiveAt: iso(effective), consent: true,
          })}>{t("确认偏好版本", "Confirm preference version")}</button>
          <button type="button" onClick={() => void preferencesAction({
            action: "save", topic, value: null, expectedRevision: preferences.revision, effectiveAt: iso(effective), consent: true,
          })}>{t("清除这项偏好", "Clear this preference")}</button>
          <details><summary>{t("偏好历史", "Preference history")}</summary>
            <ul>{preferences.history.map((row, i) => <li key={i}>{topics[row.topic]} · {row.value ?? t("已清除", "Cleared")} ·
              {t("生效", "Effective")} {new Date(row.effectiveAt).toLocaleString()} · {t("记录", "Recorded")} {new Date(row.recordedAt).toLocaleString()}</li>)}</ul>
          </details>
        </>}
      </fieldset>
    </details>
    <details className="ct-material-item" onToggle={event => {
      if (event.target === event.currentTarget && event.currentTarget.open) void reviewAction({ action: "read" });
    }}>
      <summary>{t("记忆整理", "Memory review")}</summary>
      <fieldset disabled={busy}>
        <legend>{t("发现重复、差异和失效来源", "Find duplicates, changes, and unavailable sources")}</legend>
        <button type="button" onClick={() => void reviewAction({ action: "read" })}>{t("查看整理状态", "Check review status")}</button>
        <button type="button" onClick={() => void reviewAction({ action: "review", consent: true })}>{t("现在整理", "Review now")}</button>
        <p>{t("任务结束并空闲 3 分钟后自动整理。", "Memory review starts after three idle minutes.")}</p>
        {notice && <p role="status">{notice}</p>}
        {review && <>
          <p role="status">{statuses[review.status]}</p>
          {review.status === "waiting" && <button type="button" onClick={() => void reviewAction({
            action: "cancel", expectedRevision: review.revision, consent: true,
          })}>{t("取消计划", "Cancel plan")}</button>}
          {candidates.map(candidate => <article className="ct-diff" key={candidate.reference.id}>
            <strong>{t("从三次独立改稿中提炼", "Suggested from three separate edits")} · {candidate.document?.projectId}</strong>
            <MemorySkillPreview item={candidate} />
            <button type="button" onClick={() => void enable(candidate)}>{t("启用此技能", "Enable skill")}</button>
          </article>)}
          {review.pages?.map(page => <details key={JSON.stringify([page.workspaceKey, page.resumeId, page.projectId])}>
            <summary>{t("项目档案", "Project notes")} · {page.projectId} · {page.mode === "model" ? t("已做语义核对", "Semantics checked") : t("原文整理", "Source review")}</summary>
            <p>{page.compiledByModel && <>{page.compiledByModel} · </>}{new Date(page.updatedAt).toLocaleString()}</p>
            <button type="button" onClick={() => void reviewAction({ action: "review", consent: true,
              recompile: { workspaceKey: page.workspaceKey, resumeId: page.resumeId, projectId: page.projectId, sourceDigest: page.sourceDigest },
            })}>{t("从原话重新整理此项目", "Rebuild this project from sources")}</button>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{page.markdown}</pre>
          </details>)}
          {review.practice?.map(item => <div key={item.id}>
            <p>{item.state === "retested" ? t("已通过独立复测，暂停提醒", "Independent retest passed")
              : item.state === "resolved" ? t("已标记解决", "Marked resolved")
              : item.state === "snoozed" && item.until ? t("暂缓至 ", "Snoozed until ") + new Date(item.until).toLocaleDateString()
              : t("面试待练习", "Interview focus")} · {item.gap}</p>
            {item.revision && item.state !== "retested" && (item.state === "open" ? <>
              <button type="button" onClick={() => void reviewAction({ action: "practice_state", id: item.id,
                expectedRevision: item.revision!, state: "snoozed", consent: true })}>{t("七天后再练", "Snooze for a week")}</button>
              <button type="button" onClick={() => void reviewAction({ action: "practice_state", id: item.id,
                expectedRevision: item.revision!, state: "resolved", consent: true })}>{t("已解决", "Mark resolved")}</button>
            </> : <button type="button" onClick={() => void reviewAction({ action: "practice_state", id: item.id,
              expectedRevision: item.revision!, state: "open", consent: true })}>{t("恢复练习", "Resume practice")}</button>)}
            <button type="button" onClick={() => void reviewAction({ action: "forget_practice", id: item.id, consent: true })}>{t("忘记此项", "Forget this")}</button>
          </div>)}
          <ul>{review.suggestions.filter(item => item.kind !== "semantic_conflict").map((item, i) => <li key={i}>{labels[item.kind]} ·
            {item.scope?.resumeId} · {item.references.map(reference => reference.id.slice(0, 8)).join(" / ")}</li>)}</ul>
        </>}
      </fieldset>
    </details>
    {error && <p role="alert">{t("请刷新记忆状态并核对来源。重新整理时请确保本地模型可用。", "Refresh the review and check sources. Check the local model when rebuilding.")}</p>}
  </>;
}
