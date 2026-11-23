import type { AgentTask, AgentTaskCreate, CareerTaskCreate } from "@better-me/agent-contracts";
import type { CareerTaskAccess } from "./kernel-helpers.js";
import type { Active } from "./task-run-lifecycle.js";
import { fail } from "./kernel-helpers.js";

export type TaskKind = NonNullable<AgentTask["kind"]>;
type InputFor<K extends TaskKind> = K extends "resume_tailor" ? CareerTaskCreate : Extract<AgentTaskCreate, { kind: K }>;
type Executor = (id: string, active: Active, continuing: boolean) => Promise<void>;

/** Routing is Host-owned; an Agent chooses its actions inside its runner. A
 * definition does not encode a predetermined sequence of model/tool phases. */
export type TaskDefinition<K extends TaskKind> = {
  readonly kind: K;
  create: (input: AgentTaskCreate, access?: CareerTaskAccess) => Promise<AgentTask>;
} & ({ execution: "agent" | "bounded-model"; execute: Executor } | { execution: "explicit-step" });

export type TaskDefinitions = { [K in TaskKind]: TaskDefinition<K> };

export function defineTask<K extends TaskKind>(kind: K, create: (input: InputFor<K>, access?: CareerTaskAccess) => Promise<AgentTask>,
  execution: { execution: "agent" | "bounded-model"; execute: Executor } | { execution: "explicit-step" }): TaskDefinition<K> {
  return { ...execution, kind, create(input, access) {
    // The kind check narrows the union before the task's own input schema runs.
    if ((input.kind ?? "resume_tailor") !== kind) fail("invalid_task_kind", 422);
    return create(input as InputFor<K>, access);
  } };
}

export function taskDefinition(definitions: TaskDefinitions, kind: AgentTask["kind"] | AgentTaskCreate["kind"]) {
  const key = kind ?? "resume_tailor";
  if (!Object.hasOwn(definitions, key)) fail("invalid_task_kind", 422);
  return definitions[key];
}
