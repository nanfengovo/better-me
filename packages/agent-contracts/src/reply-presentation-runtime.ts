import { z } from "zod";
import {
  MAX_REPLY_BLOCK_STATES, ReplyBlockIdSchema, ReplyBlockInteractionStateSchema,
  type ReplyBlockInteractionState,
} from "./reply-document.js";

/** Only an identity receipt for the authorized durable task snapshot, never document contents. */
export const ReplyPresentationReceiptSchema = z.object({
  version: z.literal(1),
  // Committed means journal-published, not that every requested block succeeded.
  phase: z.literal("committed"),
  partial: z.literal(true).optional(),
  replyId: z.string().min(1).max(256),
  documentRevision: z.number().int().positive(),
  sequence: z.number().int().nonnegative(),
  blockCount: z.number().int().nonnegative().max(128),
}).strict();
export type ReplyPresentationReceipt = z.infer<typeof ReplyPresentationReceiptSchema>;

const entrySchema = z.object({
  documentRevision: z.number().int().positive(),
  userEdited: z.boolean(),
  state: ReplyBlockInteractionStateSchema,
  sequence: z.number().int().nonnegative(),
}).strict();

export const ReplyInteractionSnapshotSchema = z.object({
  version: z.literal(2),
  sequence: z.number().int().nonnegative(),
  entries: z.record(ReplyBlockIdSchema, entrySchema),
}).strict().refine(snapshot => Object.values(snapshot.entries).length <= MAX_REPLY_BLOCK_STATES
  && Object.values(snapshot.entries).every(entry => entry.sequence <= snapshot.sequence));
export type ReplyInteractionSnapshot = z.infer<typeof ReplyInteractionSnapshotSchema>;

export function emptyReplyInteractionSnapshot(): ReplyInteractionSnapshot {
  return { version: 2, sequence: 0, entries: {} };
}

export interface ReplyInteractionPatch {
  blockId: string;
  documentRevision: number;
  expectedSequence: number;
  source: "user" | "presentation";
  patch: ReplyBlockInteractionState;
  reset?: boolean;
}

/** Local read-only presentation updates use optimistic concurrency. No tool dispatch. */
export function applyReplyInteractionPatch(
  current: ReplyInteractionSnapshot,
  update: ReplyInteractionPatch,
): ReplyInteractionSnapshot {
  if (update.expectedSequence !== current.sequence
    || !ReplyBlockIdSchema.safeParse(update.blockId).success
    || !Number.isSafeInteger(update.documentRevision) || update.documentRevision < 1) return current;
  const prior = current.entries[update.blockId];
  // An old mounted document cannot overwrite a newer version; a revision replacement
  // begins with a fresh state and cannot inherit prior input values.
  if (prior && prior.documentRevision > update.documentRevision) return current;
  const sameRevision = prior?.documentRevision === update.documentRevision ? prior : undefined;
  if (update.source === "presentation" && sameRevision?.userEdited) return current;
  const checked = ReplyBlockInteractionStateSchema.safeParse(update.patch);
  if (!checked.success) return current;
  const state = update.reset ? {} : { ...sameRevision?.state, ...checked.data };
  const sequence = current.sequence + 1;
  const entries = { ...current.entries, [update.blockId]: {
    documentRevision: update.documentRevision, userEdited: update.source === "user" || Boolean(sameRevision?.userEdited), sequence, state,
  } };
  // Keep the most recent states, including reset tombstones until the bounded store prunes them.
  const bounded = Object.fromEntries(Object.entries(entries)
    .sort((a, b) => b[1].sequence - a[1].sequence).slice(0, MAX_REPLY_BLOCK_STATES));
  return { version: 2, sequence, entries: bounded };
}
