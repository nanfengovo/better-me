import { CareerDeliveryReview } from "../CareerDeliveryReview";
import { WritingMemoryHint } from "../WritingMemoryHint";
import { CareerPaperApproval, CareerWordDiff } from "../CareerPaperApproval";
import { useState } from "react";
import { projectResume } from "@better-me/core";
import { type CareerTask } from "@better-me/agent-contracts";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import { formatWritingSourceLabel, writingTargetKey } from "../../lib/resume-copilot";
import { feedbackValidation } from "../../services/career-task-client";
import { SentenceVerdictGrid } from "../agent-workspace/SentenceVerdictGrid";
import { DraftMemoryFeedback } from "../DraftMemoryFeedback";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";
import type { TaskReview } from "./taskReview";
import { observedTime } from "./messages";
import { Sources } from "./TaskEvidence";

const issueLabels = (t: UiTranslator) =>
  ({
    skill: t("技能", "Skill"),
    title: t("头衔", "Title"),
    responsibility: t("职责", "Responsibility"),
    scope: t("范围", "Scope"),
    outcome: t("成果", "Outcome"),
    other: t("其他", "Other"),
  }) as const;
const semanticReasonText = (t: UiTranslator, reason?: string) =>
  reason === "manual_edit"
    ? t("本人已修改，需重新确认", "manually revised, confirm again")
    : reason === "verifier_not_configured"
      ? t("未配置本地核查模型", "no local verifier is configured")
      : reason === "verifier_model_missing"
        ? t("本机未安装指定模型", "the configured local model is not installed")
        : reason === "verifier_misconfigured"
          ? t("核查配置无效", "the verifier configuration is invalid")
          : reason === "budget_limited"
            ? t("任务工具额度不足", "the task tool quota ran out")
            : reason === "time_limited"
              ? t("任务剩余时间不足", "the task ran out of active time")
              : reason === "exceeds_verifier_window"
                ? t("依据超出核查窗口，未截断", "the evidence exceeds the verifier window and was not truncated")
                : t("本地模型暂不可用", "the local model was unavailable");

/** Only focus/highlight state belongs to this view. Decisions live in the session across refreshes. */
export function TaskReviewSection({
  session,
  review,
  fields,
  prepareInvestigation,
  sourceProjection,
  onEditionAction,
  onReconcile,
  resumeFields,
}: Pick<TaskSessionProps, "sourceProjection" | "onEditionAction" | "onReconcile" | "resumeFields"> &
  Pick<TaskSetup, "fields" | "prepareInvestigation"> & { session: TaskSession; review: TaskReview }) {
  const { t, locale } = useUiPreferences();
  const { task, busy, uncertain, sourceMatches, localSourceMatches, client, act, taskRef, alive, scope, adopt, editionPreview, setEditionPreview } =
    session;
  const { pending, reviewChoices, omitted } = session.drafts;
  const {
    checked,
    acknowledged,
    pendingEdit,
    canChoose,
    delivery,
    missingEnglish,
    changeReview,
    omitFromEdition,
    sharedConflict,
    saveBlocked,
    save,
    retryReceipt,
  } = review;
  const [highlightedPatch, highlightPatch] = useState("");
  if (!task?.draft) return null;
  return (
    <div
      className="ct-section ct-draft-review"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
        if (event.key !== "j" && event.key !== "k") return;
        const target = event.target as HTMLElement;
        if (target.closest("input, textarea, select, [contenteditable=true]")) return;
        const current = target.closest<HTMLElement>("[data-review-card]");
        if (!current) return;
        const cards = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-review-card]"));
        const next = cards[cards.indexOf(current) + (event.key === "j" ? 1 : -1)];
        if (next) {
          event.preventDefault();
          event.stopPropagation();
          next.focus();
        }
      }}
    >
      <h3>{t("定制版本 · 逐条审阅", "Tailored version · Item-by-item review")}</h3>
      <SentenceVerdictGrid
        task={task}
        t={t}
        review={{ approved: new Set(checked), keptOriginal: new Set(reviewChoices.filter((item) => item.keepOriginal).map((item) => item.id)) }}
      />
      {task.status === "running" && (
        <p role="status">
          {t(`已有 ${task.draft.patches.length} 条可审，全部核对后可保存。`, `${task.draft.patches.length} ready. Save after all checks finish.`)}
        </p>
      )}
      {task.draft.unknowns.length > 0 && (
        <div>
          <strong>{t("仍待核实", "Still unverified")}</strong>
          <ul>
            {task.draft.unknowns.map((v, i) => (
              <li key={i}>
                {v.replace(/\bfield-\d+\b/g, (id) => {
                  const field = task.resume.fields.find((row) => row.id === id);
                  return field ? field.originalText.slice(0, 60) : id;
                })}
              </li>
            ))}
          </ul>
          {task.workflow && task.status === "awaiting_review" && !pending && sourceMatches && (
            <button type="button" disabled={busy || uncertain} onClick={prepareInvestigation}>
              {t("为待核实项新建 Agent 取证", "Prepare an Agent investigation for unverified items")}
            </button>
          )}
        </div>
      )}
      {!task.draft.patches.length && <p>{t("本轮保留原文，未生成简历版本。", "The original wording is kept. No resume version was created.")}</p>}
      {task.draft.semanticReview?.status === "unavailable" && task.draft.patches.length > 0 && (
        <p className="ct-alert">
          {t(
            `未做本地语义核查（${semanticReasonText(t, task.draft.semanticReview.reason)}），以下改写只经过确定性守卫，请逐句核对。`,
            `No local semantic check ran (${semanticReasonText(t, task.draft.semanticReview.reason)}). These rewrites passed only the deterministic guards; check each sentence.`,
          )}
        </p>
      )}
      {task.draft.semanticReview?.status === "partial" && (
        <p className="ct-alert">
          {t(
            `本地语义核查未覆盖 ${task.draft.semanticReview.findings.filter((f) => f.verdict === "unchecked").length} 句（${semanticReasonText(t, task.draft.semanticReview.findings.find((f) => f.verdict === "unchecked")?.reason)}），请自行核对。`,
            `The local semantic check did not cover ${task.draft.semanticReview.findings.filter((f) => f.verdict === "unchecked").length} sentence(s) (${semanticReasonText(t, task.draft.semanticReview.findings.find((f) => f.verdict === "unchecked")?.reason)}). Check them yourself.`,
          )}
        </p>
      )}
      {task.draft.patches.map((patch, i) => {
        const revokedEvidence = patch.evidenceIds.some((id) => session.evidenceById.get(id)?.revokedSource);
        const firstSource = session.evidenceById.get(patch.evidenceIds[0] ?? "");
        const sourceField =
          firstSource?.kind === "resume" &&
          fields.find((field) => field.id === patch.fieldId && writingTargetKey(field.targetRef) === writingTargetKey(patch.targetRef));
        const choice = reviewChoices.find((item) => item.id === patch.id);
        const blocked = busy || uncertain || !!pending || !sourceMatches || !choice;
        const deciding = blocked || !!choice?.feedback;
        const review = task.draft!.semanticReview,
          flagged = !!review?.flaggedPatchIds.includes(patch.id),
          acked = acknowledged.includes(patch.id);
        const findings =
          review?.findings.filter((f) => f.patchId === patch.id && (f.verdict === "not_supported" || f.verdict === "contradicted")) ?? [];
        const needsWordingCheck = flagged && task.writingPolicy === "source_rewrite" && !findings.length;
        const omittedFromFile = patch.targetRef.kind === "claim_text" && omitted.includes(patch.targetRef.claimId);
        const approvalDisabled = deciding || omittedFromFile || !!choice?.keepOriginal || (flagged && !acked);
        const approve = (value: boolean) => changeReview(patch.id, { checked: value });
        return (
          <div
            className="ct-diff"
            key={patch.id}
            data-review-card={patch.id}
            role="group"
            tabIndex={0}
            aria-keyshortcuts="j k"
            onMouseEnter={() => highlightPatch(patch.id)}
            onFocus={() => highlightPatch(patch.id)}
            aria-label={t(`第 ${i + 1} 条 · ${patch.rationale}`, `Item ${i + 1} · ${patch.rationale}`)}
          >
            <strong>
              {t(`第 ${i + 1} 条`, `Item ${i + 1}`)} · {patch.rationale}
            </strong>
            <p>
              {t("原文：", "Source: ")}
              <CareerWordDiff patch={patch} side="before" />
            </p>
            <p>
              {t("建议：", "Proposal: ")}
              <CareerWordDiff patch={patch} side="after" />
            </p>
            {canChoose &&
              localSourceMatches &&
              sourceMatches &&
              !uncertain &&
              !pending &&
              !task.archivedAt &&
              !revokedEvidence &&
              choice &&
              !choice.keepOriginal && (
                <CareerPaperApproval
                  taskId={task.id}
                  resumeId={task.resume.id}
                  patch={patch}
                  number={i + 1}
                  sourceLabel={sourceField ? formatWritingSourceLabel(sourceField.label, locale) : firstSource?.label || t("查看依据", "Evidence")}
                  checked={choice.checked}
                  disabled={approvalDisabled}
                  needsCheck={flagged && !acked}
                  onApprove={approve}
                />
              )}
            {!revokedEvidence && task.status === "awaiting_review" && <WritingMemoryHint task={task} fieldId={patch.fieldId} client={client} />}
            {task.workflow && client.draftFeedback && task.status === "awaiting_review" && !revokedEvidence && (
              <DraftMemoryFeedback
                proposed={patch.proposedText}
                disabled={blocked}
                draft={choice?.feedback}
                onChange={(feedback) => changeReview(patch.id, { feedback, checked: false, acknowledged: false, keepOriginal: false })}
                submit={(action, text, showError) =>
                  void act(t("更新待审稿", "Update draft"), async () => {
                    let updated: CareerTask;
                    try {
                      updated = await client.draftFeedback!({
                        taskId: task.id,
                        expectedRevision: task.revision,
                        draftHash: task.draft!.hash,
                        patchId: patch.id,
                        action,
                        text,
                        consent: true,
                      });
                    } catch (issue) {
                      const message = feedbackValidation(issue);
                      if (!message) throw issue;
                      showError(t(...message));
                      return;
                    }
                    scope.lease.assert();
                    if (alive.current && taskRef.current?.id === task.id && updated.id === task.id) adopt(updated);
                  })
                }
              />
            )}
            {revokedEvidence && (
              <p role="status">
                {t("部分依据已撤回，此条属于历史版本。", "Some evidence was revoked. This item belongs to the historical version.")}
              </p>
            )}
            <details data-review-evidence="">
              <summary>{t(`依据（${patch.evidenceIds.length}）`, `Evidence (${patch.evidenceIds.length})`)}</summary>
              <Sources task={task} evidenceById={session.evidenceById} ids={patch.evidenceIds} />
              {patch.sentences?.map((s, n) => (
                <p key={n}>
                  {s.text} · {s.evidenceIds.join("、")}
                </p>
              ))}
            </details>
            {flagged && (
              <div className="ct-alert" role="note">
                <strong>
                  {needsWordingCheck
                    ? t("请核对换写是否忠实原句", "Check that the rewrite preserves the original meaning")
                    : t("本地语义核查：原始事实推不出以下表述", "Local semantic check: your source facts do not support")}
                </strong>
                {findings.length > 0 && (
                  <ul>
                    {findings.flatMap((f) =>
                      f.issues.map((issue, n) => (
                        <li key={`${f.sentenceIndex}-${n}`}>
                          {issueLabels(t)[issue.category]} · “{issue.claimText}”
                          {f.verdict === "contradicted" && issue.premiseQuote
                            ? t(` 与原文“${issue.premiseQuote}”冲突`, ` conflicts with “${issue.premiseQuote}”`)
                            : ""}
                        </li>
                      )),
                    )}
                  </ul>
                )}
                {!needsWordingCheck && (
                  <small>
                    {t("本机小模型可能误判；确认前请核对依据。", "A small local model can be wrong; review the evidence before confirming.")}
                  </small>
                )}
                {canChoose && (
                  <label className="ct-check">
                    <input
                      type="checkbox"
                      disabled={deciding || choice?.keepOriginal}
                      checked={acked}
                      onChange={(e) => changeReview(patch.id, { acknowledged: e.target.checked, checked: false })}
                    />
                    {t(`我已核对第 ${i + 1} 条，这些表述确有依据`, `I checked item ${i + 1}; these phrases are accurate`)}
                  </label>
                )}
              </div>
            )}
            {omittedFromFile && <p role="status">{t("已从本次文件中移除", "Excluded from this file")}</p>}
            {canChoose && (
              <div className="ct-actions">
                <label className="ct-check">
                  <input type="checkbox" disabled={approvalDisabled} checked={!!choice?.checked} onChange={(e) => approve(e.target.checked)} />
                  {t(`批准第 ${i + 1} 条`, `Approve item ${i + 1}`)}
                </label>
                <button
                  type="button"
                  className="ct-inline-btn"
                  aria-pressed={!!choice?.keepOriginal}
                  disabled={deciding}
                  onClick={() => changeReview(patch.id, { keepOriginal: !choice?.keepOriginal, checked: false, acknowledged: false })}
                >
                  {choice?.keepOriginal ? t("已保留原文 · 撤销", "Original kept · Undo") : t("保留原文", "Keep original")}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {delivery && sourceProjection && task.status === "awaiting_review" && sourceMatches && !pending && (
        <CareerDeliveryReview
          source={sourceProjection}
          preview={delivery}
          jd={task.job.description}
          disabled={busy || uncertain}
          title={task.job.title}
          highlight={(task.draft.patches.find((row) => row.id === highlightedPatch) ?? task.draft.patches[0])?.originalText ?? ""}
          omitted={omitted}
          onOmit={omitFromEdition}
        />
      )}
      {!!missingEnglish.length && (
        <p role="alert" className="ct-alert">
          {t("英文稿仍有缺译项，请补全译文或调整收录。", "Complete missing translations or adjust inclusion.")}{" "}
          {missingEnglish.map((item) => item.slice(0, 38)).join(" · ")}
        </p>
      )}
      {sharedConflict && (
        <p role="alert" className="ct-alert">
          {t("本机已排除部分内容，请从原工作区核对成稿收录。", "Review the local exclusions in the original workspace.")}
        </p>
      )}
      {pendingEdit && (
        <p role="status">
          {t("还有未提交的修改或驳回理由，保存前请先更新或取消。", "Submit or cancel the pending edit or rejection before saving.")}
        </p>
      )}
      {task.status === "awaiting_review" && !sourceMatches && (
        <p className="ct-alert">
          {t("原稿或岗位已变化；不可用旧草稿保存，请重新比较。", "The source resume or job changed. The old draft cannot be saved; compare again.")}
        </p>
      )}
      {pending ? (
        <>
          <p role="status">
            {t(
              `工作区曾返回版本 ${pending.versionId}，宿主回执待核对，不代表当前仍存在。不会重复创建。`,
              `The workspace returned version ${pending.versionId}, but its Host receipt is pending verification and does not prove the version still exists. It will not be created again.`,
            )}
          </p>
          <button type="button" disabled={busy || !onReconcile} onClick={() => void retryReceipt()}>
            {t("仅核对并补写回执", "Verify and backfill receipt only")}
          </button>
        </>
      ) : (
        task.status === "awaiting_review" && (
          <button
            className={onEditionAction && task.job.id && !task.sharedWorkspace ? "ct-secondary-btn" : "ct-primary"}
            type="button"
            disabled={saveBlocked}
            onClick={() => void save()}
          >
            {t(`保存已批准的 ${checked.length} 条为独立版本`, `Save ${checked.length} approved items as an independent version`)}
          </button>
        )
      )}
      {!task.sharedWorkspace && !pending && task.status === "awaiting_review" && onEditionAction && task.job.id && (
        <button type="button" className="ct-primary" disabled={saveBlocked} onClick={() => void save(true)}>
          {t(
            `保存并下载 · ${task.job.title} · ${resumeFields?.locale === "en" ? "EN" : "中文"} · ${checked.length} 条`,
            `Save and download · ${task.job.title} · ${resumeFields?.locale?.toUpperCase()} · ${checked.length} edits`,
          )}
        </button>
      )}
      {!task.sharedWorkspace && !pending && onReconcile && task.status === "awaiting_review" && (
        <button type="button" disabled={busy} onClick={() => void retryReceipt()}>
          {t("查找已保存版本并补写回执（不创建）", "Find saved version and backfill receipt (do not create)")}
        </button>
      )}
      {task.receipt && !pending && (
        <div role="status">
          <strong>
            {t("历史回执 · 已保存独立版本：", "Historical receipt · Saved independent version: ")}
            {task.receipt.versionId}
          </strong>{" "}
          ·{" "}
          {t(
            `当时批准 ${task.receipt.approvedPatchIds.length} 条；不证明当前版本未被编辑或移除。`,
            `${task.receipt.approvedPatchIds.length} items were approved then; this does not prove the current version was not edited or removed.`,
          )}
          {onEditionAction && task.status === "completed" && !task.sharedWorkspace && (
            <div className="ct-actions">
              <button type="button" disabled={busy} onClick={() => onEditionAction(task.receipt!.versionId, "preview")}>
                {t("预览这版", "Preview this edition")}
              </button>
              <button type="button" disabled={busy} onClick={() => onEditionAction(task.receipt!.versionId, "export")}>
                {t("导出这版", "Export this edition")}
              </button>
              <button
                type="button"
                className="ct-primary"
                disabled={busy || !task.job.id}
                onClick={() => onEditionAction(task.receipt!.versionId, "apply")}
              >
                {t("去投递", "Go to application")}
              </button>
            </div>
          )}
          {task.sharedWorkspace && client.readSharedEdition ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(
                  t("回读正式岗位版", "Reading the saved edition"),
                  async () => {
                    const saved = await client.readSharedEdition!(task.id);
                    const view = saved.document.resumeViews.find((item) => item.id === saved.resumeId);
                    if (
                      !view ||
                      saved.resumeId !== task.receipt?.versionId ||
                      view.careerTaskReceipt?.taskId !== task.id ||
                      view.careerTaskReceipt.id !== task.receipt?.receiptId
                    )
                      throw Error("正式岗位版与任务回执不匹配。");
                    if (alive.current) setEditionPreview({ taskId: task.id, view: projectResume(saved.document.factBase, view) });
                  },
                  false,
                )
              }
            >
              {t("打开正式岗位版", "Open saved job edition")}
            </button>
          ) : (
            onReconcile && (
              <button type="button" disabled={busy} onClick={() => void retryReceipt()}>
                {t("只核对当前工作区版本", "Verify current workspace version only")}
              </button>
            )
          )}
          {editionPreview?.taskId === task.id && (
            <section className="ct-diff" aria-label={t("正式岗位版", "Saved job edition")}>
              <h4>{editionPreview.view.profile.headline}</h4>
              {editionPreview.view.experiences.map((experience) => (
                <div key={experience.id}>
                  <strong>{experience.title}</strong>
                  <ul>
                    {experience.claims.map((claim) => (
                      <li key={claim.id}>{claim.text}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )}
          <details>
            <summary>{t("查看保存回执", "View save receipt")}</summary>
            {task.receipt.receiptId && (
              <p>
                {t("工作区回执：", "Workspace receipt: ")}
                <code>{task.receipt.receiptId}</code>
              </p>
            )}
            <p>
              {t("草稿指纹：", "Draft fingerprint: ")}
              <code>{task.receipt.draftHash}</code>
            </p>
            <p>
              {t("记录时间：", "Recorded: ")}
              <time dateTime={task.receipt.at}>{observedTime(task.receipt.at, locale, t)}</time>
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
