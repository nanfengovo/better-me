import path from "node:path";
import type { UnderstandingGrant } from "@better-me/agent-contracts";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import {
  createTaskCloudEgressConsent,
  type TaskCloudEgressConsent,
} from "../sources/egress-policy.js";

/**
 * Private owner-scoped store for per-task, per-grant cloud egress consent receipts.
 * Enforces explicit consent invalidation whenever a task's authorized material or
 * directory grant scope expands.
 */
export class TaskCloudConsentStore {
  constructor(private readonly directory: string) {}

  private filePath(): string {
    return path.join(this.directory, "cloud-egress-consents.json");
  }

  private async readAll(): Promise<Record<string, TaskCloudEgressConsent>> {
    const raw = await readPrivateJson(this.filePath()).catch(() => undefined);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as Record<string, TaskCloudEgressConsent>;
  }

  private async saveAll(map: Record<string, TaskCloudEgressConsent>): Promise<void> {
    await privateDirectory(this.directory);
    await writePrivateJson(this.filePath(), map);
  }

  async consentsForTask(taskId: string): Promise<Record<string, TaskCloudEgressConsent>> {
    const all = await this.readAll();
    const out: Record<string, TaskCloudEgressConsent> = {};
    for (const entry of Object.values(all)) {
      if (entry && entry.taskId === taskId) out[entry.grantId] = entry;
    }
    return out;
  }

  async recordTaskCloudConsent(taskId: string, grant: UnderstandingGrant): Promise<void> {
    if (
      (grant.visibility !== "private" && grant.visibility !== "intranet") ||
      grant.contentEgressPolicy?.mode !== "allow_specific_cloud"
    ) {
      return;
    }
    const consent = createTaskCloudEgressConsent({
      taskId,
      grantId: grant.id,
      allowedRuntimeIds: grant.contentEgressPolicy.allowedRuntimeIds,
    });
    grant.contentEgressPolicy = {
      mode: "allow_specific_cloud",
      allowedRuntimeIds: consent.allowedRuntimeIds,
      authorizedAt: consent.authorizedAt,
    };
    const all = await this.readAll();
    const now = Date.now();
    for (const [k, v] of Object.entries(all)) {
      if (!v || Date.parse(v.expiresAt) <= now) delete all[k];
    }
    all[`${taskId}:${grant.id}`] = consent;
    await this.saveAll(all);
  }

  async revokeTaskCloudConsent(taskId: string, grantId: string): Promise<void> {
    const all = await this.readAll();
    const key = `${taskId}:${grantId}`;
    if (Object.hasOwn(all, key)) {
      delete all[key];
      await this.saveAll(all);
    }
  }

  async revokeGrantAcrossAllTasks(grantId: string): Promise<void> {
    const all = await this.readAll();
    let mutated = false;
    const suffix = `:${grantId}`;
    for (const [key, entry] of Object.entries(all)) {
      if (key.endsWith(suffix) || entry?.grantId === grantId) {
        delete all[key];
        mutated = true;
      }
    }
    if (mutated) await this.saveAll(all);
  }

  async recordTurnInvestigationCloudConsents(
    taskId: string,
    runtimeId: string,
    grantIds: readonly string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(grantIds)];
    for (const grantId of uniqueIds) {
      await this.recordTaskCloudConsent(taskId, {
        id: grantId,
        path: "",
        label: "turn-investigation",
        createdAt: new Date().toISOString(),
        visibility: "private",
        contentEgressPolicy: {
          mode: "allow_specific_cloud",
          allowedRuntimeIds: [runtimeId],
        },
      });
    }
  }

  /**
   * Invalidates all previously carried-over cloud egress consents on a task whenever
   * authorized material/directory grants expand, downgrading existing private/intranet
   * grants back to `local_only` until explicitly re-authorized for the expanded scope.
   */
  async invalidateCarriedOverTaskCloudConsents(
    taskId: string,
    existingGrants: UnderstandingGrant[],
  ): Promise<void> {
    let mutatedFile = false;
    const all = await this.readAll();
    const prefix = `${taskId}:`;
    for (const key of Object.keys(all)) {
      if (key.startsWith(prefix) || all[key]?.taskId === taskId) {
        delete all[key];
        mutatedFile = true;
      }
    }
    if (mutatedFile) await this.saveAll(all);
    for (const g of existingGrants) {
      if (
        !g.revokedAt &&
        (g.visibility === "private" || g.visibility === "intranet") &&
        g.contentEgressPolicy?.mode === "allow_specific_cloud"
      ) {
        g.contentEgressPolicy = { mode: "local_only" };
      }
    }
  }
}
