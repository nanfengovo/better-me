import fs from "node:fs/promises";
import path from "node:path";
import {
  AGENT_TASK_STAGE_SUMMARY_LIMIT,
  AGENT_TASK_SUMMARY_LIMIT,
  AgentTaskSchema,
  isCareerTask,
  ProjectUnderstandingTaskDecisionSchema,
  type AgentTask,
  type AgentTaskListSummary,
  type AgentTaskSummary,
  type CareerToolArtifact,
} from "@better-me/agent-contracts";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { digest } from "../tasks/evidence.js";
import type { providerJournalFields } from "../tasks/provider-observation.js";
import { usesDecisionReservation } from "./budget-controller.js";
import {
  assessScopedCapability,
  resolveScopedCapabilityVersions,
  type ScopedCapabilityDiscovery,
} from "./capability-discovery.js";
import { checkRevision, date, event, fail, type AnyStore, type CareerTaskAccess, type Store } from "./kernel-helpers.js";
import { sameTaskFile, statTaskFile, type TaskFileMetadata } from "./task-archive-index.js";
import { summarizeTask, type TaskJournalStore } from "./task-journal-store.js";
import type { TaskRunLifecycle } from "./task-run-lifecycle.js";
import { parseArtifact } from "./tool-builder.js";

export interface EffectiveBudgetSnapshot {
  modelCalls: number;
  toolCalls: number;
  activeMs: number;
  account?: { remainingCalls?: number | null; remainingToolCalls?: number | null } | null;
}

export function validateCheckedPrivateStore(ownerId: string, id: string, raw: unknown): AnyStore {
  if (!raw || typeof raw !== "object") fail("invalid_private_task", 503);
  const s = raw as AnyStore;
  if (
    s.schema !== 1 ||
    s.task?.id !== id ||
    s.task?.ownerId !== ownerId ||
    !Array.isArray(s.recent) ||
    !Array.isArray(s.grants) ||
    !AgentTaskSchema.safeParse(s.task).success
  ) {
    fail("invalid_private_task", 503);
  }
  if (
    s.careerClosingReserve &&
    (!usesDecisionReservation(s.task.kind) ||
      ![s.careerClosingReserve.modelCalls, s.careerClosingReserve.toolCalls].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ))
  ) {
    fail("invalid_private_task", 503);
  }
  if (
    s.accountClosingId !== undefined &&
    (typeof s.accountClosingId !== "string" || !s.accountClosingId || s.accountClosingId.length > 300)
  ) {
    fail("invalid_private_task", 503);
  }
  const restart = s.investigationRestart;
  if (restart !== undefined && (!restart || s.task.kind !== "free_chat"
      || !Number.isSafeInteger(restart.turn) || restart.turn < 1 || restart.turn !== s.task.turn
      || !/^[a-f0-9]{64}$/u.test(restart.sessionHash) || !/^[a-f0-9]{64}$/u.test(restart.proof)
      || typeof restart.used !== "boolean")) fail("invalid_private_task", 503);
  if (s.task.kind === "project_understanding") {
    const metaState = s.projectState;
    const session = s.task.project;
    if (
      session.id !== id ||
      session.workspaceKey !== s.task.workspaceKey ||
      session.revision !== s.task.revision ||
      digest(session.grants) !== digest(s.grants) ||
      !metaState ||
      !Number.isSafeInteger(metaState.agentContextFloor) ||
      metaState.agentContextFloor < 0 ||
      metaState.agentContextFloor > session.messages.length ||
      !Number.isSafeInteger(metaState.recentContextFloor) ||
      metaState.recentContextFloor < 0 ||
      metaState.recentContextFloor > s.recent.length ||
      !metaState.receipts ||
      typeof metaState.receipts !== "object"
    ) {
      fail("invalid_private_task", 503);
    }
    const execution = metaState.execution;
    if (
      metaState.investigationStart !== undefined &&
      (!Number.isSafeInteger(metaState.investigationStart) ||
        metaState.investigationStart < 0 ||
        metaState.investigationStart > s.recent.length)
    ) {
      fail("invalid_private_task", 503);
    }
    if (execution) {
      const batch = execution.batch;
      if (
        typeof execution.forceSynthesis !== "boolean" ||
        !Number.isSafeInteger(execution.repairs) ||
        execution.repairs < 0 ||
        (execution.modelPending !== undefined && typeof execution.modelPending !== "boolean") ||
        (execution.requestedPageStart !== undefined &&
          (!Number.isSafeInteger(execution.requestedPageStart) || execution.requestedPageStart < 0 ||
            execution.requestedPageStart > s.recent.length)) ||
        (batch &&
          (!ProjectUnderstandingTaskDecisionSchema.safeParse({ kind: "read", requests: batch.requests }).success ||
            !Number.isSafeInteger(batch.cursor) ||
            batch.cursor < 0 ||
            batch.cursor > batch.requests.length ||
            !Number.isSafeInteger(batch.unchangedReads) ||
            batch.unchangedReads < 0 ||
            batch.unchangedReads > batch.cursor ||
            (batch.inFlight !== undefined && (batch.inFlight !== batch.cursor || batch.cursor >= batch.requests.length))))
      ) {
        fail("invalid_private_task", 503);
      }
    }
  }
  return s;
}

export async function preserveTaskOverflowOutput(
  baseDirectory: string,
  s: AnyStore,
  text: string,
  runGeneration = s.runGeneration,
  providerFields: ReturnType<typeof providerJournalFields> = {},
): Promise<void> {
  if (isCareerTask(s.task) || s.task.kind === "growth_practice") fail("task_kind_not_supported_by_operation", 422);
  const task = s.task;
  const hash = digest(text);
  const outputId = `out_${digest([task.id, runGeneration, task.usage.modelCalls, hash]).slice(0, 32)}`;
  const directory = path.join(baseDirectory, "outputs", task.id);
  await privateDirectory(directory);
  const handle = await fs.open(path.join(directory, `${outputId}.txt`), "wx", 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  const artifact = { id: outputId, bytes: Buffer.byteLength(text), hash, createdAt: date() };
  (task.outputArtifacts ??= []).push(artifact);
  s.recent.push({
    kind: `${task.kind}_output_artifact`,
    turn: task.kind === "project_understanding" ? task.project.turnCount : task.kind === "jd_match" ? 1 : task.turn,
    artifact,
    ...providerFields,
  });
  event(task, "decision", `Complete oversized output preserved as ${outputId}; no clipped success or automatic retry.`);
}

export async function readTaskOverflowOutput(baseDirectory: string, task: AgentTask, outputId: string) {
  if (
    isCareerTask(task) ||
    task.kind === "growth_practice" ||
    !/^out_[a-f0-9]{32}$/.test(outputId) ||
    !task.outputArtifacts?.some((item) => item.id === outputId)
  ) {
    fail("task_output_not_found", 404);
  }
  const artifact = task.outputArtifacts!.find((item) => item.id === outputId)!;
  const file = path.join(baseDirectory, "outputs", task.id, `${outputId}.txt`);
  const stat = await fs.lstat(file);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size !== artifact.bytes ||
    (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
  ) {
    fail("unsafe_task_output", 503);
  }
  const text = await fs.readFile(file, "utf8");
  if (digest(text) !== artifact.hash) fail("task_output_changed", 409);
  return { artifact, text };
}

export class TaskToolLibraryStore {
  constructor(private readonly directory: string) {}

  toolFile(versionId: string): string {
    if (!/^tool_[a-f0-9]{32}$/.test(versionId)) fail("invalid_tool_version", 422);
    return path.join(this.directory, "tool-library", `${versionId}.json`);
  }

  async toolRecord(versionId: string) {
    const raw = await readPrivateJson(this.toolFile(versionId));
    if (!raw) return undefined;
    const record = raw as {
      artifact: CareerToolArtifact;
      status: "installed" | "revoked";
      sourceTaskId: string;
      approvedAt: string;
    };
    const artifact = parseArtifact(record.artifact);
    if (artifact.versionId !== versionId || !["installed", "revoked"].includes(record.status)) {
      fail("invalid_tool_artifact", 503);
    }
    return { ...record, artifact };
  }

  async listInstalled(): Promise<CareerToolArtifact[]> {
    const directory = path.join(this.directory, "tool-library");
    const names = await fs.readdir(directory).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    const result: CareerToolArtifact[] = [];
    for (const file of names.filter((n) => /^tool_[a-f0-9]{32}\.json$/.test(n))) {
      const record = await this.toolRecord(file.slice(0, -5));
      if (record?.status === "installed") result.push(record.artifact);
    }
    return result;
  }

  async installFromStore(
    s: Store,
    id: string,
    revision: number,
    versionId: string,
    sourceHash: string,
    assertAccess: (access?: CareerTaskAccess) => Promise<void>,
    access: CareerTaskAccess,
  ): Promise<void> {
    checkRevision(s, revision);
    if (!["awaiting_review", "paused", "completed"].includes(s.task.status)) fail("tool_review_required");
    const artifact = s.task.tools?.find((t) => t.versionId === versionId && t.sourceHash === sourceHash);
    if (!artifact) fail("tool_artifact_changed");
    parseArtifact(artifact!);
    await assertAccess(access);
    await privateDirectory(path.dirname(this.toolFile(versionId)));
    await writePrivateJson(this.toolFile(versionId), {
      artifact,
      status: "installed",
      sourceTaskId: id,
      approvedAt: date(),
    });
    event(
      s.task,
      "decision",
      `User separately installed ${versionId} (${sourceHash}). New tasks still require an explicit version grant.`,
    );
  }

  async markRevoked(
    versionId: string,
    sourceHash: string,
    assertAccess: (access?: CareerTaskAccess) => Promise<void>,
    access: CareerTaskAccess,
  ): Promise<void> {
    await assertAccess(access);
    const record = await this.toolRecord(versionId);
    if (!record || record.artifact.sourceHash !== sourceHash) fail("tool_artifact_changed");
    await assertAccess(access);
    await writePrivateJson(this.toolFile(versionId), { ...record, status: "revoked" });
  }

  async authorizedToolArtifact(s: Store, versionId: string) {
    const local = s.task.tools?.find((t) => t.versionId === versionId);
    const granted = s.task.toolPolicy?.installedVersionIds.includes(versionId);
    if (!local && !granted) fail("tool_not_granted", 403);
    const installed = await this.toolRecord(versionId);
    if (installed?.status === "revoked") fail("tool_version_revoked", 403);
    if (granted && installed?.status !== "installed") fail("tool_not_granted", 403);
    const artifact = parseArtifact(granted ? installed!.artifact : local);
    if (artifact.versionId !== versionId) fail("invalid_tool_artifact", 503);
    return artifact;
  }

  async capabilityDiscovery(
    s: Store,
    effective: EffectiveBudgetSnapshot,
    pendingModelDispatch = false,
    pendingToolReservation = false,
  ): Promise<ScopedCapabilityDiscovery> {
    const versions = await resolveScopedCapabilityVersions(s.task, (id) => this.toolRecord(id));
    const { modelCalls, toolCalls, activeMs, account } = effective;
    const accountAfterPending =
      account?.remainingCalls == null ? Infinity : Math.max(0, account.remainingCalls - (pendingModelDispatch ? 1 : 0));
    return assessScopedCapability(s.task, versions, {
      modelCalls: Math.min(modelCalls, accountAfterPending),
      toolCalls: Math.max(0, toolCalls - (pendingToolReservation ? 1 : 0)),
      activeMs,
    });
  }
}

type TaskSummaryEntry = { meta: TaskFileMetadata | null; task: AgentTaskSummary };

export class TaskSummaryScanner {
  private readonly summaryIndex = new Map<string, TaskSummaryEntry>();
  private summaryRefresh?: Promise<AgentTaskListSummary>;

  constructor(
    private readonly deps: {
      ownerId: string;
      directory: string;
      taskJournal: TaskJournalStore;
      lifecycle: TaskRunLifecycle;
      hasWriter: () => boolean;
      atomic: <T>(fn: () => Promise<T>) => Promise<T>;
    },
  ) {}

  recordCommitted(id: string, meta: TaskFileMetadata | null, task: AgentTask): void {
    if (this.deps.taskJournal.mode === "legacy-json") {
      this.summaryIndex.set(id, { meta, task: summarizeTask(task) });
    }
  }

  listTaskSummary(): Promise<AgentTaskListSummary> {
    if (this.summaryRefresh) return this.summaryRefresh;
    const result = this.refreshTaskSummary().finally(() => {
      this.summaryRefresh = undefined;
    });
    this.summaryRefresh = result;
    return result;
  }

  private taskFilePath(id: string): string {
    if (!/^ct_[a-f0-9]{32}$/.test(id)) fail("task_not_found", 404);
    return path.join(this.deps.directory, `${id}.json`);
  }

  private async readSummaryEntry(id: string, cached?: TaskSummaryEntry): Promise<TaskSummaryEntry | undefined> {
    const filename = this.taskFilePath(id);
    let meta = await statTaskFile(filename);
    if (cached && sameTaskFile(cached.meta, meta)) return cached;
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await readPrivateJson(filename);
      if (raw === undefined) return undefined;
      const row = summarizeTask(validateCheckedPrivateStore(this.deps.ownerId, id, raw).task);
      const observed = await statTaskFile(filename);
      if (sameTaskFile(meta, observed) || (!meta && !observed)) return { meta: observed, task: row };
      const committed = this.summaryIndex.get(id);
      if (committed && sameTaskFile(committed.meta, observed)) return committed;
      meta = observed;
    }
    fail("task_summary_changed", 503);
  }

  private async readOrderedRows(): Promise<AgentTaskSummary[]> {
    if (this.deps.lifecycle.closed) fail("host_stopped", 503);
    let source = this.deps.taskJournal.summaryRows();
    if (this.deps.taskJournal.mode === "sqlite") {
      if (!source) {
        await this.deps.atomic(() => this.deps.taskJournal.prepareSummary());
        source = this.deps.taskJournal.summaryRows();
      }
    } else {
      if (!this.deps.hasWriter()) await this.deps.atomic(() => this.deps.taskJournal.prepareSummary());
      const baseline = new Map(this.summaryIndex);
      const names = (await fs.readdir(this.deps.directory)).filter((name) => /^ct_[a-f0-9]{32}\.json$/.test(name));
      const seen = new Set<string>();
      for (const name of names) {
        const id = name.slice(0, -5);
        seen.add(id);
        const entry = await this.readSummaryEntry(id, this.summaryIndex.get(id));
        if (this.deps.lifecycle.closed) fail("host_stopped", 503);
        if (this.summaryIndex.get(id) === baseline.get(id)) {
          if (entry) this.summaryIndex.set(id, entry);
          else this.summaryIndex.delete(id);
        }
      }
      for (const [id, previous] of baseline) {
        if (!seen.has(id) && this.summaryIndex.get(id) === previous) this.summaryIndex.delete(id);
      }
      source = [...this.summaryIndex.values()].map(({ task }) => task);
    }
    if (this.deps.lifecycle.closed) fail("host_stopped", 503);
    return (source ?? [])
      .map((task) => ({
        ...task,
        status: task.status === "running" && !this.deps.lifecycle.has(task.id) ? ("interrupted" as const) : task.status,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  /** Browse the owner index without loading every conversation, prompt and resume. */
  async listRuns(offset: number, query: string, state: string) {
    const needle = query.trim().toLowerCase();
    if (this.deps.taskJournal.mode === "sqlite") {
      if (this.deps.lifecycle.closed) fail("host_stopped", 503);
      const read = () => this.deps.taskJournal.summaryPage(offset, needle, state, this.deps.lifecycle.entries().map(([id]) => id));
      let page = read();
      if (!page) {
        await this.deps.atomic(() => this.deps.taskJournal.prepareSummary());
        if (this.deps.lifecycle.closed) fail("host_stopped", 503);
        page = read();
      }
      if (!page) fail("host_stopped", 503);
      return { ownerId: this.deps.ownerId, ...page };
    }
    const rows = (await this.readOrderedRows()).filter(task => {
      if (state === "active" && task.status !== "running") return false;
      if (state === "attention" && !["failed", "paused", "interrupted", "budget_exhausted", "awaiting_review", "awaiting_answer"].includes(task.status)) return false;
      return !needle || [task.title, task.kind, task.id].some(value => value.toLowerCase().includes(needle));
    });
    return { ownerId: this.deps.ownerId, total: rows.length, tasks: rows.slice(offset, offset + 50) };
  }

  private async refreshTaskSummary(): Promise<AgentTaskListSummary> {
    const rows = await this.readOrderedRows();
    const summary: AgentTaskListSummary = {
      ownerId: this.deps.ownerId,
      totalTasks: 0,
      readyCount: 0,
      runningCount: 0,
      awaitingCount: 0,
      completedCount: 0,
      pausedCount: 0,
      failedCount: 0,
      tasks: [],
      recentByKind: [],
    };
    const kindCounts = new Map<AgentTaskSummary["kind"], number>();
    for (const row of rows) {
      summary.totalTasks++;
      if (row.status === "ready") summary.readyCount++;
      else if (row.status === "running") summary.runningCount++;
      else if (row.status === "awaiting_answer" || row.status === "awaiting_review") summary.awaitingCount++;
      else if (row.status === "completed") summary.completedCount++;
      else if (row.status === "paused") summary.pausedCount++;
      else summary.failedCount++;
      const count = kindCounts.get(row.kind) ?? 0;
      if (count < AGENT_TASK_STAGE_SUMMARY_LIMIT) {
        summary.recentByKind.push(row);
        kindCounts.set(row.kind, count + 1);
      }
    }
    summary.tasks = rows.slice(0, AGENT_TASK_SUMMARY_LIMIT);
    return summary;
  }
}
