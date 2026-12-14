import {
  AgentTaskReplaySchema, agentReplayPlan, chatContextStartId, isCareerTask, replayTurnStart,
  type AgentTask, type AgentTaskReplayInput, type AgentReplayOrigin, type ConversationTask,
} from "@better-me/agent-contracts";
import { digest } from "../tasks/evidence.js";
import type { TaskFactoryHost } from "./core-task-factories.js";
import { resolveRefinementProject } from "./conversation-executor.js";
import { validateStudioAnalysisTask } from "./domain-task-mutations.js";
import { checkRevision, date, event, fail, type AnyStore, type CareerTaskAccess } from "./kernel-helpers.js";

/** Only data owned by the selected turn is copied. A child never inherits a
 * running lease, repair attempt, pending tool, approval, or a later reply. */
function conversationAt(source: ConversationTask, origin: AgentReplayOrigin) {
  const turn = origin.turn!;
  const start = replayTurnStart(source, turn);
  if (start === undefined) fail("replay_node_unavailable");
  const history = source.conversation.messages;
  const next = history[start + 1];
  const reply = origin.mode === "restore" && next?.role === "assistant" ? next : undefined;
  const conversation = { ...source.conversation, messages: history.slice(0, start + (reply ? 2 : 1)) };
  if (source.kind === "free_chat" && (conversation.context?.investigation || reply?.meta?.localInvestigation)) {
    fail("investigation_new_grant_required", 409);
  }
  const shared = { conversation, turn, reply, status: reply ? "awaiting_answer" as const : "ready" as const };
  if (source.kind === "experience_refine") {
    return {
      ...shared, kind: source.kind, refinement: source.refinement, sourceFingerprint: source.sourceFingerprint,
      ...(reply && source.reply?.id === reply.id ? { refinementReply: source.refinementReply } : {}),
    };
  }
  const visual = source.lastVisualArtifact;
  return {
    ...shared, kind: source.kind, sourceFingerprint: digest(conversation),
    contextStartId: chatContextStartId(source), handoffHistoryCount: source.handoffHistoryCount,
    ...(visual && conversation.messages.some(message => message.id === visual.messageId) ? { lastVisualArtifact: visual } : {}),
  };
}

function frozenInput(source: AgentTask, origin: AgentReplayOrigin) {
  switch (source.kind) {
    case "free_chat":
    case "experience_refine":
      return conversationAt(source, origin);
    case "jd_match":
      return {
        kind: source.kind, matching: source.matching, structuredJd: source.structuredJd,
        evidence: source.evidence, sourceFingerprint: source.sourceFingerprint,
      };
    case "career_coach":
      return { kind: source.kind, request: source.request, turn: 1, sourceFingerprint: source.sourceFingerprint };
    case "career_inventory":
      return { kind: source.kind, request: source.request, turn: 1, sourceFingerprint: source.sourceFingerprint };
    case "jd_intake":
      return { kind: source.kind, request: source.request, turn: 1, sourceFingerprint: source.sourceFingerprint };
    case "studio_analysis":
      return { kind: source.kind, request: source.request, turn: 1, sourceFingerprint: source.sourceFingerprint };
    default:
      return fail("replay_node_unavailable");
  }
}

export function replayTaskNode(host: TaskFactoryHost, id: string, input: AgentTaskReplayInput, access: CareerTaskAccess) {
  const data = AgentTaskReplaySchema.parse(input);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const parent = await host.loadAny(id);
    const scope = (await host.lineageBudget.rootState(parent)).scope;
    const source = { ...parent.task, rootScopeKey: scope };
    if (source.kind === "free_chat" && source.conversation.context?.investigation) fail("investigation_new_grant_required", 409);
    const plan = agentReplayPlan(source, data.eventSequence);
    if (isCareerTask(source) || parent.grants.length || !(data.mode === "restore" ? plan.canRestore : plan.canRerun)) {
      fail("replay_node_unavailable");
    }
    if (scope !== data.rootScopeKey) fail("root_scope_changed");
    if (source.sourceFingerprint !== data.sourceFingerprint) fail("source_changed_new_comparison_required");
    if (source.kind === "experience_refine") {
      await resolveRefinementProject(parent, {
        loadAny: host.loadAny, checkRoot: store => host.lineageBudget.checkRoot(store),
      });
    }
    const childId = "ct_" + digest([host.ownerId, id, "node-replay", data.idempotencyKey]).slice(0, 32);
    const inputHash = digest([id, data]);
    const existing = await host.taskJournal.read(childId);
    if (existing) {
      if (existing.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(childId);
      await host.assertAccess(access);
      return host.lineageBudget.view(stored);
    }
    checkRevision(parent, data.expectedRevision);
    const lineage = await host.lineageBudget.lineage(childId, id, undefined, scope, true);
    const replay = {
      sourceRevision: source.revision, eventSequence: data.eventSequence, mode: data.mode, turn: plan.turn,
    };
    const at = date();
    const task = {
      id: childId, ownerId: host.ownerId, workspaceKey: source.workspaceKey,
      objective: source.objective, runtimeBinding: source.runtimeBinding, budget: source.budget,
      ...lineage, replay, revision: 0, createdAt: at, updatedAt: at, status: "ready" as const,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
      ...frozenInput(source, replay),
    };
    if (task.kind === "studio_analysis") await validateStudioAnalysisTask(host, task, access);
    event(task, "created", plan.turn
      ? `Branched from conversation turn ${plan.turn} at event ${data.eventSequence}. No operation dispatched.`
      : `Restored frozen inputs from event ${data.eventSequence}. No decision or write carried over.`);
    const child: AnyStore = {
      task, schema: 1, grants: [], inputHash, recent: [], runGeneration: 0, runtimeHash: parent.runtimeHash,
    };
    await host.assertAccess(access);
    await host.save(child);
    return host.lineageBudget.view(child);
  });
}
