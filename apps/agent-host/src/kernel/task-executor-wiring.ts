import type { AgentTask, JdMatchTask, MockInterviewTask } from "@better-me/agent-contracts";
import { bindGrantsForTaskEgress } from "../sources/egress-policy.js";
import type { providerJournalFields } from "../tasks/provider-observation.js";
import type { SemanticVerifier } from "../verification/semantic-verifier.js";
import {
  executeCoachGuidance as runCoachGuidance,
  executeJdIntake as runJdIntake,
  executeJdOcr as runJdOcr,
  executeStudioAnalysis as runStudioAnalysis,
  type BoundedModelHost,
  type BoundedModelTask,
} from "./bounded-model-executor.js";
import { executeCareerTailorTask } from "./career-tailor-executor.js";
import type { TaskFactoryHost } from "./core-task-factories.js";
import { executeConversationTask } from "./conversation-executor.js";
import { validateStudioAnalysisTask, validateStudioCommitteeTask } from "./domain-task-mutations.js";
import { executeInventoryTask } from "./inventory-executor.js";
import {
  committeeStore,
  event,
  fail,
  interviewStore,
  jdStore,
  projectStore,
  type AnyChange,
  type AnyStore,
  type Change,
  type Store,
} from "./kernel-helpers.js";
import type { TaskImage } from "./model-protocol.js";
import {
  executeJdMatch as runJdMatch,
  executeMockInterview as runMockInterview,
  type PageAdmission,
  type PagedDecisionHost,
} from "./paged-decision-executor.js";
import { executeProjectTask } from "./project-executor.js";
import { executeStudioCommittee as runStudioCommittee } from "./studio-committee-executor.js";
import { bindTaskExecution, type TaskExecutionContext } from "./task-execution-context.js";
import { traceModelReceipt } from "./agent-execution-trace.js";
import type { Active } from "./task-run-lifecycle.js";

export interface TaskKindDescriptorHost extends TaskFactoryHost {
  readonly observeUiShadow?: import("./conversation-executor.js").ConversationExecutionHost["observeUiShadow"];
  readonly semanticVerifier?: SemanticVerifier;
  checkedAny: (id: string, a: Active, fn: AnyChange) => Promise<AnyStore>;
  inspectAny: (id: string, a: Active, fn: AnyChange) => Promise<AnyStore>;
  checkedCareer: (id: string, a: Active, fn: Change) => Promise<Store>;
  preserveOverflowOutput: (
    s: AnyStore,
    text: string,
    runGeneration?: number,
    providerFields?: ReturnType<typeof providerJournalFields>,
  ) => Promise<void>;
}

export function createTaskExecutors(host: TaskKindDescriptorHost) {
  const executionContext = <T extends AgentTask>(
    id: string,
    a: Active,
    phase: "jd_match" | "mock_interview" | "studio_committee" | BoundedModelTask["kind"],
    cast: (s: AnyStore) => Store<T>,
  ): TaskExecutionContext<T> =>
    bindTaskExecution<T>({
      signal: a.controller.signal,
      phase,
      checkpoint: async (fn) => cast(await host.checkedAny(id, a, (raw) => fn(cast(raw)))),
      reserve: (s, kind) => host.lineageBudget.reserve(s, kind),
      reasoner: (...args) => a.runtime.reasoner(...args),
    });

  const boundedExecution = <K extends BoundedModelTask["kind"]>(
    id: string,
    a: Active,
    kind: K,
  ): BoundedModelHost<Extract<BoundedModelTask, { kind: K }>> => {
    type Task = Extract<BoundedModelTask, { kind: K }>;
    const cast = (s: AnyStore): Store<Task> => {
      if (s.task.kind !== kind) fail("task_kind_not_supported_by_operation", 422);
      return s as Store<Task>;
    };
    const exec = executionContext(id, a, kind, cast);
    return {
      checkpoint: exec.checkpoint,
      admitModel: exec.admitModel,
      preserveOverflow: (s, output) => host.preserveOverflowOutput(s, output),
    };
  };

  const pagedExecution = <T extends JdMatchTask | MockInterviewTask>(
    id: string,
    a: Active,
    kind: T["kind"],
    cast: (s: AnyStore) => Store<T>,
  ): PagedDecisionHost<T> => {
    const exec = executionContext(id, a, kind, cast);
    return {
      checkpoint: exec.checkpoint,
      admitModel: exec.admitModel,
      localWindow: a.runtime.readLocalChatWindow
        ? () => a.runtime.readLocalChatWindow!(a.controller.signal) : undefined,
      planDecision: (s) => host.lineageBudget.planPagedDecision(s, kind),
      admitPage: async (request, detail) => {
        const planned: { admission: PageAdmission } = { admission: "stop" };
        await exec.checkpoint(async (s) => {
          planned.admission = await host.lineageBudget.planPagedRead(s, kind, request);
          if (planned.admission === "read") event(s.task, "tool_call", detail);
        });
        return planned.admission;
      },
      preserveOverflow: (s, output, providerFields) => host.preserveOverflowOutput(s, output, a.token, providerFields),
    };
  };

  const buildEgressCheck = (id: string, a: Active) =>
    a.runtime.checkEgress
      ? async (grants: Parameters<NonNullable<typeof a.runtime.checkEgress>>[0], sig?: AbortSignal) => {
          const consents = await host.cloudConsents.consentsForTask(id);
          return a.runtime.checkEgress!(bindGrantsForTaskEgress(id, grants, consents), sig);
        }
      : undefined;

  return {
    executeResumeTailor: (id: string, a: Active, continuing: boolean) =>
      executeCareerTailorTask(
        {
          token: a.token,
          signal: a.controller.signal,
          broker: host.broker,
          semanticVerifier: host.semanticVerifier,
          loadTask: () => host.atomic(() => host.loadCareer(id)),
          checked: (fn) => host.checkedCareer(id, a, fn),
          archivePrivate: (fn, rejected, mode) =>
            host.atomic(async () => {
              const stored = await host.loadCareer(id);
              const current = !rejected && host.lifecycle.owns(stored, a);
              await fn(stored, current);
              await host.save(stored, mode === "always_private" ? true : !current);
            }),
          effectiveAvailable: (s) => host.lineageBudget.effectiveAvailable(s),
          holdDecisionResources: (s, slots) => host.lineageBudget.holdDecisionResources(s, slots),
          reserve: (s, kind) => host.lineageBudget.reserve(s, kind),
          checkEgress: buildEgressCheck(id, a),
          capabilityDiscovery: async (s, pendingModel, pendingTool) =>
            host.toolLibrary.capabilityDiscovery(
              s,
              await host.lineageBudget.effectiveAvailable(s),
              pendingModel,
              pendingTool,
            ),
          toolRecord: (versionId) => host.toolLibrary.toolRecord(versionId),
          authorizedToolArtifact: (s, versionId) => host.toolLibrary.authorizedToolArtifact(s, versionId),
          readLocalChatWindow: a.runtime.readLocalChatWindow,
          reasoner: (...args) => a.runtime.reasoner(...args),
        },
        continuing,
      ),

    executeProjectUnderstanding: (id: string, a: Active) =>
      executeProjectTask({
        token: a.token,
        signal: a.controller.signal,
        broker: host.broker,
        projectContextBudget: a.runtime.projectContextBudget,
        localWindow: a.runtime.readLocalChatWindow ? () => a.runtime.readLocalChatWindow!(a.controller.signal) : undefined,
        checkedProject: async (fn) => projectStore(await host.checkedAny(id, a, (s) => fn(projectStore(s)))),
        effectiveAvailable: (s) => host.lineageBudget.effectiveAvailable(s),
        holdAccountResources: (s, slots) => host.lineageBudget.holdAccountResources(s, slots),
        reserve: (s, kind) => host.lineageBudget.reserve(s, kind),
        checkEgress: buildEgressCheck(id, a),
        preserveOverflow: (s, output, runGeneration, providerFields) =>
          host.preserveOverflowOutput(s, output, runGeneration, providerFields),
        reasoner: (...args) => a.runtime.reasoner(...args),
      }),

    executeJdMatch: (id: string, a: Active) => runJdMatch(pagedExecution(id, a, "jd_match", jdStore)),
    executeMockInterview: (id: string, a: Active) => runMockInterview(pagedExecution(id, a, "mock_interview", interviewStore)),

    executeConversation: (id: string, a: Active) =>
      executeConversationTask(id, {
        observeUiShadow:host.observeUiShadow,
        signal: a.controller.signal,
        broker: host.broker,
        loadAny: (pid) => host.loadAny(pid),
        checkRoot: (ps) => host.lineageBudget.checkProjectRoot(ps),
        inspectAny: (fn) => host.inspectAny(id, a, fn),
        checkedAny: (fn) => host.checkedAny(id, a, fn),
        reserve: (s, kind) => host.lineageBudget.reserve(s, kind),
        effectiveAvailable: (s) => host.lineageBudget.effectiveAvailable(s),
        requireTools: async (s, toolCalls) => {
          const available = await host.lineageBudget.effectiveAvailable(s);
          if (available.toolCalls < toolCalls) {
            fail(host.lineageBudget.decisionBudgetCode(available, "tool", { modelCalls: 0, toolCalls }));
          }
        },
        checkEgress: buildEgressCheck(id, a),
        preserveOverflow: (s, output, runGeneration, providerFields) =>
          host.preserveOverflowOutput(s, output, runGeneration, providerFields),
        readLocalChatWindow: a.runtime.readLocalChatWindow,
        readChatResources: a.runtime.readChatResources,
        resolveLocalTokenCounter: a.runtime.resolveLocalTokenCounter,
        supportsChatPlanning: a.runtime.supportsChatPlanning,
        directFreeChatFastPath: a.runtime.directFreeChatFastPath,
        sourceFreeNativeReply:a.runtime.sourceFreeNativeReply,
        investigationTrial: a.runtime.investigationTrial,
        reasoner: (...args) => a.runtime.reasoner(...args),
      }),

    executeCoachGuidance: (id: string, a: Active) => runCoachGuidance(boundedExecution(id, a, "career_coach")),
    executeJdIntake: (id: string, a: Active) => runJdIntake(boundedExecution(id, a, "jd_intake")),

    executeInventory: (id: string, a: Active) =>
      executeInventoryTask({
        checkedAny: (fn) => host.checkedAny(id, a, fn),
        reserveModel: (s) => host.lineageBudget.reserve(s, "model"),
        preserveOverflow: (s, output) => host.preserveOverflowOutput(s, output),
        invokeReasoner: (promptText) => a.runtime.reasoner(promptText, a.controller.signal, "career_inventory"),
      }),

    executeJdOcr: (id: string, a: Active) =>
      runJdOcr({
        ...boundedExecution(id, a, "jd_ocr"),
        readImages: async (task) => {
          const images: TaskImage[] = [];
          for (const image of task.request.images) images.push(await host.images.read(id, image));
          await host.assertAccess(a.access);
          return images;
        },
      }),

    executeStudioAnalysis: (id: string, a: Active) =>
      runStudioAnalysis({
        ...boundedExecution(id, a, "studio_analysis"),
        validate: (task) => validateStudioAnalysisTask(host, task, a.access),
      }),

    executeStudioCommittee: (id: string, a: Active) =>
      runStudioCommittee({
        ...executionContext(id, a, "studio_committee", committeeStore),
        broker: host.broker,
        validate: (task) => validateStudioCommitteeTask(host, task, a.access),
        planRequired: (s, minimum, withExploration) =>
          host.lineageBudget.planCommitteeDecision(s, minimum, withExploration),
        archiveReturned: (receipt) =>
          host.atomic(async () => {
            const s = committeeStore(await host.loadAny(id));
            const current = !receipt.rejected && host.lifecycle.owns(s, a) && !receipt.signal.aborted;
            if (current) traceModelReceipt(s, receipt.observedWallMs, receipt.incomplete, receipt.providerFields.providerObservation);
            if (receipt.output.length > 126000) {
              await host.preserveOverflowOutput(s, receipt.output, a.token, receipt.providerFields);
            } else {
              s.recent.push({
                kind: "studio_committee_output",
                key: receipt.key,
                output: receipt.output,
                finishReason: receipt.finishReason,
                runGeneration: a.token,
                late: !current,
                observedWallMs: receipt.observedWallMs,
                ...receipt.providerFields,
              });
            }
            if (current && receipt.incomplete) {
              s.task.partialOutput = { text: receipt.output, finishReason: receipt.finishReason };
            }
            await host.save(s, !current);
          }),
      }),
  };
}
