import { z } from "zod";
import hash from "hash.js";
import {
  MAX_REPLY_BLOCK_STATES, ReplyBlockIdSchema, ReplyBlockInteractionStateSchema, deriveReplyBlockId,
  type ReplyUiBlock,
  type ReplyBlockInteractionState,
} from "./reply-document.js";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const committedBlockSchema = z.object({
  index: z.number().int().min(0).max(5),
  blockId: ReplyBlockIdSchema,
  digest: digestSchema,
  program: z.object({artifactId: ReplyBlockIdSchema, revision:z.number().int().positive(),codeHash:digestSchema,
    candidateDigest:digestSchema.optional()}).strict().optional(),
}).strict();
const committedManifestSchema = z.object({
  documentDigest: digestSchema,
  blocks: z.array(committedBlockSchema).max(6),
}).strict();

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
  // Optional for wire compatibility with older hosts. New committed snapshots
  // provide this manifest, never their uncommitted content.
  manifest: committedManifestSchema.optional(),
}).strict().refine(receipt => !receipt.manifest ||
  receipt.manifest.blocks.length === receipt.blockCount &&
  receipt.manifest.blocks.every((block, i) =>
    block.index === i && block.blockId === deriveReplyBlockId(receipt.replyId, i, "structured")));
export type ReplyPresentationReceipt = z.infer<typeof ReplyPresentationReceiptSchema>;

type DocumentIdentity = { id: string; role: string; content: string; blocks?: readonly ReplyUiBlock[]; documentOrder?: unknown; documentFailure?: unknown };
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
}
function digest(value: unknown): string { return hash.sha256().update(canonical(value)).digest("hex"); }

/** Content is read exclusively from the already authorized task snapshot. A
 * digest binds exact content and identity; it is not a proof of permissions. */
export function committedReplyManifest(taskId: string, turn: number, reply: DocumentIdentity) {
  const blocks = (reply.blocks ?? []).map((block, index) => {
    const blockId = deriveReplyBlockId(reply.id, index, "structured");
    return { index, blockId, digest: digest(["reply-block-v1", taskId, turn, reply.id, blockId, block]),
      ...(block.kind==="program"?{program:{artifactId:block.artifact.artifactId,revision:block.artifact.revision,codeHash:block.artifact.codeHash,
        ...(block.artifact.modelDraftDigest?{candidateDigest:block.artifact.modelDraftDigest}:{})}}:{}) };
  });
  const documentDigest = digest(["reply-document-v1", taskId, turn, reply.id, reply.role, reply.content,
    blocks, reply.documentOrder ?? null, reply.documentFailure ?? null]);
  return committedManifestSchema.parse({ documentDigest, blocks });
}

export function matchesCommittedReplyManifest(receipt: ReplyPresentationReceipt, taskId: string, turn: number, reply: DocumentIdentity): boolean {
  if (!receipt.manifest || reply.role !== "assistant" || receipt.replyId !== reply.id || receipt.documentRevision !== turn
    || receipt.blockCount !== (reply.blocks?.length ?? 0)) return false;
  const actual = committedReplyManifest(taskId, turn, reply);
  return actual.documentDigest === receipt.manifest.documentDigest
    && actual.blocks.every((block, index) => block.digest === receipt.manifest!.blocks[index]?.digest
      && block.blockId === receipt.manifest!.blocks[index]?.blockId
      && canonical(block.program) === canonical(receipt.manifest!.blocks[index]?.program));
}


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
