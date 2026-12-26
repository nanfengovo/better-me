import { z } from "zod";

export const PlanIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/);
export type PlanId = z.infer<typeof PlanIdSchema>;

const NonBlankText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);

const IsoDateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

export const GROWTH_GOAL_DOMAIN = "growth-goal-v1";
export const GROWTH_GOAL_METRIC = "self_reported_completions";
const GrowthMinutes = z.number().int().min(5).max(240);
const GrowthStep = z.string().trim().min(1).max(240);
const GrowthPreferences = z.strictObject({
  feedback: z.enum(["unspecified", "hard", "steady", "easy"]),
  preferredMinutes: GrowthMinutes,
  source: z.enum(["local", "agent", "custom"]),
  proposalHash: Sha256Hex.optional(),
});
export type GrowthFeedback = z.infer<typeof GrowthPreferences>["feedback"];

type GrowthProposal = { title: string; objective: string; next: string; target: number };
/** An Agent may propose extending a completed goal, never lower the total or relabel it. */
export function isGrowthGoalRevision(original: GrowthProposal & { progress: string }, proposal: GrowthProposal): boolean {
  if (proposal.title !== original.title || proposal.objective !== original.objective ||
    !Number.isInteger(proposal.target) || proposal.target < original.target || proposal.target > 365 || !proposal.next.trim()) return false;
  if (proposal.target === original.target) return proposal.next.trim() !== original.next.trim();
  const counts = /^(\d+)\/(\d+)$/u.exec(original.progress);
  return !!counts && Number(counts[2]) === original.target && Number(counts[1]) >= original.target;
}

/** Open domain identifier (e.g. "general", "learning", "project", "career", or any custom tag). */
export const PlanDomainSchema = z.string().min(1).max(64).refine((v) => v.trim().length > 0);
export type PlanDomain = z.infer<typeof PlanDomainSchema>;

export const PlanConstraintSchema = z
  .object({
    weeklyHours: z.number().int().min(1).max(80).default(10),
    bufferRatio: z.number().min(0).max(0.5).default(0.2),
    maxTodayActions: z.number().int().min(1).max(5).default(3),
    hardRules: z.array(NonBlankText(300)).max(12).default([]),
  })
  .strict();
export type PlanConstraint = z.infer<typeof PlanConstraintSchema>;

export const PlanEvidenceRefSchema = z
  .object({
    id: PlanIdSchema,
    sourceKind: NonBlankText(64),
    label: NonBlankText(300),
    recordedAt: z.string().datetime(),
    valueDelta: z.number().finite().min(0).max(1_000_000).optional(),
    note: z.string().max(1000).optional(),
    hash: Sha256Hex.optional(),
  })
  .strict();
export type PlanEvidenceRef = z.infer<typeof PlanEvidenceRefSchema>;

export const PlanGateMetricKindSchema = z.enum([
  "count",
  "boolean",
  "score",
  "duration_minutes",
  "custom",
]);
export type PlanGateMetricKind = z.infer<typeof PlanGateMetricKindSchema>;

export const PlanGateSchema = z
  .object({
    id: PlanIdSchema,
    label: NonBlankText(300),
    metricKind: PlanGateMetricKindSchema,
    metricKey: NonBlankText(120),
    targetValue: z.number().positive(),
    currentValue: z.number().nonnegative(),
    unit: z.string().max(32).optional(),
    evidenceRefs: z.array(PlanEvidenceRefSchema).max(40).default([]),
  })
  .strict();
export type PlanGate = z.infer<typeof PlanGateSchema>;

export const PlanMilestoneStatusSchema = z.enum([
  "locked",
  "active",
  "at_risk",
  "achieved",
  "superseded",
]);
export type PlanMilestoneStatus = z.infer<typeof PlanMilestoneStatusSchema>;

export const PlanMilestoneSchema = z
  .object({
    id: PlanIdSchema,
    title: NonBlankText(300),
    description: z.string().max(1200).optional(),
    horizonWindow: NonBlankText(80),
    targetDate: IsoDateString.optional(),
    status: PlanMilestoneStatusSchema,
    pillars: z.array(NonBlankText(120)).max(8).default([]),
    exitGates: z.array(PlanGateSchema).min(1).max(6),
  })
  .strict();
export type PlanMilestone = z.infer<typeof PlanMilestoneSchema>;

export const PlanReplanTriggerSchema = z.enum([
  "initial",
  "weekly_review",
  "deadline_missed",
  "external_event",
  "capacity_drift",
  "manual",
]);
export type PlanReplanTrigger = z.infer<typeof PlanReplanTriggerSchema>;

export const PlanReplanEntrySchema = z
  .object({
    revision: z.number().int().positive(),
    at: z.string().datetime(),
    trigger: PlanReplanTriggerSchema,
    summary: NonBlankText(500),
    changes: z.array(NonBlankText(300)).max(12).default([]),
    growth: GrowthPreferences.extend({ baseStep: GrowthStep, requestId: PlanIdSchema.optional() }).optional(),
  })
  .strict();
export type PlanReplanEntry = z.infer<typeof PlanReplanEntrySchema>;

export const LongTermPlanSchema = z
  .object({
    id: PlanIdSchema,
    ownerId: PlanIdSchema,
    revision: z.number().int().positive(),
    domain: PlanDomainSchema,
    title: NonBlankText(240),
    northStar: NonBlankText(1000),
    targetDate: IsoDateString.optional(),
    constraints: PlanConstraintSchema,
    milestones: z.array(PlanMilestoneSchema).min(1).max(8),
    replanLog: z.array(PlanReplanEntrySchema).max(40),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type LongTermPlan = z.infer<typeof LongTermPlanSchema>;

export const LongTermPlanSummarySchema = LongTermPlanSchema.pick({
  id: true,
  ownerId: true,
  revision: true,
  domain: true,
  title: true,
  northStar: true,
  targetDate: true,
  updatedAt: true,
}).extend({
  activeMilestoneTitle: z.string().max(300).optional(),
  achievedMilestones: z.number().int().nonnegative(),
  totalMilestones: z.number().int().positive(),
  reviewDate: IsoDateString.optional(),
});
export type LongTermPlanSummary = z.infer<typeof LongTermPlanSummarySchema>;

export const PlanActionTargetSchema = z
  .object({
    kind: z.enum(["workspace", "external", "command", "custom"]),
    route: NonBlankText(200),
    params: z.record(z.string().max(64), z.string().max(240)).optional(),
    label: z.string().max(80).optional(),
  })
  .strict();
export type PlanActionTarget = z.infer<typeof PlanActionTargetSchema>;

export const ShortTermActionPrioritySchema = z.enum([
  "P0_DEADLINE",
  "P1_CRITICAL_PATH",
  "P2_GAP_FIX",
  "P3_COMPOUND",
]);
export type ShortTermActionPriority = z.infer<typeof ShortTermActionPrioritySchema>;

export const ShortTermActionStatusSchema = z.enum([
  "queued",
  "today",
  "in_progress",
  "done",
  "rolled_over",
  "dropped",
]);
export type ShortTermActionStatus = z.infer<typeof ShortTermActionStatusSchema>;

export const ShortTermActionSchema = z
  .object({
    id: PlanIdSchema,
    milestoneId: PlanIdSchema,
    exitGateId: PlanIdSchema.optional(),
    priority: ShortTermActionPrioritySchema,
    title: NonBlankText(300),
    notes: z.string().max(1000).optional(),
    estimatedMinutes: z.number().int().min(5).max(240),
    status: ShortTermActionStatusSchema,
    dueDate: IsoDateString.optional(),
    target: PlanActionTargetSchema.optional(),
    doneCriteria: NonBlankText(300),
    evidenceRef: PlanIdSchema.optional(),
  })
  .strict();
export type ShortTermAction = z.infer<typeof ShortTermActionSchema>;

export const ShortTermSprintSchema = z
  .object({
    id: PlanIdSchema,
    planId: PlanIdSchema,
    planRevision: z.number().int().positive(),
    weekStart: IsoDateString,
    weekEnd: IsoDateString,
    capacityMinutes: z.number().int().positive(),
    plannedMinutes: z.number().int().nonnegative(),
    completedMinutes: z.number().int().nonnegative(),
    todayFocusIds: z.array(PlanIdSchema).max(5),
    actions: z.array(ShortTermActionSchema).max(24),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type ShortTermSprint = z.infer<typeof ShortTermSprintSchema>;

export const PlanDriftFindingSchema = z
  .object({
    code: z.enum([
      "deadline_passed",
      "over_capacity",
      "stalled_milestone",
      "high_rollover_rate",
      "all_milestones_achieved",
    ]),
    severity: z.enum(["info", "warn", "critical"]),
    milestoneId: PlanIdSchema.optional(),
    message: NonBlankText(400),
    suggestedAction: NonBlankText(300),
  })
  .strict();
export type PlanDriftFinding = z.infer<typeof PlanDriftFindingSchema>;

export const PlanDriftReportSchema = z
  .object({
    status: z.enum([
      "on_track",
      "behind_schedule",
      "over_capacity",
      "stalled",
      "deadline_passed",
    ]),
    evaluatedAt: z.string().datetime(),
    findings: z.array(PlanDriftFindingSchema).max(16),
    recommendedTrigger: PlanReplanTriggerSchema.optional(),
  })
  .strict();
export type PlanDriftReport = z.infer<typeof PlanDriftReportSchema>;

export const PlanPresetMilestoneDraftSchema = z
  .object({
    title: NonBlankText(300),
    description: z.string().max(1200).optional(),
    horizonWindow: NonBlankText(80),
    targetDate: IsoDateString.optional(),
    pillars: z.array(NonBlankText(120)).max(8).default([]),
    exitGates: z
      .array(
        z
          .object({
            label: NonBlankText(300),
            metricKind: PlanGateMetricKindSchema,
            metricKey: NonBlankText(120),
            targetValue: z.number().positive(),
            unit: z.string().max(32).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict();
export type PlanPresetMilestoneDraft = z.infer<typeof PlanPresetMilestoneDraftSchema>;

export const PlanPresetSchema = z
  .object({
    id: PlanIdSchema,
    domain: PlanDomainSchema,
    name: NonBlankText(120),
    nameEn: NonBlankText(120),
    description: NonBlankText(400),
    descriptionEn: NonBlankText(400),
    defaultWeeklyHours: z.number().int().min(1).max(80),
    defaultHardRules: z.array(NonBlankText(300)).max(8).default([]),
    defaultMilestones: z.array(PlanPresetMilestoneDraftSchema).min(1).max(8),
  })
  .strict();
export type PlanPreset = z.infer<typeof PlanPresetSchema>;

export const AgentPlanBundleSchema = z
  .object({
    plan: LongTermPlanSchema,
    sprint: ShortTermSprintSchema,
    drift: PlanDriftReportSchema,
  })
  .strict();
export type AgentPlanBundle = z.infer<typeof AgentPlanBundleSchema>;

export const AgentPlanCreateSchema = z
  .object({
    requestId: PlanIdSchema,
    presetId: PlanIdSchema.optional(),
    domain: PlanDomainSchema.optional(),
    title: NonBlankText(240),
    northStar: NonBlankText(1000),
    targetDate: IsoDateString.optional(),
    constraints: PlanConstraintSchema.partial().optional(),
    milestones: z.array(PlanPresetMilestoneDraftSchema).min(1).max(8).optional(),
  })
  .strict();
export type AgentPlanCreate = z.infer<typeof AgentPlanCreateSchema>;

const PlanCommandHeader = {
  expectedRevision: z.number().int().positive(),
  requestId: PlanIdSchema,
};

export const AgentPlanCommandSchema = z.discriminatedUnion("kind", [
  GrowthPreferences.extend({
    ...PlanCommandHeader,
    kind: z.literal("adjust_growth"),
    milestoneId: PlanIdSchema,
    exitGateId: PlanIdSchema,
    next: GrowthStep,
    target: z.number().int().min(1).max(365),
    reviewDate: z.iso.date(),
    reviewMinutes: GrowthMinutes,
  }),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("update_north_star"),
      title: NonBlankText(240).optional(),
      northStar: NonBlankText(1000).optional(),
      targetDate: IsoDateString.nullable().optional(),
      constraints: PlanConstraintSchema.partial().optional(),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("upsert_milestone"),
      milestone: z
        .object({
          id: PlanIdSchema.optional(),
          title: NonBlankText(300),
          description: z.string().max(1200).optional(),
          horizonWindow: NonBlankText(80),
          targetDate: IsoDateString.nullable().optional(),
          status: PlanMilestoneStatusSchema.optional(),
          pillars: z.array(NonBlankText(120)).max(8).optional(),
          exitGates: z
            .array(
              z
                .object({
                  id: PlanIdSchema.optional(),
                  label: NonBlankText(300),
                  metricKind: PlanGateMetricKindSchema,
                  metricKey: NonBlankText(120),
                  targetValue: z.number().positive(),
                  currentValue: z.number().nonnegative().optional(),
                  unit: z.string().max(32).optional(),
                })
                .strict(),
            )
            .min(1)
            .max(6),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("record_evidence"),
      milestoneId: PlanIdSchema,
      exitGateId: PlanIdSchema,
      sourceKind: NonBlankText(64),
      label: NonBlankText(300),
      valueDelta: z.number().finite().min(0).max(1_000_000).optional(),
      scoreValue: z.number().finite().min(0).max(1_000_000).optional(),
      note: z.string().max(1000).optional(),
      hash: Sha256Hex.optional(),
      completeActionId: PlanIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("compile_sprint"),
      weekStart: IsoDateString.optional(),
      preserveDone: z.boolean().default(true),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("add_action"),
      milestoneId: PlanIdSchema,
      exitGateId: PlanIdSchema.optional(),
      priority: ShortTermActionPrioritySchema.default("P1_CRITICAL_PATH"),
      title: NonBlankText(300),
      notes: z.string().max(1000).optional(),
      estimatedMinutes: z.number().int().min(5).max(240).default(30),
      dueDate: IsoDateString.optional(),
      target: PlanActionTargetSchema.optional(),
      doneCriteria: NonBlankText(300),
      promoteToToday: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("update_action_status"),
      actionId: PlanIdSchema,
      status: ShortTermActionStatusSchema,
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("set_today_focus"),
      actionIds: z.array(PlanIdSchema).max(5),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("rollover_action"),
      actionId: PlanIdSchema,
      mode: z.enum(["defer", "split_smaller", "requeue"]),
    })
    .strict(),
  z
    .object({
      ...PlanCommandHeader,
      kind: z.literal("apply_replan"),
      trigger: PlanReplanTriggerSchema,
      summary: NonBlankText(500),
      targetDate: IsoDateString.nullable().optional(),
      weeklyHours: z.number().int().min(1).max(80).optional(),
      recompileSprint: z.boolean().default(true),
    })
    .strict(),
]);
export type AgentPlanCommand = z.infer<typeof AgentPlanCommandSchema>;
