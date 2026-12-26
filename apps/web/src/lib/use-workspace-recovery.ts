import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { z } from "zod";
import type { ChatMessage } from "../services/agent-client";
import { capturePrivateStorage, privateKey } from "./private-storage";

// Failed local writes must survive React unmounts too. This is only a same-process
// safety net; the unload guard still protects them against a browser/app exit.
type RetainedDraft = { value: unknown; raw: string | null; error: string; blocked: boolean; owner: string };
const retainedDrafts = new Map<string, RetainedDraft>();

// An A2UI continuation may replay the submitted data model in its surface.
// Keep that card in the live view and the private task only. Message IDs and
// text remain aligned for the next turn, including inside archived threads.
function publicChatHistory(this: object, key: string, value: unknown): unknown {
  // The protocol also contains arbitrary nested "messages" fields. Only project
  // the outer conversation or thread, never reinterpret component data.
  if (key !== "messages" || !Array.isArray(value) || !("inputMessage" in this || "draft" in this)) return value;
  const messages: ChatMessage[] = value;
  return messages.map((message, index) => {
    const previous = messages[index - 1];
    if (message?.role !== "assistant" || previous?.role !== "user" || !previous.submittedA2ui ||
        !Array.isArray(message.actions) || !message.actions.some(action => action?.type === "a2ui")) return message;
    // Other cards use their original action index for reviews and confirmations.
    return { ...message, actions: message.actions.map(action => action?.type === "a2ui" ? { type: "a2ui" } : action) };
  });
}

// Cache pre-serialized JSON fragments for heavy immutable collection references (e.g. 500+ chat messages)
// so single-keystroke draft updates remain O(1) while producing byte-for-byte identical localStorage envelopes.
const plainJsonFragmentCache = new WeakMap<object, string>();
const journalMessagesJsonCache = new WeakMap<readonly unknown[], string>();

const HEAVY_COLLECTION_KEYS = new Set(["messages", "threads", "conversations", "matches", "jobDrafts"]);

function serializeHeavyField(
  parentObj: Record<string, unknown>,
  fieldKey: string,
  fieldVal: unknown,
  journal: typeof publicChatHistory | undefined,
): string {
  if (!fieldVal || typeof fieldVal !== "object") {
    return JSON.stringify(fieldVal);
  }
  if (journal && fieldKey === "messages" && Array.isArray(fieldVal) && ("inputMessage" in parentObj || "draft" in parentObj)) {
    let cached = journalMessagesJsonCache.get(fieldVal);
    if (cached === undefined) {
      const projected = publicChatHistory.call(parentObj, "messages", fieldVal);
      cached = JSON.stringify(projected);
      journalMessagesJsonCache.set(fieldVal, cached);
    }
    return cached;
  }
  if (journal && fieldKey === "threads" && Array.isArray(fieldVal)) {
    let cached = journalMessagesJsonCache.get(fieldVal);
    if (cached === undefined) {
      cached = JSON.stringify(fieldVal, journal);
      journalMessagesJsonCache.set(fieldVal, cached);
    }
    return cached;
  }
  let cached = plainJsonFragmentCache.get(fieldVal);
  if (cached === undefined) {
    cached = JSON.stringify(fieldVal, journal);
    plainJsonFragmentCache.set(fieldVal, cached);
  }
  return cached;
}

function serializeRecoveryEnvelope(
  next: unknown,
  journal: typeof publicChatHistory | undefined,
): string {
  if (!next || typeof next !== "object" || Array.isArray(next)) {
    return JSON.stringify({ version: 1, value: next }, journal);
  }
  const rec = next as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of Object.keys(rec)) {
    const v = rec[k];
    if (v === undefined) continue;
    const encodedVal = HEAVY_COLLECTION_KEYS.has(k)
      ? serializeHeavyField(rec, k, v, journal)
      : JSON.stringify(v, journal);
    if (encodedVal === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${encodedVal}`);
  }
  return `{"version":1,"value":{${parts.join(",")}}}`;
}

function shallowStructurallyIdentical(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) || Array.isArray(b)) {
    return false;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]!;
    if (!Object.prototype.hasOwnProperty.call(recB, k) || !Object.is(recA[k], recB[k])) {
      return false;
    }
  }
  return true;
}

function parseRecoveryIncrementally<T>(
  schema: z.ZodType<T>,
  previousValidated: T,
  candidate: unknown,
): T {
  if (
    schema instanceof z.ZodObject &&
    previousValidated &&
    typeof previousValidated === "object" &&
    !Array.isArray(previousValidated) &&
    candidate &&
    typeof candidate === "object" &&
    !Array.isArray(candidate)
  ) {
    const shape = schema.shape as Record<string, z.ZodTypeAny>;
    const prevRec = previousValidated as Record<string, unknown>;
    const candRec = candidate as Record<string, unknown>;
    const candKeys = Object.keys(candRec);
    // Fall back to full schema.parse if unknown keys exist or required keys were deleted
    const allKnown = candKeys.every((k) => Object.prototype.hasOwnProperty.call(shape, k));
    const allShapePresent = Object.keys(shape).every(
      (k) => Object.prototype.hasOwnProperty.call(candRec, k) || prevRec[k] === undefined,
    );
    if (allKnown && allShapePresent) {
      let anyChanged = false;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(shape)) {
        if (!Object.prototype.hasOwnProperty.call(candRec, k) && !Object.prototype.hasOwnProperty.call(prevRec, k)) {
          continue;
        }
        const nextFieldVal = candRec[k];
        if (Object.is(nextFieldVal, prevRec[k])) {
          out[k] = prevRec[k];
        } else {
          anyChanged = true;
          out[k] = shape[k]!.parse(nextFieldVal);
        }
      }
      return (anyChanged ? out : previousValidated) as T;
    }
  }
  return schema.parse(candidate);
}

const DRAFT_KEYS = ["draft", "text", "material", "result", "task"] as const;
const DRAFT_LIST_KEYS = ["attachments", "references"] as const;

function hasUnsavedLocalWork(localVal: unknown, incomingVal: unknown): boolean {
  if (!localVal || typeof localVal !== "object" || Array.isArray(localVal)) return false;
  const loc = localVal as Record<string, unknown>;
  const inc = (incomingVal && typeof incomingVal === "object" && !Array.isArray(incomingVal) ? incomingVal : {}) as Record<string, unknown>;
  if (loc.pending === true) return true;
  for (const k of DRAFT_KEYS) {
    if (typeof loc[k] === "string" && (loc[k] as string).trim().length > 0 && loc[k] !== inc[k]) return true;
  }
  for (const k of DRAFT_LIST_KEYS) {
    if (Array.isArray(loc[k]) && loc[k].length > 0 && JSON.stringify(loc[k]) !== JSON.stringify(inc[k])) return true;
  }
  return false;
}

/** Synchronous, owner-scoped UI journal. Never stores credentials or grants and
 * never starts work on restore. Callers must key their session by workspace. */
export function useWorkspaceRecovery<T>(key: string, schema: z.ZodType<T>, initial: () => NoInfer<T>) {
  const [scope] = useState(() => {
    const storage = capturePrivateStorage();
    const journal = /^(advisor|companion|jd-drawer):/.test(key) ? publicChatHistory : undefined;
    const storageKey = `betterme.recovery.v1:${key}`;
    const eventKey = privateKey(storageKey), owner = privateKey("");
    let raw: string | null = null, value = initial(), error = "", blocked = false;
    try {
      raw = storage.getItem(storageKey);
      if (raw !== null) value = schema.parse(z.object({ version: z.literal(1), value: z.unknown() }).strict().parse(JSON.parse(raw)).value);
    } catch {
      error = "本机恢复记录无法读取，原记录未覆盖。请下载备份并保留此页内容。";
      blocked = true;
    }
    const retained = retainedDrafts.get(eventKey);
    if (retained) {
      value = schema.parse(retained.value); error = retained.error; blocked = retained.blocked;
      if (raw !== retained.raw) {
        error = "另一窗口已更新记录，本页保留未保存草稿且不覆盖。请下载本页备份，再刷新页面核对。";
        blocked = true;
      }
      raw = retained.raw;
    }
    if (error) retainedDrafts.set(eventKey, { value, raw, error, blocked, owner });
    return { storage, storageKey, eventKey, owner, raw, value, error, blocked, journal, restored: raw !== null && !error };
  });
  const [value, setValue] = useState(scope.value);
  const [error, setError] = useState(scope.error);
  const current = useRef({ value: scope.value, raw: scope.raw, error: scope.error, blocked: scope.blocked });
  const set = useCallback<Dispatch<SetStateAction<T>>>((change) => {
    const previous = current.current;
    const candidate = typeof change === "function" ? (change as (value: T) => T)(previous.value) : change;
    if (shallowStructurallyIdentical(candidate, previous.value)) return;
    const next = parseRecoveryIncrementally(schema, previous.value, candidate);
    if (shallowStructurallyIdentical(next, previous.value)) return;
    // Compare live unredacted state when heavy collections changed or when a2ui state may differ from journal
    if (
      !Object.is(
        (next as Record<string, unknown> | null)?.messages,
        (previous.value as Record<string, unknown> | null)?.messages,
      ) &&
      JSON.stringify(next) === JSON.stringify(previous.value)
    ) {
      return;
    }
    const raw = serializeRecoveryEnvelope(next, scope.journal);
    if (raw === previous.raw && JSON.stringify(next) === JSON.stringify(previous.value)) return;
    previous.value = next;
    setValue(next);
    if (previous.blocked) {
      retainedDrafts.set(scope.eventKey, { ...previous, owner: scope.owner });
      return;
    }
    try {
      // Do not silently overwrite a different window's history or a corrupt record.
      if (scope.storage.getItem(scope.storageKey) !== previous.raw) {
        previous.blocked = true;
        throw new Error("另一窗口已更新记录，本页未覆盖对方内容。请下载本页备份，再刷新页面核对。");
      }
      scope.storage.setItem(scope.storageKey, raw);
      previous.raw = raw; previous.error = ""; setError("");
      retainedDrafts.delete(scope.eventKey);
    } catch (failure) {
      previous.error = previous.blocked && failure instanceof Error ? failure.message
        : "本机记录尚未保存（空间不足或存储受限）。请下载备份，暂勿关闭或刷新。";
      retainedDrafts.set(scope.eventKey, { ...previous, owner: scope.owner });
      setError(previous.error);
    }
  }, [schema, scope]);
  /** Only an explicit semantic operation may reconcile stale tabs. A plain
   * setter never rebases, so unrelated edits cannot silently win a conflict.
   * The caller must merge compatible records, not replace saved state blindly. */
  const reconcile = useCallback((change: (local: T, saved: T) => T): { ok: true } | { ok: false; message: string } => {
    const previous = current.current;
    if (privateKey("") !== scope.owner) return { ok: false, message: "当前账号已变化，原页面记录未改动。" };
    try {
      const savedRaw = scope.storage.getItem(scope.storageKey);
      // Use the live state only when it is still the confirmed revision.
      // A missing/corrupt record in a conflicting tab is never treated as fresh.
      const saved = !previous.blocked && savedRaw === previous.raw ? previous.value
        : savedRaw === null ? (() => { throw new Error("本机已保存记录无法核对，未覆盖其他窗口。"); })()
        : schema.parse(z.object({ version: z.literal(1), value: z.unknown() }).strict().parse(JSON.parse(savedRaw)).value);
      const next = schema.parse(change(previous.value, saved));
      const raw = serializeRecoveryEnvelope(next, scope.journal);
      if (privateKey("") !== scope.owner || scope.storage.getItem(scope.storageKey) !== savedRaw) {
        throw new Error("另一窗口再次更新记录，原页面未改动，请重新核对。");
      }
      scope.storage.setItem(scope.storageKey, raw);
      current.current = { value: next, raw, error: "", blocked: false };
      retainedDrafts.delete(scope.eventKey);
      setValue(next); setError("");
      return { ok: true };
    } catch (failure) {
      // The user's local draft remains intact; never advance the UI before
      // the reconciled envelope is safely written.
      const message = failure instanceof Error && /^(?:另一窗口|本机已保存|同一会话|当前会话|历史会话|原任务)/u.test(failure.message)
        ? failure.message : "本机记录未能安全合并，原页面内容已保留，请下载备份后核对。";
      previous.error = message; previous.blocked = true;
      retainedDrafts.set(scope.eventKey, { ...previous, owner: scope.owner });
      setError(message);
      return { ok: false, message };
    }
  }, [schema, scope]);
  const field = useCallback(<K extends keyof T>(name: K, change: SetStateAction<T[K]>) => {
    set(value => ({ ...value, [name]: typeof change === "function" ? (change as (old: T[K]) => T[K])(value[name]) : change }));
  }, [set]);
  useEffect(() => {
    const unsavedError = () => current.current.error || [...retainedDrafts.values()].find(draft => draft.owner === scope.owner)?.error;
    const protect = (event: BeforeUnloadEvent) => {
      if (!unsavedError()) return;
      event.preventDefault(); event.returnValue = "";
    };
    const signOut = (event: Event) => {
      const error = unsavedError();
      if (error) (event as CustomEvent<Promise<void>[]>).detail.push(Promise.reject(new Error(error)));
    };
    const changed = (event: StorageEvent) => {
      if (event.key !== scope.eventKey || event.newValue === current.current.raw) return;
      if (
        privateKey("") === scope.owner &&
        !current.current.blocked &&
        !current.current.error &&
        !retainedDrafts.has(scope.eventKey) &&
        typeof event.newValue === "string"
      ) {
        try {
          const parsed = schema.parse(
            z.object({ version: z.literal(1), value: z.unknown() }).strict().parse(JSON.parse(event.newValue)).value,
          );
          if (!hasUnsavedLocalWork(current.current.value, parsed)) {
            current.current = { value: parsed, raw: event.newValue, error: "", blocked: false };
            retainedDrafts.delete(scope.eventKey);
            setValue(parsed);
            setError("");
            return;
          }
        } catch {
          // Fall through to conflict protection notice below.
        }
      }
      current.current.blocked = true;
      current.current.error = "另一窗口已更新记录，本页保留当前内容且不覆盖。请下载本页备份，再刷新页面核对。";
      retainedDrafts.set(scope.eventKey, { ...current.current, owner: scope.owner });
      setError(current.current.error);
    };
    window.addEventListener("beforeunload", protect);
    window.addEventListener("betterme:before-sign-out", signOut);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("beforeunload", protect);
      window.removeEventListener("betterme:before-sign-out", signOut);
      window.removeEventListener("storage", changed);
    };
  }, [scope, schema]);
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, value: current.current.value,
      ...(scope.blocked && scope.raw ? { unreadableOriginal: scope.raw } : {}) }, scope.journal, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "betterme-workspace-recovery.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return { value, set, field, reconcile, error, restored: scope.restored, download };
}

export function useRecoveryField<T, K extends keyof T>(recovery: { value: T; field: (name: K, change: SetStateAction<T[K]>) => void }, name: K): [T[K], Dispatch<SetStateAction<T[K]>>] {
  const field = recovery.field;
  const set = useCallback<Dispatch<SetStateAction<T[K]>>>(change => field(name, change), [field, name]);
  return [recovery.value[name], set];
}
