import { z } from "zod";
import {
  CAREER_TASK_DEFAULT_BUDGET,
  FREE_CHAT_DEFAULT_BUDGET,
  CareerTaskBudgetSchema,
  CareerTaskCreateSchema,
  CareerTaskSchema,
  type CareerTaskBudget,
} from "./career-task.js";
import {
  CoachGuidanceTaskCreateSchema,
  CoachGuidanceTaskSchema,
  ExperienceRefineTaskCreateSchema,
  ExperienceRefineTaskSchema,
  FreeChatTaskCreateSchema,
  FreeChatTaskSchema,
  InventoryTaskCreateSchema,
  InventoryTaskSchema,
  JdIntakeTaskCreateSchema,
  JdIntakeTaskSchema,
  JdMatchTaskCreateSchema,
  JdMatchTaskSchema,
  JdOcrTaskCreateSchema,
  JdOcrTaskSchema,
  MockInterviewTaskCreateSchema,
  MockInterviewTaskSchema,
  ProjectUnderstandingTaskCreateSchema,
  ProjectUnderstandingTaskSchema,
  StudioAnalysisTaskCreateSchema,
  StudioAnalysisTaskSchema,
  StudioCommitteeTaskCreateSchema,
  StudioCommitteeTaskSchema,
} from "./agent-task.js";
import {
  GrowthPracticeTaskCreateSchema,
  GrowthPracticeTaskSchema,
} from "./growth-practice.js";

export const TaskKindIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,63}$/, "Task kind must be a lowercase snake_case slug (2-64 chars)");

export const TaskPluginBudgetPolicySchema = z
  .object({
    defaultBudget: CareerTaskBudgetSchema,
    maxBudget: CareerTaskBudgetSchema.optional(),
  })
  .strict()
  .refine(
    (policy) =>
      !policy.maxBudget ||
      (policy.defaultBudget.maxModelCalls <= policy.maxBudget.maxModelCalls &&
        policy.defaultBudget.maxToolCalls <= policy.maxBudget.maxToolCalls &&
        policy.defaultBudget.maxActiveMs <= policy.maxBudget.maxActiveMs),
    "defaultBudget must not exceed maxBudget",
  );

export type TaskPluginBudgetPolicy = z.infer<typeof TaskPluginBudgetPolicySchema>;

export interface TaskKindPluginDescriptor<TInput = unknown, TOutput = unknown> {
  kind: string;
  builtin?: boolean;
  domain: "career" | "learning" | "general" | (string & {});
  displayName: string;
  description?: string;
  inputSchema: z.ZodType<TInput>;
  outputSchema: z.ZodType<TOutput>;
  budgetPolicy: TaskPluginBudgetPolicy;
}

export const BUILTIN_TASK_KINDS = [
  "resume_tailor",
  "free_chat",
  "experience_refine",
  "project_understanding",
  "jd_match",
  "mock_interview",
  "career_coach",
  "jd_intake",
  "jd_ocr",
  "studio_analysis",
  "studio_committee",
  "growth_practice",
  "career_inventory",
] as const;

export type BuiltinTaskKind = (typeof BUILTIN_TASK_KINDS)[number];

const registry = new Map<string, TaskKindPluginDescriptor>();
let builtinsSeeded = false;

function assertValidZodSchema(schema: unknown, field: string): asserts schema is z.ZodType {
  if (!schema || typeof (schema as { safeParse?: unknown }).safeParse !== "function") {
    throw new Error(`task_plugin_invalid_${field}_schema`);
  }
}

function buildBuiltinDescriptors(): TaskKindPluginDescriptor[] {
  const defaultPolicy: TaskPluginBudgetPolicy = {
    defaultBudget: { ...CAREER_TASK_DEFAULT_BUDGET },
  };
  return [
    {
      kind: "resume_tailor",
      builtin: true,
      domain: "career",
      displayName: "Resume Tailor",
      inputSchema: CareerTaskCreateSchema,
      outputSchema: CareerTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "free_chat",
      builtin: true,
      domain: "general",
      displayName: "Free Chat",
      inputSchema: FreeChatTaskCreateSchema,
      outputSchema: FreeChatTaskSchema,
      budgetPolicy: { defaultBudget: { ...FREE_CHAT_DEFAULT_BUDGET } },
    },
    {
      kind: "experience_refine",
      builtin: true,
      domain: "career",
      displayName: "Experience Refine",
      inputSchema: ExperienceRefineTaskCreateSchema,
      outputSchema: ExperienceRefineTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "project_understanding",
      builtin: true,
      domain: "career",
      displayName: "Project Understanding",
      inputSchema: ProjectUnderstandingTaskCreateSchema,
      outputSchema: ProjectUnderstandingTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "jd_match",
      builtin: true,
      domain: "career",
      displayName: "JD Match",
      inputSchema: JdMatchTaskCreateSchema,
      outputSchema: JdMatchTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "mock_interview",
      builtin: true,
      domain: "career",
      displayName: "Mock Interview",
      inputSchema: MockInterviewTaskCreateSchema,
      outputSchema: MockInterviewTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "career_coach",
      builtin: true,
      domain: "career",
      displayName: "Career Coach",
      inputSchema: CoachGuidanceTaskCreateSchema,
      outputSchema: CoachGuidanceTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "jd_intake",
      builtin: true,
      domain: "career",
      displayName: "JD Intake",
      inputSchema: JdIntakeTaskCreateSchema,
      outputSchema: JdIntakeTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "jd_ocr",
      builtin: true,
      domain: "career",
      displayName: "JD OCR",
      inputSchema: JdOcrTaskCreateSchema,
      outputSchema: JdOcrTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "studio_analysis",
      builtin: true,
      domain: "career",
      displayName: "Studio Analysis",
      inputSchema: StudioAnalysisTaskCreateSchema,
      outputSchema: StudioAnalysisTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "studio_committee",
      builtin: true,
      domain: "career",
      displayName: "Studio Committee",
      inputSchema: StudioCommitteeTaskCreateSchema,
      outputSchema: StudioCommitteeTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "growth_practice",
      builtin: true,
      domain: "learning",
      displayName: "Growth Practice",
      inputSchema: GrowthPracticeTaskCreateSchema,
      outputSchema: GrowthPracticeTaskSchema,
      budgetPolicy: defaultPolicy,
    },
    {
      kind: "career_inventory",
      builtin: true,
      domain: "career",
      displayName: "Career Inventory",
      inputSchema: InventoryTaskCreateSchema,
      outputSchema: InventoryTaskSchema,
      budgetPolicy: defaultPolicy,
    },
  ];
}

function ensureBuiltinsSeeded(): void {
  if (builtinsSeeded) return;
  builtinsSeeded = true;
  for (const descriptor of buildBuiltinDescriptors()) {
    registry.set(descriptor.kind, Object.freeze({ ...descriptor }));
  }
}

/**
 * Register a third-party or domain-neutral task kind plugin with input/output
 * Zod schemas and an explicit budget policy without editing core union files.
 */
export function registerTaskKindPlugin<TInput = unknown, TOutput = unknown>(
  descriptor: Omit<TaskKindPluginDescriptor<TInput, TOutput>, "builtin">,
): TaskKindPluginDescriptor<TInput, TOutput> {
  ensureBuiltinsSeeded();
  const kind = TaskKindIdSchema.parse(descriptor.kind);
  const existing = registry.get(kind);
  if (existing) {
    if (existing.builtin) {
      throw new Error(`cannot_override_builtin_task_kind:${kind}`);
    }
    throw new Error(`task_plugin_already_registered:${kind}`);
  }
  const displayName = descriptor.displayName.trim();
  if (!displayName || displayName.length > 120) {
    throw new Error(`task_plugin_invalid_display_name:${kind}`);
  }
  const domain = descriptor.domain.trim();
  if (!domain || domain.length > 64) {
    throw new Error(`task_plugin_invalid_domain:${kind}`);
  }
  assertValidZodSchema(descriptor.inputSchema, "input");
  assertValidZodSchema(descriptor.outputSchema, "output");
  const budgetPolicy = TaskPluginBudgetPolicySchema.parse(descriptor.budgetPolicy);
  const entry: TaskKindPluginDescriptor<TInput, TOutput> = Object.freeze({
    kind,
    builtin: false,
    domain,
    displayName,
    ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
    inputSchema: descriptor.inputSchema,
    outputSchema: descriptor.outputSchema,
    budgetPolicy,
  });
  registry.set(kind, entry as TaskKindPluginDescriptor);
  return entry;
}

/** Unregister a custom task kind plugin. Built-in task kinds cannot be removed. */
export function unregisterTaskKindPlugin(kind: string): boolean {
  ensureBuiltinsSeeded();
  const existing = registry.get(kind);
  if (!existing) return false;
  if (existing.builtin) {
    throw new Error(`cannot_unregister_builtin_task_kind:${kind}`);
  }
  return registry.delete(kind);
}

/** Look up a registered task kind descriptor (built-in or custom plugin). */
export function getTaskKindPlugin(kind: string): TaskKindPluginDescriptor | undefined {
  ensureBuiltinsSeeded();
  return registry.get(kind);
}

/** List all registered task kind descriptors (built-in and custom plugins). */
export function listTaskKindPlugins(): TaskKindPluginDescriptor[] {
  ensureBuiltinsSeeded();
  return [...registry.values()];
}

export function resolveTaskPluginBudget(kind: string, requested?: CareerTaskBudget): CareerTaskBudget {
  const plugin = getTaskKindPlugin(kind);
  if (!plugin) {
    throw new Error(`unknown_task_kind_plugin:${kind}`);
  }
  if (!requested) {
    return { ...plugin.budgetPolicy.defaultBudget };
  }
  const parsed = CareerTaskBudgetSchema.parse(requested);
  const max = plugin.budgetPolicy.maxBudget;
  if (
    max &&
    (parsed.maxModelCalls > max.maxModelCalls ||
      parsed.maxToolCalls > max.maxToolCalls ||
      parsed.maxActiveMs > max.maxActiveMs)
  ) {
    throw new Error(`task_plugin_budget_exceeded:${kind}`);
  }
  return parsed;
}
