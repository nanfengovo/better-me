import { DocumentSchema, STORAGE_KEY, createInitialDocument, type LocalJsonStore } from "./local-json.js";
import type { BetterMeDocument } from "./types.js";
import type { DocumentFieldChange } from "./document-diff.js";
import { applyDocumentFieldChange } from "./document-field-restore.js";
import {
  DRAFT_STORAGE_KEY,
  PREVIOUS_DRAFT_STORAGE_KEY,
  DraftDocumentSchema,
  documentFingerprint,
  encodeDraft,
  parseOfficialSavedAt,
  selectPreviousDraftRecovery,
  storageError,
  type DraftRepository,
  type PersistenceState,
  type PersistenceStatus,
  type ReviewAuthorization,
  type ReviewedWrite,
  type VersionKind,
} from "./history-fingerprint.js";
import type { LocalDocumentHistory } from "./history-idb.js";
import { EvidenceArchiveError, resolveLatestDraftCandidate } from "./history-retention.js";

export interface ControllerLoadHost {
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  readonly store: LocalJsonStore;
  readonly history: LocalDocumentHistory;
  readonly draftRepository: DraftRepository;
  readonly previousDraftRepository: DraftRepository;
  readonly storageKey?: string;
  readonly draftStorageKey?: string;
  readonly previousDraftStorageKey?: string;
  getState(): PersistenceState;
  nextOperation(): number;
  isCurrentOperation(operation: number): boolean;
  setDraftTimestamp(timestamp: number): void;
  rememberPersisted(document: BetterMeDocument | null): void;
  hasPendingChanges(document?: BetterMeDocument | null): boolean;
  waitingMessage(document: BetterMeDocument): string;
  writeDraft(document: BetterMeDocument): PersistenceStatus;
  scheduleAutoSave(): void;
  emit(patch: Partial<PersistenceState>): void;
}

export async function executeControllerLoad(host: ControllerLoadHost): Promise<void> {
  const operation = host.nextOperation();
  let official: BetterMeDocument | null = null;
  let loadError: string | null = null;
  let draft: BetterMeDocument | null = null;
  let draftSavedAt: string | undefined;
  let rawOfficialRecovery: string | undefined;
  let rawPreviousDraftRecovery: string | undefined;
  let officialSavedAt: string | undefined;
  let localDraftRaw: string | null = null;
  let indexedDraftRaw: string | null = null;
  const storageKey = host.storageKey ?? STORAGE_KEY;
  const draftStorageKey = host.draftStorageKey ?? DRAFT_STORAGE_KEY;
  const previousDraftStorageKey = host.previousDraftStorageKey ?? PREVIOUS_DRAFT_STORAGE_KEY;
  try {
    rawPreviousDraftRecovery = host.storage.getItem(previousDraftStorageKey) ?? undefined;
  } catch {
    loadError = loadError ?? "浏览器拒绝读取切换前草稿，请检查本地存储权限。";
  }
  try {
    const backup = await host.previousDraftRepository.load();
    rawPreviousDraftRecovery = selectPreviousDraftRecovery(rawPreviousDraftRecovery, backup);
  } catch {
    /* The primary previous draft remains available. */
  }
  try {
    indexedDraftRaw = await host.draftRepository.load();
  } catch {
    /* localStorage remains the primary path; IndexedDB is an overflow recovery copy. */
  }

  const backupReadError = loadError;
  while (host.isCurrentOperation(operation)) {
    let before: string | null | undefined;
    let officialRaw: string | null | undefined;
    loadError = backupReadError;
    try {
      before = host.storage.getItem(storageKey);
    } catch {
      loadError ??= "浏览器拒绝读取本地简历，请检查本地存储权限。";
    }
    try {
      official = await host.store.load();
    } catch (error) {
      official = null;
      loadError = error instanceof Error ? error.message : "本地简历读取失败，原文已保留。";
    }
    try {
      officialRaw = host.storage.getItem(storageKey);
    } catch {
      loadError ??= "浏览器拒绝读取本地简历，请检查本地存储权限。";
    }
    if (before !== officialRaw) continue;
    if (official && officialRaw) {
      officialSavedAt = parseOfficialSavedAt(officialRaw);
    } else if (officialRaw != null && loadError) {
      rawOfficialRecovery = officialRaw;
    }
    break;
  }
  if (!host.isCurrentOperation(operation)) return;
  try {
    localDraftRaw = host.storage.getItem(draftStorageKey);
  } catch {
    loadError ??= "浏览器拒绝读取草稿，请检查本地存储权限。";
  }

  const { latestDraft, rawDraftRecovery } = resolveLatestDraftCandidate(localDraftRaw, indexedDraftRaw);
  if (latestDraft && (!officialSavedAt || Date.parse(latestDraft.savedAt) > Date.parse(officialSavedAt))) {
    draft = latestDraft.document;
    draftSavedAt = latestDraft.savedAt;
    host.setDraftTimestamp(Date.parse(draftSavedAt));
  }
  const doc = draft ?? official ?? (loadError ? null : createInitialDocument());
  const valid = doc ? DocumentSchema.safeParse(doc).success : false;
  host.rememberPersisted(official);
  const hasPendingChanges = host.hasPendingChanges(doc);
  host.emit({
    doc,
    ready: true,
    loadError: doc ? null : loadError,
    status: {
      kind: doc ? (hasPendingChanges || !valid ? "draft" : "saved") : "error",
      message: doc && hasPendingChanges ? `${draft ? "已恢复编辑草稿。" : ""}${host.waitingMessage(doc)}` : official ? "已读取本地简历" : "本地简历已就绪",
      hasPendingChanges,
      draftSavedAt,
      recoveredDraft: !!draft,
      rawDraftRecovery,
      rawOfficialRecovery,
      rawPreviousDraftRecovery,
      historyError: loadError && doc ? `${loadError} 当前已从草稿恢复，请先下载备份。` : undefined,
    },
  });
  if (doc && host.isCurrentOperation(operation) && !official && !draft && !loadError && rawDraftRecovery === undefined) {
    const protection = host.writeDraft(doc);
    host.emit({ status: protection.kind === "error" ? protection : { ...host.getState().status, draftSavedAt: protection.draftSavedAt } });
  }
  if (official && host.isCurrentOperation(operation)) {
    try {
      const versions = await host.history.list();
      if (host.isCurrentOperation(operation) && (!versions[0] || documentFingerprint(versions[0].document) !== documentFingerprint(official))) {
        await host.history.append(official, "会话起点 · 上次完整版本", "checkpoint");
      }
    } catch (error) {
      if (host.isCurrentOperation(operation)) {
        host.emit({ status: { ...host.getState().status, historyError: error instanceof Error ? error.message : "会话起点未能保存到版本库，请下载备份。" } });
      }
    }
  }
  if (doc && !loadError && host.isCurrentOperation(operation)) host.scheduleAutoSave();
}

export interface RestoreFieldHost {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly history: LocalDocumentHistory;
  readonly previousDraftRepository: DraftRepository;
  readonly previousDraftStorageKey?: string;
  getState(): PersistenceState;
  clearAutoSaveTimer(): void;
  nextOperation(): number;
  isCurrentOperation(operation: number): boolean;
  hasPendingChanges(document?: BetterMeDocument | null): boolean;
  rememberPersisted(document: BetterMeDocument | null): void;
  writeDraft(document: BetterMeDocument): PersistenceStatus;
  writeOfficial(document: BetterMeDocument, operation: number): Promise<boolean>;
  emit(patch: Partial<PersistenceState>): void;
}

export async function executeRestoreField(
  host: RestoreFieldHost,
  change: DocumentFieldChange,
  label = "恢复单项差异",
): Promise<boolean> {
  const initialState = host.getState();
  const previous = initialState.doc;
  if (!initialState.ready || !previous) throw new Error("当前简历尚未就绪，请稍后重新比较。");
  if (initialState.status.externalConflict) {
    throw new Error("另一窗口修改了这份简历。请先处理窗口冲突，再重新比较并恢复单项差异；当前内容未被覆盖。");
  }
  const applied = applyDocumentFieldChange(previous, change);
  if (!applied.ok) throw new Error(applied.message);
  const draft = DraftDocumentSchema.safeParse(applied.document);
  if (!draft.success) throw new Error("单项恢复后的草稿结构无效，当前编辑未被修改。");
  const next = draft.data as BetterMeDocument;
  const validNext = DocumentSchema.safeParse(next);
  const validPrevious = DocumentSchema.safeParse(previous);
  host.clearAutoSaveTimer();
  const operation = host.nextOperation();
  const assertCurrent = () => {
    if (!host.isCurrentOperation(operation) || host.getState().status.externalConflict) {
      throw new Error("当前编辑或其他窗口的数据已变化，未继续应用该项恢复。请重新比较后再操作。");
    }
  };
  const fail = (message: string, historyError?: string): never => {
    if (host.isCurrentOperation(operation)) {
      host.emit({ status: { ...host.getState().status, kind: "error", message, ...(historyError ? { historyError } : {}) } });
    }
    throw new Error(message);
  };
  try {
    if (validPrevious.success) {
      await host.history.append(validPrevious.data as BetterMeDocument, "单项恢复前 · 当前编辑", "checkpoint");
      assertCurrent();
    } else {
      const rawPrevious = encodeDraft({ schemaVersion: 1, savedAt: new Date().toISOString(), document: DraftDocumentSchema.parse(previous) });
      try {
        host.storage.setItem(host.previousDraftStorageKey ?? PREVIOUS_DRAFT_STORAGE_KEY, rawPrevious);
      } catch {
        await host.previousDraftRepository.save(rawPrevious);
      }
      assertCurrent();
      host.emit({ status: { ...host.getState().status, rawPreviousDraftRecovery: rawPrevious } });
    }
  } catch (error) {
    if (!host.isCurrentOperation(operation) || host.getState().status.externalConflict) throw error;
    fail("无法保护恢复前的当前编辑，该项尚未恢复。请先下载备份或检查本地存储。", error instanceof Error ? error.message : "恢复前快照保存失败。");
  }
  assertCurrent();
  const adjustmentNotice = applied.adjustments.length ? ` ${applied.adjustments.join("；")}` : "";
  if (!validNext.success) {
    const status = host.writeDraft(next);
    if (status.kind === "error") fail(`${status.message} 该项尚未恢复，当前编辑仍保留。`);
    host.emit({
      doc: next,
      status: {
        ...status,
        kind: "draft",
        hasPendingChanges: host.hasPendingChanges(next),
        message: `该项已恢复并保存为本地草稿；其他未完成字段仍保留，尚未生成完整版本。${adjustmentNotice}`,
      },
    });
    return true;
  }
  try {
    if (!(await host.writeOfficial(validNext.data as BetterMeDocument, operation))) {
      assertCurrent();
      fail("该项尚未保存，请重新比较后再恢复。当前编辑仍保留。");
    }
  } catch (error) {
    if (!host.isCurrentOperation(operation) || host.getState().status.externalConflict) throw error;
    fail(`${storageError(error)} 该项尚未恢复，当前编辑仍保留。`);
  }
  assertCurrent();
  const complete = validNext.data as BetterMeDocument;
  host.rememberPersisted(complete);
  const draftStatus = host.writeDraft(complete);
  host.emit({
    doc: complete,
    loadError: null,
    status: {
      ...draftStatus,
      kind: "saved",
      hasPendingChanges: false,
      message: `该项已恢复并保存，其余当前编辑已保留。${adjustmentNotice}`,
      savedAt: new Date().toISOString(),
      historyError: draftStatus.kind === "error" ? "完整版本已保存；草稿保护失败，请检查存储空间。" : undefined,
    },
  });
  try {
    await host.history.append(complete, label, "restore");
  } catch (error) {
    if (host.isCurrentOperation(operation)) {
      host.emit({
        status: {
          ...host.getState().status,
          historyError: `该项已保存，但恢复结果快照未保存。恢复前内容已保护，可从“单项恢复前 · 当前编辑”快照或切换前草稿撤回。${error instanceof Error ? ` ${error.message}` : ""}`,
        },
      });
    }
  }
  return true;
}

export interface ReplaceDocumentHost {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly history: LocalDocumentHistory;
  readonly previousDraftRepository: DraftRepository;
  readonly previousDraftStorageKey?: string;
  readonly hasCommitLock: boolean;
  getState(): PersistenceState;
  getExternalVersion(): BetterMeDocument | null;
  getPersistedDocument(): BetterMeDocument | null;
  clearAutoSaveTimer(): void;
  nextOperation(): number;
  isCurrentOperation(operation: number): boolean;
  reportUnavailableReviewLock(): void;
  protectExternalVersion(operation: number): Promise<boolean>;
  writeOfficial(
    document: BetterMeDocument,
    operation: number,
    autoSaveRevision?: number,
    review?: ReviewedWrite,
    recoverCorrupt?: boolean,
    restoringFrom?: BetterMeDocument | null,
  ): Promise<boolean>;
  rememberPersisted(document: BetterMeDocument | null): void;
  writeDraft(document: BetterMeDocument): PersistenceStatus;
  emit(patch: Partial<PersistenceState>): void;
}

export async function executeReplaceDocument(
  host: ReplaceDocumentHost,
  next: BetterMeDocument,
  label = "导入简历",
  kind: VersionKind = "import",
  expected?: BetterMeDocument,
  assertAuthorized?: ReviewAuthorization,
): Promise<boolean> {
  const initialState = host.getState();
  if (expected && (initialState.doc !== expected || initialState.status.externalConflict)) return false;
  if (expected && !host.hasCommitLock) {
    host.reportUnavailableReviewLock();
    return false;
  }
  const restoreContent = kind === "restore" || kind === "import";
  const externalVersion = host.getExternalVersion();
  if (
    restoreContent &&
    initialState.status.externalConflict &&
    (initialState.doc?.requirementEvidence?.length ||
      externalVersion?.requirementEvidence?.length ||
      next.requirementEvidence?.length ||
      initialState.doc?.factBase.personalStatements?.length ||
      externalVersion?.factBase.personalStatements?.length ||
      next.factBase.personalStatements?.length)
  ) {
    host.emit({ status: { ...initialState.status, kind: "error", message: "另一窗口修改了当前简历，请先处理窗口冲突，再恢复带有岗位证据的版本。" } });
    return false;
  }
  const review = expected && { expected, baseline: host.getPersistedDocument(), assertAuthorized };
  host.clearAutoSaveTimer();
  const operation = host.nextOperation();
  const parsed = DocumentSchema.safeParse(next);
  if (!parsed.success) {
    host.emit({ status: { ...host.getState().status, kind: "error", message: "目标版本存在未完成或无效字段，当前简历未被替换。" } });
    return false;
  }
  if (host.getState().status.externalConflict) {
    host.emit({ status: { ...host.getState().status, externalConflict: false } });
  }
  try {
    const previous = host.getState().doc;
    if (previous && documentFingerprint(previous) !== documentFingerprint(parsed.data as BetterMeDocument)) {
      const validPrevious = DocumentSchema.safeParse(previous);
      if (validPrevious.success) {
        try {
          await host.history.append(validPrevious.data as BetterMeDocument, "切换前 · 当前编辑", "checkpoint");
        } catch (error) {
          if (host.isCurrentOperation(operation)) {
            host.emit({ status: { ...host.getState().status, kind: "error", message: "无法保护切换前版本，当前简历未被替换。请先下载备份。", historyError: error instanceof Error ? error.message : "版本库保存失败。" } });
          }
          return false;
        }
      } else {
        const rawPrevious = encodeDraft({ schemaVersion: 1, savedAt: new Date().toISOString(), document: DraftDocumentSchema.parse(previous) });
        try {
          host.storage.setItem(host.previousDraftStorageKey ?? PREVIOUS_DRAFT_STORAGE_KEY, rawPrevious);
        } catch {
          await host.previousDraftRepository.save(rawPrevious);
        }
        if (host.isCurrentOperation(operation)) {
          host.emit({ status: { ...host.getState().status, rawPreviousDraftRecovery: rawPrevious } });
        }
      }
    }
    if (!(await host.protectExternalVersion(operation))) return false;
    if (expected && (host.getState().doc !== expected || host.getState().status.externalConflict)) return false;
    if (!(await host.writeOfficial(parsed.data as BetterMeDocument, operation, undefined, review, !expected, restoreContent ? previous : undefined)) || !host.isCurrentOperation(operation)) {
      return false;
    }
    host.rememberPersisted(parsed.data as BetterMeDocument);
    const draftStatus = host.writeDraft(parsed.data as BetterMeDocument);
    host.emit({
      doc: parsed.data as BetterMeDocument,
      loadError: null,
      status: {
        ...draftStatus,
        kind: "saved",
        hasPendingChanges: false,
        message: "已保存为新的当前版本",
        savedAt: new Date().toISOString(),
        historyError: draftStatus.kind === "error" ? "完整版本已保存；草稿保护失败，请检查存储空间。" : undefined,
      },
    });
    try {
      await host.history.append(parsed.data as BetterMeDocument, label, kind);
    } catch (error) {
      if (host.isCurrentOperation(operation)) {
        host.emit({ status: { ...host.getState().status, historyError: error instanceof Error ? error.message : "版本保存失败。" } });
      }
    }
    return !review || (host.isCurrentOperation(operation) && !host.getState().status.externalConflict);
  } catch (error) {
    if (host.isCurrentOperation(operation)) {
      host.emit({ status: { ...host.getState().status, kind: "error", message: error instanceof EvidenceArchiveError ? error.message : `${storageError(error)} 当前简历未被替换。` } });
    }
    return false;
  }
}

export interface ProtectEditHost {
  readonly storage: Pick<Storage, "setItem">;
  readonly history: LocalDocumentHistory;
  readonly previousDraftRepository: DraftRepository;
  readonly previousDraftStorageKey?: string;
  getState(): PersistenceState;
  getOperation(): number;
  isCurrentOperation(operation: number): boolean;
  emit(patch: Partial<PersistenceState>): void;
}

export async function executeProtectEdit(host: ProtectEditHost, label: string): Promise<boolean> {
  const initialState = host.getState();
  const current = initialState.doc;
  const operation = host.getOperation();
  if (!current || !initialState.ready || initialState.status.externalConflict) return false;
  try {
    const valid = DocumentSchema.safeParse(current);
    if (valid.success) {
      await host.history.append(valid.data as BetterMeDocument, label, "checkpoint");
    } else {
      const raw = encodeDraft({ schemaVersion: 1, savedAt: new Date().toISOString(), document: DraftDocumentSchema.parse(current) });
      try {
        host.storage.setItem(host.previousDraftStorageKey ?? PREVIOUS_DRAFT_STORAGE_KEY, raw);
      } catch {
        await host.previousDraftRepository.save(raw);
      }
      if (!host.isCurrentOperation(operation) || host.getState().status.externalConflict) return false;
      host.emit({ status: { ...host.getState().status, rawPreviousDraftRecovery: raw } });
    }
    return host.isCurrentOperation(operation) && !host.getState().status.externalConflict;
  } catch (error) {
    if (host.isCurrentOperation(operation)) {
      host.emit({ status: { ...host.getState().status, historyError: error instanceof Error ? error.message : "修改前草稿保护失败，请下载备份。" } });
    }
    return false;
  }
}
