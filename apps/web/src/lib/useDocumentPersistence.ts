import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  DocumentPersistenceController,
  DEFAULT_AUTO_SAVE_SETTINGS,
  normalizeAutoSaveSettings,
  type AutoSaveSettings,
  type BetterMeDocument,
  type DocumentFieldChange,
  type VersionKind,
  IndexedDbVersionRepository, LocalDocumentHistory, IndexedDbDraftRepository,
} from "@better-me/storage";
import { msSinceLastUserActivity } from "../app-shell/workspace-preload";
import { captureDocumentStorage, documentDatabase, documentStorageEvent, recoverySpace } from "./private-storage";

const AUTO_SAVE_PREFERENCE_KEY = "better-me:auto-save:v1";
const KEYSTROKE_DRAFT_COALESCE_MS = 950;
const KEYSTROKE_DRAFT_IDLE_TIMEOUT_MS = 450;
const KEYSTROKE_ACTIVITY_GUARD_MS = 550;

export interface LiveDocumentStore {
  subscribe: (listener: () => void) => () => void;
  getDoc: () => BetterMeDocument | null;
}

export interface DocumentUpdateOptions {
  /**
   * When true, updates the top-level App shell state synchronously in addition to the
   * live editor store. When false/omitted (rapid keystroke bursts in FactEditor), only
   * the live editor store updates per keystroke while App + DesktopShell coalesce on idle.
   */
  immediate?: boolean;
}

function readAutoSavePreference() {
  try {
    const raw = localStorage.getItem(AUTO_SAVE_PREFERENCE_KEY);
    return { settings: normalizeAutoSaveSettings(raw ? JSON.parse(raw) : null), error: "" };
  } catch {
    return { settings: { ...DEFAULT_AUTO_SAVE_SETTINGS }, error: "无法读取保存偏好，当前使用默认设置。" };
  }
}

function isDocumentEditor(target: EventTarget | null): target is HTMLElement {
  return target instanceof HTMLElement
    && !!target.closest("#resume-editor-panel, .document-title-row")
    && target.matches("input:not([type=file]):not([type=button]), textarea, select, [contenteditable=true]");
}

/** Capture exactly the owner and recovery space used by this controller's
 * storage, even if a different account is activated before its queued write. */
function captureOfficialCommitLock(space?: string) {
  const name = documentDatabase("better-me:official-commit:v1", space);
  try {
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request !== "function") return undefined;
    return (write: () => Promise<boolean>) => locks.request(name, { mode: "exclusive" }, write);
  } catch { return undefined; }
}

export function useDocumentPersistence() {
  const [space] = useState(() => recoverySpace(window.location.search));
  const [initialPreference] = useState(readAutoSavePreference);
  const [autoSaveSettings, setSettings] = useState(initialPreference.settings);
  const [autoSavePreferenceError, setPreferenceError] = useState(initialPreference.error);
  const [controller] = useState(() => new DocumentPersistenceController({ autoSave: initialPreference.settings, storage: captureDocumentStorage(space),
    commitLock: captureOfficialCommitLock(space),
    history: new LocalDocumentHistory(new IndexedDbVersionRepository(documentDatabase("better-me:document-history:v1", space))),
    draftRepository: new IndexedDbDraftRepository("active", documentDatabase("better-me:document-draft:v1", space)),
    previousDraftRepository: new IndexedDbDraftRepository("previous", documentDatabase("better-me:document-draft:v1", space)),
  }));
  const subscribe = useCallback((notify: () => void) => controller.subscribe(notify), [controller]);
  const getSnapshot = useCallback(() => controller.getState(), [controller]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // Coalesce synchronous DraftDocumentSchema.parse + JSON.stringify + localStorage.setItem
  // across rapid keystrokes while flushing synchronously before any commit/blur/unload/conflict check.
  const pendingDocRef = useRef<BetterMeDocument | null>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftIdleIdRef = useRef<number | null>(null);
  const liveListenersRef = useRef<Set<() => void>>(new Set());
  const [optimisticEntry, setOptimisticEntry] = useState<{
    baseDoc: BetterMeDocument | null;
    doc: BetterMeDocument;
  } | null>(null);
  const optimisticEntryRef = useRef(optimisticEntry);
  optimisticEntryRef.current = optimisticEntry;

  const notifyLiveListeners = useCallback(() => {
    for (const listener of liveListenersRef.current) {
      listener();
    }
  }, []);

  const clearScheduledDraftCommit = useCallback(() => {
    if (draftTimerRef.current !== null) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (draftIdleIdRef.current !== null && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(draftIdleIdRef.current);
      draftIdleIdRef.current = null;
    }
  }, []);

  const commitPendingUpdate = useCallback(() => {
    clearScheduledDraftCommit();
    const pending = pendingDocRef.current;
    if (pending !== null) {
      pendingDocRef.current = null;
      controller.update(pending);
      setOptimisticEntry(prev => (prev === null ? prev : null));
    }
  }, [controller, clearScheduledDraftCommit]);

  const liveDocStore = useMemo<LiveDocumentStore>(
    () => ({
      subscribe: (listener: () => void) => {
        liveListenersRef.current.add(listener);
        const unsubController = controller.subscribe(listener);
        return () => {
          liveListenersRef.current.delete(listener);
          unsubController();
        };
      },
      getDoc: () => {
        if (pendingDocRef.current !== null) return pendingDocRef.current;
        const controllerDoc = controller.getState().doc;
        const opt = optimisticEntryRef.current;
        return opt && opt.baseDoc === controllerDoc ? opt.doc : controllerDoc;
      },
    }),
    [controller],
  );

  useEffect(() => {
    void controller.load();
    const flush = () => {
      commitPendingUpdate();
      void controller.flush();
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      commitPendingUpdate();
      if (controller.getState().status.kind === "error") event.preventDefault();
    };
    const onStorage = (event: StorageEvent) => {
      const change = documentStorageEvent(event, space);
      if (change) {
        commitPendingUpdate();
        controller.handleStorageChange(change.key, change.newValue);
      }
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("storage", onStorage);
      commitPendingUpdate();
      controller.cancelPending();
    };
  }, [controller, space, commitPendingUpdate]);

  useEffect(() => {
    let composing = false;
    let suppressEnterRelease = false;
    const frames = new Set<number>();
    const schedule = (trigger: "enter" | "blur") => {
      const frame = requestAnimationFrame(() => {
        frames.delete(frame);
        commitPendingUpdate();
        void controller.notifyAutoSaveTrigger(trigger);
      });
      frames.add(frame);
    };
    const onCompositionStart = () => { composing = true; };
    const onCompositionEnd = () => { composing = false; suppressEnterRelease = true; };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter") suppressEnterRelease = composing || event.isComposing || event.keyCode === 229
        || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      const shouldSave = !suppressEnterRelease && !composing && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && isDocumentEditor(event.target);
      suppressEnterRelease = false;
      // Keyup + next frame includes the newline's React input update, while
      // composition confirmation and unrelated dialogs never trigger a save.
      if (shouldSave) schedule("enter");
    };
    const onFocusOut = (event: FocusEvent) => {
      if (isDocumentEditor(event.target)) schedule("blur");
    };
    document.addEventListener("compositionstart", onCompositionStart);
    document.addEventListener("compositionend", onCompositionEnd);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("compositionstart", onCompositionStart);
      document.removeEventListener("compositionend", onCompositionEnd);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("focusout", onFocusOut);
      frames.forEach(cancelAnimationFrame);
    };
  }, [controller, commitPendingUpdate]);

  const setAutoSaveSettings = useCallback((next: AutoSaveSettings) => {
    commitPendingUpdate();
    const settings = normalizeAutoSaveSettings(next);
    controller.setAutoSaveSettings(settings);
    setSettings(settings);
    try {
      localStorage.setItem(AUTO_SAVE_PREFERENCE_KEY, JSON.stringify(settings));
      setPreferenceError("");
    } catch { setPreferenceError("本次保存设置已生效，但浏览器无法记住偏好，刷新后需重新设置。"); }
  }, [controller, commitPendingUpdate]);

  const update = useCallback((document: BetterMeDocument, options?: DocumentUpdateOptions) => {
    pendingDocRef.current = document;
    if (options?.immediate) {
      const nextEntry = { baseDoc: controller.getState().doc, doc: document };
      optimisticEntryRef.current = nextEntry;
      setOptimisticEntry(nextEntry);
    }
    notifyLiveListeners();
    clearScheduledDraftCommit();
    const scheduleCommit = (delayMs: number) => {
      draftTimerRef.current = setTimeout(() => {
        draftTimerRef.current = null;
        if (msSinceLastUserActivity() < KEYSTROKE_ACTIVITY_GUARD_MS) {
          scheduleCommit(KEYSTROKE_ACTIVITY_GUARD_MS);
          return;
        }
        if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
          draftIdleIdRef.current = window.requestIdleCallback(() => {
            draftIdleIdRef.current = null;
            if (msSinceLastUserActivity() < KEYSTROKE_ACTIVITY_GUARD_MS) {
              scheduleCommit(KEYSTROKE_ACTIVITY_GUARD_MS);
              return;
            }
            commitPendingUpdate();
          }, { timeout: KEYSTROKE_DRAFT_IDLE_TIMEOUT_MS });
        } else {
          commitPendingUpdate();
        }
      }, delayMs);
    };
    scheduleCommit(KEYSTROKE_DRAFT_COALESCE_MS);
  }, [controller, commitPendingUpdate, clearScheduledDraftCommit, notifyLiveListeners]);

  const replace = useCallback((document: BetterMeDocument, label?: string, kind?: VersionKind) => {
    clearScheduledDraftCommit();
    pendingDocRef.current = null;
    optimisticEntryRef.current = null;
    setOptimisticEntry(prev => (prev === null ? prev : null));
    return controller.replace(document, label, kind);
  }, [controller, clearScheduledDraftCommit]);

  const restoreField = useCallback((change: DocumentFieldChange, label?: string) => {
    commitPendingUpdate();
    return controller.restoreField(change, label);
  }, [controller, commitPendingUpdate]);

  const checkpoint = useCallback((label: string) => {
    commitPendingUpdate();
    return controller.checkpoint(label);
  }, [controller, commitPendingUpdate]);

  const protectEdit = useCallback((label: string) => {
    commitPendingUpdate();
    return controller.protectEdit(label);
  }, [controller, commitPendingUpdate]);

  const saveReviewedVersion = useCallback((next: BetterMeDocument, expected: BetterMeDocument, label: string, assertAuthorized?: () => void | Promise<void>) => {
    commitPendingUpdate();
    return controller.saveReviewedVersion(next, expected, label, assertAuthorized);
  }, [controller, commitPendingUpdate]);

  const readOfficialForReview = useCallback((expected: BetterMeDocument) => {
    commitPendingUpdate();
    return controller.readOfficialForReview(expected);
  }, [controller, commitPendingUpdate]);

  const flush = useCallback(() => {
    commitPendingUpdate();
    return controller.flush(true);
  }, [controller, commitPendingUpdate]);

  const effectiveDoc =
    pendingDocRef.current ??
    (optimisticEntry && optimisticEntry.baseDoc === state.doc ? optimisticEntry.doc : state.doc);

  return { ...state, doc: effectiveDoc, liveDocStore, commitPendingUpdate, update, replace, restoreField, checkpoint, protectEdit, saveReviewedVersion, readOfficialForReview, flush, history: controller.history, autoSaveSettings, setAutoSaveSettings, autoSavePreferenceError };
}
