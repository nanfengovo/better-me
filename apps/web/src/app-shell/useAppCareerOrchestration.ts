import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import {
  careerTaskSourceFingerprint,
  getJdMatchReadiness,
  projectResume,
  careerDeliveryView,
  resolveResumeFactBase,
  scanFactBase,
  type ClaimIssue,
  type FactBase,
  type LlmConfig,
  type Locale,
} from "@better-me/core";
import type { BetterMeDocument, DocumentVersion } from "@better-me/storage";
import { inventoryKey, type InventoryView } from "@better-me/agent-contracts";
import { captureIdentityLease, currentPrincipal, privateStorage as localStorage, subscribeIdentityChange } from "../lib/identity";
import { resolveUserAvatarInitial } from "../lib/user-display-name";
import { DEFAULT_LLM_CONFIG, readSavedLlmConfig, pendingLlmConfig, hydrateSavedLlmConfig, migrateLegacyLlmConfig, saveActiveLlmConfig } from "../lib/llm-config";
import { computeResumeWritingDerived, isCompleteBetterMeDocument } from "../lib/resume-agent-context";
import { reviewResumeEdition } from "../lib/resume-editorial-review";
import { derivePhoneResumeStack } from "../lib/phone-resume-stack";
import { resumeNamesByOpportunity } from "../lib/resume-views";
import { peekOpportunityLibrary } from "../lib/opportunities";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { computeDesktopResumeTelemetry, useDesktopLiveCounts } from "../lib/desktop-live-telemetry";
import { useCareerTaskBridge } from "../lib/use-career-task-bridge";
import { useIdleCoalescedValue } from "../lib/useIdleCoalescedValue";
import { inventorySource } from "../lib/inventory-source";
import { inventoryClient } from "../services/inventory-client";
import { showResumeEditor } from "../lib/agent-navigation";
import { editionLinkKey, resolveEditionLink } from "../lib/job-journey";
import { emitShellEvent } from "../lib/shell-bus";
import type { EditionActionRequest } from "../components/OpportunityEditions";
import type { ReviewedMatchPacket } from "../lib/reviewed-match";
import type { DrawerJobContext } from "../components/JdMatchDrawer";
import type { ResumeDiscoverySelection } from "../components/ResumeJobDiscoveryDialog";
import type { BackgroundWatchRequest } from "../components/BackgroundJobWatch";
import type { InventoryWritingControl } from "../components/ResumeWritingCopilot";
import type { useConfirm } from "../components/ConfirmationDialog";
import type { WorkspacePage, WorkspaceTab } from "../lib/workspace-navigation";

const EMPTY_ISSUES: ClaimIssue[] = [];

export interface UseAppCareerOrchestrationParams {
  doc: BetterMeDocument | null;
  docRef: MutableRefObject<BetterMeDocument | null>;
  ready: boolean;
  persistenceStatusKind: string;
  statusExternalConflict: boolean;
  page: WorkspacePage;
  setPage: (next: WorkspacePage) => void;
  workspaceTab: WorkspaceTab;
  setWorkspaceTab: (next: WorkspaceTab | ((prev: WorkspaceTab) => WorkspaceTab)) => void;
  locale: Locale;
  t: (zh: string, en: string) => string;
  confirm: ReturnType<typeof useConfirm>;
  commitPendingUpdate: () => void;
  setActionError: Dispatch<SetStateAction<string>>;
  saveReviewedVersion: (
    next: BetterMeDocument,
    expectedBase: BetterMeDocument,
    label: string,
    verifyBeforeCommit?: () => void | Promise<void>,
  ) => Promise<boolean>;
  readOfficialForReview: (current: BetterMeDocument) => Promise<BetterMeDocument | null>;
  listHistoryVersions: () => Promise<DocumentVersion[]>;
  taskHistory?: import("@better-me/storage").LocalDocumentHistory;
  inventoryOpen: boolean;
  setInventoryOpen: Dispatch<SetStateAction<boolean>>;
  inventoryReview: InventoryView | null;
  setInventoryReview: Dispatch<SetStateAction<InventoryView | null>>;
  setInventoryInvite: Dispatch<SetStateAction<string | undefined>>;
  setJobRecommendation: Dispatch<SetStateAction<{ documentId: string; factBase: FactBase; requestId: number } | null>>;
  recommendationRequestRef: MutableRefObject<number>;
}

export function useAppCareerOrchestration(params: UseAppCareerOrchestrationParams) {
  const {
    doc,
    docRef,
    ready,
    persistenceStatusKind,
    statusExternalConflict,
    page,
    workspaceTab,
    setWorkspaceTab,
    locale,
    t,
    confirm,
    commitPendingUpdate,
    setActionError,
    saveReviewedVersion,
    readOfficialForReview,
    listHistoryVersions,
    taskHistory,
    inventoryOpen,
    setInventoryOpen,
    inventoryReview,
    setInventoryReview,
    setInventoryInvite,
    setJobRecommendation,
    recommendationRequestRef,
  } = params;

  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => readSavedLlmConfig() ?? pendingLlmConfig() ?? DEFAULT_LLM_CONFIG);
  const [agentDrawerJob, setAgentDrawerJob] = useState<DrawerJobContext | null>(null);
  const [replacementSelection, setReplacementSelection] = useState<{ viewId: string; job: DrawerJobContext }>();
  const [resumeDiscovery, setResumeDiscovery] = useState<ResumeDiscoverySelection>();
  const [backgroundWatch, setBackgroundWatch] = useState<BackgroundWatchRequest>();
  const inventoryWriting = useRef<InventoryWritingControl>(null);
  const [careerFpState, setCareerFpState] = useState<{ doc: BetterMeDocument; resumeId: string; value: string }>();
  const lastFpResumeIdRef = useRef<string | undefined>(undefined);

  const activeResume = useMemo(
    () => doc?.resumeViews.find(view => view.id === doc.activeResumeId) ?? doc?.resumeViews[0] ?? null,
    [doc?.resumeViews, doc?.activeResumeId],
  );
  const careerSourceFingerprint =
    doc && activeResume && careerFpState && careerFpState.doc === doc && careerFpState.resumeId === activeResume.id
      ? careerFpState.value
      : undefined;

  const careerBridge = useCareerTaskBridge({
    doc,
    docRef,
    statusExternalConflict,
    saveReviewedVersion,
    readOfficialForReview,
    listHistoryVersions,
    taskHistory,
    confirm,
    t,
  });

  useEffect(() => {
    let alive=true;
    const sync=()=>{
      const saved=readSavedLlmConfig();if(saved){setLlmConfig(previous=>JSON.stringify(previous)===JSON.stringify(saved)?previous:saved);void migrateLegacyLlmConfig().catch(()=>{/* Preserve the prior active configuration if migration cannot complete. */});return;}
      const lease=captureIdentityLease();
      // Clear prior account/config immediately; never route using a stale key.
      setLlmConfig(pendingLlmConfig()??DEFAULT_LLM_CONFIG);
      void hydrateSavedLlmConfig().then(config=>{lease.assert();if(alive&&config)setLlmConfig(config);}).catch(()=>{/* Fail closed; no legacy cross-account fallback. */});
    };
    window.addEventListener("betterme:llm-config-changed",sync);
    const onFocus=()=>{void migrateLegacyLlmConfig().catch(()=>{/* Retry on a later focus; preserve legacy on failure. */});};
    window.addEventListener("focus",onFocus);
    const storageChanged=(event:StorageEvent)=>{if(event.key?.endsWith(":better-me:llm-config"))sync();};
    window.addEventListener("storage",storageChanged);
    const unsubscribe=subscribeIdentityChange(sync);sync();
    return()=>{alive=false;unsubscribe();window.removeEventListener("betterme:llm-config-changed",sync);window.removeEventListener("focus",onFocus);window.removeEventListener("storage",storageChanged);};
  }, []);

  const hasReadyDocument = Boolean(ready && doc);
  const [bgDerivedReady, setBgDerivedReady] = useState(
    () => typeof window === "undefined" || typeof window.requestIdleCallback !== "function",
  );
  useEffect(() => {
    if (!hasReadyDocument || bgDerivedReady) return;
    let idleId: number | null = null;
    const raf = window.requestAnimationFrame(() => {
      idleId = window.requestIdleCallback(
        () => {
          idleId = null;
          startTransition(() => setBgDerivedReady(true));
        },
        { timeout: 550 },
      );
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [hasReadyDocument, bgDerivedReady]);

  const effectiveFactBase = useMemo(
    () =>
      doc && activeResume
        ? activeResume.isolatedFactBase
          ? resolveResumeFactBase(doc.factBase, activeResume)
          : doc.factBase
        : doc?.factBase,
    [doc, activeResume],
  );

  const shouldFlushBgDocImmediately = useCallback(
    (prev: typeof doc, next: typeof doc) =>
      !prev ||
      !next ||
      prev.documentId !== next.documentId ||
      prev.activeResumeId !== next.activeResumeId ||
      prev.resumeViews.length !== next.resumeViews.length,
    [],
  );
  const bgDoc = useIdleCoalescedValue(doc, {
    quietMs: 520,
    idleTimeoutMs: 200,
    flushKey: `${page}:${workspaceTab}`,
    shouldFlushImmediately: shouldFlushBgDocImmediately,
  });
  const bgActiveResume = useMemo(
    () => (bgDoc === doc ? activeResume : (bgDoc?.resumeViews.find(view => view.id === bgDoc.activeResumeId) ?? bgDoc?.resumeViews[0] ?? null)),
    [bgDoc, doc, activeResume],
  );
  const bgEffectiveFactBase = useMemo(
    () => (bgDoc === doc ? effectiveFactBase : (bgDoc && bgActiveResume ? resolveResumeFactBase(bgDoc.factBase, bgActiveResume) : bgDoc?.factBase)),
    [bgDoc, doc, effectiveFactBase, bgActiveResume],
  );
  const projected = useMemo(() => (bgDoc && bgActiveResume ? projectResume(bgDoc.factBase, bgActiveResume) : null), [bgDoc, bgActiveResume]);
  const projectDelivery = useCallback((omitted: string[]) => {
    if (!bgDoc || !bgActiveResume || !projected) return;
    return projectResume(bgDoc.factBase, careerDeliveryView(bgActiveResume, projected, omitted));
  }, [bgDoc, bgActiveResume, projected]);
  const phoneResumeStack = useMemo(() => (
    bgDerivedReady && bgDoc && bgActiveResume && projected
      ? derivePhoneResumeStack(projected, JSON.stringify([bgDoc.documentId, bgActiveResume.id]), bgActiveResume.name)
      : undefined
  ), [bgDerivedReady, bgDoc, bgActiveResume, projected]);

  useEffect(() => {
    setResumeDiscovery(current =>
      current && (page !== "resume" || current.viewId !== activeResume?.id || current.documentId !== doc?.documentId) ? undefined : current,
    );
  }, [page, activeResume?.id, doc?.documentId]);

  const openResumeDiscovery = useCallback((direction?: string) => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(item => item.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    if (!cur || !view) return;
    const facts = resolveResumeFactBase(cur.factBase, view);
    const resume = projectResume(cur.factBase, view);
    setResumeDiscovery({
      documentId: cur.documentId,
      viewId: view.id,
      name: view.name === "Default" ? t("我的简历", "My resume") : view.name,
      facts,
      resume,
      direction,
    });
  }, [docRef, t]);

  const drawerTargetId = agentDrawerJob?.opportunityId ?? agentDrawerJob?.id;
  const editorJob =
    activeResume && replacementSelection?.viewId === activeResume.id
      ? replacementSelection.job
      : activeResume && !activeResume.careerTaskReceipt && (!activeResume.targetJdId || activeResume.targetJdId === drawerTargetId)
        ? agentDrawerJob ?? undefined
        : undefined;

  const targetJdText = useMemo(() => {
    if (!bgActiveResume || bgActiveResume.resumePreset !== "ats-en") return undefined;
    const direct = editorJob?.description?.trim();
    if (direct) return direct;
    if (!bgActiveResume.targetJdId) return undefined;
    return peekOpportunityLibrary().library.jobs.find(job => job.id === bgActiveResume.targetJdId)?.description?.trim() || undefined;
  }, [bgActiveResume, editorJob]);

  const inventoryMaterial = useMemo(() => {
    if (!bgDerivedReady || !bgDoc?.documentId || !bgActiveResume || !bgEffectiveFactBase) return null;
    try { return inventorySource(bgDoc.documentId, bgActiveResume.id, bgEffectiveFactBase); } catch { return null; }
  }, [bgDerivedReady, bgDoc?.documentId, bgActiveResume?.id, bgEffectiveFactBase]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentInventory = inventoryReview?.session.source.fingerprint === inventoryMaterial?.fingerprint ? inventoryReview : null;
  const inventoryMaterialRef = useRef(inventoryMaterial);
  inventoryMaterialRef.current = inventoryMaterial;

  const assertInventorySource = useCallback(() => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(r => r.id === cur.activeResumeId);
    const material = inventoryMaterialRef.current;
    if (
      !cur?.documentId ||
      !view ||
      !material ||
      statusExternalConflict ||
      inventorySource(cur.documentId, view.id, resolveResumeFactBase(cur.factBase, view)).fingerprint !== material.fingerprint
    ) {
      throw Error("底稿已变化，请重新核对最新版本。");
    }
  }, [docRef, statusExternalConflict]);

  const openInventory = useCallback(() => {
    commitPendingUpdate();
    const cur = docRef.current;
    if (cur && !cur.documentId) {
      setActionError("这份早期文档没有可绑定的标识，尚未开始盘点。可从更多简历操作下载 JSON 备份，再使用「从备份恢复」保留内容和视图并生成新标识。");
      return;
    }
    const view = cur?.resumeViews.find(r => r.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    const latestMaterial =
      cur?.documentId && view
        ? (() => {
            try { return inventorySource(cur.documentId, view.id, resolveResumeFactBase(cur.factBase, view)); } catch { return null; }
          })()
        : inventoryMaterialRef.current;
    if (!latestMaterial || statusExternalConflict) {
      setActionError("底稿标识、材料大小或内容无法安全核对；请保存有效版本并处理窗口冲突后再盘点。");
      return;
    }
    setInventoryOpen(true);
    setInventoryInvite(undefined);
  }, [commitPendingUpdate, docRef, setActionError, setInventoryInvite, setInventoryOpen, statusExternalConflict]);

  const inventoryRecordKey = inventoryMaterial ? inventoryKey(inventoryMaterial) : undefined;
  const lastFetchedInventoryRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!bgDerivedReady || !inventoryRecordKey || page !== "resume" || isStaticPublicPreview()) return;
    const fetchToken = `${inventoryRecordKey}:${inventoryOpen ? "open" : "closed"}`;
    if (lastFetchedInventoryRef.current === fetchToken) return;
    lastFetchedInventoryRef.current = fetchToken;
    let alive = true;
    void inventoryClient.get(inventoryRecordKey).then(
      v => { if (alive) setInventoryReview(v?.session.phase === "confirmed" ? v : null); },
      () => { if (alive) setInventoryReview(null); },
    );
    return () => { alive = false; };
  }, [bgDerivedReady, inventoryRecordKey, page, inventoryOpen, setInventoryReview]);

  const issues = useMemo(
    () => (bgDerivedReady && bgEffectiveFactBase ? scanFactBase(bgEffectiveFactBase) : EMPTY_ISSUES),
    [bgDerivedReady, bgEffectiveFactBase],
  );
  useEffect(() => {
    if (!bgDerivedReady || !bgDoc || !bgActiveResume) {
      if (!bgDoc || !bgActiveResume) lastFpResumeIdRef.current = undefined;
      return;
    }
    let current = true;
    const targetDoc = bgDoc;
    const targetResumeId = bgActiveResume.id;
    const isInitialOrViewSwitch = lastFpResumeIdRef.current !== targetResumeId;
    lastFpResumeIdRef.current = targetResumeId;
    const computeFp = () => {
      void careerTaskSourceFingerprint(targetDoc, targetResumeId)
        .then(value => { if (current) setCareerFpState({ doc: targetDoc, resumeId: targetResumeId, value }); })
        .catch(() => {});
    };
    if (isInitialOrViewSwitch) {
      computeFp();
      return () => { current = false; };
    }
    const timer = setTimeout(computeFp, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [bgDerivedReady, bgDoc, bgActiveResume]);

  const editorialFindings = useMemo(() => (bgDerivedReady && projected ? reviewResumeEdition(projected) : undefined), [bgDerivedReady, projected]);
  const matchReadiness = useMemo(() => (bgDerivedReady && projected ? getJdMatchReadiness(projected) : null), [bgDerivedReady, projected]);
  const writingDerived = useMemo(
    () => (bgDerivedReady && bgDoc && bgActiveResume && projected ? computeResumeWritingDerived(bgDoc, bgActiveResume, projected) : null),
    [bgDerivedReady, bgDoc, bgActiveResume, projected],
  );
  const resumeEditContext = writingDerived?.resumeEditContext;
  const inventoryFields = writingDerived?.inventoryFields ?? [];
  const copilotSources = useMemo(() => {
    const writingContext = writingDerived?.writingContext ?? [];
    const seen = new Set<string>();
    return writingContext.filter(source => {
      const field = source.targetRef.kind === "claim_text" ? `claim_text:${source.targetRef.experienceId}:${source.targetRef.claimId}` : source.targetRef.kind;
      const identity = JSON.stringify([field, source.text]);
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
  }, [writingDerived]);
  const hasIncompleteDraft = useMemo(
    () => persistenceStatusKind === "draft" && !!bgDoc && !isCompleteBetterMeDocument(bgDoc),
    [persistenceStatusKind, bgDoc],
  );
  const agentSources = writingDerived?.agentSources ?? [];
  const linkedResumeNames = useMemo(() => (bgDoc ? resumeNamesByOpportunity(bgDoc) : (Object.create(null) as Record<string, string[]>)), [bgDoc]);
  const resumeViewIdsKey = bgDoc ? bgDoc.resumeViews.map(view => view.id).join("\0") : "";
  const trainingWorkspaces = useMemo(
    () => (bgDoc ? [bgDoc.documentId ?? "default", ...bgDoc.resumeViews.map(view => view.id)] : []),
    [bgDoc?.documentId, resumeViewIdsKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const { createEvidenceWorkspace, handleSaveCareerTask, handleCommitCareerFact, reconcileCareerWorkspace, captureCareerSource, readCareerSourceVersion, shareCareerSource, protectCareerSourceVersion } = careerBridge;
  const evidenceWorkspace = useMemo(
    () => (bgEffectiveFactBase ? createEvidenceWorkspace(bgEffectiveFactBase, trainingWorkspaces) : null),
    [createEvidenceWorkspace, bgEffectiveFactBase, trainingWorkspaces],
  );
  const desktopLiveCounts = useDesktopLiveCounts(Boolean(ready && bgDoc));
  const desktopTelemetry = useMemo(
    () =>
      bgDoc && bgEffectiveFactBase
        ? computeDesktopResumeTelemetry({
            factBase: bgEffectiveFactBase,
            activeResume: bgActiveResume,
            resumeCount: bgDoc.resumeViews.length,
            issues,
            locale,
            principal: currentPrincipal(),
            counts: desktopLiveCounts,
            configuredProvider: llmConfig.provider,
            configuredModel: llmConfig.model,
            activeResumeTab: workspaceTab,
          })
        : undefined,
    [bgDoc, bgEffectiveFactBase, bgActiveResume, issues, locale, desktopLiveCounts, llmConfig.provider, llmConfig.model, workspaceTab],
  );

  const handleSaveLlmConfig = useCallback(async (config: LlmConfig) => {
    setLlmConfig(await saveActiveLlmConfig(config));
  }, []);

  const openBackgroundWatch = useCallback((selection?: ResumeDiscoverySelection) => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(item => item.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    if (!cur || !view) return;
    setResumeDiscovery(undefined);
    setBackgroundWatch({
      scopeKey: JSON.stringify([selection?.documentId ?? cur.documentId ?? "legacy", selection?.viewId ?? view.id]),
      name: selection?.name ?? (view.name === "Default" ? t("我的简历", "My resume") : view.name),
      // Capture the selected view now. Only the watch dialog needs to load
      // geographical lookups and derive public search terms from this snapshot.
      source: selection ?? { resume: projectResume(cur.factBase, view), facts: resolveResumeFactBase(cur.factBase, view) },
    });
  }, [docRef, t]);

  const refreshJobRecommendations = useCallback(() => {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
    if (current && view) {
      setJobRecommendation({ documentId: current.documentId!, factBase: resolveResumeFactBase(current.factBase, view), requestId: ++recommendationRequestRef.current });
    }
  }, [docRef, recommendationRequestRef, setJobRecommendation]);

  const [matchReview, setMatchReview] = useState<ReviewedMatchPacket>();
  const handleApplyCustomResume = useCallback((payload: ReviewedMatchPacket) => {
    commitPendingUpdate();
    setMatchReview(payload);
  }, [commitPendingUpdate]);

  const [editionRequest, setEditionRequest] = useState<EditionActionRequest & { jobId: string }>();
  const handleEditionAction = useCallback((resumeId: string, action: EditionActionRequest["action"]) => {
    const current = docRef.current;
    const view = current?.resumeViews.find(row => row.id === resumeId);
    if (!current || !view) {
      setActionError(t("现稿已移除，请从原岗位的「本岗位简历」核对历史批准稿。", "Check the removed edition in version history."));
      return;
    }
    let confirmed: string | null = null;
    try { confirmed = localStorage.getItem(editionLinkKey(current.documentId ?? "default", view)); } catch { /* use the receipt */ }
    const jobId = resolveEditionLink(view, peekOpportunityLibrary().library.jobs, confirmed).linked;
    if (!jobId) {
      setActionError(t("请先在机会库中关联这份简历与岗位。", "Link this edition to a saved job first."));
      return;
    }
    setEditionRequest({ jobId, resumeId, action, requestId: crypto.randomUUID() });
    emitShellEvent("betterme:open-opportunity", { jobId });
  }, [docRef, setActionError, t]);
  const consumeEditionRequest = useCallback((id: string) => {
    setEditionRequest(current => current?.requestId === id ? undefined : current);
  }, []);

  const handleSelectForResume = useCallback((job: DrawerJobContext) => {
    const viewId = docRef.current?.activeResumeId;
    if (viewId) setReplacementSelection({ viewId, job });
    setJobRecommendation(null);
    commitPendingUpdate();
    setWorkspaceTab("content");
    showResumeEditor();
  }, [commitPendingUpdate, docRef, setJobRecommendation, setWorkspaceTab]);

  const avatarInitial = useMemo(() => (bgDoc ? resolveUserAvatarInitial(bgDoc.factBase, currentPrincipal(), "我") : "我"), [bgDoc]);

  const careerTaskConfig = useMemo(
    () => ({
      workspaceKey: bgDoc?.documentId ?? "default",
      sourceResumeId: bgActiveResume?.id ?? "default",
      sourceResumeName: bgActiveResume?.name ?? "Default",
      sourceFingerprint: careerSourceFingerprint,
      onSave: handleSaveCareerTask,
      onCommitFact: handleCommitCareerFact,
      onReconcile: reconcileCareerWorkspace,
      onCaptureSourceVersion: captureCareerSource,
      onReadSourceVersion: readCareerSourceVersion,
      onShareSource: shareCareerSource,
      onProtectSourceVersion: protectCareerSourceVersion,
    }),
    [bgDoc?.documentId, bgActiveResume?.id, bgActiveResume?.name, careerSourceFingerprint, handleSaveCareerTask, handleCommitCareerFact, reconcileCareerWorkspace, captureCareerSource, readCareerSourceVersion, shareCareerSource, protectCareerSourceVersion],
  );

  return {
    llmConfig,
    handleSaveLlmConfig,
    agentDrawerJob,
    setAgentDrawerJob,
    resumeDiscovery,
    setResumeDiscovery,
    openResumeDiscovery,
    backgroundWatch,
    setBackgroundWatch,
    openBackgroundWatch,
    inventoryWriting,
    refreshJobRecommendations,
    activeResume,
    effectiveFactBase,
    bgDoc,
    bgActiveResume,
    bgEffectiveFactBase,
    projected, projectDelivery,
    careerSourceFingerprint,
    careerBridge,
    editorJob,
    targetJdText,
    inventoryMaterial,
    currentInventory,
    assertInventorySource,
    openInventory,
    issues,
    editorialFindings,
    matchReadiness,
    resumeEditContext,
    inventoryFields,
    copilotSources,
    hasIncompleteDraft,
    agentSources,
    linkedResumeNames,
    evidenceWorkspace,
    desktopTelemetry,
    phoneResumeStack,
    avatarInitial,
    careerTaskConfig,
    handleApplyCustomResume,
    matchReview, setMatchReview, editionRequest, handleEditionAction, consumeEditionRequest, listHistoryVersions,
    saveReviewedVersion,
    handleSelectForResume,
  };
}
