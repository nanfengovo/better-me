import { z } from "zod";
import { DocumentSchema, STORAGE_KEY } from "./local-json.js";
import type { BetterMeDocument } from "./types.js";

export const DRAFT_STORAGE_KEY = `${STORAGE_KEY}:draft:v1`;
export const PREVIOUS_DRAFT_STORAGE_KEY = `${STORAGE_KEY}:previous-draft:v1`;
export const HISTORY_LIMIT = 50;
export const AUTO_SNAPSHOT_COALESCE_MS = 15_000;

export type VersionKind = "automatic" | "checkpoint" | "restore" | "import";

export type DocumentVersion = {
  id: string;
  createdAt: string;
  label: string;
  kind: VersionKind;
  document: BetterMeDocument;
  coalesceStartedAt?: string;
  protectedBy?: string[];
};

export interface VersionRepository {
  list(): Promise<DocumentVersion[]>;
  putAndPrune(version: DocumentVersion, limit: number): Promise<void>;
  delete(id: string, expected?: DocumentVersion): Promise<void>;
  reset?(): void;
  /** Optional single-scan atomic read+decide+put+prune hook to avoid double getAll(). */
  appendWithPrune?(
    decide: (existingSortedDesc: DocumentVersion[]) => DocumentVersion | null,
    limit: number,
  ): Promise<void>;
}

/** Secondary durable draft store used when the synchronous localStorage slot is full. */
export interface DraftRepository {
  load(): Promise<string | null>;
  save(raw: string): Promise<void>;
}

export type PersistenceStatus = {
  kind: "loading" | "saved" | "draft" | "pending" | "error";
  message: string;
  savedAt?: string;
  draftSavedAt?: string;
  historyError?: string;
  recoveredDraft?: boolean;
  rawDraftRecovery?: string;
  rawOfficialRecovery?: string;
  rawPreviousDraftRecovery?: string;
  externalConflict?: boolean;
  hasPendingChanges: boolean;
};

export type PersistenceState = {
  doc: BetterMeDocument | null;
  ready: boolean;
  loadError: string | null;
  status: PersistenceStatus;
};

export type ReviewAuthorization = () => void | Promise<void>;
export type ReviewedWrite = {
  expected: BetterMeDocument;
  baseline: BetterMeDocument | null;
  assertAuthorized?: ReviewAuthorization;
};

// Supplied by the owner/space-scoped browser adapter; a process-local Promise
// queue alone is not a cross-tab commit lock.
export type OfficialCommitLock = (write: () => Promise<boolean>) => Promise<boolean>;

/** Only input constraints are relaxed. Object/array/enum shapes remain guarded. */
function editingSchema(schema: z.core.$ZodType): z.ZodType<any> {
  if (!(schema instanceof z.ZodType)) throw new Error("Unsupported draft schema");
  if (schema instanceof z.ZodString) return z.string();
  if (schema instanceof z.ZodNumber) return z.union([z.number().finite(), z.nan()]);
  if (schema instanceof z.ZodObject) {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, value] of Object.entries(schema.shape)) shape[key] = editingSchema(value as z.ZodTypeAny);
    return z.object(shape);
  }
  if (schema instanceof z.ZodArray) return z.array(editingSchema(schema.element));
  if (schema instanceof z.ZodOptional) return editingSchema(schema.unwrap()).optional();
  if (schema instanceof z.ZodNullable) return editingSchema(schema.unwrap()).nullable();
  if (schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) {
    return editingSchema(schema.unwrap()).default(schema.parse(undefined));
  }
  if (schema instanceof z.ZodUnion) {
    return z.union(schema.options.map(editingSchema) as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  }
  if (schema instanceof z.ZodPipe) return editingSchema(schema.in as z.ZodTypeAny);
  return schema;
}

export const DraftDocumentSchema = editingSchema(DocumentSchema).refine(
  (value: BetterMeDocument) =>
    value.resumeViews.length > 0 && value.resumeViews.some((view) => view.id === value.activeResumeId),
  "草稿中的当前简历视图不存在。",
);

export const DraftEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  savedAt: z.string().datetime(),
  document: DraftDocumentSchema,
});

export const VersionSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().datetime(),
  label: z.string(),
  kind: z.enum(["automatic", "checkpoint", "restore", "import"]),
  coalesceStartedAt: z.string().datetime().optional(),
  document: DocumentSchema,
  protectedBy: z.array(z.string().min(1).max(300)).max(2000).optional(),
});

function containsNaNNumber(value: unknown): boolean {
  if (typeof value === "number") return Number.isNaN(value);
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (containsNaNNumber(value[i])) return true;
    }
    return false;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i++) {
    if (containsNaNNumber(record[keys[i]!])) return true;
  }
  return false;
}

export function encodeDraft(value: unknown): string {
  if (!containsNaNNumber(value)) return JSON.stringify(value);
  return JSON.stringify(value, (_key, item) =>
    typeof item === "number" && Number.isNaN(item) ? { $betterMeNumber: "NaN" } : item,
  );
}

export function decodeDraft(raw: string): unknown {
  if (!raw.includes('"$betterMeNumber"')) return JSON.parse(raw);
  return JSON.parse(raw, (_key, item) =>
    item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    Object.keys(item).length === 1 &&
    item.$betterMeNumber === "NaN"
      ? Number.NaN
      : item,
  );
}

function stripTimestampsForFingerprint(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const stripped = stripTimestampsForFingerprint(item);
      next[i] = stripped;
      if (stripped !== item) changed = true;
    }
    return changed ? next : value;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  let out: Record<string, unknown> | undefined;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key === "updatedAt" || key === "createdAt") {
      if (!out) {
        out = {};
        for (let j = 0; j < i; j++) {
          const pk = keys[j]!;
          out[pk] = record[pk];
        }
      }
      continue;
    }
    const item = record[key];
    const stripped = item && typeof item === "object" ? stripTimestampsForFingerprint(item) : item;
    if (out) out[key] = stripped;
    else if (stripped !== item) {
      out = {};
      for (let j = 0; j < i; j++) {
        const pk = keys[j]!;
        out[pk] = record[pk];
      }
      out[key] = stripped;
    }
  }
  return out ?? value;
}

export function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

export function storageError(error: unknown): string {
  return error instanceof Error && error.name === "QuotaExceededError"
    ? "浏览器本地存储空间不足，请下载备份并检查可用空间。"
    : "浏览器无法保存数据，请检查存储权限并下载草稿。";
}

/** Timestamps do not create noise in history. API configuration is never included. */
export function documentFingerprint(document: BetterMeDocument): string {
  return JSON.stringify(stripTimestampsForFingerprint(document));
}

// Compared documents have passed the same schema. Unlike history deduplication,
// a reviewed write/receipt also checks timestamps and the embedded receipt.
export function sameOfficial(a: BetterMeDocument | null, b: BetterMeDocument | null): boolean {
  return a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));
}

export function parseSavedAtTimestamp(raw: string | undefined): number {
  if (!raw) return Number.NaN;
  try {
    const parsed = JSON.parse(raw) as { savedAt?: unknown };
    return typeof parsed?.savedAt === "string" ? Date.parse(parsed.savedAt) : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/**
 * Picks the healthier/newer previous-draft recovery payload.
 * If localStorage contains corrupt JSON or a NaN timestamp, cleanly rescues the valid IndexedDB backup.
 */
export function selectPreviousDraftRecovery(
  localRaw: string | undefined,
  indexedDbBackup: string | null,
): string | undefined {
  if (!indexedDbBackup) return localRaw;
  if (!localRaw) return indexedDbBackup;
  const backupTs = parseSavedAtTimestamp(indexedDbBackup);
  if (!Number.isFinite(backupTs)) return localRaw;
  const localTs = parseSavedAtTimestamp(localRaw);
  if (!Number.isFinite(localTs) || backupTs > localTs) {
    return indexedDbBackup;
  }
  return localRaw;
}

/** Safely extracts `_betterMeSavedAt` from raw official JSON without crashing on corrupt localStorage bytes. */
export function parseOfficialSavedAt(officialRaw: string | null | undefined): string | undefined {
  if (!officialRaw) return undefined;
  try {
    const parsed = JSON.parse(officialRaw) as { _betterMeSavedAt?: unknown };
    const savedAt = parsed?._betterMeSavedAt;
    if (typeof savedAt === "string" && Number.isFinite(Date.parse(savedAt))) {
      return savedAt;
    }
  } catch {
    /* Ignore corrupt localStorage metadata when the configured DocumentStore returned a valid document. */
  }
  return undefined;
}

export function describeDocumentChanges(before: BetterMeDocument, after: BetterMeDocument): string[] {
  const changes: string[] = [];
  const oldProfile = before.factBase.profile;
  const newProfile = after.factBase.profile;
  const profileLabels: Record<string, string> = {
    displayName: "姓名",
    headline: "职位",
    email: "邮箱",
    phone: "电话",
    avatarUrl: "照片",
    education: "学历",
    location: "所在地",
    links: "个人链接",
    traits: "优势",
    traitTranslations: "优势（英文）",
    targetRoles: "目标岗位",
  };
  const normTranslations = (translations?: Record<string, string>) => {
    const keys = translations ? Object.keys(translations).sort() : [];
    return keys.length ? keys.map((key) => [key, translations![key]] as const) : undefined;
  };
  for (const key of new Set([...Object.keys(oldProfile), ...Object.keys(newProfile)])) {
    if (key === "traitTranslations") {
      if (
        JSON.stringify(normTranslations(oldProfile.traitTranslations)) !==
        JSON.stringify(normTranslations(newProfile.traitTranslations))
      ) {
        changes.push(profileLabels[key]!);
      }
      continue;
    }
    if (
      JSON.stringify(oldProfile[key as keyof typeof oldProfile]) !==
      JSON.stringify(newProfile[key as keyof typeof newProfile])
    ) {
      changes.push(profileLabels[key] ?? "个人信息");
    }
  }
  const oldExperiences = before.factBase.experiences;
  const newExperiences = after.factBase.experiences;
  if (
    documentFingerprint({ ...before, factBase: { ...before.factBase, experiences: newExperiences } }) !==
    documentFingerprint(before)
  ) {
    const beforeClaims = oldExperiences.reduce((sum, item) => sum + item.claims.length, 0);
    const afterClaims = newExperiences.reduce((sum, item) => sum + item.claims.length, 0);
    changes.push(`经历 / 要点（${oldExperiences.length} → ${newExperiences.length} 段，${beforeClaims} → ${afterClaims} 条）`);
  }
  if (
    JSON.stringify(before.factBase.personalStatements ?? []) !==
    JSON.stringify(after.factBase.personalStatements ?? [])
  ) {
    changes.push("个人补充陈述");
  }
  if (documentFingerprint({ ...before, resumeViews: after.resumeViews }) !== documentFingerprint(before)) {
    changes.push("简历模板、布局或展示设置");
  }
  if (JSON.stringify(before.requirementEvidence) !== JSON.stringify(after.requirementEvidence)) {
    changes.push("岗位要求的证据关联");
  }
  if (before.activeResumeId !== after.activeResumeId) changes.push("当前简历");
  return [...new Set(changes)];
}
