import {
  PROJECT_PREPARATION_RUNTIME,
  projectSourceHistory,
  RemoteGrantRequestSchema,
  UnderstandingTurnSchema,
  RecordProjectFactSchema,
  type RecordProjectFactInput,
  type AgentTask,
  type CareerTask,
  type ProjectUnderstandingTask,
  type RemoteGrantRequest,
  type StudioAnalysisTask,
  type StudioCommitteeTask,
  type UnderstandingTurnInput,
} from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import { CompositeEvidenceBroker, isRemoteGrant } from "../sources/composite-broker.js";
import { digest } from "../tasks/evidence.js";
import type { EvidenceBroker, EvidenceResult } from "../understanding/evidence-broker.js";
import { UnderstandingError } from "../understanding/errors.js";
import { revokeQuotedExcerpts } from "../understanding/protocol.js";
import type { TaskCloudConsentStore } from "./cloud-consent-store.js";
import type { JdOcrImageStore } from "./jd-ocr-images.js";
import {
  checkRevision,
  date,
  event,
  fail,
  hold,
  projectStore,
  stage,
  type AnyChange,
  type AnyStore,
  type CareerTaskAccess,
  type Change,
  type Store,
} from "./kernel-helpers.js";
import type { TaskLineageAndBudgetController } from "./lineage-and-budget.js";
import { projectFiles, recordProjectVerification } from "./project-executor.js";
import {
  invalidateProject,
  projectPrivate,
  projectProtocol,
  projectReplay,
  protocolState,
  understandingHash,
} from "./project-understanding.js";
import type { TaskRunLifecycle } from "./task-run-lifecycle.js";

export interface KernelDomainMutationHost {
  readonly broker: EvidenceBroker;
  readonly images: JdOcrImageStore;
  readonly cloudConsents: TaskCloudConsentStore;
  readonly lineageBudget: TaskLineageAndBudgetController;
  readonly lifecycle: TaskRunLifecycle;
  readonly validateStudioAnalysisOption?: (task: StudioAnalysisTask, access: CareerTaskAccess) => Promise<void>;
  readonly validateStudioCommitteeOption?: (
    task: StudioCommitteeTask,
    access: CareerTaskAccess,
  ) => Promise<StudioContext>;
  readonly growthPracticeLookupOption?: (input: {
    taskId: string;
    sourceId: string;
    sourceText: string;
    sourceHash: string;
  }) => Promise<string>;
  atomic: <T>(fn: () => Promise<T>) => Promise<T>;
  assertAccess: (access?: CareerTaskAccess) => Promise<void>;
  loadAny: (id: string) => Promise<AnyStore>;
  save: (s: AnyStore, privateJournalOnly?: boolean) => Promise<void>;
  changeAny: (id: string, fn: AnyChange, access?: CareerTaskAccess) => Promise<AgentTask>;
  changeCareer: (id: string, fn: Change, access?: CareerTaskAccess) => Promise<CareerTask>;
}

export async function replayProjectUnderstandingTurn(
  host: KernelDomainMutationHost,
  id: string,
  input: UnderstandingTurnInput,
  access?: CareerTaskAccess,
) {
  const turn = UnderstandingTurnSchema.parse(input);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const s = projectStore(await host.loadAny(id));
    return projectReplay(s, turn) ? host.lineageBudget.view(s) : undefined;
  });
}

export async function recordProjectUnderstandingFact(
  host: KernelDomainMutationHost, id: string, input: RecordProjectFactInput, access?: CareerTaskAccess,
) {
  const fact = RecordProjectFactSchema.parse(input);
  return host.changeAny(id, raw => {
    const s = projectStore(raw);
    checkRevision(s, fact.expectedRevision);
    if (s.task.status !== "awaiting_answer") fail("project_fact_question_changed", 409);
    try { projectProtocol(s).recordProjectFact(s.task.project, fact); }
    catch (error) {
      if (error instanceof UnderstandingError) fail(error.code, error.status);
      throw error;
    }
    stage(s.task, "ready");
    event(s.task, "answer", "本人确认一条项目事实，仅保存到本机项目记录；未执行模型或写入简历。");
  }, access);
}

export async function updateProjectUnderstandingSource(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  sourceText: string,
  access?: CareerTaskAccess,
) {
  if (typeof sourceText !== "string" || !sourceText.trim() || sourceText.length > 16000) {
    fail("invalid_project_source", 422);
  }
  return host.changeAny(
    id,
    (raw) => {
      const s = projectStore(raw);
      checkRevision(s, revision);
      if (s.task.status === "revoked") fail("task_revoked", 403);
      if (s.task.project.sourceText === sourceText) return false;
      host.lifecycle.fenceContext(s);
      projectProtocol(s).replaceSource(s.task.project, sourceText);
      invalidateProject(s);
      s.task.sourceFingerprint = digest({
        projectKey: s.task.project.projectKey,
        label: s.task.project.label,
        sourceText,
      });
      stage(s.task, "ready");
      event(
        s.task,
        "answer",
        "User explicitly replaced project source on the same ledger; previous confirmation invalidated.",
      );
    },
    access,
  );
}

export async function grantProjectLocalPath(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  explicitPath: string,
  access?: CareerTaskAccess,
) {
  await host.assertAccess(access);
  const grant = await host.broker.grant(explicitPath);
  return host.changeAny(
    id,
    async (raw) => {
      const s = projectStore(raw);
      checkRevision(s, revision);
      if (s.task.status === "revoked") fail("task_revoked", 403);
      if (s.grants.some((item) => !item.revokedAt && item.path === grant.path)) return false;
      await host.cloudConsents.invalidateCarriedOverTaskCloudConsents(s.task.id, s.grants);
      host.lifecycle.fenceContext(s);
      s.grants.push(grant);
      s.task.project.grants = structuredClone(s.grants);
      invalidateProject(s);
      stage(s.task, "ready");
      event(s.task, "decision", "User granted an exact source scope; no source content read or model dispatched.");
    },
    access,
  );
}

export async function grantProjectRemoteSource(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  remoteInput: RemoteGrantRequest,
  access?: CareerTaskAccess,
) {
  await host.assertAccess(access);
  if (!(host.broker instanceof CompositeEvidenceBroker)) fail("remote_sources_unavailable", 501);
  const parsed = RemoteGrantRequestSchema.parse(remoteInput);
  const grant = await host.broker.grantRemote(parsed);
  return host.changeAny(
    id,
    async (raw) => {
      const s = projectStore(raw);
      checkRevision(s, revision);
      if (s.task.status === "revoked") fail("task_revoked", 403);
      if (
        s.grants.some(
          (item) => !item.revokedAt && item.path === grant.path && item.scope?.branch === grant.scope?.branch,
        )
      ) {
        return false;
      }
      if (s.grants.some((item) => !item.revokedAt)) {
        await host.cloudConsents.invalidateCarriedOverTaskCloudConsents(s.task.id, s.grants);
      }
      await host.cloudConsents.recordTaskCloudConsent(s.task.id, grant);
      host.lifecycle.fenceContext(s);
      s.grants.push(grant);
      s.task.project.grants = structuredClone(s.grants);
      invalidateProject(s);
      stage(s.task, "ready");
      event(
        s.task,
        "decision",
        `User granted remote source ${grant.label}${grant.scope?.pinnedCommitSha ? ` @ ${grant.scope.pinnedCommitSha.slice(0, 10)}` : ""}; no source content read or model dispatched.`,
      );
    },
    access,
  );
}

export async function revokeProjectSourceGrant(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  grantId: string,
  access?: CareerTaskAccess,
  options: { purgeExcerpts?: boolean } = {},
): Promise<AgentTask> {
  const purgeExcerpts = options.purgeExcerpts === true;
  const updated = await host.changeAny(
    id,
    async (raw) => {
      const s = projectStore(raw);
      checkRevision(s, revision);
      const grant = s.grants.find((item) => item.id === grantId);
      if (!grant) fail("grant_unavailable", 404);
      if (grant!.revokedAt && (!purgeExcerpts || grant!.purgedAt)) return false;
      await host.cloudConsents.revokeTaskCloudConsent(s.task.id, grantId);
      await host.cloudConsents.revokeGrantAcrossAllTasks(grantId);
      host.lifecycle.fenceContext(s);
      const revokedNow = date();
      if (!grant!.revokedAt) grant!.revokedAt = revokedNow;
      if (purgeExcerpts) grant!.purgedAt = revokedNow;
      const revokedExcerpts = s.task.project.evidence.filter((ev) => ev.grantId === grantId).map((ev) => ev.excerpt);
      projectPrivate(s).revokedQuoteRanges = revokeQuotedExcerpts(protocolState(s), revokedExcerpts);
      for (const ev of s.task.project.evidence) {
        if (ev.grantId === grantId) {
          ev.revokedSource = true;
          if (purgeExcerpts) ev.excerpt = "";
        }
      }
      s.task.project.grants = structuredClone(s.grants);
      invalidateProject(s);
      if (s.task.status !== "revoked") stage(s.task, "ready");
      event(
        s.task,
        "stopped",
        purgeExcerpts
          ? "Source revoked and saved excerpts/snapshots purged. Future reasoning cannot access this source."
          : "Source revoked. Complete private audit retained for local read-only viewing, but revoked evidence and derived agent/tool/model context excluded from future reasoning.",
      );
    },
    access,
  );
  if (host.broker instanceof CompositeEvidenceBroker) {
    await host.broker.revokeGrantResources(grantId, { purgeExcerpts });
  }
  return updated;
}

export async function rebuildProjectPublicOnlyContext(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  access?: CareerTaskAccess,
): Promise<AgentTask> {
  const removedGrantIds: string[] = [];
  const updated = await host.changeAny(
    id,
    async (raw) => {
      const s = projectStore(raw);
      checkRevision(s, revision);
      if (s.task.status === "revoked") fail("task_revoked", 403);
      const privateGrants = s.grants.filter(
        (g) => !g.revokedAt && (g.visibility === "private" || g.visibility === "intranet"),
      );
      if (!privateGrants.length) fail("no_private_sources_to_strip", 409);
      host.lifecycle.fenceContext(s);
      const now = date();
      for (const g of privateGrants) {
        g.revokedAt = now;
        removedGrantIds.push(g.id);
        await host.cloudConsents.revokeTaskCloudConsent(s.task.id, g.id);
        await host.cloudConsents.revokeGrantAcrossAllTasks(g.id);
      }
      for (const ev of s.task.project.evidence) {
        if (removedGrantIds.includes(ev.grantId)) ev.revokedSource = true;
      }
      const { currentId } = projectSourceHistory(s.task.project.messages);
      const meta = projectPrivate(s);
      const excluded = new Set(meta.excludedMessageIds ?? []);
      for (const msg of s.task.project.messages) {
        if (msg.id !== currentId) excluded.add(msg.id);
      }
      meta.excludedMessageIds = [...excluded];
      s.task.project.grants = structuredClone(s.grants);
      invalidateProject(s, true);
      delete s.runtimeHash;
      s.task.runtimeBinding = structuredClone(PROJECT_PREPARATION_RUNTIME);
      s.allowRuntimeRebind = true;
      stage(s.task, "ready");
      event(
        s.task,
        "decision",
        "Rebuilt public-only context: private sources, tainted history, tool results and derived summaries excluded; runtime unbound so you may continue public analysis with a cloud model.",
      );
    },
    access,
  );
  if (host.broker instanceof CompositeEvidenceBroker) {
    for (const grantId of removedGrantIds) {
      await host.broker.revokeGrantResources(grantId, { purgeExcerpts: false });
    }
  }
  return updated;
}

export async function checkProjectRemoteLatest(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  grantId: string,
  access?: CareerTaskAccess,
) {
  await host.assertAccess(access);
  if (!(host.broker instanceof CompositeEvidenceBroker)) fail("remote_sources_unavailable", 501);
  const snapshot = await host.atomic(async () => {
    await host.assertAccess(access);
    const s = projectStore(await host.loadAny(id));
    checkRevision(s, revision);
    const grant = s.grants.find((g) => g.id === grantId && !g.revokedAt);
    if (!grant) fail("grant_unavailable", 404);
    return structuredClone(grant!);
  });
  const check = await host.broker.checkRemoteLatest(snapshot);
  const task = await host.changeAny(
    id,
    (raw) => {
      const s = projectStore(raw);
      checkRevision(s, revision);
      const grant = s.grants.find((g) => g.id === grantId && !g.revokedAt);
      if (!grant) fail("grant_unavailable", 404);
      grant!.lastOnlineCheckedAt = check.checkedAt;
      s.task.project.grants = structuredClone(s.grants);
      event(s.task, "receipt", check.note);
    },
    access,
  );
  return { task, check };
}

export async function cancelProjectTurn(
  host: KernelDomainMutationHost,
  id: string,
  expectedTurnCount: number,
  access?: CareerTaskAccess,
) {
  return host.changeAny(
    id,
    (raw) => {
      const s = projectStore(raw);
      if (s.task.project.turnCount !== expectedTurnCount) fail("stale_project_turn");
      if (s.task.status !== "running") return false;
      host.lifecycle.fenceContext(s);
      stage(s.task, "paused");
      event(s.task, "stopped", "Project turn explicitly stopped; late output fenced and root usage retained.");
    },
    access,
  );
}

export async function confirmProjectUnderstanding(
  host: KernelDomainMutationHost,
  id: string,
  revision: number,
  summaryHash: string,
  access?: CareerTaskAccess,
) {
  return host.changeAny(
    id,
    async (raw) => {
      const s: Store<ProjectUnderstandingTask> = projectStore(raw);
      const session = s.task.project;
      checkRevision(s, revision);
      await host.lineageBudget.checkRoot(s);
      if (
        s.task.status !== "awaiting_review" ||
        session.phase !== "awaiting-confirmation" ||
        session.question ||
        !session.understanding ||
        session.summaryHash !== summaryHash ||
        understandingHash(session.understanding) !== summaryHash
      ) {
        fail("project_confirmation_changed");
      }
      const files = projectFiles(s);
      const available = await host.lineageBudget.effectiveAvailable(s);
      if (available.toolCalls < files.length) {
        fail(
          (available.account?.remainingToolCalls ?? Infinity) < files.length
            ? "account_tool_budget_exhausted"
            : "tool_call_budget",
        );
      }
      for (const item of files) {
        const grant = s.grants.find((g) => g.id === item.grantId && !g.revokedAt);
        if (!grant) fail("source_changed_new_comparison_required");
        await host.lineageBudget.reserve(s, "tool");
        event(s.task, "tool_call", "Revalidate project source before human confirmation.");
        await host.save(s);
        let result: EvidenceResult | undefined;
        try {
          result = await host.broker.execute(grant!, {
            operation: "read",
            path: item.path,
            startLine: item.startLine,
            endLine: item.startLine,
          });
        } catch {
          /* A missing or inaccessible source cannot be confirmed. */
        }
        await host.assertAccess(access);
        const verified = Boolean(result?.evidence.some((value) => value.hash === item.hash));
        recordProjectVerification(s, item, s.task.usage.toolCalls, "human_confirmation", verified);
        if (!verified) {
          invalidateProject(s);
          hold(s, "paused", "source_changed_new_comparison_required");
          await host.save(s);
          fail("source_changed_new_comparison_required");
        }
      }
      if (host.broker instanceof CompositeEvidenceBroker) {
        const byGrant = new Map<string, string[]>();
        for (const item of files) {
          const grant = s.grants.find((g) => g.id === item.grantId);
          if (grant && isRemoteGrant(grant)) {
            const list = byGrant.get(grant.id) ?? [];
            list.push(item.path);
            byGrant.set(grant.id, list);
          }
        }
        for (const [grantId, paths] of byGrant) {
          await host.broker.markConfirmedCitations(grantId, paths);
        }
      }
      session.confirmation = { revision: s.task.revision + 1, summaryHash, confirmedAt: date() };
      hold(s, "completed");
      event(
        s.task,
        "receipt",
        "User confirmed this exact complete project understanding, not personal contribution or production adoption.",
      );
    },
    access,
  );
}
