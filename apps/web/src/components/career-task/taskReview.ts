import { isEnglishAtsObjective, missingEnglishParts, previewCareerDelivery } from "../../lib/career-delivery";
import { unacknowledgedSemanticPatchIds } from "@better-me/agent-contracts";
import { type UiTranslator } from "../../lib/ui-preferences";
import { reconcileReview, reviewStorageKey, type ReviewChanges } from "../../lib/career-task-review";
import { type CareerReceiptInput } from "../../services/career-task-client";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskAuthorization } from "./useTaskAuthorization";
import { unresolved } from "./messages";
import { receiptMatches } from "./taskStorage";

/** Recheck the visible draft and approvals before any business write. Retry only missing Host receipts. */
export function taskReview(props: TaskSessionProps, session: TaskSession, access: TaskAuthorization, t: UiTranslator) {
  const {
    workspaceKey,
    sourceResumeId,
    sourceFingerprint,
    sourceProjection,
    projectDelivery,
    onSave,
    onEditionAction,
    onReconcile,
    editionReceiver,
  } = props;
  const { task, client, scope, act, alive, busy, uncertain, sourceMatches, taskRef, fresh, adopt, setNotice, readForReview } = session;
  const { reviewChoices, latestReview, writeReview, omitted, setOmitted, pending, writePending } = session.drafts;
  const { persist, readPending } = scope;
  const checked = reviewChoices.filter((item) => item.checked).map((item) => item.id);
  const acknowledged = reviewChoices.filter((item) => item.acknowledged).map((item) => item.id);
  const pendingEdit = reviewChoices.some((item) => item.feedback);
  const delivery =
    sourceProjection &&
    task?.draft &&
    !task.sharedWorkspace &&
    task.status === "awaiting_review" &&
    task.resume.id === sourceResumeId &&
    task.resume.sourceFingerprint === sourceFingerprint
      ? previewCareerDelivery(projectDelivery?.(omitted) ?? sourceProjection, task, checked, omitted)
      : undefined;
  const missingEnglish = delivery?.locale === "en" ? missingEnglishParts(delivery) : [];
  const canChoose = task?.status === "awaiting_review" || (task?.status === "running" && !!task.workflow && !!task.draft);
  function omitFromEdition(ids: string[]) {
    if (!task || !task.draft || !delivery || busy || uncertain || pending) return;
    const excluded = new Set(
      task.draft.patches.filter((p) => p.targetRef.kind === "claim_text" && ids.includes(p.targetRef.claimId)).map((p) => p.id),
    );
    writeReview(
      task,
      latestReview.current.map((item) => (excluded.has(item.id) ? { ...item, checked: false, acknowledged: false } : item)),
    );
    setOmitted(ids);
    persist(reviewStorageKey(workspaceKey, task) + ":omitted", JSON.stringify(ids));
  }

  function changeReview(id: string, changes: ReviewChanges) {
    if (!task || busy || pending || uncertain || !sourceMatches || taskRef.current !== task) return;
    writeReview(
      task,
      latestReview.current.map((item) => (item.id === id ? { ...item, ...changes } : item)),
    );
  }

  const sharedConflict = !!task?.sharedWorkspace && !!omitted.length;
  const saveBlocked =
    sharedConflict ||
    busy ||
    uncertain ||
    pendingEdit ||
    !!task?.archivedAt ||
    !(task?.sharedWorkspace ? client.adoptShared : onSave) ||
    !sourceMatches ||
    !checked.length ||
    missingEnglish.length > 0 ||
    (delivery?.locale === "zh" && !!task && isEnglishAtsObjective(task.objective));
  const save = (download = false) =>
    act(t("保存", "saving"), async () => {
      if (
        !task ||
        task.archivedAt ||
        task.status !== "awaiting_review" ||
        !task.draft ||
        !(task.sharedWorkspace ? client.adoptShared : onSave) ||
        !sourceMatches ||
        uncertain ||
        pendingEdit ||
        !checked.length ||
        readPending(task.id)
      )
        throw Error("请核对原稿、来源与逐条批准状态；未保存。");
      const before = await fresh(task);
      if (!before.draft || !alive.current || !access.isCurrent()) throw Error("来源在保存前已变化，未保存。");
      const ids = before.draft.patches.filter((p) => checked.includes(p.id)).map((p) => p.id);
      const validated = reconcileReview(before, reviewChoices);
      if (ids.length !== checked.length || ids.some((id) => !validated.some((item) => item.id === id && item.checked))) {
        adopt(before);
        throw Error("所选改写的引用不完整，未保存。");
      }
      // Flagged by the local semantic check: adoption needs a per-item acknowledgement BEFORE the business write.
      const acks = ids.filter((id) => acknowledged.includes(id) && before.draft!.semanticReview?.flaggedPatchIds.includes(id));
      if (unacknowledgedSemanticPatchIds(before.draft.semanticReview, ids, acks).length) throw Error("有被语义核查标出的改写尚未逐条确认，未保存。");
      if (before.sharedWorkspace) {
        const result = await client.adoptShared!(before.id, {
          expectedRevision: before.revision,
          draftHash: before.draft.hash,
          approvedPatchIds: ids,
          acknowledgedSemanticPatchIds: acks,
          consent: true,
        });
        if (alive.current) adopt(result);
        return;
      }
      const saved = await onSave!(before, ids, acks, omitted.length ? omitted : undefined);
      scope.lease.assert();
      if (!saved?.versionId?.trim()) throw Error("未收到业务版本编号；不会标记完成。");
      const record = {
        versionId: saved.versionId,
        ...(saved.receiptId ? { receiptId: saved.receiptId } : {}),
        draftHash: before.draft.hash,
        approvedPatchIds: ids,
        ...(acks.length ? { acknowledgedSemanticPatchIds: acks } : {}),
      };
      writePending(task.id, record);
      try {
        const next = await client.receipt(task.id, { ...record, expectedRevision: before.revision });
        if (next.id !== before.id || !receiptMatches(next.receipt, record) || next.status !== "completed")
          throw Error("业务版本已落盘，但宿主回执未对上。请刷新，勿重复保存。");
        if (alive.current) adopt(next);
        else editionReceiver.current?.(next, record.versionId);
        if (download && onEditionAction) {
          scope.lease.assert();
          onEditionAction(record.versionId, "export");
        }
      } catch (error) {
        if (!alive.current) editionReceiver.current?.(before, record.versionId);
        throw error;
      }
    });
  const retryReceipt = () =>
    act(t("核对回执", "reconciling the receipt"), async () => {
      if (!task || !onReconcile) throw Error("工作区未提供只读核对能力，未补写回执。");
      const next = await readForReview(task);
      scope.lease.assert();
      if (!alive.current) return;

      const observed = await onReconcile(next, { kind: "resume", hint: pending ?? next.receipt });
      scope.lease.assert();
      if (!alive.current) return;
      if (observed.state !== "current") {
        setNotice(unresolved(t, observed.state, t("岗位版本", "job version")));
        return;
      }
      const record = observed.receipt;
      if (!record || next.draft?.hash !== record.draftHash) throw Error("未核对到同一份草稿的真实版本回执。");
      if (next.receipt) {
        if (!receiptMatches(next.receipt, record)) throw Error("宿主历史回执与工作区不一致，未采用。");
        adopt(next);
        setNotice(
          t(
            "已核对：工作区仍有该审批版本。未重复保存或发送回执。",
            "Verified: the workspace still contains this approved version. Nothing was saved again and no receipt was resent.",
          ),
        );
        return;
      }
      if (next.status !== "awaiting_review") throw Error("任务状态已变化，不能补写回执。");
      const priorAcks = (pending?.draftHash === record.draftHash ? (pending.acknowledgedSemanticPatchIds ?? []) : []).filter(
        (id) => record.approvedPatchIds.includes(id) && next.draft?.semanticReview?.flaggedPatchIds.includes(id),
      );
      const body: CareerReceiptInput = {
        ...record,
        ...(priorAcks.length ? { acknowledgedSemanticPatchIds: priorAcks } : {}),
        expectedRevision: next.revision,
      };
      const res = await client.receipt(task.id, body);
      if (!receiptMatches(res.receipt, record) || res.status !== "completed") throw Error("回执仍未核对成功，未重复写入版本。");
      adopt(res);
    });

  return {
    checked,
    acknowledged,
    pendingEdit,
    canChoose,
    sharedConflict,
    delivery,
    missingEnglish,
    changeReview,
    omitFromEdition,
    saveBlocked,
    save,
    retryReceipt,
  };
}

export type TaskReview = ReturnType<typeof taskReview>;
