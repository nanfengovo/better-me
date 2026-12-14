import { CAREER_TASK_DEFAULT_BUDGET, CareerTaskBudgetSchema, type CareerTask, type CareerTaskBudget } from "@better-me/agent-contracts";
import { z } from "zod";
import { captureIdentityLease, capturePrivateStorage } from "../../lib/identity";
const pendingReceiptSchema = z.object({
  draftHash: z.string().min(1),
  versionId: z.string().min(1),
  receiptId: z.string().min(1).optional(),
  approvedPatchIds: z.array(z.string()).min(1),
  acknowledgedSemanticPatchIds: z.array(z.string()).optional(),
});
export type PendingReceipt = z.infer<typeof pendingReceiptSchema>;
export function receiptMatches(saved: CareerTask["receipt"], pending: PendingReceipt) {
  return (
    !!saved &&
    saved.versionId === pending.versionId &&
    (!pending.receiptId || saved.receiptId === pending.receiptId) &&
    saved.draftHash === pending.draftHash &&
    JSON.stringify(saved.approvedPatchIds) === JSON.stringify(pending.approvedPatchIds)
  );
}

export function readJson(storage: Storage, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** A session owns exactly one lease. A later login must never retarget its writes. */
export function createTaskStorage(workspaceKey: string, onStorageError: () => void) {
  const lease = captureIdentityLease();
  const storage = capturePrivateStorage();
  const key = "career-task.v1:" + encodeURIComponent(workspaceKey);
  const pendingMemory = new Map<string, PendingReceipt>();
  const factMemory = new Map<string, string[]>();
  const pendingKey = (id: string) => key + ":receipt:" + id;
  const factKey = (id: string) => key + ":facts:" + id;
  const budgetKey = "career-task.v1:budget";

  function persist(key: string, value: string | undefined) {
    lease.assert();
    if (!lease.ownerId) return false;
    try {
      if (value === undefined) storage.removeItem(key);
      else storage.setItem(key, value);
      return true;
    } catch {
      onStorageError();
      return false;
    }
  }

  function readPending(id: string) {
    lease.assert();
    if (!lease.ownerId) return;
    const saved = pendingReceiptSchema.safeParse(readJson(storage, pendingKey(id)));
    return saved.success ? saved.data : pendingMemory.get(id);
  }

  function writePending(id: string, record?: PendingReceipt) {
    lease.assert();
    if (record) pendingMemory.set(id, record);
    else pendingMemory.delete(id);
    persist(pendingKey(id), record && JSON.stringify(record));
  }

  function readFacts(id: string) {
    lease.assert();
    if (!lease.ownerId) return [];
    const parsed = z.array(z.string()).safeParse(readJson(storage, factKey(id)));
    // A quota failure can leave a valid but incomplete older pointer on disk.
    // Only a confirmed Host approval clears a pending local fact.
    const memory = factMemory.get(id) ?? [];
    return parsed.success ? [...new Set([...parsed.data, ...memory])] : memory;
  }

  function writeFacts(id: string, ids: string[]) {
    lease.assert();
    factMemory.set(id, ids);
    persist(factKey(id), ids.length ? JSON.stringify(ids) : undefined);
  }

  function defaultBudget() {
    const parsed = lease.ownerId && !lease.signal.aborted && CareerTaskBudgetSchema.safeParse(readJson(storage, budgetKey));
    return parsed && parsed.success ? parsed.data : { ...CAREER_TASK_DEFAULT_BUDGET };
  }

  return {
    lease,
    storage,
    key,
    persist,
    readPending,
    writePending,
    readFacts,
    writeFacts,
    defaultBudget,
    saveBudget: (budget: CareerTaskBudget) => persist(budgetKey, JSON.stringify(budget)),
  };
}
