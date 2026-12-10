import type { TaskMemoryReference, TaskMemoryScope } from "@better-me/agent-contracts";
import { StudioArtifactStore, StudioError } from "../career-studio/storage.js";

type Grant<Source> = { scope: TaskMemoryScope; source: Source; revoked: boolean };
const namespace = "agent-memory-reference-v1";

export class TaskMemoryReferences<Source> {
  constructor(private readonly store: StudioArtifactStore) {}

  status(id: string) {
    const row = this.store.get<Grant<Source>>(namespace, id);
    return row ? { revision: row.revision, status: row.value.revoked ? "revoked" as const : "active" as const } : undefined;
  }

  change(id: string, scope: TaskMemoryScope, source: Source, expected: number, action: "grant" | "revoke") {
    const current = this.store.get<Grant<Source>>(namespace, id);
    const revoked = action === "revoke";
    if ((current?.revision ?? 0) !== expected) {
      if (current?.revision === expected + 1 && current.value.revoked === revoked) return this.status(id)!;
      throw new StudioError("task_memory_revision_conflict", 409);
    }
    if (current?.value.revoked === revoked) return this.status(id)!;
    if (!current && revoked) throw new StudioError("task_memory_unavailable", 409);
    this.store.put(namespace, id, expected, { scope, source, revoked } satisfies Grant<Source>);
    return this.status(id)!;
  }

  resolve(reference: TaskMemoryReference, scope?: TaskMemoryScope) {
    const row = this.store.get<Grant<Source>>(namespace, reference.id);
    if (!row || row.value.revoked || row.revision !== reference.revision ||
        (scope && (row.value.scope.workspaceKey !== scope.workspaceKey || row.value.scope.resumeId !== scope.resumeId ||
          row.value.scope.sourceFingerprint !== scope.sourceFingerprint))) {
      throw new StudioError("task_memory_invalidated", 409);
    }
    return row.value.source;
  }

  list(scope: TaskMemoryScope): TaskMemoryReference[] {
    return this.store.activeMemoryReferences(namespace, scope);
  }
}
