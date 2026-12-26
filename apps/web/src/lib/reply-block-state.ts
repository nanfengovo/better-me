import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  deriveReplyBlockId, parseReplyUiBlock, type AgentExecutionEvent, type ReplyUiBlock, type ReplyDocumentFailure,
  MAX_REPLY_BLOCK_STATES, REPLY_DOCUMENT_VERSION, ReplyBlockStateMapSchema, ReplyInteractionSnapshotSchema,
  applyReplyInteractionPatch, emptyReplyInteractionSnapshot,
  type ReplyBlockInteractionState, type ReplyBlockStateMap, type ReplyInteractionSnapshot,
} from "@better-me/agent-contracts";

import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "./identity";

const STORAGE_PREFIX = "betterme.replyBlocks.v2:";
const PREVIEW_PREFIX = "betterme.replyBlocks.preview:";
const isPreviewKey=(key:string)=>key.startsWith(PREVIEW_PREFIX);
const isPreviewBlock=(id:string)=>id.startsWith("preview:");
const snapshots = new Map<string, ReplyInteractionSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const EMPTY_STATE: ReplyBlockInteractionState = {};
const EMPTY_SNAPSHOT = emptyReplyInteractionSnapshot();

function resolveStorageKey(scopeKey: string | undefined, principalId?: string, preview=false): string {
  // JSON tuple encoding is lossless and prevents owner/scope delimiter, Unicode and truncation collisions.
  return (preview?PREVIEW_PREFIX:STORAGE_PREFIX) + JSON.stringify([principalId ?? currentPrincipal()?.id ?? null, scopeKey ?? null]);
}

function decode(raw: string | null): ReplyInteractionSnapshot | undefined {
  if (!raw) return undefined;
  try {
    const data: unknown = JSON.parse(raw);
    const parsed = ReplyInteractionSnapshotSchema.safeParse(data);
    if (parsed.success) return parsed.data;
    // Preserve the previous map format if it was saved under this exact, unambiguous namespace.
    // Do not import v1 namespace keys: these truncated/sanitized owner/scope and are not attributable.
    const legacy = ReplyBlockStateMapSchema.safeParse(data);
    if (legacy.success) {
      const entries = Object.fromEntries(Object.entries(legacy.data.blocks).slice(0, MAX_REPLY_BLOCK_STATES)
        .map(([id, state], index) => [id, { state, sequence: index + 1, documentRevision: 1, userEdited: true }]));
      return { version: 2, sequence: Object.keys(entries).length, entries };
    }
  } catch { /* corrupt state: ignore */ }
  return undefined;
}

function readSnapshot(key: string): ReplyInteractionSnapshot {
  const cached = snapshots.get(key);
  if (cached) return cached;
  let value: ReplyInteractionSnapshot | undefined;
  if (!isPreviewKey(key) && typeof window !== "undefined") {
    try { value = decode(window.localStorage.getItem(key)); } catch { /* unavailable */ }
  }
  const next = value ?? EMPTY_SNAPSHOT;
  if(isPreviewKey(key)){
    const previewKeys=[...snapshots.keys()].filter(isPreviewKey);
    if(previewKeys.length>=64)for(const candidate of previewKeys)if(!listeners.get(candidate)?.size){snapshots.delete(candidate);break;}
  }
  snapshots.set(key, next);
  return next;
}

function notify(key: string) { for (const listener of listeners.get(key) ?? []) listener(); }

function subscribe(key: string, listener: () => void) {
  let set = listeners.get(key);
  if (!set) listeners.set(key, set = new Set());
  set.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== key) return;
    // Storage events may arrive after a same-sequence competing write. Read
    // the current durable value instead of replaying a potentially stale event.
    let next:ReplyInteractionSnapshot|undefined;
    try { next=decode(window.localStorage.getItem(key)); } catch { next=decode(event.newValue); }
    const prior = readSnapshot(key);
    if (next && next.sequence >= prior.sequence && JSON.stringify(next)!==JSON.stringify(prior)) { snapshots.set(key, next); notify(key); }
  };
  if (!isPreviewKey(key) && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(key);
    if (!isPreviewKey(key) && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

function mutate(key: string, blockId: string, patch: ReplyBlockInteractionState, documentRevision: number, reset = false, onlyIfAbsent = false) {
  // Refresh committed local state before applying a user edit (a second window may have written).
  const cached = readSnapshot(key);
  let current = cached;
  if (!isPreviewKey(key) && typeof window !== "undefined") {
    try {
      const disk = decode(window.localStorage.getItem(key));
      if (disk && disk.sequence >= current.sequence) current = disk;
    } catch { /* unavailable */ }
  }
  const next = onlyIfAbsent && current.entries[blockId] ? current : applyReplyInteractionPatch(current, { blockId, patch, documentRevision, expectedSequence: current.sequence, source: "user", reset });
  if (next !== cached) {
    snapshots.set(key, next);
    if (!isPreviewKey(key) && typeof window !== "undefined") {
      try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* memory fallback */ }
    }
    notify(key);
  }
  return next;
}

export function pruneReplyBlockStates(map: ReplyBlockStateMap, limit = MAX_REPLY_BLOCK_STATES): ReplyBlockStateMap {
  const entries = Object.entries(map.blocks);
  if (entries.length <= limit) return map;
  entries.sort((a, b) => (Date.parse(b[1].updatedAt ?? "") || 0) - (Date.parse(a[1].updatedAt ?? "") || 0));
  return { version: REPLY_DOCUMENT_VERSION, blocks: Object.fromEntries(entries.slice(0, Math.max(1, limit))) };
}

/**
 * Recover a legacy preference only while mounting its already verified Host-generated
 * reply block for the authenticated owner. Never import another owner's entire lossy
 * v1 map or anonymous state. A canonical UUID owner plus globally unique durable
 * msg_<digest> block identity defeats old scope aliasing.
 */
function migrateVerifiedLegacyBlock(key: string, scope: string | undefined, blockId: string, documentRevision: number) {
  const owner = currentPrincipal()?.id;
  if (!owner || !scope || !/^[a-zA-Z0-9:_-]{1,64}$/u.test(scope)
    || !/^msg_[a-f0-9]{28}:(?:ui|structured):\d+:v1_0$/u.test(blockId)
    || typeof window === "undefined" || readSnapshot(key).entries[blockId]) return;
  // Existing v1 host-generated message IDs bind task+turn. A v1 alias from
  // another workspace cannot supply a different reply's interaction state.
  try {
    const raw = window.localStorage.getItem("betterme.replyBlocks.v1:" + owner + ":" + scope);
    if (!raw) return;
    const result = ReplyBlockStateMapSchema.safeParse(JSON.parse(raw));
    const previous = result.success ? result.data.blocks[blockId] : undefined;
    if (previous) mutate(key, blockId, previous, documentRevision, false, true);
  } catch { /* Corrupt or unavailable legacy preferences are not trusted. */ }
}

function mapStates(snapshot: ReplyInteractionSnapshot): ReplyBlockStateMap {
  return { version: REPLY_DOCUMENT_VERSION, blocks: Object.fromEntries(
    Object.entries(snapshot.entries).map(([id, entry]) => [id, entry.state]),
  ) };
}

export function loadReplyBlockStates(scopeKey: string | undefined, principalId?: string): ReplyBlockStateMap {
  return mapStates(readSnapshot(resolveStorageKey(scopeKey, principalId)));
}
export function saveReplyBlockState(scopeKey: string | undefined, blockId: string, patch: ReplyBlockInteractionState, principalId?: string, documentRevision = 1): ReplyBlockStateMap {
  return mapStates(mutate(resolveStorageKey(scopeKey, principalId, isPreviewBlock(blockId)), blockId, { ...patch, updatedAt: new Date().toISOString() }, documentRevision));
}
export function resetReplyBlockState(scopeKey: string | undefined, blockId: string, principalId?: string, documentRevision = 1): void {
  mutate(resolveStorageKey(scopeKey, principalId, isPreviewBlock(blockId)), blockId, {}, documentRevision, true);
}

/** One owner-scoped external store serves all blocks and bound value references. */
function useScopedStore(scopeKey: string | undefined, principalId: string | undefined, enabled: boolean, preview=false) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const actualPrincipal = currentPrincipal();
  const active = enabled && (!principalId || actualPrincipal?.id === principalId);
  const key = resolveStorageKey(scopeKey, principalId, preview);
  const watch = useCallback((fn: () => void) => active ? subscribe(key, fn) : () => undefined, [key, active]);
  return { watch, key, generation, active };
}

export function useReplyBlockStates(scopeKey: string | undefined, principalId?: string, enabled = true): ReplyBlockStateMap {
  const { watch, key, active } = useScopedStore(scopeKey, principalId, enabled);
  const read = useCallback(() => active ? readSnapshot(key) : EMPTY_SNAPSHOT, [key, active]);
  const snapshot = useSyncExternalStore(watch, read, () => EMPTY_SNAPSHOT);
  return useMemo(() => mapStates(snapshot), [snapshot]);
}

export function useReplyBlockState(scopeKey: string | undefined, blockId: string, enabled = true, principalId?: string, documentRevision = 1) {
  const { watch, key, generation, active } = useScopedStore(scopeKey, principalId, enabled, isPreviewBlock(blockId));
  const read = useCallback(() => active ? readSnapshot(key).entries[blockId] : undefined, [key, active, blockId]);
  const entry = useSyncExternalStore(watch, read, () => undefined);
  const binding = useMemo(() => ({ key, generation, blockId, documentRevision, active }), [key, generation, blockId, documentRevision, active]);
  const mounted = useRef<typeof binding | undefined>(undefined);
  useLayoutEffect(() => {
    mounted.current = binding;
    if (binding.active) migrateVerifiedLegacyBlock(binding.key, scopeKey, binding.blockId, binding.documentRevision);
    return () => { mounted.current = undefined; };
  }, [binding, scopeKey]);
  const state = entry?.documentRevision === documentRevision ? entry.state : EMPTY_STATE;
  const update = useCallback((patch: ReplyBlockInteractionState) => {
    if (binding.active && mounted.current === binding && generation === identityGenerationSnapshot())
      mutate(key, blockId, { ...patch, updatedAt: new Date().toISOString() }, documentRevision);
  }, [binding, key, generation, blockId, documentRevision]);
  const reset = useCallback(() => {
    if (binding.active && mounted.current === binding && generation === identityGenerationSnapshot()) mutate(key, blockId, {}, documentRevision, true);
  }, [binding, key, generation, blockId, documentRevision]);
  return [state, update, reset] as const;
}

export function clearReplyBlockStateMemoryForTests(): void { snapshots.clear(); }

type ProgressiveReceipt=Extract<AgentExecutionEvent,{type:"reply_block_progress"}>;
export function progressivePreviewBlockId(receipt: ProgressiveReceipt) {
  return deriveReplyBlockId("preview:"+receipt.attemptId,receipt.blockIndex,"structured");
}
/** A verified final response earns its own stable identity. Promote only
 * exact independent blocks from the same authorized task, never a changed block
 * or another task. A previously edited committed block always wins. */
export function adoptProgressiveReplyState(scopeKey:string|undefined, receipts:readonly ProgressiveReceipt[]|undefined,
 reply:{id:string;blocks?:ReplyUiBlock[];documentFailure?:ReplyDocumentFailure;meta?:{source?:string;status?:string;taskId?:string}}) {
 const owner=currentPrincipal()?.id;
 if(!owner||!scopeKey||reply.meta?.source!=="agent-host"||reply.meta.status!=="ready"||!reply.meta.taskId)return;
 const key=resolveStorageKey(scopeKey,owner);
 const rejected=new Set(reply.documentFailure?.rejected??[]);
 for(const receipt of receipts??[]){
   if(rejected.has(receipt.blockIndex))continue;
   const finalIndex=receipt.blockIndex-[...rejected].filter(index=>index<receipt.blockIndex).length;
   const block=reply.blocks?.[finalIndex];
   if(receipt.status!=="ready"||!receipt.code||receipt.taskId!==reply.meta.taskId||!block)continue;
   const parsed=parseReplyUiBlock(JSON.stringify(block),true,"final");
   if(parsed.status!=="ready"||parsed.riskTier!=="local_only"||parsed.data.kind==="textReview")continue;
   const {blockId:_ignored,...data}=parsed.data;
   if(JSON.stringify(data)!==receipt.code)continue;
   const prior=readSnapshot(resolveStorageKey(scopeKey,owner,true)).entries[progressivePreviewBlockId(receipt)];
   if(prior?.userEdited)mutate(key,deriveReplyBlockId(reply.id,finalIndex,"structured"),prior.state,1,false,true);
 }
}

/** Provisional interaction is memory only; owner change, a stopped run or final
 * promotion drops the draft preferences. No localStorage or task write. */
export function clearProgressiveReplyState(receipts:readonly ProgressiveReceipt[]|undefined) {
 if(!receipts?.length)return;
 const ids=new Set(receipts.map(progressivePreviewBlockId));
 for(const [key,snapshot] of snapshots)if(isPreviewKey(key)){
   const entries=Object.fromEntries(Object.entries(snapshot.entries).filter(([id])=>!ids.has(id)));
   if(Object.keys(entries).length!==Object.keys(snapshot.entries).length){
     snapshots.set(key,{...snapshot,entries});notify(key);
   }
 }
}
subscribeIdentityChange(()=>{
 for(const key of [...snapshots.keys()])if(isPreviewKey(key)) {snapshots.delete(key);notify(key);}
});
