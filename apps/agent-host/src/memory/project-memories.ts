import { isProjectMemoryFieldScope, projectMemoryEntity, type ProjectMemoryCommand, type ProjectMemoryItem, type ProjectMemoryScope,
  type ProjectUnderstandingTask, type ProjectWritingMemoryReceipt, type TaskMemoryReference, type TaskMemoryScope,
  type UnderstandingEvidence } from "@better-me/agent-contracts";
import type { StudioArtifactStore, StudioRecord } from "../career-studio/storage.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { disclosureViolations, redactDisclosureText } from "../privacy/content-guard.js";
import { activeProjectEvidence } from "../kernel/project-understanding.js";
import type { Store } from "../kernel/kernel-helpers.js";
import type { EvidenceBroker } from "../understanding/evidence-broker.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";
import { correctionFieldHash, type CorrectionTarget } from "./correction-memories.js";
import { projectIndexKey } from "./project-index.js";
import { relocateSnippet, snippetFingerprint } from "./snippet.js";

type Entry = Pick<ProjectMemoryItem, "scope" | "label" | "sourceTaskId" | "status"> & {
  evidenceId: string; hash: string; summaryHash: string; snippet?: string;
};
export type ReviewedProjectMemory = ProjectMemoryItem & { highlight?: string };

// A claim with several citations cannot be established by rechecking one excerpt.
// Keep project-level observations on the local review surface only.
export function projectHighlight(project: Pick<ProjectUnderstandingTask["project"], "understanding">, item: Pick<UnderstandingEvidence, "id">) {
  for (const claim of project.understanding?.claims ?? []) {
    if (!["source", "documentation", "design"].includes(claim.kind) || claim.evidenceIds.length !== 1 ||
        claim.evidenceIds[0] !== item.id) continue;
    const text = claim.text.trim();
    if (!text || text.length > 240 || containsGitEvidenceSecret(text) || disclosureViolations(text).length ||
        redactDisclosureText(text, []).redactions.length || /[\\/\n\r{}<>;=]|(?:\w+\.)+(?:cs|go|py|tsx?|java|md)\b/iu.test(text)) continue;
    if (/我|本人|候选人|用户|主导|负责|独立完成|\b(?:I|my|we|our|you|your|candidate|led|owned|spearheaded)\b/iu.test(text)) continue;
    // A proposed design may describe a capability that was never shipped.
    const label = claim.kind === "design" ? "设计说明 · " : claim.kind === "documentation" ? "项目文档 · " : "";
    if (label.length + text.length <= 240) return label + text;
  }
}
const namespace = "project-source-memory";
const scopeId = (scope: ProjectMemoryScope) => digest([scope.workspaceKey, scope.projectKey]);
function entityId(scope: ProjectMemoryScope) {
  const entity = projectMemoryEntity(scope);
  return entity ? projectIndexKey(entity.workspaceKey, entity.resumeId, entity.projectId) : scopeId(scope);
}
function suitable(item: UnderstandingEvidence) {
  return item.grantId !== "conversation" && item.excerpt.trim() && item.excerpt.length <= 12000 && !containsGitEvidenceSecret(item.excerpt);
}

export class ProjectMemories {
  constructor(private readonly store: StudioArtifactStore, private readonly load: (id: string) => Promise<Store<ProjectUnderstandingTask>>,
    private readonly broker: EvidenceBroker) {}

  private view(row: StudioRecord<Entry>, source?: ProjectMemoryItem["source"]): ProjectMemoryItem {
    const { scope, label, sourceTaskId, status } = row.value;
    return { reference: { id: row.id, revision: row.revision }, scope, label, sourceTaskId, status, updatedAt: row.updatedAt,
      ...(source ? { source } : {}) };
  }

  list() {
    return this.store.list<Entry>(namespace, 1000).map(row => this.view(row));
  }

  async reviewable() {
    const result: ReviewedProjectMemory[] = [];
    for (const row of this.store.list<Entry>(namespace, 1000)) {
      if (row.value.status !== "active") continue;
      const source = await this.source(row);
      if (source) result.push({ ...this.view(row), highlight: source.highlight });
    }
    return result;
  }

  private index(row: StudioRecord<Entry>, item: UnderstandingEvidence) {
    const scope = row.value.scope;
    this.store.projectIndex().add(row.id, entityId(scope), scopeId(scope), row.value.sourceTaskId, item.excerpt);
  }

  private save(stored: Store<ProjectUnderstandingTask>, item: UnderstandingEvidence) {
    const project = stored.task.project;
    const scope = { workspaceKey: project.workspaceKey, projectKey: project.projectKey };
    const summaryHash = project.confirmation!.summaryHash;
    const id = digest([namespace, stored.task.id, summaryHash, item.id]);
    const previous = this.store.get<Entry>(namespace, id);
    if (previous) return previous;
    const row = this.store.put<Entry>(namespace, id, 0, {
      scope, label: project.label, sourceTaskId: stored.task.id, status: "active", evidenceId: item.id,
      hash: item.hash, summaryHash, snippet: snippetFingerprint(item.excerpt, item.path),
    });
    this.index(row, item);
    return row;
  }

  // Project confirmation is the capture boundary. Uncited exploratory reads stay in the investigation.
  capture(stored: Store<ProjectUnderstandingTask>) {
    if (stored.task.ownerId !== this.store.ownerId) return;
    const project = stored.task.project;
    if (project.phase !== "confirmed" || !project.confirmation) {
      this.store.projectIndex().removeStale(stored.task.id, new Set());
      return;
    }
    const cited = new Set(project.understanding?.claims.flatMap(claim =>
      ["source", "documentation", "design"].includes(claim.kind) ? claim.evidenceIds : []));
    const active = activeProjectEvidence(stored).filter(item => suitable(item));
    const keep = new Set(active.map(item => digest([namespace, stored.task.id, project.confirmation!.summaryHash, item.id])));
    this.store.projectIndex().removeStale(stored.task.id, keep);
    for (const item of active) if (cited.has(item.id)) this.save(stored, item);
  }

  private async source(row: StudioRecord<Entry>) {
    const stored = await this.load(row.value.sourceTaskId).catch((error: unknown) => {
      if (error instanceof CareerTaskError && [404, 422].includes(error.status)) return;
      throw error;
    });
    if (!stored || stored.task.id !== row.value.sourceTaskId || stored.task.ownerId !== this.store.ownerId) return;
    const project = stored.task.project;
    const scope = row.value.scope;
    if (project.workspaceKey !== scope.workspaceKey || project.projectKey !== scope.projectKey
      || project.phase !== "confirmed" || project.confirmation?.summaryHash !== row.value.summaryHash) return;
    const item = activeProjectEvidence(stored).find(e => e.id === row.value.evidenceId && e.hash === row.value.hash);
    const grant = stored.grants.find(g => g.id === item?.grantId && !g.revokedAt && !g.purgedAt);
    if (item && grant && suitable(item)) return { item, grant, highlight: projectHighlight(project, item) };
  }

  private async migrate(workspace: string, assertAccess: () => Promise<void>, projectKey?: string) {
    for (const row of this.store.unindexedProjectReferences<Entry>(workspace, projectKey)) {
      const source = await this.source(row);
      if (source) {
        await assertAccess();
        this.index(row, source.item);
      }
    }
  }

  private async verify(row: StudioRecord<Entry>, assertAccess: () => Promise<void>, signal: AbortSignal, auto: boolean) {
    if (signal.aborted || row.value.status !== "active") return;
    const source = await this.source(row);
    if (!source) return;
    const { item, grant } = source;
    const local = !grant.sourceKind || grant.sourceKind === "local_file" || grant.sourceKind === "local_directory";
    if (auto && !local) return;
    await assertAccess();
    const read = (whole: boolean) => this.broker.execute(grant, { operation: "read" as const, path: item.path,
      ...(whole ? {} : { startLine: item.startLine, endLine: item.endLine }) }, signal).catch(() => undefined);
    const fresh = (await read(false))?.evidence.find(current => current.path === item.path && current.grantId === item.grantId);
    let verified: ProjectMemoryItem["source"];
    if (fresh && fresh.hash === item.hash && fresh.excerpt === item.excerpt) {
      const { path, startLine, endLine, hash, excerpt } = fresh;
      verified = { path, startLine, endLine, hash, excerpt };
    } else if (local && !signal.aborted) {
      await assertAccess();
      const current = (await read(true))?.evidence.find(e => e.path === item.path && e.grantId === item.grantId);
      const located = current && relocateSnippet(item.excerpt, current.excerpt, item.path);
      if (current && located && !containsGitEvidenceSecret(located.excerpt) &&
        snippetFingerprint(located.excerpt, item.path) === (row.value.snippet ?? snippetFingerprint(item.excerpt, item.path))) {
        verified = { path: item.path, hash: current.hash, ...located };
      }
    }
    await assertAccess();
    if (this.store.get<Entry>(namespace, row.id)?.revision !== row.revision) return;
    if (!verified) return { ...this.view(row), drift: true as const };
    const view = this.view(row, verified);
    return auto && source.highlight ? { ...view, highlight: source.highlight } : view;
  }

  private async ranked(project: string, query: string, assertAccess: () => Promise<void>, signal: AbortSignal, scope?: ProjectMemoryScope) {
    const index = this.store.projectIndex();
    const ids = index.rank(project, query, scope && scopeId(scope));
    if (!ids.length && !scope) ids.push(...index.rank(project, "", undefined, 6));
    const hits: ReviewedProjectMemory[] = [];
    for (let i = 0; i < ids.length && hits.length < 6 && !signal.aborted; i += 3) {
      const verified = await Promise.all(ids.slice(i, i + 3).map(async id => {
        const row = this.store.get<Entry>(namespace, id);
        if (row && entityId(row.value.scope) === project && (!scope || scopeId(row.value.scope) === scopeId(scope))) {
          return this.verify(row, assertAccess, signal, !scope);
        }
      }));
      for (const hit of verified) if (hit) hits.push(hit);
    }
    return hits.slice(0, 6);
  }

  async mount(scope: TaskMemoryScope, fields: CorrectionTarget["fields"], query: string, assertAccess: () => Promise<void>) {
    const results = new Map<string, ReviewedProjectMemory[]>();
    if (!fields.some(f => f.targetRef.kind === "claim_text")) return results;
    await this.migrate(scope.workspaceKey + ":" + scope.resumeId + ":", assertAccess);
    const signal = AbortSignal.timeout(4000);
    let remaining = 6;
    for (const { targetRef, originalText } of fields) {
      if (!remaining || signal.aborted) break;
      if (targetRef.kind !== "claim_text" || results.has(targetRef.experienceId)) continue;
      const id = projectIndexKey(scope.workspaceKey, scope.resumeId, targetRef.experienceId);
      const candidates = await this.ranked(id, (originalText + " " + query).slice(0, 500), assertAccess, signal);
      const valid = candidates.filter(row => isProjectMemoryFieldScope(row.scope, scope, targetRef)).slice(0, Math.min(3, remaining));
      remaining -= valid.length;
      results.set(targetRef.experienceId, valid);
    }
    return results;
  }

  async resolve(reference: TaskMemoryReference, scope: TaskMemoryScope, target: CorrectionTarget,
    assertAccess: () => Promise<void>): Promise<ProjectWritingMemoryReceipt | undefined> {
    const row = this.store.get<Entry>(namespace, reference.id);
    if (!row || row.revision !== reference.revision || row.value.status !== "active" || target.carryFieldId) return;
    const match = target.fields.find(field => isProjectMemoryFieldScope(row.value.scope, scope, field.targetRef));
    if (!match) return;
    const result = await this.verify(row, assertAccess, AbortSignal.timeout(4000), false);
    if (!result) return;
    return { reference, purpose: "recheck_project_evidence", fieldHash: correctionFieldHash(match), sourceTaskId: row.value.sourceTaskId,
      ...(result.drift ? { drift: true } : {}) };
  }

  async command(command: ProjectMemoryCommand, assertAccess: () => Promise<void>): Promise<ProjectMemoryItem[]> {
    if (command.action === "highlight") {
      const row = this.store.get<Entry>(namespace, command.reference.id);
      const entity = row && projectMemoryEntity(row.value.scope);
      if (!row || row.revision !== command.reference.revision || !entity || entity.workspaceKey !== command.workspaceKey ||
          entity.resumeId !== command.resumeId || entity.projectId !== command.projectId) return [];
      const item = await this.verify(row, assertAccess, AbortSignal.timeout(4000), true);
      if (!item?.highlight || !item.source) return [];
      return [{ ...this.view(row), highlight: item.highlight }];
    }
    if (command.action === "revoke") {
      const row = this.store.get<Entry>(namespace, command.reference.id);
      if (!row || row.revision !== command.reference.revision) throw new CareerTaskError("task_memory_revision_conflict", 409);
      await assertAccess();
      const next = row.value.status === "revoked" ? row : this.store.put<Entry>(namespace, row.id, row.revision, { ...row.value, status: "revoked" });
      this.store.projectIndex().remove(row.id);
      return [this.view(next)];
    }
    if (command.action === "save") {
      const stored = await this.load(command.sourceTaskId);
      const project = stored.task.project;
      const item = activeProjectEvidence(stored).find(e => e.id === command.evidenceId && suitable(e));
      if (stored.task.id !== command.sourceTaskId || stored.task.ownerId !== this.store.ownerId ||
          stored.task.revision !== command.expectedRevision || project.phase !== "confirmed" || !project.confirmation || !item) {
        throw new CareerTaskError("project_memory_source_unavailable", 409);
      }
      await assertAccess();
      return [this.view(this.save(stored, item))];
    }
    await this.migrate(command.scope.workspaceKey, assertAccess, command.scope.projectKey);
    return this.ranked(entityId(command.scope), command.query, assertAccess, AbortSignal.timeout(4000), command.scope);
  }
}
