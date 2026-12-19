import path from "node:path";
import type { AgentChatContext, UnderstandingGrant } from "@better-me/agent-contracts";
import { digest } from "../tasks/evidence.js";
import { EvidenceAccessError, type EvidenceRequest, type EvidenceResult } from "../understanding/evidence-broker.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { event, fail, recordToolResult, type AnyStore } from "./kernel-helpers.js";

export type ChatProjectRef = NonNullable<AgentChatContext["investigation"]>["projects"][number];
export type ChatSourceRequest = Pick<EvidenceRequest, "operation" | "path" | "query" | "startLine" | "endLine" | "sample" | "maxEvidenceFiles"> & { root: string };
export type ChatSourceEvidence = {
  id: string;
  root: string;
  path: string;
  startLine: number;
  endLine: number;
  excerpt: string;
  hash: string;
  complete?: true;
};
export type ChatSourceResult = Pick<EvidenceResult, "entries" | "profileLines" | "suggestedReadTargets" | "truncated" | "skipped"> & {
  evidence: ChatSourceEvidence[];
  error?: string;
};
export type ChatInvestigationSources = {
  roots: { id: string; label: string }[];
  execute(request: ChatSourceRequest): Promise<ChatSourceResult>;
  verify(evidence: readonly ChatSourceEvidence[]): Promise<void>;
  check(): Promise<void>;
  checkExecution(): Promise<void>;
  checkInStore(s: AnyStore): Promise<void>;
};

type Host = Pick<ConversationExecutionHost, "signal" | "broker" | "loadAny" | "checkRoot" | "checkedAny" | "inspectAny" | "reserve" | "checkEgress">;

function selectionKey(projects: readonly ChatProjectRef[]) {
  return digest(projects.map(({ sessionId, revision, grantIds }) => [sessionId, revision, grantIds]));
}

function localDirectory(grant: UnderstandingGrant) {
  return grant.id.startsWith("grant_") && !grant.revokedAt && !grant.purgedAt && !grant.scope
    && (!grant.sourceKind || grant.sourceKind === "local_directory")
    && (!grant.provider || grant.provider === "local") && (!grant.readMode || grant.readMode === "local");
}

/** Resolve only the explicit selection for this message. A project title,
 * attached README or a model-provided path never creates a grant. */
export async function openChatInvestigationSources(
  host: Host, refs: readonly ChatProjectRef[],
): Promise<ChatInvestigationSources> {
  if (!refs.length || refs.some(ref => !/^ct_[0-9a-f]{32}$/.test(ref.sessionId)
    || !Number.isSafeInteger(ref.revision) || ref.revision < 1 || !ref.grantIds.length)) {
    fail("investigation_project_required", 422);
  }
  const projects = structuredClone(refs);
  const selection = selectionKey(projects);
  let pinned: string | undefined;
  let activeRuntimeLocation: "local" | "cloud" | "unknown" = "local";
  let activeRuntimeId = "";
  let allowExternalModel = false;

  // Caller owns the writer queue. Never nest checkedAny or hold the lock over a file read.
  async function resolve(s: AnyStore) {
    host.signal.throwIfAborted();
    const chat = s.task;
    if (chat.kind !== "free_chat" || chat.responseContract || chat.status !== "running") fail("stale_task_turn");
    const latest = chat.conversation.messages.at(-1);
    const binding = chat.conversation.context?.investigation;
    if (!host.checkEgress || (chat.runtimeBinding.location !== "local" && !binding?.allowExternalModel)) {
      fail("private_source_egress_denied", 403);
    }
    if (!binding || latest?.role !== "user" || latest.id !== binding.messageId || selectionKey(binding.projects) !== selection) {
      fail("investigation_selection_changed", 403);
    }
    activeRuntimeLocation = chat.runtimeBinding.location;
    activeRuntimeId = chat.runtimeBinding.id;
    allowExternalModel = binding.allowExternalModel === true;
    const grants = new Map<string, UnderstandingGrant>();
    for (const ref of projects) {
      const store = await host.loadAny(ref.sessionId);
      const task = store.task;
      if (task.kind !== "project_understanding" || task.ownerId !== chat.ownerId || task.id !== ref.sessionId
        || task.project.id !== task.id || task.status === "revoked" || task.revision !== ref.revision
        || task.project.revision !== ref.revision) fail("project_context_changed");
      const sharedScope = !!chat.rootScopeKey && chat.rootScopeKey === task.rootScopeKey;
      if (task.workspaceKey !== chat.workspaceKey && !sharedScope && (task.rootTaskId ?? task.id) !== (chat.rootTaskId ?? chat.id)) {
        fail("investigation_project_scope_changed", 403);
      }
      await host.checkRoot(store);
      for (const id of ref.grantIds) {
        const grant = store.grants.find(row => row.id === id);
        if (!grant || !localDirectory(grant) || grants.has(id)) fail("grant_unavailable", 403);
        grants.set(id, grant);
      }
    }
    const identity = digest([chat.ownerId, chat.id, chat.turn, latest.id, chat.runtimeBinding,
      [...grants.values()].map(g => [g.id, g.path, g.createdAt])]);
    if (pinned && identity !== pinned) fail("project_context_changed");
    pinned = identity;
    host.signal.throwIfAborted();
    return [...grants.values()];
  }

  let selected: UnderstandingGrant[] = [];
  const inspect = host.inspectAny ?? host.checkedAny;
  await inspect(async s => { selected = await resolve(s); });
  // Legacy local grants omit visibility. Force the live local-execution check
  // even if the original project allowed another destination.
  async function checkExecution() {
    host.signal.throwIfAborted();
    if (!host.checkEgress) fail("private_source_egress_denied", 403);
    const useExternalConsent = allowExternalModel && activeRuntimeLocation !== "local" && Boolean(activeRuntimeId);
    await host.checkEgress(selected.map(g => ({
      ...g,
      visibility: "private",
      contentEgressPolicy: useExternalConsent
        ? { mode: "allow_specific_cloud", allowedRuntimeIds: [activeRuntimeId], authorizedAt: g.createdAt }
        : { mode: "local_only" },
    })), host.signal);
  }
  await checkExecution();
  const checkInStore = async (s: AnyStore) => { await resolve(s); };
  const check = async () => { await inspect(checkInStore); };
  await check();
  const roots = selected.map((g, i) => ({ id: "R" + (i + 1), label: path.basename(g.path) }));
  const byId = new Map(roots.map((root, index) => [root.id, index]));

  async function execute(input: ChatSourceRequest): Promise<ChatSourceResult> {
    const { root, operation, path, query, startLine, endLine, sample, maxEvidenceFiles } = input;
    const index = byId.get(root);
    if (index === undefined || !["list", "search", "read", "profile"].includes(operation)) fail("investigation_source_denied", 403);
    let grant: UnderstandingGrant | undefined;
    const admitted = await host.checkedAny(async s => {
      grant = (await resolve(s))[index];
      await host.reserve(s, "tool");
      event(s.task, "tool_call", "Local project " + (sample ? "survey" : operation) + " · " + root);
      s.task.events.at(-1)!.trace = { generation: s.runGeneration, publicTool: {
        name: "read_project_source", args: { operation, ...(sample === true && operation === "search" ? { sample: true } : {}) },
      } };
    });
    const resultOf = admitted.task.events.at(-1)!.sequence;
    const request: EvidenceRequest = { operation, path, query, startLine, endLine };
    if (sample && operation === "search") Object.assign(request, {sample, maxEvidenceFiles});
    if (operation === "read") request.length = 4000;
    let result: ChatSourceResult;
    try {
      const raw = await host.broker.execute(grant!, request, host.signal);
      // A range extending beyond EOF can still cover the complete file. A
      // bounded page ending before EOF is partial even if the range was valid.
      const partial = operation === "read" && raw.evidence.length ? raw.evidence.some(e =>
        e.startOffset === undefined || e.endOffset === undefined || e.sourceLength === undefined
          ? raw.truncated : e.startOffset !== 0 || e.endOffset !== e.sourceLength) : raw.truncated;
      result = {
        entries: raw.entries, profileLines: raw.profileLines, suggestedReadTargets: raw.suggestedReadTargets,
        skipped: raw.skipped, truncated: partial,
        evidence: raw.evidence.map(({ id, path, startLine, endLine, excerpt, hash, startOffset, endOffset, sourceLength }) =>
          ({ id, root, path, startLine, endLine, excerpt, hash,
            ...(startOffset === 0 && endOffset === sourceLength && sourceLength === excerpt.length ? { complete: true as const } : {}),
          })),
      };
    } catch (error) {
      host.signal.throwIfAborted();
      // No native exception text: ENOENT and other fs errors contain absolute paths.
      const code = error instanceof EvidenceAccessError ? error.code : "source_unavailable";
      result = { evidence: [], truncated: false, error: code };
    }
    await host.checkedAny(async s => {
      await checkInStore(s);
      recordToolResult(s, resultOf, result.error ? "failed" : "ok", result.error ? "Local project operation rejected." :
        "Local project " + operation + " · " + root + " · " + (result.profileLines?.length ?? result.entries?.length ?? result.evidence.length));
    });
    return result;
  }

  // Only Host-issued observations enter this method. Re-read once per file.
  // The broker hashes all bytes even for a single-line request.
  async function verify(evidence: readonly ChatSourceEvidence[]) {
    const files = new Map<string, ChatSourceEvidence>();
    for (const item of evidence) {
      const key = JSON.stringify([item.root, item.path]);
      if (files.has(key) && files.get(key)!.hash !== item.hash) fail("project_context_changed");
      files.set(key, item);
    }
    for (const { root, path, hash } of files.values()) {
      const result = await execute({ root, operation: "read", path, startLine: 1, endLine: 1 });
      if (result.error || result.evidence[0]?.hash !== hash) fail("project_context_changed");
    }
    if (!files.size) await check();
  }
  return { roots, execute, verify, check, checkInStore, checkExecution };
}
