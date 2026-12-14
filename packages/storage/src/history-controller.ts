import { DocumentSchema, LocalJsonStore, STORAGE_KEY } from "./local-json.js";
import type { BetterMeDocument } from "./types.js";
import { normalizeAutoSaveSettings, type AutoSaveSettings } from "./autosave-policy.js";
import type { DocumentFieldChange } from "./document-diff.js";
import {
  DRAFT_STORAGE_KEY,
  PREVIOUS_DRAFT_STORAGE_KEY,
  DraftDocumentSchema,
  DraftEnvelopeSchema,
  decodeDraft,
  documentFingerprint,
  encodeDraft,
  parseOfficialSavedAt,
  sameOfficial,
  storageError,
  type DraftRepository,
  type OfficialCommitLock,
  type PersistenceState,
  type PersistenceStatus,
  type ReviewAuthorization,
  type ReviewedWrite,
  type VersionKind,
} from "./history-fingerprint.js";
import { IndexedDbDraftRepository, LocalDocumentHistory } from "./history-idb.js";
import {
  retainPersonalStatementsForRestore,
  retainRequirementReviewsForRestore,
} from "./history-retention.js";
import { executeControllerLoad, executeProtectEdit, executeReplaceDocument, executeRestoreField } from "./history-restore.js";

const documentFingerprintCache = new WeakMap<BetterMeDocument, string>();
const documentValidityCache = new WeakMap<BetterMeDocument, boolean>();

function cachedDocumentFingerprint(document: BetterMeDocument): string {
  let cached = documentFingerprintCache.get(document);
  if (cached === undefined) {
    cached = documentFingerprint(document);
    documentFingerprintCache.set(document, cached);
  }
  return cached;
}

function isDocumentSchemaValid(document: BetterMeDocument): boolean {
  let cached = documentValidityCache.get(document);
  if (cached === undefined) {
    cached = DocumentSchema.safeParse(document).success;
    documentValidityCache.set(document, cached);
  }
  return cached;
}

/** Controller is independent of React so recovery and save ordering can be verified. */
export class DocumentPersistenceController {
  readonly history: LocalDocumentHistory;
  private state: PersistenceState = {
    doc: null,
    ready: false,
    loadError: null,
    status: { kind: "loading", message: "正在读取本地简历…", hasPendingChanges: false },
  };
  private listeners = new Set<(state: PersistenceState) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private operation = 0;
  private saveQueue: Promise<unknown> = Promise.resolve();
  private readonly commitLock?: OfficialCommitLock;
  private draftBackupQueue: Promise<void> = Promise.resolve();
  private externalVersion: BetterMeDocument | null = null;
  private store: LocalJsonStore;
  private draftRepository: DraftRepository;
  private previousDraftRepository: DraftRepository;
  private autoSave: AutoSaveSettings;
  private autoSaveRevision = 0;
  private persistedFingerprint: string | null = null;
  private persistedDocument: BetterMeDocument | null = null;
  private draftTimestamp = 0;
  private lastOfficialRaw: string | null = null;
  private lastOfficialTimestamp = Number.NaN;
  private storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  private readonly storageKey: string;
  private readonly draftStorageKey: string;
  private readonly previousDraftStorageKey: string;

  constructor(options: {
    history?: LocalDocumentHistory;
    store?: LocalJsonStore;
    storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    draftRepository?: DraftRepository;
    previousDraftRepository?: DraftRepository;
    delayMs?: number;
    autoSave?: AutoSaveSettings;
    commitLock?: OfficialCommitLock;
    namespace?: string;
  } = {}) {
    const ns = options.namespace?.trim();
    const scoped = (base: string) => (ns ? `${base}:${ns}` : base);
    this.storageKey = scoped(STORAGE_KEY);
    this.draftStorageKey = scoped(DRAFT_STORAGE_KEY);
    this.previousDraftStorageKey = scoped(PREVIOUS_DRAFT_STORAGE_KEY);
    this.storage = options.storage ?? globalThis.localStorage;
    this.commitLock = options.commitLock;
    this.history = options.history ?? new LocalDocumentHistory(undefined, ns);
    this.store = options.store ?? new LocalJsonStore(this.storageKey, this.storage);
    this.draftRepository = options.draftRepository ?? new IndexedDbDraftRepository("active", undefined, ns);
    this.previousDraftRepository = options.previousDraftRepository ?? new IndexedDbDraftRepository("previous", undefined, ns);
    this.autoSave = normalizeAutoSaveSettings(options.autoSave);
    if (options.delayMs !== undefined && options.autoSave === undefined) {
      this.autoSave = { ...this.autoSave, enabled: true, trigger: "idle", delayMs: options.delayMs };
    }
  }

  getState(): PersistenceState { return this.state; }
  subscribe(listener: (state: PersistenceState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private emit(patch: Partial<PersistenceState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
  private hasPendingChanges(document = this.state.doc): boolean {
    return document !== null && cachedDocumentFingerprint(document) !== this.persistedFingerprint;
  }
  private rememberPersisted(document: BetterMeDocument | null): void {
    this.persistedDocument = document;
    this.persistedFingerprint = document && cachedDocumentFingerprint(document);
  }
  private waitingMessage(document: BetterMeDocument): string {
    const incomplete = !isDocumentSchemaValid(document);
    const draft = incomplete ? "未完成草稿已在本地保护；补齐必填字段后" : "草稿已在本地保护；";
    if (!this.autoSave.enabled) return `${draft}自动保存已关闭，可手动保存完整版本`;
    if (this.autoSave.trigger === "enter") return `${draft}按回车后保存完整版本，也可手动保存`;
    if (this.autoSave.trigger === "blur") return `${draft}离开编辑字段后保存完整版本，也可手动保存`;
    return `${draft}停止编辑 ${this.autoSave.delayMs / 1_000} 秒后保存完整版本，也可手动保存`;
  }
  private scheduleAutoSave(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.autoSave.enabled && this.autoSave.trigger === "idle" && this.state.status.hasPendingChanges && !this.state.status.externalConflict) {
      this.timer = setTimeout(() => { void this.flush(); }, this.autoSave.delayMs);
    }
  }
  setAutoSaveSettings(next: AutoSaveSettings): void {
    const normalized = normalizeAutoSaveSettings(next);
    if (JSON.stringify(normalized) === JSON.stringify(this.autoSave)) return;
    ++this.autoSaveRevision;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.autoSave = normalized;
    if (this.state.doc && this.state.status.hasPendingChanges && !this.state.status.externalConflict && this.state.status.kind !== "error") {
      this.emit({ status: { ...this.state.status, kind: "draft", message: this.waitingMessage(this.state.doc) } });
    }
    this.scheduleAutoSave();
  }
  notifyAutoSaveTrigger(trigger: "enter" | "blur"): Promise<boolean> {
    if (!this.autoSave.enabled || this.autoSave.trigger !== trigger || this.state.status.externalConflict || !this.state.status.hasPendingChanges) {
      return Promise.resolve(false);
    }
    return this.commit(false);
  }

  async load(): Promise<void> {
    await executeControllerLoad({
      storage: this.storage,
      store: this.store,
      history: this.history,
      draftRepository: this.draftRepository,
      previousDraftRepository: this.previousDraftRepository,
      storageKey: this.storageKey,
      draftStorageKey: this.draftStorageKey,
      previousDraftStorageKey: this.previousDraftStorageKey,
      getState: () => this.state,
      nextOperation: () => ++this.operation,
      isCurrentOperation: (op) => op === this.operation,
      setDraftTimestamp: (ts) => { this.draftTimestamp = ts; },
      rememberPersisted: (doc) => this.rememberPersisted(doc),
      hasPendingChanges: (doc) => this.hasPendingChanges(doc),
      waitingMessage: (doc) => this.waitingMessage(doc),
      writeDraft: (doc) => this.writeDraft(doc),
      scheduleAutoSave: () => this.scheduleAutoSave(),
      emit: (patch) => this.emit(patch),
    });
  }

  private writeDraft(next: BetterMeDocument): PersistenceStatus {
    let raw: string;
    let now: string;
    try {
      let timestamp = Math.max(Date.now(), this.draftTimestamp + 1);
      let officialRaw: string | null = null;
      try { officialRaw = this.storage.getItem(this.storageKey); }
      catch { /* Still attempt the draft write and IndexedDB fallback if localStorage access is blocked. */ }
      if (officialRaw) {
        let officialTimestamp: number;
        if (officialRaw === this.lastOfficialRaw) {
          officialTimestamp = this.lastOfficialTimestamp;
        } else {
          const parsedSavedAt = parseOfficialSavedAt(officialRaw);
          officialTimestamp = parsedSavedAt ? Date.parse(parsedSavedAt) : Number.NaN;
          this.lastOfficialRaw = officialRaw;
          this.lastOfficialTimestamp = officialTimestamp;
        }
        if (Number.isFinite(officialTimestamp)) timestamp = Math.max(timestamp, officialTimestamp + 1);
      }
      now = new Date(timestamp).toISOString();
      this.draftTimestamp = timestamp;
      const safeDraft = DraftDocumentSchema.parse(next) as BetterMeDocument;
      raw = encodeDraft({ schemaVersion: 1, savedAt: now, document: safeDraft });
    } catch (error) {
      return { ...this.state.status, kind: "error", hasPendingChanges: this.hasPendingChanges(next), message: `${storageError(error)} 当前编辑仅在页面内，离开会丢失。` };
    }
    try {
      this.storage.setItem(this.draftStorageKey, raw);
      const status: PersistenceStatus = {
        ...this.state.status,
        kind: "draft",
        message: this.waitingMessage(next),
        hasPendingChanges: this.hasPendingChanges(next),
        draftSavedAt: now,
        rawDraftRecovery: undefined,
      };
      if (this.state.status.kind === "error" && this.state.status.message.includes("正在尝试使用 IndexedDB")) this.emit({ status });
      return status;
    } catch (error) {
      this.persistDraftBackup(raw, next, now);
      return {
        ...this.state.status,
        kind: "error",
        hasPendingChanges: this.hasPendingChanges(next),
        draftSavedAt: undefined,
        message: `${storageError(error)} 正在尝试使用 IndexedDB 保护草稿…`,
      };
    }
  }

  private persistDraftBackup(raw: string, next: BetterMeDocument, savedAt: string): void {
    const task = this.draftBackupQueue.then(async () => {
      if (!this.state.doc || cachedDocumentFingerprint(this.state.doc) !== cachedDocumentFingerprint(next)) return;
      try {
        await this.draftRepository.save(raw);
        if (!this.state.doc || cachedDocumentFingerprint(this.state.doc) !== cachedDocumentFingerprint(next)) return;
        const current = this.state.status;
        const draftWasPrimaryError = current.kind === "error" && current.message.includes("正在尝试使用 IndexedDB");
        const duplicateDraftNotice = current.historyError === "完整版本已保存；草稿保护失败，请检查存储空间。";
        this.emit({
          status: {
            ...current,
            ...(draftWasPrimaryError
              ? { kind: current.hasPendingChanges ? "draft" : "saved", message: current.hasPendingChanges ? this.waitingMessage(next) : current.message }
              : {}),
            draftSavedAt: savedAt,
            ...(duplicateDraftNotice ? { historyError: undefined } : {}),
          },
        });
      } catch (error) {
        if (!this.state.doc || cachedDocumentFingerprint(this.state.doc) !== cachedDocumentFingerprint(next)) return;
        const message = error instanceof Error ? error.message : "IndexedDB 草稿保存失败。";
        this.emit({
          status: {
            ...this.state.status,
            kind: "error",
            message: `浏览器本地存储已满，IndexedDB 备用草稿也未能保存（${message}）。当前编辑仅在页面内，离开会丢失；请立即下载备份。`,
            historyError: this.state.status.hasPendingChanges ? this.state.status.historyError : "完整版本已保存；草稿保护失败，请立即下载备份。",
          },
        });
      }
    });
    this.draftBackupQueue = task;
  }

  update(next: BetterMeDocument): void {
    ++this.operation;
    clearTimeout(this.timer);
    const status = this.writeDraft(next);
    const conflict = this.state.status.externalConflict;
    const unchanged = !status.hasPendingChanges && status.kind !== "error";
    this.emit({
      doc: next,
      status: conflict
        ? { ...status, kind: "error", hasPendingChanges: true, externalConflict: true, message: "另一窗口修改了这份简历。当前编辑草稿已保护；自动保存仍暂停，请手动保存以采用当前窗口内容。" }
        : unchanged
          ? { ...status, kind: "saved", message: "内容与已保存版本一致" }
          : status,
    });
    this.scheduleAutoSave();
  }

  private async writeOfficial(
    document: BetterMeDocument,
    operation: number,
    autoSaveRevision?: number,
    review?: ReviewedWrite,
    recoverCorrupt = false,
    restoringFrom?: BetterMeDocument | null,
  ): Promise<boolean> {
    const current = () =>
      operation === this.operation &&
      (autoSaveRevision === undefined || autoSaveRevision === this.autoSaveRevision) &&
      (!review || (this.state.doc === review.expected && !this.state.status.externalConflict));
    const checkBaseline = async () => {
      const baseline = review ? review.baseline : this.persistedDocument;
      let actual: BetterMeDocument | null;
      try { actual = await this.store.load(); }
      catch (error) {
        const raw = this.state.status.rawOfficialRecovery;
        if (!recoverCorrupt || review || baseline !== null || raw === undefined || this.storage.getItem(this.storageKey) !== raw) throw error;
        actual = null;
      }
      if (!current()) return false;
      if (sameOfficial(actual, baseline)) return true;
      this.handleStorageChange(this.storageKey, actual && JSON.stringify(actual));
      return false;
    };
    const write = async () => {
      if (!current()) return false;
      if (this.commitLock && !(await checkBaseline())) return false;
      if (restoringFrom !== undefined) {
        await retainRequirementReviewsForRestore({ storage: this.storage, history: this.history, target: document, previous: restoringFrom, current });
        if (!current()) return false;
        await retainPersonalStatementsForRestore({ storage: this.storage, history: this.history, target: document, previous: restoringFrom, current });
        if (!current()) return false;
      }
      if (review?.assertAuthorized) {
        try { await review.assertAuthorized(); } catch { return false; }
        // An external writer may have bypassed this controller's lock during the asynchronous check.
        if (!current() || !(await checkBaseline()) || !current()) return false;
      }
      await this.store.save(document);
      if (review) {
        if (!current() || !sameOfficial(await this.store.load(), document) || !current()) return false;
      }
      this.persistedDocument = document;
      return current();
    };
    const task = this.saveQueue.then(async () => {
      if (!this.commitLock) return review ? false : write();
      let entered = false;
      try { return await this.commitLock(() => { entered = true; return write(); }); }
      catch (error) {
        if (review && !entered) {
          if (current()) this.reportUnavailableReviewLock();
          return false;
        }
        throw error;
      }
    });
    this.saveQueue = task.catch(() => undefined);
    return task;
  }

  private persistPreviousDraftBackup(raw: string, currentDoc: BetterMeDocument): void {
    const task = this.draftBackupQueue.then(async () => {
      try {
        await this.previousDraftRepository.save(raw);
        if (this.state.doc !== currentDoc || !this.state.status.externalConflict) return;
        this.emit({
          status: {
            ...this.state.status,
            rawPreviousDraftRecovery: raw,
            message: "另一窗口修改了这份简历。当前窗口的内容已另存为切换前草稿。自动保存已暂停；主动保存会采用当前窗口内容。",
          },
        });
      } catch { /* The page remains available for downloading even when IndexedDB fails. */ }
    });
    this.draftBackupQueue = task;
  }

  handleStorageChange(key: string | null, raw: string | null): void {
    if (key !== null && key !== this.storageKey && key !== this.draftStorageKey) return;
    const current = this.state.doc;
    if (!current || !this.state.ready) return;
    try {
      const incoming = key === this.draftStorageKey
        ? (DraftEnvelopeSchema.parse(decodeDraft(raw ?? "null")).document as BetterMeDocument)
        : (DocumentSchema.parse(JSON.parse(raw ?? "null")) as BetterMeDocument);
      if (key === this.storageKey) this.persistedDocument = incoming;
      if (cachedDocumentFingerprint(incoming) === cachedDocumentFingerprint(current)) return;
      const validIncoming = DocumentSchema.safeParse(incoming);
      this.externalVersion = validIncoming.success ? (validIncoming.data as BetterMeDocument) : null;
    } catch {
      if (key === this.storageKey && raw === null) this.persistedDocument = null;
    }
    ++this.operation;
    clearTimeout(this.timer);
    let rawPreviousDraftRecovery = this.state.status.rawPreviousDraftRecovery;
    let protectedCurrent = false;
    let encodedPrevious: string | undefined;
    try {
      encodedPrevious = encodeDraft({ schemaVersion: 1, savedAt: new Date().toISOString(), document: DraftDocumentSchema.parse(current) });
      rawPreviousDraftRecovery = encodedPrevious;
      this.storage.setItem(this.previousDraftStorageKey, encodedPrevious);
      protectedCurrent = true;
    } catch {
      if (encodedPrevious !== undefined) this.persistPreviousDraftBackup(encodedPrevious, current);
    }
    this.emit({
      status: {
        ...this.state.status,
        kind: "error",
        externalConflict: true,
        rawPreviousDraftRecovery,
        hasPendingChanges: true,
        message: `另一窗口修改了这份简历。当前窗口的内容${protectedCurrent ? "已另存为切换前草稿" : "仍在页面内，请先下载备份"}。自动保存已暂停；主动保存会采用当前窗口内容。`,
      },
    });
  }

  private async protectExternalVersion(operation: number): Promise<boolean> {
    const external = this.externalVersion;
    if (!external) return true;
    try {
      await this.history.append(external, "另一窗口 · 完整版本", "checkpoint");
      if (this.externalVersion === external) this.externalVersion = null;
      return operation === this.operation;
    } catch (error) {
      if (operation === this.operation) {
        this.emit({ status: { ...this.state.status, kind: "error", externalConflict: true, message: "无法保护另一窗口的完整版本，当前内容尚未覆盖本地数据。请先下载备份。", historyError: error instanceof Error ? error.message : "版本保护失败。" } });
      }
      return false;
    }
  }

  async flush(force = false): Promise<boolean> {
    if (!force && (!this.autoSave.enabled || this.autoSave.trigger !== "idle")) return false;
    return this.commit(force);
  }

  private async commit(force: boolean): Promise<boolean> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.state.status.externalConflict && !force) return false;
    if (!force && !this.state.status.hasPendingChanges) return false;
    if (force && this.state.status.externalConflict) this.emit({ status: { ...this.state.status, externalConflict: false } });
    const next = this.state.doc;
    if (!next) return false;
    const operation = ++this.operation;
    const autoSaveRevision = force ? undefined : this.autoSaveRevision;
    const parsed = DocumentSchema.safeParse(next);
    documentValidityCache.set(next, parsed.success);
    if (!parsed.success) {
      const status = this.writeDraft(next);
      this.emit({
        status: status.kind === "error"
          ? status
          : { ...status, kind: "draft", message: `未完成草稿已在本地保护；请补齐姓名、邮箱或日期，再${force ? "手动保存完整版本" : this.autoSave.trigger === "enter" ? "按回车保存完整版本" : this.autoSave.trigger === "blur" ? "离开编辑字段以保存完整版本" : "停止编辑以保存完整版本"}` },
      });
      return false;
    }
    try {
      if (!(await this.protectExternalVersion(operation))) return false;
      if (!(await this.writeOfficial(parsed.data as BetterMeDocument, operation, autoSaveRevision))) return false;
      this.rememberPersisted(parsed.data as BetterMeDocument);
      const savedAt = new Date().toISOString();
      const draftStatus = this.writeDraft(next);
      this.emit({
        status: {
          ...draftStatus,
          kind: "saved",
          hasPendingChanges: false,
          message: force ? "所有修改已手动保存" : "所有修改已自动保存",
          savedAt,
          historyError: draftStatus.kind === "error" ? "完整版本已保存；草稿保护失败，请检查存储空间。" : draftStatus.historyError,
        },
      });
      try { await this.history.append(parsed.data as BetterMeDocument, force ? "手动保存" : "自动保存", "automatic", this.autoSave.historyIntervalMs); }
      catch (error) {
        if (operation === this.operation) this.emit({ status: { ...this.state.status, historyError: error instanceof Error ? error.message : "版本保存失败，请下载备份。" } });
        return true;
      }
      if (operation === this.operation && this.state.status.historyError && draftStatus.kind !== "error") this.emit({ status: { ...this.state.status, historyError: undefined } });
      return true;
    } catch (error) {
      if (operation === this.operation) {
        const protectedDraft = this.writeDraft(next);
        this.emit({ status: { ...protectedDraft, kind: "error", message: protectedDraft.kind === "error" ? protectedDraft.message : `${storageError(error)} 编辑草稿已保留，完整版本未更新。` } });
      }
      return false;
    }
  }

  async replace(next: BetterMeDocument, label = "导入简历", kind: VersionKind = "import", expected?: BetterMeDocument, assertAuthorized?: ReviewAuthorization): Promise<boolean> {
    return executeReplaceDocument(
      {
        storage: this.storage,
        history: this.history,
        previousDraftRepository: this.previousDraftRepository,
        previousDraftStorageKey: this.previousDraftStorageKey,
        hasCommitLock: Boolean(this.commitLock),
        getState: () => this.state,
        getExternalVersion: () => this.externalVersion,
        getPersistedDocument: () => this.persistedDocument,
        clearAutoSaveTimer: () => {
          clearTimeout(this.timer);
          this.timer = undefined;
        },
        nextOperation: () => ++this.operation,
        isCurrentOperation: (op) => op === this.operation,
        reportUnavailableReviewLock: () => this.reportUnavailableReviewLock(),
        protectExternalVersion: (op) => this.protectExternalVersion(op),
        writeOfficial: (doc, op, rev, review, recoverCorrupt, restoringFrom) =>
          this.writeOfficial(doc, op, rev, review, recoverCorrupt, restoringFrom),
        rememberPersisted: (doc) => this.rememberPersisted(doc),
        writeDraft: (doc) => this.writeDraft(doc),
        emit: (patch) => this.emit(patch),
      },
      next,
      label,
      kind,
      expected,
      assertAuthorized,
    );
  }

  private reportUnavailableReviewLock(): void {
    this.emit({ status: { ...this.state.status, kind: "error", message: "当前环境没有可用的跨窗口独占写锁，无法安全提交审阅结果。请在支持 Web Locks 的同源安全页面或桌面端重新打开；未写入正式版本。" } });
  }

  async readOfficialForReview(expected: BetterMeDocument): Promise<BetterMeDocument | null> {
    const operation = this.operation;
    const assertCurrent = () => {
      if (!this.state.ready || operation !== this.operation || this.state.doc !== expected || this.state.status.externalConflict) {
        throw new Error("当前编辑、账号或窗口数据已变化，无法核对正式回执，请刷新后重试。");
      }
    };
    assertCurrent();
    const official = await this.store.load();
    assertCurrent();
    return official === null ? null : (DocumentSchema.parse(official) as BetterMeDocument);
  }

  async saveReviewedVersion(next: BetterMeDocument, expected: BetterMeDocument, label: string, assertAuthorized?: ReviewAuthorization): Promise<boolean> {
    if (this.state.doc !== expected || this.state.status.externalConflict) return false;
    if (!this.commitLock) { this.reportUnavailableReviewLock(); return false; }
    try {
      if (next !== expected && !(await this.replace(next, label, "checkpoint", expected, assertAuthorized))) return false;
      const operation = this.operation;
      await assertAuthorized?.();
      if (operation !== this.operation || this.state.status.externalConflict) return false;
      const stored = await this.store.load();
      const parsed = DocumentSchema.safeParse(next);
    documentValidityCache.set(next, parsed.success);
      return operation === this.operation && !this.state.status.externalConflict && parsed.success &&
        sameOfficial(stored, parsed.data as BetterMeDocument) && this.state.doc !== null &&
        (this.state.doc === next || sameOfficial(this.state.doc, parsed.data as BetterMeDocument));
    } catch { return false; }
    finally { if (this.state.status.hasPendingChanges) this.scheduleAutoSave(); }
  }

  async restoreField(change: DocumentFieldChange, label = "恢复单项差异"): Promise<boolean> {
    return executeRestoreField(
      {
        storage: this.storage,
        history: this.history,
        previousDraftRepository: this.previousDraftRepository,
        previousDraftStorageKey: this.previousDraftStorageKey,
        getState: () => this.state,
        clearAutoSaveTimer: () => {
          clearTimeout(this.timer);
          this.timer = undefined;
        },
        nextOperation: () => ++this.operation,
        isCurrentOperation: (op) => op === this.operation,
        hasPendingChanges: (doc) => this.hasPendingChanges(doc),
        rememberPersisted: (doc) => this.rememberPersisted(doc),
        writeDraft: (doc) => this.writeDraft(doc),
        writeOfficial: (doc, op) => this.writeOfficial(doc, op),
        emit: (patch) => this.emit(patch),
      },
      change,
      label,
    );
  }

  async protectEdit(label: string): Promise<boolean> {
    return executeProtectEdit(
      {
        storage: this.storage,
        history: this.history,
        previousDraftRepository: this.previousDraftRepository,
        previousDraftStorageKey: this.previousDraftStorageKey,
        getState: () => this.state,
        getOperation: () => this.operation,
        isCurrentOperation: (op) => op === this.operation,
        emit: (patch) => this.emit(patch),
      },
      label,
    );
  }

  async checkpoint(label: string): Promise<boolean> {
    const next = this.state.doc;
    if (!next) return false;
    const operation = this.operation;
    if (!(await this.flush(true))) return false;
    if (this.operation !== operation + 1) return false;
    try {
      await this.history.append(next, label, "checkpoint");
      return true;
    } catch (error) {
      this.emit({ status: { ...this.state.status, historyError: error instanceof Error ? error.message : "检查点保存失败。" } });
      return false;
    }
  }

  cancelPending(): void { clearTimeout(this.timer); }
  dispose(): void { clearTimeout(this.timer); this.listeners.clear(); }
}
