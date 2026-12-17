import { useCallback, useRef, useState, type MutableRefObject } from "react";
import {
  careerTaskCommandFingerprint,
  careerTaskSourceFingerprint,
  createCareerTaskResume,
  isEnglishAtsObjective,
  missingEnglishParts,
  projectResume,
  resolveResumeFactBase,
  snapshotResumeFacts,
  type CareerTaskResumeCommand,
  type CareerTaskResumeReceipt,
  type FactBase,
} from "@better-me/core";
import { DocumentSchema, documentFingerprint, type BetterMeDocument, type DocumentVersion, type LocalDocumentHistory } from "@better-me/storage";
import { unacknowledgedSemanticPatchIds, type CareerTask } from "@better-me/agent-contracts";
import { captureIdentityLease } from "./identity";
import type { EditionReadbackNotice } from "../components/ResumeReplacementEditor";
import { applyResumeProposal, createResumeAgentContext } from "./resume-agent-context";
import { writingTargetKey } from "./resume-copilot";
import { checkCommitteeWordingSources, type CommitteeWordingApproval } from "./studio-committee-adoption";
import { approveCareerTaskStatement } from "./career-task-facts";
import { inspectCareerTaskWorkspace, resumeSaveCommand, type WorkspaceReceiptInspection, type WorkspaceReceiptRequest } from "./career-task-reconciliation";
import { defaultCareerTaskClient } from "../services/career-task-client";
import type { CareerLayoutAdoptionContext, CareerLayoutAdoptionReceipt } from "./career-studio-layout";
import type { LayoutCandidate } from "./layout-compiler";
import { currentOpportunityResumeMaterial, opportunityDecisionEvidence } from "./opportunity-decision-source";
import type { Opportunity } from "./opportunities";
import { isRequirementTraining, requirementRetest, withRequirementEvidence, type EvidenceWorkspace } from "./requirement-evidence";
import { defaultLearningClient } from "../services/learning-client";
import type { useConfirm } from "../components/ConfirmationDialog";

export interface UseCareerTaskBridgeParams {
  doc: BetterMeDocument | null;
  docRef: MutableRefObject<BetterMeDocument | null>;
  statusExternalConflict: boolean;
  saveReviewedVersion: (
    next: BetterMeDocument,
    expectedBase: BetterMeDocument,
    label: string,
    verifyBeforeCommit?: () => void | Promise<void>,
  ) => Promise<boolean>;
  readOfficialForReview: (current: BetterMeDocument) => Promise<BetterMeDocument | null>;
  listHistoryVersions: () => Promise<DocumentVersion[]>;
  taskHistory?: LocalDocumentHistory;
  confirm: ReturnType<typeof useConfirm>;
  t: (zh: string, en: string) => string;
}

export function useCareerTaskBridge(params: UseCareerTaskBridgeParams) {
  const {
    docRef,
    statusExternalConflict,
    saveReviewedVersion,
    readOfficialForReview,
    listHistoryVersions,
    taskHistory,
    confirm,
    t,
  } = params;

  const listHistoryRef = useRef(listHistoryVersions);
  listHistoryRef.current = listHistoryVersions;

  const captureCareerSource = useCallback(async (resumeId: string, sourceFingerprint: string, reference: string,
    onRollback?: (release: () => Promise<void>) => void) => {
    if (!taskHistory) return undefined;
    const lease = captureIdentityLease();
    const current = docRef.current;
    if (!lease.ownerId || !current || statusExternalConflict) throw Error("请先打开当前账号的原始简历。");
    lease.assert();
    const snapshot = structuredClone(current);
    if (await careerTaskSourceFingerprint(snapshot, resumeId) !== sourceFingerprint || docRef.current !== current) {
      throw Error("原稿已变化，请重新核对。");
    }
    lease.assert();
    const version = await taskHistory.retainCheckpoint(snapshot, reference, "岗位任务原稿");
    onRollback?.(() => taskHistory.setCheckpointProtection(version.id, reference, false));
    lease.assert();
    return version.id;
  }, [docRef, statusExternalConflict, taskHistory]);

  const readCareerSourceVersion = useCallback(async (task: CareerTask) => {
    const lease = captureIdentityLease();
    lease.assert();
    if (!lease.ownerId || task.ownerId !== lease.ownerId || !task.sourceHistoryId || task.sourceHistoryRevoked || task.status === "revoked") return undefined;
    let version = (await listHistoryRef.current()).find(row => row.id === task.sourceHistoryId);
    if (!version && task.sharedWorkspace && defaultCareerTaskClient.readSharedSource) {
      const shared = await defaultCareerTaskClient.readSharedSource(task.id, lease.signal);
      if (shared.historyId === task.sourceHistoryId) {
        version = { id: task.sourceHistoryId, document: shared.document, kind: "checkpoint", createdAt: task.createdAt, label: "共享工作区原稿" };
      }
    }
    if (!version || (version.document.documentId ?? "default") !== task.workspaceKey) return undefined;
    if (await careerTaskSourceFingerprint(version.document, task.resume.id) !== task.resume.sourceFingerprint) return undefined;
    const latest = await defaultCareerTaskClient.get(task.id, lease.signal);
    lease.assert();
    return latest.status !== "revoked" && !latest.sourceHistoryRevoked && latest.sourceHistoryId === version.id ? version : undefined;
  }, []);

  const shareCareerSource = useCallback(async (task: CareerTask) => {
    const lease = captureIdentityLease();
    const current = docRef.current;
    if (!lease.ownerId || task.ownerId !== lease.ownerId || !current || statusExternalConflict ||
        (current.documentId ?? "default") !== task.workspaceKey) throw Error("请核对当前账号和正式工作区。");
    const version = task.sourceHistoryId ? await readCareerSourceVersion(task) : undefined;
    if (task.sourceHistoryId && !version) throw Error("原稿历史版本已不可用，请重新比较。");
    const document = version?.document ?? current;
    const view = document.resumeViews.find(item => item.id === task.resume.id);
    if (!view || await careerTaskSourceFingerprint(document, view.id) !== task.resume.sourceFingerprint || docRef.current !== current) {
      throw Error("原稿已变化，请重新比较。");
    }
    if (!defaultCareerTaskClient.shareSource) throw Error("本机 Host 不支持共享工作区。");
    lease.assert();
    const { careerTaskReceipt: _receipt, isolatedFactBase: _facts, ...settings } = view;
    const updated = await defaultCareerTaskClient.shareSource(task.id, task.revision, {
      documentId: document.documentId, activeResumeId: view.id, resumeViews: [settings],
      factBase: snapshotResumeFacts(resolveResumeFactBase(document.factBase, view)),
    });
    lease.assert();
    return updated;
  }, [docRef, readCareerSourceVersion, statusExternalConflict]);

  const protectCareerSourceVersion = useCallback(async (task: CareerTask, reference: string, retain: boolean) => {
    if (!taskHistory || !task.sourceHistoryId) return;
    const lease = captureIdentityLease();
    lease.assert();
    if (task.ownerId !== lease.ownerId) throw Error("账号已变化，请重新核对历史版本。");
    const local = (await listHistoryRef.current()).some(version => version.id === task.sourceHistoryId);
    if (!local && task.sharedWorkspace) {
      if (retain && !await readCareerSourceVersion(task)) throw Error("断点的历史版本已经不可用。");
      return;
    }
    if (retain && !await readCareerSourceVersion(task)) throw Error("断点的历史版本已经不可用。");
    await taskHistory.setCheckpointProtection(task.sourceHistoryId, reference, retain);
    lease.assert();
  }, [readCareerSourceVersion, taskHistory]);

  const [editionReadback, setEditionReadback] = useState<
    EditionReadbackNotice & {
      receipt: CareerTaskResumeReceipt;
      workspaceKey: string;
      identitySignal: AbortSignal;
    }
  >();
  const editionReadbackRef = useRef(editionReadback);
  editionReadbackRef.current = editionReadback;

  const studioSavedVersion = useCallback(async (next: BetterMeDocument): Promise<string> => {
    const stored = (await listHistoryRef.current()).find(version => documentFingerprint(version.document) === documentFingerprint(next));
    if (!stored) throw new Error("正式内容已写入，但历史版本回执尚未核对；请先查看版本历史，勿重复采用。");
    return stored.id;
  }, []);

  const handleStudioLayout = useCallback(
    async (candidate: LayoutCandidate, context: CareerLayoutAdoptionContext): Promise<CareerLayoutAdoptionReceipt> => {
      const identity = captureIdentityLease();
      identity.assert();
      context.signal.throwIfAborted();
      const current = docRef.current;
      const view = current?.resumeViews.find(v => v.id === current.activeResumeId);
      if (
        !current ||
        !view ||
        statusExternalConflict ||
        identity.ownerId !== context.baseScope.ownerId ||
        view.id !== context.baseScope.documentId ||
        (await careerTaskSourceFingerprint(current, view.id)) !== context.baseScope.contentHash
      ) {
        throw new Error("排版审阅原稿、账号或正式版本已变化，未写入。");
      }
      const { buildCareerLayoutDocument } = await import("./career-studio-adoption");
      const next = buildCareerLayoutDocument(current, projectResume(current.factBase, view), context.baseScope, candidate);
      const verify = () => {
        identity.assert();
        context.signal.throwIfAborted();
        const latest = docRef.current;
        if (!latest || (latest !== current && documentFingerprint(latest) !== documentFingerprint(next))) {
          throw new Error("排版保存期间有其他编辑，未覆盖新内容。");
        }
      };
      if (!(await saveReviewedVersion(next, current, `排版复测采用 · ${context.operationId}`, verify))) {
        throw new Error("正式排版版本的保存与回读未确认，请先查看历史，不会自动重试。");
      }
      verify();
      const versionId = await studioSavedVersion(next);
      verify();
      const contentHash = await careerTaskSourceFingerprint(next, view.id);
      return {
        versionId,
        baseScope: context.baseScope,
        candidateFingerprint: context.candidateFingerprint,
        resultScope: { ...context.baseScope, revision: contentHash, contentHash },
      };
    },
    [docRef, statusExternalConflict, saveReviewedVersion, studioSavedVersion],
  );

  const handleStudioWording = useCallback(
    async (proposal: CommitteeWordingApproval) => {
      const identity = captureIdentityLease();
      identity.assert();
      const current = docRef.current;
      const { context } = proposal;
      const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
      if (!current || !view || statusExternalConflict || identity.ownerId !== context.ownerId
        || (current.documentId ?? "default") !== context.workspaceKey || view.id !== context.resumeId
        || await careerTaskSourceFingerprint(current, view.id) !== context.sourceFingerprint) {
        return { ok: false, message: "本次复核绑定的账号或原稿版本已变化，请重新复核。" };
      }
      identity.assert();
      const target = createResumeAgentContext(current.factBase, view).experiences
        .flatMap((experience, ei) => experience.claims.map((claim, ci) => ({ id: `claim-${ei}-${ci}`, claim })))
        .find(item => item.id === proposal.claimId)?.claim;
      if (!target || writingTargetKey(target.targetRef) !== writingTargetKey(proposal.targetRef) || target.text !== proposal.originalText) {
        return { ok: false, message: "已批准的复核要点与当前原句不匹配，请重新复核。" };
      }
      const result = applyResumeProposal(current, proposal);
      if (!result.ok) return { ok: false, message: result.reason === "approved" ? "请先创建投递稿副本，再改写。"
        : result.reason === "unsupported" ? "请先核对技术、本人贡献和测试条件，未写入。" : "原句已变化，未采用旧提案。" };
      const assertLocalVersion = () => {
        identity.assert();
        const latest = docRef.current;
        if (!latest || (latest !== current && documentFingerprint(latest) !== documentFingerprint(result.document))) {
          throw new Error("保存期间文档有新编辑，未覆盖。");
        }
      };
      let checked = false;
      let verificationError: unknown;
      const verify = async () => {
        assertLocalVersion();
        // The first authorization check runs under the business write lock.
        // Its follow-up check is readback, so never charge another source read there.
        if (!checked) {
          try { await checkCommitteeWordingSources(proposal, identity.signal); }
          catch (error) { verificationError = error; throw error; }
          checked = true;
          assertLocalVersion();
        }
      };
      if (!(await saveReviewedVersion(result.document, current, "委员会措辞 · 逐句确认", verify))) {
        if (verificationError) throw verificationError;
        return { ok: false, message: "正式版本尚未回读确认，请先查看历史；没有自动重试。" };
      }
      assertLocalVersion();
      const versionId = await studioSavedVersion(result.document);
      return { ok: true, message: `已保存并回读正式版本 ${versionId}；只改变当前简历的措辞，不改变共享事实库。` };
    },
    [docRef, statusExternalConflict, saveReviewedVersion, studioSavedVersion],
  );

  const handleStudioEvidence = useCallback(
    async (entryId: string, expectedReviewHash: string) => {
      const identity = captureIdentityLease();
      identity.assert();
      const current = docRef.current;
      if (!current || statusExternalConflict) throw new Error("当前文档不可采用，请先处理冲突。");
      const [{ createCareerStudioClient }, { buildCareerEvidenceStatement, CareerEvidenceEntrySchema }] = await Promise.all([
        import("../services/career-studio-client"),
        import("./career-studio-evidence"),
      ]);
      const client = createCareerStudioClient();
      const loadEntry = async () => {
        const payload = await client.request("/harvest/inbox", {});
        identity.assert();
        if (!payload || typeof payload !== "object" || !("entries" in payload) || !Array.isArray(payload.entries)) {
          throw new Error("高光收件箱回执无效。");
        }
        const raw: unknown = payload.entries.find((entry: unknown) => entry && typeof entry === "object" && "id" in entry && entry.id === entryId);
        return CareerEvidenceEntrySchema.parse(raw);
      };
      const entry = await loadEntry();
      const result = await buildCareerEvidenceStatement(current.factBase, entry, expectedReviewHash);
      if (
        !(await confirm(
          `单独保存以下本人陈述？\n\n${entry.review && "action" in entry.review ? entry.review.action : ""}\n\n这不是独立认证，不采用模型摘要，不自动修改经历或任何简历。`,
          { title: "审阅Git高光本人陈述", confirmLabel: "批准这句本人原话" },
        ))
      ) {
        throw new Error("未批准，未写入长期资料。");
      }
      const next = result.factBase === current.factBase ? current : { ...current, factBase: result.factBase };
      const verify = async () => {
        identity.assert();
        const latest = await loadEntry();
        if (
          JSON.stringify(latest) !== JSON.stringify(entry) ||
          !docRef.current ||
          (docRef.current !== current && documentFingerprint(docRef.current) !== documentFingerprint(next))
        ) {
          throw new Error("审阅期间原稿、来源或本人陈述已变化，未覆盖。");
        }
      };
      await verify();
      if (!(await saveReviewedVersion(next, current, `Git本人陈述 · ${entryId}`, verify))) {
        throw new Error("长期本人陈述的正式保存尚未回读确认，请先对账。");
      }
      identity.assert();
      return { versionId: await studioSavedVersion(next), statementId: result.statementId };
    },
    [docRef, statusExternalConflict, confirm, saveReviewedVersion, studioSavedVersion],
  );

  const readOpportunityResumeContext = useCallback(
    async (job?: Opportunity) => {
      const identity = captureIdentityLease();
      identity.assert();
      const current = docRef.current;
      if (!current || statusExternalConflict) throw new Error("当前简历有冲突或尚未就绪。");
      const assertCurrent = () => {
        identity.assert();
        if (docRef.current !== current) throw new Error("核对期间简历已变化，请重新选择。");
      };
      const material = await currentOpportunityResumeMaterial(current, {
        read: () => readOfficialForReview(current),
        listVersions: () => listHistoryRef.current(),
        assertCurrent,
      });
      assertCurrent();
      return { material, evidence: job ? opportunityDecisionEvidence(current, job) : undefined };
    },
    [docRef, statusExternalConflict, readOfficialForReview],
  );

  const currentResumeMaterial = useCallback(async () => {
    return (await readOpportunityResumeContext()).material;
  }, [readOpportunityResumeContext]);

  const currentOpportunityDecisionContext = useCallback(
    async (job: Opportunity) => {
      const { material, evidence } = await readOpportunityResumeContext(job);
      if (!evidence) throw new Error("岗位要求未能核对。");
      return { evidence, officialVersion: material.officialVersion };
    },
    [readOpportunityResumeContext],
  );

  const currentOpportunityDecisionEvidence = useCallback(
    (job: Opportunity) => {
      const identity = captureIdentityLease();
      identity.assert();
      const current = docRef.current;
      if (!current || statusExternalConflict) throw new Error("当前简历有冲突或尚未就绪。");
      return opportunityDecisionEvidence(current, job);
    },
    [docRef, statusExternalConflict],
  );

  const saveReplacementEdition = useCallback(
    async (command: CareerTaskResumeCommand, assertSelection: () => void) => {
      const identity = captureIdentityLease();
      identity.assert();
      const current = docRef.current;
      if (!current || !identity.ownerId || statusExternalConflict || current.activeResumeId !== command.sourceResumeId) {
        throw new Error(t("简历或账号已切换，请重新比较。", "The resume or account changed. Review the comparison again."));
      }
      assertSelection();
      const id = await careerTaskCommandFingerprint({ ...command, taskId: "replace-one" });
      const result = await createCareerTaskResume(current, { ...command, taskId: "replace-one-" + id });
      if (result.editionState !== "as_saved") {
        throw new Error(t("这份岗位版已保存，之后又有编辑。请在简历列表中打开核对。", "This job edition was saved and subsequently edited. Open it from the resume list."));
      }
      const next =
        result.document.activeResumeId === result.receipt.resumeId
          ? result.document
          : { ...result.document, activeResumeId: result.receipt.resumeId };
      const expectedSaved = JSON.stringify(DocumentSchema.parse(next));
      const verify = () => {
        identity.assert();
        const latest = docRef.current;
        if (latest === current) assertSelection();
        else if (!latest || JSON.stringify(latest) !== expectedSaved) {
          throw new Error(t("保存期间原稿已变化，请重新比较。", "The source changed during save. Review it again."));
        }
      };
      verify();
      const receipt = result.receipt;
      setEditionReadback({
        phase: "saving",
        message: t("正在保存并核对岗位版…", "Saving and checking the job edition…"),
        workspaceKey: current.documentId ?? "default",
        identitySignal: identity.signal,
        editionId: receipt.resumeId,
        receipt,
      });
      try {
        if (!(await saveReviewedVersion(next, current, `岗位选材 · ${command.job.title}`, verify))) {
          throw new Error(t("尚未确认岗位版是否保存。可以重新核对正式记录。", "The save could not be confirmed. Check the saved record."));
        }
        setEditionReadback(previous => (previous?.receipt === receipt ? undefined : previous));
      } catch (err) {
        const message = err instanceof Error ? err.message : t("岗位版保存结果待核对。", "The save needs verification.");
        setEditionReadback(previous => (previous?.receipt === receipt ? { ...previous, phase: "unknown", message } : previous));
        throw err;
      }
    },
    [docRef, statusExternalConflict, saveReviewedVersion, t],
  );

  const checkReplacementReadback = useCallback(async () => {
    const pending = editionReadbackRef.current;
    const current = docRef.current;
    if (pending?.phase !== "unknown" || pending.identitySignal.aborted || !current || (current.documentId ?? "default") !== pending.workspaceKey) return;
    const identity = captureIdentityLease();
    const updateNotice = (patch: Partial<EditionReadbackNotice>) =>
      setEditionReadback(previous => (previous?.receipt === pending.receipt && !pending.identitySignal.aborted ? { ...previous, ...patch } : previous));
    updateNotice({ phase: "checking", message: t("正在读取岗位版保存记录…", "Reading the saved edition…") });
    try {
      const official = await readOfficialForReview(current);
      identity.assert();
      const edition = official?.resumeViews.find(v => v.id === pending.receipt.resumeId);
      if (!official || !edition) {
        updateNotice({
          phase: "absent",
          message: t("正式记录中没有这份岗位版。请核对原稿后再决定是否采用。", "This edition is absent from the saved record. Review the source before deciding whether to accept."),
        });
        return;
      }
      const receipt = edition.careerTaskReceipt;
      if (
        receipt?.id !== pending.receipt.id ||
        receipt.contentHash !== pending.receipt.contentHash ||
        (await careerTaskSourceFingerprint(official, edition.id)) !== pending.receipt.snapshotHash
      ) {
        updateNotice({
          phase: "changed",
          message: t("找到了岗位版，但与本次批准稿不同。请在版本历史中核对。", "A different revision is saved. Compare it with the approved version in history."),
        });
        return;
      }
      identity.assert();
      updateNotice({
        phase: "confirmed",
        message: t("已从正式记录核对本次批准的岗位版。", "The approved edition was verified in the saved record."),
        verifiedFile: { projected: projectResume(official.factBase, edition), name: edition.name },
      });
    } catch {
      updateNotice({
        phase: "unknown",
        message: t("暂时无法读取正式记录，请处理存储或窗口冲突后重新核对。", "The record could not be read. Resolve any storage or window conflict and check again."),
      });
    }
  }, [docRef, readOfficialForReview, t]);

  const handleSaveCareerTask = useCallback(
    async (task: CareerTask, approvedPatchIds: string[], acknowledgedSemanticPatchIds: string[] = [], omittedClaimIds?: string[]) => {
      const identity = captureIdentityLease();
      identity.assert();
      if (!identity.ownerId || identity.ownerId !== task.ownerId) throw new Error("任务账号已变化，未保存。");
      const current = docRef.current;
      if (!current || (current.documentId ?? "default") !== task.workspaceKey || statusExternalConflict || task.status !== "awaiting_review" || !task.draft) {
        throw new Error("当前任务不可保存，请刷新任务并解决文档冲突。");
      }
      if (unacknowledgedSemanticPatchIds(task.draft.semanticReview, approvedPatchIds, acknowledgedSemanticPatchIds).length) {
        throw new Error("有被语义核查标出的改写尚未逐条确认，未保存。");
      }
      const command = resumeSaveCommand(task, approvedPatchIds, omittedClaimIds);
      const verify = async () => {
        identity.assert();
        const latest = await defaultCareerTaskClient.get(task.id);
        identity.assert();
        if (latest.revision !== task.revision || latest.status !== "awaiting_review" || latest.draft?.hash !== task.draft!.hash) {
          throw new Error("任务在批准期间有变化或授权已撤销，请重新审阅。");
        }
      };
      await verify();
      const result = await createCareerTaskResume(current, command);
      const savedView = result.document.resumeViews.find(view => view.id === result.receipt.resumeId);
      if (!savedView || (savedView.locale !== "en" && isEnglishAtsObjective(task.objective)) ||
        (savedView.locale === "en" && missingEnglishParts(projectResume(result.document.factBase, savedView)).length)) {
        throw new Error(t("请核对交付语言，补齐英文译文或调整收录后再保存。", "Review the delivery language and complete translations or adjust the selection."));
      }
      identity.assert();
      if (docRef.current !== current) throw new Error("保存前简历有新编辑，未覆盖，请刷新后重新核对。");
      if (result.editionState === "edited_since_save") {
        throw new Error("此任务的岗位版本此前已保存，之后又有编辑。本次未覆盖，也未把现稿冒充原批准稿；请先核对版本历史和回执。");
      }
      let checked = false;
      let verificationError: unknown;
      const verifyForSave = async () => {
        await verify();
        // An exact edition already persisted only needs receipt reconciliation.
        if (checked || result.reused) return;
        try {
          await defaultCareerTaskClient.checkDraftSources(task.id, {
            consent: true, expectedRevision: task.revision, draftHash: task.draft!.hash,
            approvedPatchIds, acknowledgedSemanticPatchIds,
          }, identity.signal);
        } catch (error) {
          verificationError = error;
          throw error;
        }
        checked = true;
        identity.assert();
      };
      if (!(await saveReviewedVersion(result.document, current, `岗位定制 · ${task.job.title} · ${task.id}`, verifyForSave))) {
        if (verificationError) throw verificationError;
        throw new Error("版本保存或回读未确认；未记为完成。请保留任务并检查保存状态后重试。");
      }
      identity.assert();
      return { versionId: result.receipt.resumeId, receiptId: result.receipt.id };
    },
    [docRef, statusExternalConflict, saveReviewedVersion, t],
  );

  const handleCommitCareerFact = useCallback(
    async (task: CareerTask, proposal: CareerTask["facts"][number]) => {
      const identity = captureIdentityLease();
      identity.assert();
      if (!identity.ownerId || identity.ownerId !== task.ownerId) throw new Error("任务账号已变化，未写入。");
      const before = docRef.current;
      if (!before || (before.documentId ?? "default") !== task.workspaceKey) throw new Error("该事实提案不属于当前文档，未写入。");
      if (
        !(await confirm(
          `将以下内容单独保存为长期“本人陈述”？\n\n${proposal.text}\n\n这不是独立验证。会保留任务和来源，不自动修改共享经历、其他简历或已保存岗位版本；旧版本仍需重新核对。`,
          { title: "审阅长期个人事实提案", confirmLabel: "批准此本人陈述" },
        ))
      ) {
        throw new Error("未批准长期事实更新，当前任务中的回答仍保留。");
      }
      identity.assert();
      const verify = async () => {
        identity.assert();
        const latest = await defaultCareerTaskClient.get(task.id);
        identity.assert();
        if (latest.revision !== task.revision || latest.status === "revoked" || !latest.facts.some(f => f.id === proposal.id && f.status === "proposed" && f.text === proposal.text)) {
          throw new Error("事实提案在审阅期间已变化或被撤销，未写入。");
        }
      };
      await verify();
      const current = docRef.current;
      if (!current || current !== before || statusExternalConflict) throw new Error("审阅期间文档已变化或有冲突，请重新审阅长期事实。");
      const base = approveCareerTaskStatement(current.factBase, task, proposal.id);
      const next = base === current.factBase ? current : { ...current, factBase: base };
      if (!(await saveReviewedVersion(next, current, `本人陈述 · ${task.id} · ${proposal.id}`, verify))) {
        throw new Error("长期事实保存未确认，提案未标为已写入。");
      }
      identity.assert();
    },
    [docRef, statusExternalConflict, confirm, saveReviewedVersion],
  );

  const reconcileCareerWorkspace = useCallback(
    async (task: CareerTask, request: WorkspaceReceiptRequest): Promise<WorkspaceReceiptInspection> => {
      const identity = captureIdentityLease();
      identity.assert();
      const current = docRef.current;
      if (!identity.ownerId || identity.ownerId !== task.ownerId || !current || (current.documentId ?? "default") !== task.workspaceKey) {
        throw new Error("任务账号或职业文档不一致，未核对回执。");
      }
      const official = await readOfficialForReview(current);
      identity.assert();
      const [stored, editing] = await Promise.all([inspectCareerTaskWorkspace(official, task, request), inspectCareerTaskWorkspace(current, task, request)]);
      identity.assert();
      if (docRef.current !== current) throw new Error("核对期间工作区发生变化；未补写回执。");
      if (stored.state !== "current") return stored;
      if (editing.state !== "current") return editing;
      return JSON.stringify(stored.receipt) === JSON.stringify(editing.receipt) ? stored : { state: "conflict" };
    },
    [docRef, readOfficialForReview],
  );

  const createEvidenceWorkspace = useCallback(
    (visibleFacts: FactBase, trainingWorkspaces: string[]): EvidenceWorkspace => {
      return {
        facts: visibleFacts,
        links: docRef.current?.requirementEvidence ?? [],
        async loadRetests(job, item, signal) {
          const client = defaultLearningClient.training;
          const summaries = (await client.list(signal)).filter(kit => isRequirementTraining(kit, trainingWorkspaces, job, item));
          const results = await Promise.allSettled(
            summaries.map(async ({ id }) => {
              const kit = await client.get(id, signal);
              return isRequirementTraining(kit, trainingWorkspaces, job, item) ? requirementRetest(kit) : undefined;
            }),
          );
          signal.throwIfAborted();
          if (results.some(result => result.status === "rejected")) {
            throw new Error(t("部分复测记录暂时无法读取，请重试。", "Some retest records could not be checked. Try again."));
          }
          return results.flatMap(result => (result.status === "fulfilled" && result.value ? [result.value] : []));
        },
        async save(command) {
          const identity = captureIdentityLease();
          identity.assert();
          const baseDoc = docRef.current;
          const kit =
            command.sourceKind === "independent-retest" && command.assessment !== "withdrawn"
              ? await defaultLearningClient.training.get(command.kitId, identity.signal)
              : undefined;
          identity.assert();
          if (!baseDoc || docRef.current !== baseDoc || statusExternalConflict) {
            throw new Error(t("当前文档已变化，请重新核对材料。", "The document changed. Review the source again."));
          }
          const next = withRequirementEvidence(baseDoc, visibleFacts, command, new Date().toISOString(), kit, trainingWorkspaces);
          if (!(await saveReviewedVersion(next, baseDoc, t("核对岗位要求的依据", "Review job requirement evidence"), identity.assert))) {
            throw new Error(t("未能确认保存，请检查文档保存状态后重试。", "Could not confirm the save. Check the document status before retrying."));
          }
        },
      };
    },
    [docRef, statusExternalConflict, saveReviewedVersion, t],
  );

  return {
    editionReadback,
    handleStudioLayout,
    handleStudioWording,
    handleStudioEvidence,
    currentResumeMaterial,
    currentOpportunityDecisionContext,
    currentOpportunityDecisionEvidence,
    saveReplacementEdition,
    checkReplacementReadback,
    handleSaveCareerTask,
    captureCareerSource,
    readCareerSourceVersion,
    shareCareerSource,
    protectCareerSourceVersion,
    handleCommitCareerFact,
    reconcileCareerWorkspace,
    createEvidenceWorkspace,
  };
}
