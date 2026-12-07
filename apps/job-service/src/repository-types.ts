import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  AtlasDatasetObjectSchema, type AtlasDataset, type Company, type CanonicalJob, type SourceListing,
  type OfficeAddressDecision,
} from "@better-me/opportunities";
import {
  ActorScopeSchema, IdempotencyKeySchema, OwnerIdSchema, RequestFingerprintSchema, resolveOwnerId,
  type ImportReceipt, type RunScope, type OwnerScopedTable,
} from "./repository-schema.js";
import { DATASET_TABLES as TABLES } from "./dataset-tables.js";

export type RepositoryErrorCode = "invalid-data" | "conflict" | "stale-version" | "idempotency-conflict" | "cancelled" | "not-authorized" | "not-found" | "closed" | "unsupported-schema" | "invalid-backup" | "storage-error" | "rate-limited";

const PUBLIC_ERRORS: Record<RepositoryErrorCode, string> = {
  "invalid-data": "岗位数据不符合公共领域契约。", "conflict": "岗位记录与已有版本冲突，未写入。",
  "stale-version": "索引版本或刷新任务已变化，未写入迟到结果。", "idempotency-conflict": "幂等键已用于不同请求。",
  "cancelled": "刷新任务已取消。", "not-authorized": "当前执行身份不拥有该刷新任务。",
  "not-found": "指定记录不存在。", "closed": "岗位仓库已关闭。", "unsupported-schema": "岗位数据库版本不受当前程序支持。",
  "invalid-backup": "备份版本或内容无效，现有数据未被替换。", "storage-error": "岗位仓库操作失败，事务未提交。",
  "rate-limited": "来源刷新间隔尚未到期，现有任务保持原状态。",
};

export class RepositoryError extends Error {
  constructor(public readonly code: RepositoryErrorCode) { super(PUBLIC_ERRORS[code]); this.name = "RepositoryError"; }
}

export type SourceContinuation = { scopeFingerprint: string; cursor?: string };
export const SOURCE_CONTINUATION_PREFIX = "source-continuation:";
export const MAX_SOURCE_CONTINUATIONS = 64;
export const LEGACY_INFERRED_OFFICE_REASON_PREFIX = "企业公开办公区与园区坐标核实：";
export const LEGACY_INFERRED_OFFICE_WARNING = "legacy-office-coordinate-quarantined：历史批量推定的办公地址和坐标已从公共视图隔离；保留来源地点及既有行政区核对，需重新核对实际工作地址。";
export const BASE_ENTITIES_SCHEMA = AtlasDatasetObjectSchema.pick({ jobs: true, locations: true });

export type OwnerFilterOptions = { ownerId?: string; actorScope?: string };
export type ImportOptions = {
  expectedRevision?: number; actorScope: string; ownerId?: string; idempotencyKey: string; runId?: string;
  /** Writer-side compare-and-swap for a computed delta; the caller's command identity stays stable across retries. */
  projectedRevision?: number;
  /** Host-computed identity of a fully validated command, independent of its projected delta. */
  requestFingerprint?: string;
  /** Host-projected rejected claims; persisted atomically with the successful receipt. */
  conflicts?: ImportReceipt["conflicts"];
  skippedStaleCards?: ImportReceipt["skippedStaleCards"];
  /** Host-only continuation committed with the page or with its final lead write. */
  sourceContinuation?: SourceContinuation;
};
export type StartRunOptions = { sourceId: string; scope: RunScope; actorScope: string; ownerId?: string; idempotencyKey: string; requestFingerprint?: string };
export type FindRunByRequestOptions = { actorScope: string; ownerId?: string; idempotencyKey: string; requestFingerprint: string };
export type ReconciliationWriteOptions = Omit<ImportOptions, "runId"> & { expectedRevision: number; throwIfCancelled?: () => void };
export type CandidateQuery = { search?: string; mode?: "exact" | "fuzzy"; viewport?: [number, number, number, number] };
export type CandidateResult = { jobIds: string[]; indexedHits: string[]; exact: false; reason: "safe-superset"; snapshotVersion: number };
export type DatasetTable = typeof TABLES[number];

export type RepositoryRuntimeState = {
  db: DatabaseSync;
  path: string;
  readOnly: boolean;
  hasOwnerId: Map<OwnerScopedTable, boolean>;
  now: () => string;
  prep: (sql: string) => StatementSync;
  ensureOpen: () => void;
  transaction: <T>(work: () => T, txReadOnly?: boolean) => T;
  revision: () => number;
};

/** Read-only safety view; the stored overlay, decisions and receipts remain intact. */
export function projectPublicOfficeLocations(dataset: AtlasDataset, entries: readonly OfficeAddressDecision[]): AtlasDataset {
  const legacy = new Map(entries.filter((entry): entry is Extract<OfficeAddressDecision, { kind: "confirm" }> =>
    entry.kind === "confirm" && entry.reason.startsWith(LEGACY_INFERRED_OFFICE_REASON_PREFIX)).map(entry => [entry.id, entry]));
  if (!legacy.size) return dataset;
  const affectedObservations = new Set<string>();
  const locations = dataset.locations.map(location => {
    const decision = location.officeResolution && legacy.get(location.officeResolution.decisionId);
    if (!decision || decision.locationId !== location.id || decision.sourceLocation.id !== location.id) return location;
    for (const evidence of decision.sourceLocation.evidence) affectedObservations.add(evidence.observationId);
    return decision.sourceLocation;
  });
  if (!affectedObservations.size) return dataset;
  const observations = dataset.observations.map(observation => {
    if (!affectedObservations.delete(observation.id) || observation.warnings.includes(LEGACY_INFERRED_OFFICE_WARNING)) return observation;
    // Public warning lists have a 100-entry bound; keep the quarantine visible
    // even when a historical observation already uses the entire warning budget.
    return { ...observation, warnings: [...observation.warnings.slice(-99), LEGACY_INFERRED_OFFICE_WARNING] };
  });
  // The replacement locations keep their IDs. Only their evidence can
  // introduce new references into the already validated snapshot.
  if (affectedObservations.size) throw new RepositoryError("invalid-data");
  return { ...dataset, locations, observations };
}

export function canonicalJson(item: unknown): string | undefined {
  if (item === null) return "null";
  const type = typeof item;
  if (type === "string" || type === "boolean") return JSON.stringify(item);
  if (type === "number") return Number.isFinite(item) ? String(item) : "null";
  if (type !== "object") return undefined;
  if (typeof (item as { toJSON?: unknown }).toJSON === "function") {
    return canonicalJson((item as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(item)) {
    let out = "[";
    for (let i = 0; i < item.length; i++) {
      if (i > 0) out += ",";
      const v = canonicalJson(item[i]);
      out += v === undefined ? "null" : v;
    }
    return out + "]";
  }
  const obj = item as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > 1) keys.sort();
  let out = "{";
  let first = true;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const raw = obj[key];
    if (raw === undefined) continue;
    const v = canonicalJson(raw);
    if (v === undefined) continue;
    if (!first) out += ",";
    first = false;
    out += JSON.stringify(key) + ":" + v;
  }
  return out + "}";
}

export function json(value: unknown): string {
  return canonicalJson(value) ?? "";
}

export function signature(value: unknown): string {
  return createHash("sha256").update(json(value)).digest("hex");
}

export function reconciliationSignature(input: unknown, options: ReconciliationWriteOptions): string {
  return signature({ input, expectedRevision: options.expectedRevision, ...(options.requestFingerprint === undefined ? {} : { requestFingerprint: options.requestFingerprint }) });
}

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return json(a) === json(b);
}

export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function union<T>(left: readonly T[], right: readonly T[]): T[] {
  return [...new Set([...left, ...right])];
}

export function sourceIdOrId(table: DatasetTable, value: unknown): string {
  return String((value as Record<string, unknown>)[table === "sources" ? "sourceId" : "id"]);
}

export function checked<T>(schema: { safeParse(input: unknown): { success: boolean; data?: T } }, input: unknown, code: RepositoryErrorCode = "invalid-data"): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new RepositoryError(code);
  return parsed.data as T;
}

export function validateOptions(options: ImportOptions): void {
  checked(ActorScopeSchema, options.actorScope);
  checked(IdempotencyKeySchema, options.idempotencyKey);
  if (options.ownerId !== undefined) checked(OwnerIdSchema, options.ownerId);
  if (options.requestFingerprint !== undefined) checked(RequestFingerprintSchema, options.requestFingerprint);
  if (options.projectedRevision !== undefined && (!Number.isSafeInteger(options.projectedRevision) || options.projectedRevision < 0)) throw new RepositoryError("invalid-data");
  if (options.sourceContinuation) {
    if (!options.runId) throw new RepositoryError("invalid-data");
    checked(RequestFingerprintSchema, options.sourceContinuation.scopeFingerprint);
    const cursor = options.sourceContinuation.cursor;
    if (cursor !== undefined && (typeof cursor !== "string" || !cursor.length || cursor.length > 2000)) throw new RepositoryError("invalid-data");
  }
  if (options.expectedRevision !== undefined && (!Number.isSafeInteger(options.expectedRevision) || options.expectedRevision < 0)) throw new RepositoryError("invalid-data");
}

export function emptyDataset(revision = 0): AtlasDataset {
  return { schemaVersion: 1, revision, sources: [], companies: [], jobs: [], locations: [], compensations: [], listings: [], observations: [], snapshots: [] };
}

export function verifyContentHashes(dataset: AtlasDataset, errorCode: RepositoryErrorCode = "invalid-data"): void {
  const snapshots = new Map(dataset.snapshots.map((snapshot) => [snapshot.id, snapshot]));
  for (const snapshot of dataset.snapshots) {
    if (createHash("sha256").update(snapshot.text).digest("hex") !== snapshot.contentHash) throw new RepositoryError(errorCode);
  }
  for (const observation of dataset.observations) {
    if (observation.snapshotId && observation.contentHash && snapshots.get(observation.snapshotId)?.contentHash !== observation.contentHash) throw new RepositoryError(errorCode);
    if (observation.rawText !== undefined && observation.contentHash && createHash("sha256").update(observation.rawText).digest("hex") !== observation.contentHash) throw new RepositoryError(errorCode);
  }
}

export function mergeCompany(current: Company, incoming: Company): Company {
  const overrides = new Map(current.manualOverrides.map((value) => [value.id, value]));
  for (const value of incoming.manualOverrides) {
    if (overrides.has(value.id) && !same(overrides.get(value.id), value)) throw new RepositoryError("conflict");
    overrides.set(value.id, value);
  }
  const choose = <T extends { verification: string; revision: number }>(old: T | undefined, next: T | undefined): T | undefined => {
    if (!old) return next;
    if (!next || same(old, next)) return old;
    if (old.verification === "verified" && next.verification !== "verified") return old;
    if (next.revision <= old.revision) {
      if (next.verification === "unknown" || next.verification === "unverified") return old;
      throw new RepositoryError("conflict");
    }
    return next;
  };
  const legalEntity = choose(current.legalEntity, incoming.legalEntity);
  return {
    id: current.id, names: union(current.names, incoming.names), domains: union(current.domains, incoming.domains),
    parentCompanyIds: union(current.parentCompanyIds, incoming.parentCompanyIds),
    ...(legalEntity ? { legalEntity } : {}), ultimateControllers: choose(current.ultimateControllers, incoming.ultimateControllers)!,
    manualOverrides: [...overrides.values()],
  };
}

export function mergeJob(current: CanonicalJob, incoming: CanonicalJob): CanonicalJob {
  if (same(current, incoming)) return current;
  if (current.companyId !== incoming.companyId || incoming.revision <= current.revision || Date.parse(incoming.updatedAt) < Date.parse(current.updatedAt)) throw new RepositoryError("conflict");
  return { ...incoming, listingIds: union(current.listingIds, incoming.listingIds) };
}

export function mergeListing(current: SourceListing, incoming: SourceListing): SourceListing {
  if (current.sourceId !== incoming.sourceId || (current.canonicalJobId && incoming.canonicalJobId && current.canonicalJobId !== incoming.canonicalJobId)
    || (current.sourceRecordId && incoming.sourceRecordId && current.sourceRecordId !== incoming.sourceRecordId)) throw new RepositoryError("conflict");
  const first = Date.parse(current.firstDiscoveredAt) <= Date.parse(incoming.firstDiscoveredAt) ? current.firstDiscoveredAt : incoming.firstDiscoveredAt;
  const last = [current.recordLastSeenAt, incoming.recordLastSeenAt].filter((value): value is string => Boolean(value)).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return {
    ...current, ...incoming, firstDiscoveredAt: first, ...(last ? { recordLastSeenAt: last } : {}),
    canonicalJobId: current.canonicalJobId ?? incoming.canonicalJobId,
    observationIds: union(current.observationIds, incoming.observationIds),
    ...(current.discoverySourceIds || incoming.discoverySourceIds ? { discoverySourceIds: union(current.discoverySourceIds ?? [], incoming.discoverySourceIds ?? []) } : {}),
    ...(current.discoveredViaUrls || incoming.discoveredViaUrls ? { discoveredViaUrls: union(current.discoveredViaUrls ?? [], incoming.discoveredViaUrls ?? []) } : {}),
  };
}

/** Code-point safe CJK unigram + overlapping bigram tokenization for FTS5. */
export function extractCjkTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const segment of text.normalize("NFKC").match(/\p{Script=Han}+/gu) ?? []) {
    const chars = Array.from(segment);
    for (let index = 0; index < chars.length; index++) {
      tokens.add(chars[index]!);
      if (index + 1 < chars.length) tokens.add(chars[index]! + chars[index + 1]!);
    }
  }
  return [...tokens];
}

export function ownerFor(actorScope?: string, explicitOwnerId?: string): string {
  try {
    return resolveOwnerId(actorScope, explicitOwnerId);
  } catch {
    throw new RepositoryError("invalid-data");
  }
}

export function assertWriteVersion(writeOptions: ReconciliationWriteOptions, current: AtlasDataset): void {
  validateOptions(writeOptions);
  if (writeOptions.expectedRevision === undefined || writeOptions.expectedRevision !== current.revision) throw new RepositoryError("stale-version");
}
