import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { validateTranslatedDocument } from "./atlas-translation-validator.js";

const MAX_MEMORY_ENTRIES = 256;
const MAX_DISK_ENTRIES = 2_000;
const PRUNE_EVERY_WRITES = 64;

const BatchCacheEntrySchema = z.object({
  version: z.literal(1),
  ownerId: z.string().uuid(),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  promptVersion: z.string().min(1).max(32),
  model: z.string().min(1).max(120),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  segments: z.array(z.string().trim().min(1).max(3600)).min(1).max(10),
  updatedAt: z.number().int().positive(),
}).strict();

export const CachedJdDocumentSchema = z.object({
  version: z.literal(1),
  ownerId: z.string().uuid(),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  jobId: z.string().trim().min(1).max(256),
  snapshotId: z.string().trim().min(1).max(256).optional(),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().min(1).max(2_000),
  description: z.string().max(120_000),
  preferredView: z.enum(["translated", "original"]),
  updatedAt: z.number().int().positive(),
}).strict();

export type CachedJdDocument = z.infer<typeof CachedJdDocumentSchema>;

export type CachedBatchResult = {
  model: string;
  digest: string;
  segments: string[];
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function lruRemember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  if (map.size >= MAX_MEMORY_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/** Per-owner persistent disk + memory LRU cache for JD translations. */
export class AtlasTranslationCache {
  private readonly batchMemory = new Map<string, CachedBatchResult>();
  private readonly documentMemory = new Map<string, CachedJdDocument>();
  private batchWrites = 0;
  private documentWrites = 0;
  private pruningBatches = false;
  private pruningDocuments = false;

  constructor(
    private readonly directory: string,
    private readonly ownerId: string,
  ) {}

  private batchDir(): string {
    return path.join(this.directory, "batches");
  }

  private documentDir(): string {
    return path.join(this.directory, "documents");
  }

  private batchKey(promptVersion: string, segments: readonly string[], model?: string, digest?: string): string {
    return sha256(JSON.stringify({
      v: promptVersion,
      segments,
      model: model ?? "",
      digest: digest ?? "",
    }));
  }

  private documentFile(key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("invalid_translation_cache_key");
    return path.join(this.documentDir(), `${key}.json`);
  }

  private batchFile(key: string): string {
    return path.join(this.batchDir(), `${key}.json`);
  }

  private schedulePrune(kind: "batches" | "documents"): void {
    if (kind === "batches") {
      if (this.pruningBatches || ++this.batchWrites < PRUNE_EVERY_WRITES) return;
      this.batchWrites = 0;
      this.pruningBatches = true;
    } else {
      if (this.pruningDocuments || ++this.documentWrites < PRUNE_EVERY_WRITES) return;
      this.documentWrites = 0;
      this.pruningDocuments = true;
    }
    const targetDir = kind === "batches" ? this.batchDir() : this.documentDir();
    void this.pruneDirectory(targetDir).finally(() => {
      if (kind === "batches") this.pruningBatches = false;
      else this.pruningDocuments = false;
    });
  }

  private async pruneDirectory(targetDir: string): Promise<void> {
    try {
      const names = await fs.readdir(targetDir);
      const jsonFiles = names.filter((name) => name.endsWith(".json"));
      if (jsonFiles.length <= MAX_DISK_ENTRIES) return;
      const entries = await Promise.all(
        jsonFiles.map(async (name) => {
          const full = path.join(targetDir, name);
          try {
            const st = await fs.lstat(full);
            return st.isFile() && !st.isSymbolicLink() ? { full, mtimeMs: st.mtimeMs } : null;
          } catch {
            return null;
          }
        }),
      );
      const valid = entries.filter((entry): entry is { full: string; mtimeMs: number } => entry !== null);
      if (valid.length <= MAX_DISK_ENTRIES) return;
      valid.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const excess = valid.length - Math.floor(MAX_DISK_ENTRIES * 0.85);
      for (const item of valid.slice(0, excess)) {
        await fs.unlink(item.full).catch(() => undefined);
      }
    } catch {
      /* Pruning is best-effort maintenance. */
    }
  }

  async getBatch(
    promptVersion: string,
    segments: readonly string[],
    model?: string,
    digest?: string,
  ): Promise<CachedBatchResult | undefined> {
    const exactKey = this.batchKey(promptVersion, segments, model, digest);
    const inMem = this.batchMemory.get(exactKey);
    if (inMem && (!model || inMem.model === model) && (!digest || inMem.digest === digest) && inMem.segments.length === segments.length) {
      lruRemember(this.batchMemory, exactKey, inMem);
      return { model: inMem.model, digest: inMem.digest, segments: [...inMem.segments] };
    }
    try {
      const raw = await readPrivateJson(this.batchFile(exactKey));
      if (raw === undefined) return undefined;
      const parsed = BatchCacheEntrySchema.safeParse(raw);
      if (
        !parsed.success
        || parsed.data.ownerId !== this.ownerId
        || parsed.data.key !== exactKey
        || parsed.data.promptVersion !== promptVersion
        || parsed.data.segments.length !== segments.length
        || (model && parsed.data.model !== model)
        || (digest && parsed.data.digest !== digest)
      ) {
        return undefined;
      }
      const result: CachedBatchResult = {
        model: parsed.data.model,
        digest: parsed.data.digest,
        segments: [...parsed.data.segments],
      };
      lruRemember(this.batchMemory, exactKey, result);
      return { model: result.model, digest: result.digest, segments: [...result.segments] };
    } catch {
      return undefined;
    }
  }

  async putBatch(
    promptVersion: string,
    segments: readonly string[],
    result: CachedBatchResult,
    requestedModel?: string,
    requestedDigest?: string,
  ): Promise<void> {
    const now = Date.now();
    const keys = new Set<string>([
      this.batchKey(promptVersion, segments, result.model, result.digest),
      this.batchKey(promptVersion, segments, requestedModel, requestedDigest),
    ]);
    if (!requestedModel && !requestedDigest) {
      keys.add(this.batchKey(promptVersion, segments, undefined, undefined));
    }
    await privateDirectory(this.batchDir());
    for (const key of keys) {
      const entry = BatchCacheEntrySchema.parse({
        version: 1,
        ownerId: this.ownerId,
        key,
        promptVersion,
        model: result.model,
        digest: result.digest,
        segments: [...result.segments],
        updatedAt: now,
      });
      lruRemember(this.batchMemory, key, {
        model: result.model,
        digest: result.digest,
        segments: [...result.segments],
      });
      await writePrivateJson(this.batchFile(key), entry);
    }
    this.schedulePrune("batches");
  }

  async getDocument(key: string): Promise<CachedJdDocument | undefined> {
    if (!/^[a-f0-9]{64}$/.test(key)) return undefined;
    const inMem = this.documentMemory.get(key);
    if (inMem) {
      if (!validateTranslatedDocument({ title: inMem.title, description: inMem.description }).ok) {
        this.documentMemory.delete(key);
        return undefined;
      }
      lruRemember(this.documentMemory, key, inMem);
      return structuredClone(inMem);
    }
    try {
      const raw = await readPrivateJson(this.documentFile(key));
      if (raw === undefined) return undefined;
      const parsed = CachedJdDocumentSchema.safeParse(raw);
      if (
        !parsed.success
        || parsed.data.ownerId !== this.ownerId
        || parsed.data.key !== key
        || !validateTranslatedDocument({ title: parsed.data.title, description: parsed.data.description }).ok
      ) {
        return undefined;
      }
      lruRemember(this.documentMemory, key, parsed.data);
      return structuredClone(parsed.data);
    } catch {
      return undefined;
    }
  }

  async putDocument(input: Omit<CachedJdDocument, "version" | "ownerId" | "updatedAt">): Promise<CachedJdDocument> {
    const check = validateTranslatedDocument({ title: input.title, description: input.description });
    if (!check.ok) {
      throw new Error(`invalid_translation_output:${check.code}`);
    }
    const entry = CachedJdDocumentSchema.parse({
      version: 1,
      ownerId: this.ownerId,
      ...input,
      updatedAt: Date.now(),
    });
    await privateDirectory(this.documentDir());
    await writePrivateJson(this.documentFile(entry.key), entry);
    lruRemember(this.documentMemory, entry.key, entry);
    this.schedulePrune("documents");
    return structuredClone(entry);
  }

  async updateDocumentView(key: string, preferredView: "translated" | "original"): Promise<CachedJdDocument | undefined> {
    const existing = await this.getDocument(key);
    if (!existing) return undefined;
    const next = CachedJdDocumentSchema.parse({
      ...existing,
      preferredView,
      updatedAt: Date.now(),
    });
    await writePrivateJson(this.documentFile(next.key), next);
    lruRemember(this.documentMemory, next.key, next);
    return structuredClone(next);
  }
}
