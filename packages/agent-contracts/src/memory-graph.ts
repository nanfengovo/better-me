import { z } from "zod";

/** Long-term memory kinds the person can see and control. Facts are not memory: they stay anchors. */
export const MemoryZoneSchema = z.enum(["correction", "preference", "skill", "project", "practice"]);
export type MemoryZone = z.infer<typeof MemoryZoneSchema>;
export const MEMORY_ZONES = MemoryZoneSchema.options;

export const MemoryStateSchema = z.enum(["active", "fading", "dormant", "candidate", "withdrawn", "graduated"]);
export type MemoryState = z.infer<typeof MemoryStateSchema>;

/** A memory with its recency facts. Strength is derived, never stored. */
export const MemoryNodeSchema = z.object({
  id: z.string().min(1).max(300),
  zone: MemoryZoneSchema,
  label: z.string().max(240),
  text: z.string().max(4000),
  tags: z.array(z.string().max(60)).max(12).default([]),
  state: MemoryStateSchema.optional(),
  evidence: z.enum(["explicit", "inferred"]),
  source: z.string().max(300).optional(),
  writtenAt: z.string().optional(),
  lastUsedAt: z.string().optional(),
  recallCount: z.number().int().nonnegative().default(0),
  pinned: z.boolean().default(false),
}).strict();
export type MemoryNode = z.infer<typeof MemoryNodeSchema>;

export const MemoryEdgeSchema = z.object({
  from: z.string(), to: z.string(),
  kind: z.enum(["source", "project", "topic", "scope"]),
}).strict();
export type MemoryEdge = z.infer<typeof MemoryEdgeSchema>;

const DAY = 86_400_000;

/** Days it takes a memory to lose about 63% of its strength without being used. Corrections never fade. */
export const STABILITY_DAYS: Record<MemoryZone, number> = {
  correction: Infinity, preference: 120, skill: 60, project: 90, practice: 30,
};
/** Below this retention a memory stops taking part in retrieval. */
export const FORGET_THRESHOLD = 0.25;
/** Every recall widens the stability by this factor (spaced reinforcement). */
export const RECALL_REINFORCEMENT = 0.25;

type Aged = Pick<MemoryNode, "zone" | "writtenAt" | "lastUsedAt" | "recallCount" | "pinned" | "state">;

/** Exponential retention R = exp(-Δt / S). One function for the host and every view. */
export function retention(node: Aged, at: Date | number): number {
  if (node.pinned || node.state === "withdrawn") return node.state === "withdrawn" ? 0 : 1;
  const base = STABILITY_DAYS[node.zone];
  if (!Number.isFinite(base)) return 1;
  const touched = Date.parse(node.lastUsedAt ?? node.writtenAt ?? "");
  if (!Number.isFinite(touched)) return 1;
  const now = typeof at === "number" ? at : at.getTime();
  const days = Math.max(0, (now - touched) / DAY);
  const stability = base * (1 + RECALL_REINFORCEMENT * node.recallCount);
  return Math.exp(-days / stability);
}

/** 0–100, the number shown as memory strength. */
export function strengthAt(node: Aged, at: Date | number): number {
  return Math.round(retention(node, at) * 100);
}

export function stateAt(node: Aged, at: Date | number): MemoryState {
  if (node.state === "withdrawn" || node.state === "graduated" || node.state === "candidate") return node.state;
  const value = retention(node, at);
  if (value < FORGET_THRESHOLD) return "dormant";
  if (value < 0.5) return "fading";
  return "active";
}

/** A dormant memory is kept but no longer offered to retrieval. */
export const takesPartInRetrieval = (node: Aged, at: Date | number) => {
  const state = stateAt(node, at);
  return state === "active" || state === "fading";
};
