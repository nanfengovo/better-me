import { useState } from "react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { CareerRunActivity } from "../CareerRunActivity";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";
import type { TaskBranches } from "./useTaskBranches";
import { fmt, kindLabels, locationLabels, observedTime, phaseText } from "./messages";
import { receiptMatches } from "./taskStorage";

export function TaskRun({
  session,
  branches,
  setup,
  initialTaskId,
  initialRestoreSequence,
  onProtectSourceVersion,
}: Pick<TaskSessionProps, "initialTaskId" | "initialRestoreSequence" | "onProtectSourceVersion"> & {
  session: TaskSession;
  branches: TaskBranches;
  setup: Pick<TaskSetup, "workflowLabel" | "agentLabel" | "reset">;
}) {
  const { t, locale } = useUiPreferences();
  const phase = phaseText(t),
    kindText = kindLabels(t),
    locText = locationLabels(t);
  const { task, client, busy, list, act, adopt, alive, openOriginalDraft } = session;
  const { pending, pendingFacts } = session.drafts;
  const { progress, liveElapsed } = session.observation;
  const { navigateBranch, branchFromEvent, canBranch } = branches;
  const { workflowLabel, agentLabel, reset } = setup;
  const [revokeMaterialId, setRevokeMaterialId] = useState("");
  if (!task) return null;
  return (
    <>
      <CareerRunActivity
        key={`run:${task.id}`}
        task={task}
        progress={progress}
        t={t}
        busy={busy}
        initialRestore={task.id === initialTaskId ? initialRestoreSequence : undefined}
        elapsedSeconds={liveElapsed?.id === task.id ? liveElapsed.seconds : undefined}
        branches={list.filter((item) => item.branch && item.parentTaskId === task.id)}
        onNavigate={navigateBranch}
        phase={phase}
        canBranch={canBranch}
        onBranch={branchFromEvent}
      />
      <div className="ct-section ct-run-meta">
        {task.memoryMount && (
          <div className="ct-muted">
            <span>
              {t("已自动核对", "Automatically checked")} · {task.memoryMount.fields.length} {t("条经历", "fields")} ·{" "}
              {task.memoryMount.preferences.length} {t("项偏好", "preferences")} · {task.memoryMount.skills.length} Skill
            </span>
            {!!task.memoryMount.deprioritizedSkills?.length && (
              <p>
                {t(
                  "最近多次驳回相关建议，本次已减少使用这些写作技能。可在知识库中检查或停用。",
                  "Frequently rejected writing guidance was set aside. Review it in your library.",
                )}
              </p>
            )}
            {(task.memoryMount.fields.some((row) => row.drift) ||
              (task.writingMemory?.purpose === "recheck_project_evidence" && task.writingMemory.drift)) && (
              <p role="status" className="ct-memory-drift">
                {t(
                  "部分项目原文有变化，已跳过旧引用。可继续写作并核对本人贡献。",
                  "Some project passages changed. Stale references were skipped. Continue by confirming your contribution.",
                )}
              </p>
            )}
          </div>
        )}
        {task.writingMemory?.purpose === "verify_experience" && (
          <p className="ct-muted">
            {t("已绑定训练复盘，用于核对本人经历", "Reviewed practice linked for an experience check")} ·
            <time dateTime={task.writingMemory.retestAt}>{observedTime(task.writingMemory.retestAt, locale, t)}</time> ·
            {t("引用版本", "Reference revision")} {task.writingMemory.reference.revision}
          </p>
        )}
        {task.writingMemory?.purpose === "recheck_correction" && (
          <p className="ct-muted">
            {t("已绑定一条更正记忆，本次会重新核对原字段。", "A correction is linked. This task will recheck its original field.")}
          </p>
        )}
        {task.writingMemory?.purpose === "recheck_project_evidence" && (
          <p className="ct-muted">
            {t("已链接项目记忆，本次会核对该字段的本人贡献。", "Project memory is linked. This task will check your contribution for that field.")}
          </p>
        )}
        <div className="ct-status" role="status">
          <span className="ct-pill-muted">{task.workflow === "text_v1" ? workflowLabel : agentLabel}</span>
          <strong>
            {pending && task.receipt && !receiptMatches(task.receipt, pending)
              ? t("两端回执冲突", "Receipt conflict between workspace and Host")
              : phase[task.status]}
          </strong>
          <span>
            {t(
              `根账累计 · 模型 ${(task.rootLedger?.usage ?? task.usage).modelCalls}/${task.budget.maxModelCalls} 次 · 读取 ${(task.rootLedger?.usage ?? task.usage).toolCalls}/${task.budget.maxToolCalls} 次 · 主动 ${fmt((task.rootLedger?.usage ?? task.usage).activeMs, t)}/${fmt(task.budget.maxActiveMs, t)}`,
              `Root ledger · Model ${(task.rootLedger?.usage ?? task.usage).modelCalls}/${task.budget.maxModelCalls} · Reads ${(task.rootLedger?.usage ?? task.usage).toolCalls}/${task.budget.maxToolCalls} · Active ${fmt((task.rootLedger?.usage ?? task.usage).activeMs, t)}/${fmt(task.budget.maxActiveMs, t)}`,
            )}
          </span>
        </div>
        <details className="ct-run-brief" key={task.id}>
          <summary>{t("任务目标与执行约定", "Goal and runtime")}</summary>
          <p>{task.objective}</p>
          {task.investigation && (
            <div>
              <strong>{t("本次要查的待核实项", "Questions to investigate")}</strong>
              <ul>
                {task.investigation.questions.map((question, index) => (
                  <li key={index}>{question}</li>
                ))}
              </ul>
              <button
                type="button"
                className="ct-inline-btn"
                disabled={busy}
                onClick={() => void openOriginalDraft(task.investigation!.workflowTaskId)}
              >
                {t("查看原待审稿", "Open original draft")}
              </button>
            </div>
          )}
          <p>
            {t("绑定底座：", "Bound runtime: ")}
            <strong>{task.runtimeBinding.label}</strong> · {locText[task.runtimeBinding.location]}
            {t(
              "。费用未知；宿主调用数不等于 CLI 内部用量或账单。",
              ". Cost is unknown; Host call counts do not equal internal CLI usage or billing.",
            )}
          </p>
          {!task.workflow && (
            <small>
              {t("工具约定：", "Tool agreement: ")}
              {task.toolPolicy?.allowBuild ? t("允许受限构建", "limited builds allowed") : t("不允许构建", "builds not allowed")} ·{" "}
              {t(
                `明确授权已安装版本 ${task.toolPolicy?.installedVersionIds.length ?? 0} 个。生成与修复、测试及实际调用共用上述预算。`,
                `${task.toolPolicy?.installedVersionIds.length ?? 0} installed versions explicitly authorized. Generation, repair, tests, and real calls share the budget above.`,
              )}
            </small>
          )}
        </details>
        {task.error && (
          <p className="ct-alert" role="alert">
            {task.error === "career_closing_budget"
              ? t(
                  `已保存 ${task.evidence.length} 段证据。剩余额度不足以继续调查并完成核验，未生成未经核验的结果。调整共享额度后，可确认继续原任务。`,
                  `${task.evidence.length} evidence passages saved. There is not enough capacity for further investigation and verification. No unverified result was produced. Adjust the shared budget, then explicitly resume this task.`,
                )
              : task.error}
          </p>
        )}
        {task.status === "revoked" && pendingFacts.length > 0 && (
          <p className="ct-alert">
            {t(
              `工作区已保存过 ${pendingFacts.length} 条本人陈述，但宿主回执尚未核对。撤销只停止后续运行，不会删除先前保存的内容。`,
              `The workspace saved ${pendingFacts.length} user statements, but Host receipts are still unverified. Revoking stops future execution; it does not delete previously saved content.`,
            )}
          </p>
        )}
        <details>
          <summary>
            {t("已授权资料", "Authorized sources")} · {task.resume.name} ·{" "}
            {t(`${task.resume.fields.length} 个字段`, `${task.resume.fields.length} fields`)}
          </summary>
          <p>
            {task.job.title} · {task.job.company}
          </p>
          <blockquote>{task.job.description}</blockquote>
          {task.resume.fields.map((f) => (
            <blockquote key={f.id}>{f.originalText}</blockquote>
          ))}
          {task.materials.map((m) => (
            <div key={m.id}>
              <strong>
                {kindText[m.kind]} · {m.label}
              </strong>
              <blockquote>{m.text}</blockquote>
              {task.workflow &&
                client.revokeMaterial &&
                task.status !== "revoked" &&
                (revokeMaterialId === `${task.id}:${m.id}` ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void act(t("撤回资料", "Revoking material"), async () => {
                          adopt(await client.revokeMaterial!(task.id, task.revision, m.id));
                          setRevokeMaterialId("");
                        })
                      }
                    >
                      {t("确认在任务及其分支中撤回", "Confirm revocation for this task and its branches")}
                    </button>
                    <button type="button" onClick={() => setRevokeMaterialId("")}>
                      {t("取消", "Cancel")}
                    </button>
                  </>
                ) : (
                  <button type="button" disabled={busy} onClick={() => setRevokeMaterialId(`${task.id}:${m.id}`)}>
                    {t("撤回此资料", "Revoke this material")}
                  </button>
                ))}
            </div>
          ))}
          {task.directories.map((d) => (
            <p key={d.id}>
              {t("只读目录：", "Read-only directory: ")}
              {d.label}
            </p>
          ))}
        </details>
        <div className="ct-actions">
          {task.status === "running" && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(t("暂停", "pausing"), async () => adopt(await client.control(task.id, "pause", { expectedRevision: task.revision })))
              }
            >
              {t("暂停任务", "Pause task")}
            </button>
          )}
          {!["revoked", "completed"].includes(task.status) && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(t("撤销", "revoking"), async () => adopt(await client.control(task.id, "revoke", { expectedRevision: task.revision })))
              }
            >
              {t("撤销本任务授权", "Revoke task authorization")}
            </button>
          )}
          {!task.archivedAt && task.status !== "running" && client.archive && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(t("归档任务", "Archiving the task"), async () => {
                  const archived = await client.archive!(task.id, task.revision);
                  if (alive.current) adopt(archived);
                  if (task.sourceHistoryReference) await onProtectSourceVersion?.(task, task.sourceHistoryReference, false);
                })
              }
            >
              {t("归档任务", "Archive task")}
            </button>
          )}
          <button type="button" disabled={busy} onClick={reset}>
            {t("打开新任务配置", "Open new task setup")}
          </button>
        </div>
      </div>
    </>
  );
}
