import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  PdfExtractedPagesSnapshotSchema,
  type PdfExtractedPagesSnapshot,
  type SnapshotStatus,
} from "@better-me/agent-contracts";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { RemoteSourceError } from "./errors.js";

export const DEFAULT_MAX_SNAPSHOT_FILE_BYTES = 256 * 1024; // 256 KiB per file
export const DEFAULT_MAX_SNAPSHOT_GRANT_BYTES = 4 * 1024 * 1024; // 4 MiB per grant

const SnapshotFileEntrySchema = z.object({
  path: z.string().min(1).max(2000),
  storageFile: z.string().regex(/^[a-f0-9]{64}\.(?:txt|pdfsnap\.json)$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().nonnegative(),
  kind: z.enum(["text_v1", "pdf_extracted_pages_v1"]),
  capturedAt: z.string(),
  lastAccessedAt: z.string(),
  confirmed: z.boolean(),
  branch: z.string().optional(),
  pinnedCommitSha: z.string().optional(),
  pageCount: z.number().int().nonnegative().optional(),
  failedPages: z.array(z.number().int().positive()).optional(),
  readCoverage: z.enum(["full", "abstract_only", "partial_sections"]).optional(),
}).strict();
export type SnapshotFileEntry = z.infer<typeof SnapshotFileEntrySchema>;

const SnapshotIndexSchema = z.object({
  version: z.literal(1),
  grantId: z.string().min(1),
  totalBytes: z.number().int().nonnegative(),
  files: z.record(z.string(), SnapshotFileEntrySchema),
}).strict();
type SnapshotIndex = z.infer<typeof SnapshotIndexSchema>;

export type SnapshotPutResult = {
  persisted: boolean;
  snapshotStatus: SnapshotStatus;
  offlineVerifiable: boolean;
  sha256: string;
  evictedPaths?: string[];
};

function safeGrantDirName(grantId: string): string {
  if (!/^[A-Za-z0-9_-]{3,160}$/.test(grantId)) {
    throw new RemoteSourceError("invalid_grant_id", "授权标识不合法。", 400);
  }
  return grantId;
}

function hashKey(relPath: string): string {
  return createHash("sha256").update(relPath).digest("hex");
}

function hashBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Per-grant whole-file raw byte snapshot store for offline verification.
 * - Stores ONLY files actually read/cited (<= 256 KiB per file, <= 4 MiB per grant).
 * - Guarantees next-day offline `recheckProjectFiles`, `verifyProjectQuoteFiles`,
 *   `recheckRefinementProject`, and `recheckFiles` after ephemeral clones are purged to 0 B.
 * - Quota overflow policy: automatically evicts unconfirmed temporary snapshots first
 *   (LRU), NEVER evicts confirmed citations, and honestly reports `oversize_file` or
 *   `quota_exceeded` (`offlineVerifiable: false`) when space is still insufficient.
 */
type IndexFileMeta = { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
type CachedIndexEntry = {
  meta: IndexFileMeta | null;
  index: SnapshotIndex;
  dirtyAccess: boolean;
  flushTimer?: ReturnType<typeof setTimeout>;
};

export class SnapshotStore {
  private readonly maxFileBytes: number;
  private readonly maxGrantBytes: number;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly indexCache = new Map<string, CachedIndexEntry>();

  constructor(private readonly opts: {
    directory: string;
    maxFileBytes?: number;
    maxGrantBytes?: number;
  }) {
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_SNAPSHOT_FILE_BYTES;
    this.maxGrantBytes = opts.maxGrantBytes ?? DEFAULT_MAX_SNAPSHOT_GRANT_BYTES;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writes.then(fn, fn);
    this.writes = next.catch(() => {});
    return next;
  }

  private grantDir(grantId: string): string {
    return path.join(this.opts.directory, safeGrantDirName(grantId));
  }

  private indexPath(grantId: string): string {
    return path.join(this.grantDir(grantId), "index.json");
  }

  private async statIndexMeta(filePath: string): Promise<IndexFileMeta | "missing"> {
    try {
      const st = await fs.lstat(filePath, { bigint: true });
      if (
        !st.isFile() ||
        st.isSymbolicLink() ||
        st.nlink !== 1n ||
        st.size > 16n * 1024n * 1024n ||
        (process.platform !== "win32" && (st.mode & 0o077n) !== 0n)
      ) {
        throw new Error("unsafe_private_file");
      }
      return { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    }
  }

  private sameMeta(a: IndexFileMeta | null, b: IndexFileMeta | "missing"): boolean {
    if (b === "missing") return a === null;
    return a !== null && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
  }

  private cancelFlushTimer(cached?: CachedIndexEntry): void {
    if (cached?.flushTimer) {
      clearTimeout(cached.flushTimer);
      cached.flushTimer = undefined;
    }
  }

  private scheduleAccessFlush(grantId: string, cached: CachedIndexEntry): void {
    cached.dirtyAccess = true;
    if (cached.flushTimer) return;
    const timer = setTimeout(() => {
      cached.flushTimer = undefined;
      void this.serial(async () => {
        const current = this.indexCache.get(grantId);
        if (!current || !current.dirtyAccess) return;
        const meta = await this.statIndexMeta(this.indexPath(grantId)).catch(() => "missing" as const);
        if (meta === "missing") {
          this.indexCache.delete(grantId);
          return;
        }
        await this.writeIndex(grantId, current.index);
      }).catch(() => {});
    }, 40);
    timer.unref?.();
    cached.flushTimer = timer;
  }

  private async readIndex(grantId: string): Promise<SnapshotIndex> {
    const file = this.indexPath(grantId);
    const meta = await this.statIndexMeta(file);
    const cached = this.indexCache.get(grantId);
    if (cached && this.sameMeta(cached.meta, meta)) {
      return cached.index;
    }
    this.cancelFlushTimer(cached);
    this.indexCache.delete(grantId);
    const raw = await readPrivateJson(file);
    if (!raw) {
      const empty: SnapshotIndex = { version: 1, grantId, totalBytes: 0, files: {} };
      this.indexCache.set(grantId, { meta: null, index: empty, dirtyAccess: false });
      return empty;
    }
    const parsed = SnapshotIndexSchema.safeParse(raw);
    if (!parsed.success || parsed.data.grantId !== grantId) {
      throw new RemoteSourceError("snapshot_index_corrupted", "离线快照索引校验失败。", 503);
    }
    const refreshedMeta = meta === "missing" ? null : meta;
    this.indexCache.set(grantId, { meta: refreshedMeta, index: parsed.data, dirtyAccess: false });
    return parsed.data;
  }

  private async writeIndex(grantId: string, index: SnapshotIndex): Promise<void> {
    const existing = this.indexCache.get(grantId);
    this.cancelFlushTimer(existing);
    await privateDirectory(this.grantDir(grantId));
    const file = this.indexPath(grantId);
    await writePrivateJson(file, index);
    const meta = await this.statIndexMeta(file);
    this.indexCache.set(grantId, {
      meta: meta === "missing" ? null : meta,
      index,
      dirtyAccess: false,
    });
  }

  private async ensureQuota(
    grantId: string,
    index: SnapshotIndex,
    relPath: string,
    neededBytes: number,
  ): Promise<{ ok: boolean; evictedPaths: string[] }> {
    const existingBytes = index.files[relPath]?.bytes ?? 0;
    const projected = () => index.totalBytes - existingBytes + neededBytes;
    const evictedPaths: string[] = [];

    if (projected() <= this.maxGrantBytes) {
      return { ok: true, evictedPaths };
    }

    // Evict ONLY unconfirmed snapshots in oldest-accessed (LRU) order.
    const candidates = Object.values(index.files)
      .filter(entry => !entry.confirmed && entry.path !== relPath)
      .sort((a, b) => a.lastAccessedAt.localeCompare(b.lastAccessedAt));

    for (const candidate of candidates) {
      if (projected() <= this.maxGrantBytes) break;
      const targetFile = path.join(this.grantDir(grantId), candidate.storageFile);
      await fs.unlink(targetFile).catch(() => {});
      delete index.files[candidate.path];
      index.totalBytes = Math.max(0, index.totalBytes - candidate.bytes);
      evictedPaths.push(candidate.path);
    }

    return { ok: projected() <= this.maxGrantBytes, evictedPaths };
  }

  async putTextFile(
    grantId: string,
    relPath: string,
    rawBytes: Buffer,
    meta: {
      branch?: string;
      pinnedCommitSha?: string;
      readCoverage?: "full" | "abstract_only" | "partial_sections";
    } = {},
  ): Promise<SnapshotPutResult> {
    const sha256 = hashBytes(rawBytes);
    if (rawBytes.length > this.maxFileBytes) {
      return {
        persisted: false,
        snapshotStatus: "oversize_file",
        offlineVerifiable: false,
        sha256,
      };
    }

    return this.serial(async () => {
      const index = await this.readIndex(grantId);
      const quota = await this.ensureQuota(grantId, index, relPath, rawBytes.length);
      if (!quota.ok) {
        return {
          persisted: false,
          snapshotStatus: "quota_exceeded",
          offlineVerifiable: false,
          sha256,
          evictedPaths: quota.evictedPaths,
        };
      }

      const dir = this.grantDir(grantId);
      await privateDirectory(dir);
      const storageFile = `${hashKey(relPath)}.txt`;
      const target = path.join(dir, storageFile);
      const tmp = `${target}.${Date.now()}.tmp`;
      const handle = await fs.open(tmp, "wx", 0o600);
      try {
        await handle.writeFile(rawBytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(tmp, target);

      const now = new Date().toISOString();
      const prev = index.files[relPath];
      const prevBytes = prev?.bytes ?? 0;
      index.files[relPath] = {
        path: relPath,
        storageFile,
        sha256,
        bytes: rawBytes.length,
        kind: "text_v1",
        capturedAt: now,
        lastAccessedAt: now,
        confirmed: prev?.confirmed ?? false,
        ...(meta.branch ? { branch: meta.branch } : {}),
        ...(meta.pinnedCommitSha ? { pinnedCommitSha: meta.pinnedCommitSha } : {}),
        ...(meta.readCoverage ? { readCoverage: meta.readCoverage } : {}),
      };
      index.totalBytes = Math.max(0, index.totalBytes - prevBytes) + rawBytes.length;
      await this.writeIndex(grantId, index);

      return {
        persisted: true,
        snapshotStatus: "persisted",
        offlineVerifiable: true,
        sha256,
        ...(quota.evictedPaths.length ? { evictedPaths: quota.evictedPaths } : {}),
      };
    });
  }

  async putPdfSnapshot(
    grantId: string,
    relPath: string,
    snapshot: PdfExtractedPagesSnapshot,
    meta: { branch?: string; pinnedCommitSha?: string; readCoverage?: "full" | "abstract_only" | "partial_sections" } = {},
  ): Promise<SnapshotPutResult> {
    const validated = PdfExtractedPagesSnapshotSchema.parse(snapshot);
    const serialized = Buffer.from(JSON.stringify(validated), "utf8");
    const sha256 = validated.sha256;
    // PDF extracted snapshots can hold multi-page extracted text up to maxGrantBytes,
    // while individual raw text files remain bounded by maxFileBytes.
    if (serialized.length > this.maxGrantBytes) {
      return {
        persisted: false,
        snapshotStatus: "oversize_file",
        offlineVerifiable: false,
        sha256,
      };
    }

    return this.serial(async () => {
      const index = await this.readIndex(grantId);
      const quota = await this.ensureQuota(grantId, index, relPath, serialized.length);
      if (!quota.ok) {
        return {
          persisted: false,
          snapshotStatus: "quota_exceeded",
          offlineVerifiable: false,
          sha256,
          evictedPaths: quota.evictedPaths,
        };
      }

      const dir = this.grantDir(grantId);
      await privateDirectory(dir);
      const storageFile = `${hashKey(relPath)}.pdfsnap.json`;
      await writePrivateJson(path.join(dir, storageFile), validated);

      const now = new Date().toISOString();
      const prev = index.files[relPath];
      const prevBytes = prev?.bytes ?? 0;
      index.files[relPath] = {
        path: relPath,
        storageFile,
        sha256,
        bytes: serialized.length,
        kind: "pdf_extracted_pages_v1",
        capturedAt: now,
        lastAccessedAt: now,
        confirmed: prev?.confirmed ?? false,
        pageCount: validated.totalPages,
        failedPages: validated.failedPages,
        ...(meta.branch ? { branch: meta.branch } : {}),
        ...(meta.pinnedCommitSha ? { pinnedCommitSha: meta.pinnedCommitSha } : {}),
        ...(meta.readCoverage ? { readCoverage: meta.readCoverage } : {}),
      };
      index.totalBytes = Math.max(0, index.totalBytes - prevBytes) + serialized.length;
      await this.writeIndex(grantId, index);

      return {
        persisted: true,
        snapshotStatus: "pdf_extracted",
        offlineVerifiable: true,
        sha256,
        ...(quota.evictedPaths.length ? { evictedPaths: quota.evictedPaths } : {}),
      };
    });
  }

  async readTextFile(grantId: string, relPath: string): Promise<{
    bytes: Buffer;
    text: string;
    sha256: string;
    entry: SnapshotFileEntry;
  } | undefined> {
    return this.serial(async () => {
      const index = await this.readIndex(grantId);
      const entry = index.files[relPath];
      if (!entry || entry.kind !== "text_v1") return undefined;
      const target = path.join(this.grantDir(grantId), entry.storageFile);
      let bytes: Buffer;
      try {
        bytes = await fs.readFile(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      const actualSha = hashBytes(bytes);
      if (actualSha !== entry.sha256) {
        throw new RemoteSourceError("snapshot_integrity_failed", "离线快照内容完整性校验失败。", 503);
      }
      entry.lastAccessedAt = new Date().toISOString();
      const cached = this.indexCache.get(grantId);
      if (cached) this.scheduleAccessFlush(grantId, cached);
      else await this.writeIndex(grantId, index);
      return { bytes, text: bytes.toString("utf8"), sha256: actualSha, entry: { ...entry } };
    });
  }

  async readPdfSnapshot(grantId: string, relPath: string): Promise<{
    snapshot: PdfExtractedPagesSnapshot;
    entry: SnapshotFileEntry;
  } | undefined> {
    return this.serial(async () => {
      const index = await this.readIndex(grantId);
      const entry = index.files[relPath];
      if (!entry || entry.kind !== "pdf_extracted_pages_v1") return undefined;
      const raw = await readPrivateJson(path.join(this.grantDir(grantId), entry.storageFile));
      if (!raw) return undefined;
      const parsed = PdfExtractedPagesSnapshotSchema.safeParse(raw);
      if (!parsed.success || parsed.data.sha256 !== entry.sha256) {
        throw new RemoteSourceError("snapshot_integrity_failed", "PDF 离线快照校验失败。", 503);
      }
      entry.lastAccessedAt = new Date().toISOString();
      const cached = this.indexCache.get(grantId);
      if (cached) this.scheduleAccessFlush(grantId, cached);
      else await this.writeIndex(grantId, index);
      return { snapshot: parsed.data, entry: { ...entry } };
    });
  }

  async markConfirmed(grantId: string, relPaths: readonly string[]): Promise<void> {
    if (!relPaths.length) return;
    await this.serial(async () => {
      const index = await this.readIndex(grantId);
      let changed = false;
      for (const relPath of relPaths) {
        const entry = index.files[relPath];
        if (entry && !entry.confirmed) {
          entry.confirmed = true;
          changed = true;
        }
      }
      if (changed || this.indexCache.get(grantId)?.dirtyAccess) await this.writeIndex(grantId, index);
    });
  }

  async inspectGrant(grantId: string): Promise<{ totalBytes: number; maxBytes: number; files: SnapshotFileEntry[] }> {
    return this.serial(async () => {
      const index = await this.readIndex(grantId);
      return {
        totalBytes: index.totalBytes,
        maxBytes: this.maxGrantBytes,
        files: Object.values(index.files).map(entry => ({ ...entry })),
      };
    });
  }

  async purgeGrant(grantId: string): Promise<void> {
    await this.serial(async () => {
      const cached = this.indexCache.get(grantId);
      this.cancelFlushTimer(cached);
      this.indexCache.delete(grantId);
      await fs.rm(this.grantDir(grantId), { recursive: true, force: true });
    });
  }
}
