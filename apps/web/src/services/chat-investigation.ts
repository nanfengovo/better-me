import {
  careerRuntimeBinding, ProjectUnderstandingTaskSchema, type AgentChatContext,
  type CareerRuntimeBinding, InvestigationFolderSchema, investigationFolders, type InvestigationFolder,
} from "@better-me/agent-contracts";
import { z } from "zod";
import { captureIdentityLease, IdentityBoundaryError } from "../lib/identity";
import { AgentTaskClientError, createTaskTransport, sha256Json } from "./agent-task-transport";
import { createProjectTaskClient } from "./project-task-client";
import type { UnderstandingRuntime } from "./understanding-client";

export type ChatInvestigation = NonNullable<AgentChatContext["investigation"]>;
export type { InvestigationFolder };
export type InvestigationScope = { workspaceKey: string; rootScopeKey: string };
export const folderKey = (row: InvestigationFolder) => JSON.stringify([row.sessionId, row.grantId, row.revision]);

/** Grant references are turn-bound. Never place a folder path or a project transcript in a chat request. */
export function investigationForMessage(
  messageId: string,
  folders: readonly InvestigationFolder[],
  allowComputation = false,
  allowExternalModel = false,
): ChatInvestigation | undefined {
  if (!folders.length) return;
  const projects = new Map<string, ChatInvestigation["projects"][number]>();
  for (const { sessionId, revision, grantId, selectable } of folders) {
    const entry = projects.get(sessionId) ?? { sessionId, revision, grantIds: [] as string[] };
    if (!selectable || entry.revision !== revision) throw new AgentTaskClientError("目录授权已变化，请重新选择。", "grant_unavailable");
    if (!entry.grantIds.includes(grantId)) entry.grantIds.push(grantId);
    projects.set(sessionId, entry);
  }
  return {
    messageId,
    projects: [...projects.values()],
    ...(allowComputation ? { allowComputation: true } : {}),
    ...(allowExternalModel ? { allowExternalModel: true } : {}),
  };
}

export function localInvestigationBinding(runtime: UnderstandingRuntime, preferredRuntimeId?: string) {
  try {
    const binding = careerRuntimeBinding(runtime, preferredRuntimeId);
    return binding.location === "local" ? binding : undefined;
  } catch { return undefined; }
}

export function investigationBinding(runtime: UnderstandingRuntime, preferredRuntimeId?: string) {
  try {
    return careerRuntimeBinding(runtime, preferredRuntimeId);
  } catch { return undefined; }
}

const projects = createProjectTaskClient();
const transport = createTaskTransport(ProjectUnderstandingTaskSchema);
export async function listInvestigationFolders(scope: InvestigationScope, signal: AbortSignal) {
  const query = new URLSearchParams({ view: "investigation-folders", workspaceKey: scope.workspaceKey, rootScopeKey: scope.rootScopeKey });
  const { raw, ownerId } = await transport.request("/summary?" + query, undefined, signal);
  const result = z.object({ ownerId: z.string(), folders: z.array(InvestigationFolderSchema) }).strict().parse(raw);
  if (!ownerId || result.ownerId !== ownerId) throw new IdentityBoundaryError();
  return result.folders;
}

/** This dedicated project container shares the current thread's budget. No project turn is started. */
export async function grantInvestigationFolder(scope: InvestigationScope, binding: CareerRuntimeBinding, path: string, signal: AbortSignal) {
  const lease = captureIdentityLease();
  if (!lease.ownerId) throw new IdentityBoundaryError();
  const key = await sha256Json([scope.rootScopeKey, scope.workspaceKey]);
  lease.assert();
  const before = await projects.create({
    preparationFor: "free_chat",
    workspaceKey: scope.workspaceKey.length > 200 ? "chat-folders:" + key : scope.workspaceKey,
    rootScopeKey: scope.rootScopeKey, runtimeBinding: binding, projectKey: "chat-folders:" + key,
    label: "对话资料", sourceText: "本机只读目录。每次发送前由本人选择可用资料。",
  }, signal);
  lease.assert();
  const { project: after } = await transport.read(before.id, signal, { expectedRevision: before.revision, path: path.trim() }, "/project/grants");
  lease.assert();
  const active = investigationFolders(after);
  const isNew = (row: InvestigationFolder) => !before.grants.some(g => g.id === row.grantId);
  const added = active.find(isNew);
  if (added && !added.selectable) {
    await revokeInvestigationFolder(added, signal);
    throw new AgentTaskClientError("请选择目录。已撤销误选文件的只读授权。", "folder_required");
  }
  return added ?? active.find(row => row.path === path.trim());
}

export async function revokeInvestigationFolder(folder: InvestigationFolder, signal: AbortSignal) {
  const result = await transport.read(folder.sessionId, signal, {
    expectedRevision: folder.revision, grantId: folder.grantId,
  }, "/project/revoke-grant");
  if (result.project.grants.some(grant => grant.id === folder.grantId && !grant.revokedAt)) {
    throw new AgentTaskClientError("未确认撤销结果，请刷新核对。", "outcome_unknown");
  }
}
