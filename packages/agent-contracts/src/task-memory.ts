import { z } from "zod";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const TaskMemoryReference = z.object({
  id: hash,
  revision: z.number().int().positive(),
}).strict();
export type TaskMemoryReference = z.infer<typeof TaskMemoryReference>;

export const TaskMemoryScope = z.object({
  workspaceKey: z.string().min(1).max(160),
  resumeId: z.string().min(1).max(160),
  sourceFingerprint: z.string().min(1).max(160),
}).strict();
export type TaskMemoryScope = z.infer<typeof TaskMemoryScope>;

export const WritingMemoryReceipt = z.object({
  reference: TaskMemoryReference,
  purpose: z.literal("verify_experience"),
  procedureVersion: z.literal(1),
  kitId: z.string().uuid(),
  kitVersion: hash,
  retestAt: z.string().datetime(),
  assessment: z.enum(["met", "retry"]),
  claimHashes: z.array(hash).min(1).max(500),
}).strict();
export type WritingMemoryReceipt = z.infer<typeof WritingMemoryReceipt>;

export const WritingMemoryOption = z.object({
  receipt: WritingMemoryReceipt,
  quote: z.string().min(1).max(8000),
  happenedAt: z.string().datetime(),
}).strict();
