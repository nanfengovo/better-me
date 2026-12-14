import type { ProjectUnderstandingTask } from "@better-me/agent-contracts";
import type { EvidenceResult } from "../understanding/evidence-broker.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { event, fail, projectStore, type AnyStore, type Store } from "./kernel-helpers.js";
import { projectFiles } from "./project-executor.js";
import { understandingHash } from "./project-understanding.js";

export interface RefinementProjectLookupDeps {
  loadAny: (id: string) => Promise<AnyStore>;
  checkRoot: (s: AnyStore) => Promise<unknown>;
}

export async function resolveRefinementProject(
  s: AnyStore,
  deps: RefinementProjectLookupDeps,
): Promise<Store<ProjectUnderstandingTask> | undefined> {
  if (s.task.kind !== "experience_refine" || !s.task.refinement.projectContext) return undefined;
  const context = s.task.refinement.projectContext;
  // Legacy sessions retain the explicit browser compatibility check until
  // their own migration; a new kernel consensus has one Host authority.
  if (!/^ct_[a-f0-9]{32}$/.test(context.sessionId)) return undefined;
  const project = projectStore(await deps.loadAny(context.sessionId));
  const session = project.task.project;
  await deps.checkRoot(project);
  if (
    project.task.status !== "completed" ||
    session.phase !== "confirmed" ||
    session.revision !== context.revision ||
    session.summaryHash !== context.summaryHash ||
    session.confirmation?.revision !== context.revision ||
    session.confirmation.summaryHash !== context.summaryHash ||
    !session.understanding ||
    understandingHash(session.understanding) !== context.summaryHash ||
    understandingHash(context.understanding) !== context.summaryHash
  ) {
    fail("project_context_changed");
  }
  return project;
}

export async function recheckRefinementProject(host: ConversationExecutionHost, preflightForModel = false): Promise<number> {
  let project: Store<ProjectUnderstandingTask> | undefined;
  let files: ReturnType<typeof projectFiles> = [];
  await host.checkedAny(async s => {
    project = await resolveRefinementProject(s, host);
    if (!project) return;
    files = projectFiles(project);
    if (preflightForModel && files.length) await host.requireTools(s, 2 * files.length);
  });
  if (!project) return 0;
  let verified = false;
  for (const item of files) {
    const grant = project.grants.find(g => g.id === item.grantId && !g.revokedAt);
    if (!grant) fail("project_context_changed");
    await host.checkedAny(async s => {
      await resolveRefinementProject(s, host);
      if (verified) event(s.task, "tool_result", "Confirmed project source verified.");
      await host.reserve(s, "tool");
      event(s.task, "tool_call", "Revalidate confirmed kernel project background; not personal evidence.");
    });
    let result: EvidenceResult;
    try {
      result = await host.broker.execute(
        grant!,
        { operation: "read", path: item.path, startLine: item.startLine, endLine: item.startLine },
        host.signal,
      );
    } catch {
      host.signal.throwIfAborted();
      fail("project_context_changed");
    }
    if (!result!.evidence.some(value => value.hash === item.hash)) fail("project_context_changed");
    verified = true;
  }
  await host.checkedAny(async s => {
    await resolveRefinementProject(s, host);
    if (verified) event(s.task, "tool_result", "Confirmed project source verified.");
  });
  return files.length;
}
