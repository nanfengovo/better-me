import { BUILTIN_TASK_KINDS, type BuiltinTaskKind } from "@better-me/agent-contracts";
import type {
  AgentTask,
  AgentTaskCreate,
  AgentTaskRunSchema,
  CareerTask,
  CareerTaskCreate,
  UnderstandingGrant,
} from "@better-me/agent-contracts";
import type { z } from "zod";
import { fail, type AnyStore, type CareerTaskAccess, type CareerTaskRuntime, type Store } from "./kernel-helpers.js";
import type { Active } from "./task-run-lifecycle.js";

export type TaskKind = NonNullable<AgentTask["kind"]>;
// Retired archive names remain queryable and reserved, never executable.
// A missing/extra contract name makes the descriptor table fail to type-check.
export const readableTaskKinds = [...BUILTIN_TASK_KINDS, "interview_prep", "application_strategy"] as const;
export type TaskRunOp = "start" | "resume" | "answer";
export type ParsedTaskRunInput = z.infer<typeof AgentTaskRunSchema>;

export type TaskCreateInputFor<K extends TaskKind> = K extends "resume_tailor"
  ? CareerTaskCreate
  : Extract<AgentTaskCreate, { kind: K }>;

export type TaskEntityFor<K extends TaskKind> = K extends "resume_tailor"
  ? CareerTask
  : Extract<AgentTask, { kind: K }>;

export type TaskExecutor = (id: string, active: Active, continuing: boolean) => Promise<void>;

export interface TaskRunDescriptorContext<K extends TaskKind> {
  store: Store<TaskEntityFor<K>>;
  op: TaskRunOp;
  data: ParsedTaskRunInput;
  runtime: CareerTaskRuntime;
  access: CareerTaskAccess;
}

/**
 * Declarative per-kind descriptor governing task creation, run preflight/admission,
 * egress grant resolution, account closing reservation eligibility, and execution.
 *
 * Routing remains Host-owned; an Agent chooses its actions inside its runner.
 */
export type TaskKindDescriptor<K extends TaskKind = TaskKind> = {
  readonly kind: K;
  readonly extraResumeStatuses?: readonly string[];
  readonly holdsAccountClosing?: (task: TaskEntityFor<K>) => boolean;
  readonly checkReplay?: (store: AnyStore, data: ParsedTaskRunInput) => Promise<AgentTask | undefined>;
  readonly resolveEgressGrants?: (store: AnyStore) => Promise<readonly UnderstandingGrant[]>;
  readonly validateRun?: (ctx: TaskRunDescriptorContext<K>) => Promise<void> | void;
  readonly applyRunInput?: (ctx: TaskRunDescriptorContext<K>) => Promise<void> | void;
  readonly create: (input: AgentTaskCreate, access?: CareerTaskAccess) => Promise<AgentTask>;
} & (
  | { readonly execution: "agent" | "bounded-model"; readonly execute: TaskExecutor }
  | { readonly execution: "explicit-step" }
);

export type TaskKindDescriptorTable = { [K in TaskKind | BuiltinTaskKind]: TaskKindDescriptor<K> };

export type TaskKindHooks<K extends TaskKind> = Omit<TaskKindDescriptor<K>, "kind" | "create" | "execution" | "execute">;

export function defineTaskKindDescriptor<K extends TaskKind>(
  kind: K,
  create: (input: TaskCreateInputFor<K>, access?: CareerTaskAccess) => Promise<AgentTask>,
  execution:
    | { execution: "agent" | "bounded-model"; execute: TaskExecutor }
    | { execution: "explicit-step" },
  hooks: TaskKindHooks<K> = {},
): TaskKindDescriptor<K> {
  return {
    ...hooks,
    ...execution,
    kind,
    create(input, access) {
      if ((input.kind ?? "resume_tailor") !== kind) fail("invalid_task_kind", 422);
      return create(input as TaskCreateInputFor<K>, access);
    },
  };
}

export function resolveTaskKindDescriptor(
  descriptors: TaskKindDescriptorTable,
  kind: AgentTask["kind"] | AgentTaskCreate["kind"],
): TaskKindDescriptor<TaskKind> {
  const key = kind ?? "resume_tailor";
  if (!Object.hasOwn(descriptors, key)) fail("invalid_task_kind", 422);
  return descriptors[key] as TaskKindDescriptor<TaskKind>;
}

// Backward-compatible aliases
export type TaskDefinition<K extends TaskKind> = TaskKindDescriptor<K>;
export type TaskDefinitions = TaskKindDescriptorTable;
export const defineTask = defineTaskKindDescriptor;
export const taskDefinition = resolveTaskKindDescriptor;
