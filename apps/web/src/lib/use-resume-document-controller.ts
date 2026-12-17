import { useCallback, useEffect, useRef, useState, type ChangeEvent, type MutableRefObject } from "react";
import {
  createDefaultResumeView,
  factBaseToJsonResume,
  isJsonResumePayload,
  jsonResumeToFactBase,
  resolveResumeFactBase,
  syncResumeViewsWithFactBase,
  type FactBase,
  type Locale,
  type ResumeView,
  type TextStyleRange,
} from "@better-me/core";
import {
  createInitialDocument,
  exportDocumentJson,
  parseDocumentJson,
  type BetterMeDocument,
  type DocumentFieldChange,
  type DocumentVersion,
} from "@better-me/storage";
import type { InventoryView } from "@better-me/agent-contracts";
import { applyResumeTranslations, translationCandidateAnchors, type TranslationCandidate, type TranslationField } from "./resume-translation";
import { applyResumeProposal, type ResumeProposalWrite } from "./resume-agent-context";
import { isolateJobDraft, openJobDraft, removeResumeView, selectJobBase, selectJobLanguage } from "./resume-views";
import { preserveRequirementReviews } from "./requirement-evidence";
import { rebaseViewTextStyles } from "./text-formatting";
import type { PreviewFollowChannel } from "./preview-follow";
import type { IssueNavigationRequest } from "./issue-navigation";
import { peekOpportunityLibrary, type Opportunity } from "./opportunities";
import type { WorkspacePage, WorkspaceTab } from "./workspace-navigation";
import type { useDocumentUndo } from "./useDocumentUndo";
import type { DocumentUpdateOptions } from "./useDocumentPersistence";
import type { useConfirm } from "../components/ConfirmationDialog";

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function shallowRecordsEqual(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]!;
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function optionalStringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return stringArraysEqual(a, b);
}

export function stabilizeSyncedResumeViews(prevViews: ResumeView[], nextViews: ResumeView[]): ResumeView[] {
  if (prevViews === nextViews) return prevViews;
  if (prevViews.length !== nextViews.length) return nextViews;
  let changed = false;
  const stabilized = nextViews.map((nextView, index) => {
    const prevView = prevViews[index];
    if (!prevView || prevView === nextView) return nextView;
    const prevClaimsAll = prevView.claimSelection === "all" || (!prevView.claimSelection && prevView.includedClaimIds.length === 0);
    const prevExpsAll = prevView.experienceSelection === "all" || (!prevView.experienceSelection && prevView.includedExperienceIds.length === 0);
    const prevRec = prevView as unknown as Record<string, unknown>;
    const nextRec = nextView as unknown as Record<string, unknown>;
    if (
      prevView.id === nextView.id &&
      prevView.name === nextView.name &&
      prevView.updatedAt === nextView.updatedAt &&
      prevView.locale === nextView.locale &&
      prevView.templateId === nextView.templateId &&
      prevView.themeId === nextView.themeId &&
      shallowRecordsEqual(
        prevView.themeOverrides as Record<string, unknown> | undefined,
        nextView.themeOverrides as Record<string, unknown> | undefined,
      ) &&
      shallowRecordsEqual(
        prevView.layout as Record<string, unknown> | undefined,
        nextView.layout as Record<string, unknown> | undefined,
      ) &&
      optionalStringArraysEqual(prevView.sectionOrder, nextView.sectionOrder) &&
      shallowRecordsEqual(
        prevView.sectionVisibility as Record<string, unknown> | undefined,
        nextView.sectionVisibility as Record<string, unknown> | undefined,
      ) &&
      shallowRecordsEqual(
        prevView.profileVisibility as Record<string, unknown> | undefined,
        nextView.profileVisibility as Record<string, unknown> | undefined,
      ) &&
      prevView.resumePreset === nextView.resumePreset &&
      prevView.targetJdId === nextView.targetJdId &&
      prevRec.careerTaskReceipt === nextRec.careerTaskReceipt &&
      prevView.isolatedFactBase === nextView.isolatedFactBase &&
      (prevView.claimSelection === nextView.claimSelection || (prevClaimsAll && nextView.claimSelection === "all")) &&
      (prevView.experienceSelection === nextView.experienceSelection || (prevExpsAll && nextView.experienceSelection === "all")) &&
      prevView.textStyles === nextView.textStyles &&
      stringArraysEqual(prevView.includedClaimIds, nextView.includedClaimIds) &&
      stringArraysEqual(prevView.includedExperienceIds, nextView.includedExperienceIds)
    ) {
      return prevView;
    }
    changed = true;
    return nextView;
  });
  return changed ? stabilized : prevViews;
}

export function downloadJson(content: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface UseResumeDocumentControllerParams {
  doc: BetterMeDocument | null;
  docRef: MutableRefObject<BetterMeDocument | null>;
  activeResume: ResumeView | null;
  statusExternalConflict: boolean;
  update: (next: BetterMeDocument, options?: DocumentUpdateOptions) => void;
  replace: (next: BetterMeDocument, label: string, source?: "import" | "restore") => Promise<boolean>;
  restoreField: (change: DocumentFieldChange, label: string) => Promise<boolean>;
  protectEdit: (label: string) => Promise<boolean>;
  docUndo: ReturnType<typeof useDocumentUndo<BetterMeDocument>>;
  confirm: ReturnType<typeof useConfirm>;
  t: (zh: string, en: string) => string;
  setPage: (page: WorkspacePage) => void;
  setWorkspaceTab: (tab: WorkspaceTab | ((prev: WorkspaceTab) => WorkspaceTab)) => void;
  previewFollowChannel: PreviewFollowChannel;
  issueRequestIdRef: MutableRefObject<number>;
  setIssueNavigation: (next: IssueNavigationRequest | null) => void;
  setEditorFocusAnchor: (next: { anchor: string; requestId: number } | null) => void;
  setTranslationReveal: (next: { requestId: number; anchors: string[]; count: number } | null) => void;
  setEditorTranslationSync: (next: { requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null) => void;
  setIsMenuOpen: (open: boolean) => void;
  setInventoryReview: (next: InventoryView | null) => void;
  setInventoryOpen: (open: boolean) => void;
  setInventoryInvite: (next: string | undefined) => void;
  onImportedRecommendation: (documentId: string, factBase: FactBase) => void;
}

export function useResumeDocumentController(params: UseResumeDocumentControllerParams) {
  const {
    docRef,
    statusExternalConflict,
    update,
    replace,
    restoreField,
    protectEdit,
    docUndo,
    confirm,
    t,
    setPage,
    setWorkspaceTab,
    previewFollowChannel,
    issueRequestIdRef,
    setIssueNavigation,
    setEditorFocusAnchor,
    setTranslationReveal,
    setEditorTranslationSync,
    setIsMenuOpen,
    setInventoryReview,
    setInventoryOpen,
    setInventoryInvite,
    onImportedRecommendation,
  } = params;

  const onImportedRecommendationRef = useRef(onImportedRecommendation);
  onImportedRecommendationRef.current = onImportedRecommendation;

  const [isRestoring, setIsRestoring] = useState(false);
  const [actionError, setActionError] = useState("");
  const [undoFeedback, setUndoFeedback] = useState<string | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const restoreOperationRef = useRef(0);

  const clearDocumentUndo = useCallback(() => {
    docUndo.clear();
    if (undoTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoFeedback(null);
  }, [docUndo]);

  useEffect(
    () => () => {
      if (undoTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
    },
    [],
  );

  const showUndoFeedback = useCallback((label: string) => {
    setUndoFeedback(label);
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setUndoFeedback(null);
      undoTimerRef.current = null;
    }, 1800);
  }, []);

  const edit = useCallback(
    (next: BetterMeDocument, options: DocumentUpdateOptions = { immediate: true }) => {
      next = isolateJobDraft(next);
      if (docRef.current) docUndo.record(docRef.current);
      restoreOperationRef.current += 1;
      setIsRestoring(prev => (prev ? false : prev));
      setActionError(prev => (prev ? "" : prev));
      docRef.current = next;
      update(next, options);
    },
    [docRef, docUndo, update],
  );

  const undoCurrent = useCallback((): boolean => {
    const current = docRef.current;
    if (!current) return false;
    const prev = docUndo.undo(current);
    if (!prev) return false;
    restoreOperationRef.current += 1;
    setIsRestoring(v => (v ? false : v));
    setActionError(v => (v ? "" : v));
    docRef.current = prev;
    update(prev, { immediate: true });
    showUndoFeedback(t("已撤销修改", "Undone"));
    return true;
  }, [docRef, docUndo, update, showUndoFeedback, t]);

  const redoCurrent = useCallback((): boolean => {
    const current = docRef.current;
    if (!current) return false;
    const next = docUndo.redo(current);
    if (!next) return false;
    restoreOperationRef.current += 1;
    setIsRestoring(v => (v ? false : v));
    setActionError(v => (v ? "" : v));
    docRef.current = next;
    update(next, { immediate: true });
    showUndoFeedback(t("已重做修改", "Redone"));
    return true;
  }, [docRef, docUndo, update, showUndoFeedback, t]);

  const updateFactBase = useCallback(
    (factBase: FactBase) => {
      if (!docRef.current) return;
      const current = isolateJobDraft(docRef.current);
      const next = { ...factBase, updatedAt: new Date().toISOString() };
      const view = current.resumeViews.find(item => item.id === current.activeResumeId);
      const previous = view ? resolveResumeFactBase(current.factBase, view) : current.factBase;
      const isolated = Boolean(view?.isolatedFactBase);
      const synced = syncResumeViewsWithFactBase(previous, next, current.resumeViews, current.activeResumeId, isolated ? "isolated" : "shared");
      const rebased = rebaseViewTextStyles(previous, next, synced, isolated ? view!.id : undefined);
      const resumeViews = stabilizeSyncedResumeViews(current.resumeViews, rebased);
      edit(
        {
          ...current,
          factBase: isolated ? current.factBase : next,
          resumeViews,
        },
        { immediate: false },
      );
    },
    [docRef, edit],
  );

  const updateResume = useCallback(
    (view: ResumeView) => {
      const current = docRef.current;
      if (!current) return;
      edit({
        ...current,
        resumeViews: current.resumeViews.map(item => (item.id === view.id ? { ...view, updatedAt: new Date().toISOString() } : item)),
      });
    },
    [docRef, edit],
  );

  const updateStyles = useCallback(
    (key: string, ranges: TextStyleRange[]) => {
      const current = docRef.current;
      const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
      if (view) updateResume({ ...view, textStyles: { ...view.textStyles, [key]: ranges } });
    },
    [docRef, updateResume],
  );

  const setResumeLocale = useCallback(
    (locale: Locale) => {
      const current = docRef.current;
      const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
      if (view) updateResume({ ...view, locale });
    },
    [docRef, updateResume],
  );

  const setTemplate = useCallback(
    (templateId: string) => {
      const current = docRef.current;
      const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
      if (view) updateResume({ ...view, templateId });
    },
    [docRef, updateResume],
  );

  const adoptEnglishTranslation = useCallback(
    (
      documentId: string | undefined,
      resumeId: string,
      fields: TranslationField[],
      candidates: TranslationCandidate[],
    ) => {
      const current = docRef.current && isolateJobDraft(docRef.current);
      const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
      if (!current || !view || current.documentId !== documentId || view.id !== resumeId || statusExternalConflict) {
        throw new Error(t("简历已切换或存在其他窗口修改，未写入。", "The resume changed or has an external conflict. Nothing was written."));
      }
      const previous = resolveResumeFactBase(current.factBase, view);
      const now = new Date().toISOString();
      const next = { ...applyResumeTranslations(previous, view, fields, candidates), updatedAt: now };
      const isolated = Boolean(view.isolatedFactBase);
      const synced = syncResumeViewsWithFactBase(previous, next, current.resumeViews, resumeId, isolated ? "isolated" : "shared");
      const resumeViews = rebaseViewTextStyles(previous, next, synced, isolated ? resumeId : undefined).map(item =>
        item.id === resumeId ? { ...item, locale: "en" as const, updatedAt: now } : item,
      );
      edit({ ...current, factBase: isolated ? current.factBase : next, resumeViews });
      const anchors = translationCandidateAnchors(candidates);
      const requestId = ++issueRequestIdRef.current;
      setTranslationReveal({ requestId, anchors, count: candidates.length });
      setEditorTranslationSync({ requestId, mode: "bilingual", anchors });
      setEditorFocusAnchor(null);
      setIssueNavigation(null);
      setWorkspaceTab("content");
    },
    [docRef, statusExternalConflict, t, edit, issueRequestIdRef, setTranslationReveal, setEditorTranslationSync, setEditorFocusAnchor, setIssueNavigation, setWorkspaceTab],
  );

  const handleApplyResumeProposal = useCallback(
    async (proposal: ResumeProposalWrite) => {
      if (statusExternalConflict) {
        return {
          ok: false,
          message: t(
            "另一窗口有尚未处理的简历修改；为保护双方内容，本次未写入。请先处理窗口冲突后重新生成建议。",
            "Another window has resume edits. Nothing was written; resolve the window conflict and regenerate the proposal.",
          ),
        };
      }
      const current = docRef.current;
      if (!current) return { ok: false, message: t("简历尚未就绪，未写入。", "The resume is not ready. Nothing was written.") };
      const applied = applyResumeProposal(current, proposal);
      if (!applied.ok) {
        if (applied.reason === "approved") return { ok: false, message: t("已确认的投递稿不能直接改写，请先创建副本。", "Duplicate the approved edition before editing.") };
        if (applied.reason === "unsupported") return { ok: false, message: t("请先核对新增技术、本人职责和测试条件，补充依据后再写入。", "Check new technologies, personal contributions and test conditions before applying.") };
        return {
          ok: false,
          message:
            applied.reason === "novel_numbers"
              ? t(
                  `事实保真守卫已拦截：检测到原文未出现的新增数字（${applied.novelNumbers.join("、")}），请先核实或删除后再提交。`,
                  `Blocked by Fact-Preservation Guard: novel number(s) not in source (${applied.novelNumbers.join(", ")}). Verify or remove before applying.`,
                )
              : applied.reason === "conflict"
                ? t(
                    "建议生成后原文已变化或目标已删除；未写入。请重新读取简历并生成建议。",
                    "The source changed or target was removed after this proposal was generated. Nothing was written; regenerate it from the current resume.",
                  )
                : t("建议内容无效，未写入。", "The proposed text is invalid. Nothing was written."),
        };
      }
      const view = current.resumeViews.find(item => item.id === current.activeResumeId)!;
      const nextView = applied.document.resumeViews.find(item => item.id === current.activeResumeId)!;
      const previous = resolveResumeFactBase(current.factBase, view);
      const next = resolveResumeFactBase(applied.document.factBase, nextView);
      const isolated = Boolean(nextView.isolatedFactBase);
      const synced = syncResumeViewsWithFactBase(previous, next, applied.document.resumeViews, current.activeResumeId, isolated ? "isolated" : "shared");
      edit({ ...applied.document, resumeViews: synced });
      return {
        ok: true,
        message: t(
          "已批准并提交到简历保存流程。草稿立即受保护；完整版本按当前自动保存设置保存，可在历史版本中恢复。",
          "Approved and submitted to the resume save flow. The draft is protected immediately; the complete version follows your autosave setting and can be restored from history.",
        ),
      };
    },
    [statusExternalConflict, docRef, t, edit],
  );

  const handleApplyWritingProposal = useCallback(
    async (proposal: ResumeProposalWrite) => {
      const before = docRef.current;
      if (statusExternalConflict || !(await protectEdit(t("伴写修改前", "Before writing suggestion")))) {
        return {
          ok: false,
          message: t(
            "未能保护修改前的版本，本次没有写入；请先保存或下载备份。",
            "Could not protect the previous version. Nothing was written; save or download a backup first.",
          ),
        };
      }
      if (docRef.current !== before) {
        return {
          ok: false,
          message: t("简历已切换或原文有新修改，本次没有写入，请重新核对。", "Resume changed. Nothing was written; review the suggestion again."),
        };
      }
      return handleApplyResumeProposal(proposal);
    },
    [docRef, statusExternalConflict, protectEdit, t, handleApplyResumeProposal],
  );

  const handleImportResumeSuccess = useCallback(
    async (factBase: FactBase, _rawText: string, fileName: string) => {
      const view = createDefaultResumeView(factBase);
      view.name = fileName.replace(/\.[^.]+$/, "") || t("我的简历", "My resume");
      restoreOperationRef.current += 1;
      setIsRestoring(false);
      const documentId = crypto.randomUUID();
      if (!(await replace({ documentId, factBase, resumeViews: [view], activeResumeId: view.id }, t(`导入 · ${fileName}`, `Import · ${fileName}`), "import"))) {
        throw new Error(
          t(
            "导入结果未能保存，当前简历已保留。请检查浏览器空间与字段格式。",
            "Could not save the import. Your current resume is preserved. Check local storage space and field values.",
          ),
        );
      }
      clearDocumentUndo();
      onImportedRecommendationRef.current(documentId, factBase);
      setInventoryReview(null);
      setInventoryOpen(false);
      setInventoryInvite(documentId);
      setIssueNavigation(null);
      setWorkspaceTab("content");
      setPage("resume");
    },
    [t, replace, clearDocumentUndo, setInventoryReview, setInventoryOpen, setInventoryInvite, setIssueNavigation, setWorkspaceTab, setPage],
  );

  const handleExportBackup = useCallback(() => {
    const current = docRef.current;
    if (!current) return;
    try {
      downloadJson(exportDocumentJson(current), `better-me-backup-${new Date().toISOString().slice(0, 10)}.json`);
    } catch {
      downloadJson(
        JSON.stringify(current, (_key, value) => (typeof value === "number" && !Number.isFinite(value) ? null : value), 2),
        `better-me-draft-${new Date().toISOString().slice(0, 10)}.json`,
      );
      setActionError(
        t(
          "已下载未完成草稿。补齐必填字段后，可以导出可恢复的完整备份。",
          "Downloaded the incomplete draft. Complete required fields to export a full, restorable backup.",
        ),
      );
    }
    setIsMenuOpen(false);
  }, [docRef, t, setIsMenuOpen]);

  const handleExportJsonResume = useCallback(() => {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId) ?? current?.resumeViews[0];
    if (!current || !view) return;
    const facts = resolveResumeFactBase(current.factBase, view);
    const jsonResume = factBaseToJsonResume(facts, view.locale);
    downloadJson(`${JSON.stringify(jsonResume, null, 2)}\n`, `resume-jsonresume-${new Date().toISOString().slice(0, 10)}.json`);
    setIsMenuOpen(false);
  }, [docRef, setIsMenuOpen]);

  const handleExportInteractivePortfolio = useCallback(async () => {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId) ?? current?.resumeViews[0];
    if (!current || !view) return;
    const facts = resolveResumeFactBase(current.factBase, view);
    const { exportInteractivePortfolioHtml } = await import("./interactive-portfolio-export");
    const html = exportInteractivePortfolioHtml({ factBase: facts, view, locale: view.locale, includeContact: false });
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `better-me-portfolio-${new Date().toISOString().slice(0, 10)}.html`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setIsMenuOpen(false);
  }, [docRef, setIsMenuOpen]);

  const handleFileSelected = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const operation = ++restoreOperationRef.current;
      setIsRestoring(true);
      setActionError("");
      void file
        .text()
        .then(async raw => {
          if (operation !== restoreOperationRef.current) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            /* fall through to parseDocumentJson error */
          }
          if (isJsonResumePayload(parsed)) {
            const importedFacts = jsonResumeToFactBase(parsed);
            const view = createDefaultResumeView(importedFacts);
            view.name = file.name.replace(/\.[^.]+$/, "") || t("JSON Resume 导入", "Imported JSON Resume");
            const documentId = crypto.randomUUID();
            const saved = await replace(
              { documentId, factBase: importedFacts, resumeViews: [view], activeResumeId: view.id },
              t(`导入 JSON Resume · ${file.name}`, `Import JSON Resume · ${file.name}`),
              "import",
            );
            if (saved) {
              clearDocumentUndo();
              setIssueNavigation(null);
            }
            if (operation === restoreOperationRef.current && !saved) {
              setActionError(t("JSON Resume 导入未能保存，当前简历已保留。", "Could not save the JSON Resume import. Your current resume is preserved."));
            }
            return;
          }
          const restored = parseDocumentJson(raw);
          restored.documentId ??= crypto.randomUUID();
          const saved = await replace(
            preserveRequirementReviews(restored, docRef.current),
            t(`恢复备份 · ${file.name}`, `Restore backup · ${file.name}`),
            "restore",
          );
          if (saved) {
            clearDocumentUndo();
            setIssueNavigation(null);
          }
          if (operation === restoreOperationRef.current && !saved) {
            setActionError(t("备份未能保存，当前简历已保留。", "Could not save the backup. Your current resume is preserved."));
          }
        })
        .catch(error => {
          if (operation === restoreOperationRef.current) {
            setActionError(
              error instanceof Error
                ? t(`恢复失败：${error.message}`, `Restore failed: ${error.message}`)
                : t("备份读取失败，请选择有效的 BetterMe 或 JSON Resume 文件。", "Could not read the file. Select a valid BetterMe backup or JSON Resume file."),
            );
          }
        })
        .finally(() => {
          if (operation === restoreOperationRef.current) setIsRestoring(false);
        });
      setIsMenuOpen(false);
    },
    [docRef, replace, clearDocumentUndo, setIssueNavigation, setIsMenuOpen, t],
  );

  const resetDemo = useCallback(async () => {
    setIsMenuOpen(false);
    if (
      !(await confirm(
        t(
          "恢复演示简历？当前有效文档会先记录到历史版本。未完成草稿建议先下载备份。",
          "Reset to the demo resume? The current complete document will be saved to history first. Download a backup of any incomplete draft.",
        ),
        { title: t("恢复演示", "Reset demo"), confirmLabel: t("恢复演示", "Reset demo"), danger: true },
      ))
    ) {
      return;
    }
    restoreOperationRef.current += 1;
    setIsRestoring(false);
    if (await replace(createInitialDocument(), t("恢复演示简历", "Reset demo resume"), "import")) {
      clearDocumentUndo();
      setIssueNavigation(null);
    }
  }, [setIsMenuOpen, confirm, t, replace, clearDocumentUndo, setIssueNavigation]);

  const deleteResumeView = useCallback(
    async (id: string) => {
      setIsMenuOpen(false);
      if (
        !(await confirm(
          t("删除这份简历视图？真实经历保留，其他简历不受影响。", "Delete this resume view? Your experience and other resumes will be kept."),
          { title: t("删除简历视图", "Delete resume view"), confirmLabel: t("删除视图", "Delete view"), danger: true },
        ))
      ) {
        return;
      }
      const current = docRef.current;
      if (!current || !current.resumeViews.some(view => view.id === id)) return;
      try {
        edit(removeResumeView(current, id));
      } catch (error) {
        setActionError(error instanceof Error ? error.message : t("简历视图删除失败。", "Could not delete the resume view."));
      }
    },
    [setIsMenuOpen, confirm, t, docRef, edit],
  );

  const restoreVersion = useCallback(
    async (version: DocumentVersion) => {
      restoreOperationRef.current += 1;
      setIsRestoring(false);
      setActionError("");
      const restored = preserveRequirementReviews(version.document, docRef.current);
      const saved = await replace(restored, t(`恢复 · ${version.label}`, `Restore · ${version.label}`), "restore");
      if (saved) {
        clearDocumentUndo();
        setIssueNavigation(null);
      }
      return saved;
    },
    [docRef, replace, clearDocumentUndo, t, setIssueNavigation],
  );

  const restoreVersionField = useCallback(
    async (version: DocumentVersion, change: DocumentFieldChange) => {
      restoreOperationRef.current += 1;
      setIsRestoring(false);
      setActionError("");
      const saved = await restoreField(change, t(`单项恢复 · ${change.label} · ${version.label}`, `Restore field · ${change.label} · ${version.label}`));
      if (saved) {
        setIssueNavigation(null);
        previewFollowChannel.set(null);
      }
      return saved;
    },
    [restoreField, t, setIssueNavigation, previewFollowChannel],
  );

  const selectJobResumeBase = useCallback((jobId: string) => {
    const current = docRef.current;
    if (!current || statusExternalConflict) return;
    const next = selectJobBase(current, jobId);
    if (next !== current) edit(next);
  }, [docRef, edit, statusExternalConflict]);

  const switchJobLanguage = useCallback((jobId: string, sourceId: string, locale: Locale) => {
    const current = docRef.current;
    if (!current || current.activeResumeId !== sourceId || statusExternalConflict) {
      throw new Error(t("请先核对当前底稿与其他窗口的更改。", "Review the current source and any changes in another window."));
    }
    const next = selectJobLanguage(current, jobId, locale);
    if (next !== current) edit(next);
  }, [docRef, edit, statusExternalConflict, t]);

  const createJobResume = useCallback(
    (job: Opportunity) => {
      const current = docRef.current;
      if (!current) return;
      if (statusExternalConflict) {
        setActionError(t("请先处理另一窗口的简历更改，再打开岗位版。", "Resolve the other window’s changes before opening this draft."));
        return;
      }
      const next = openJobDraft(current, job);
      if (next !== current) edit(next);
      setPage("resume");
      setWorkspaceTab("content");
    },
    [docRef, edit, setPage, setWorkspaceTab, statusExternalConflict, t],
  );

  const editJobById = useCallback((jobId: string) => {
    const job = peekOpportunityLibrary().library.jobs.find(item => item.id === jobId);
    if (job) createJobResume(job);
    else setActionError(t("请先在机会库确认目标岗位。", "Confirm the saved job first."));
  }, [createJobResume, t]);

  return {
    isRestoring,
    actionError,
    setActionError,
    undoFeedback,
    restoreOperationRef,
    edit,
    undoCurrent,
    redoCurrent,
    updateFactBase,
    updateResume,
    updateStyles,
    setResumeLocale,
    setTemplate,
    adoptEnglishTranslation,
    handleApplyResumeProposal,
    handleApplyWritingProposal,
    handleImportResumeSuccess,
    handleExportBackup,
    handleExportJsonResume,
    handleExportInteractivePortfolio,
    handleFileSelected,
    resetDemo,
    deleteResumeView,
    restoreVersion,
    restoreVersionField,
    createJobResume,
    selectJobResumeBase,
    switchJobLanguage,
    editJobById,
  };
}
