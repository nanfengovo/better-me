import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { readPrivateJson, writePrivateJson } from "./private-json.js";
import { IdentityError } from "./service.js";

const Envelope = z.object({ ownerId: z.string().uuid(), namespace: z.enum(["continuity", "growth", "inventory", "conversation-index"]), key: z.string().max(512),
  revision: z.number().int().positive(), value: z.unknown() }).strict();
export type OwnedNamespace = z.infer<typeof Envelope>["namespace"];
type OwnedRecord = z.infer<typeof Envelope>;
type RecordMeta = { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
const MAX_CACHED_RECORDS = 64;

/** Per-owner durable records with CAS. Caller gets a store only after authenticating. */
export class OwnedStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, RecordMeta & { record: OwnedRecord }>();
  constructor(private directory: string, private ownerId: string, private recovered?: (namespace: OwnedNamespace, key: string) => Promise<unknown | undefined>) {}
  private filename(namespace: OwnedNamespace, key: string) {
    if (!key || key.length > 512) throw new IdentityError(400, "invalid_record_key");
    return path.join(this.directory, namespace, `${createHash("sha256").update(key).digest("hex")}.json`);
  }
  private async statMeta(filePath: string): Promise<RecordMeta | null> {
    try {
      const st = await fs.lstat(filePath, { bigint: true });
      const safe = st.isFile() && !st.isSymbolicLink() && st.nlink === 1n && st.size <= 16n * 1024n * 1024n
        && (process.platform === "win32" || (st.mode & 0o777n) === 0o600n);
      return safe ? { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs } : null;
    } catch { return null; }
  }
  private sameMeta(a: RecordMeta | undefined, b: RecordMeta | null): b is RecordMeta {
    return Boolean(a && b && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);
  }
  private remember(filePath: string, meta: RecordMeta | null, record: OwnedRecord): void {
    this.cache.delete(filePath);
    if (!meta) return;
    if (this.cache.size >= MAX_CACHED_RECORDS) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(filePath, { ...meta, record: structuredClone(record) });
  }
  async read(namespace: OwnedNamespace, key: string) {
    const filePath = this.filename(namespace, key);
    const meta = await this.statMeta(filePath);
    const cached = this.cache.get(filePath);
    if (cached && this.sameMeta(cached, meta)) {
      return structuredClone(cached.record);
    }
    this.cache.delete(filePath);
    const raw = await readPrivateJson(filePath);
    if (raw === undefined) {
      const value = await this.recovered?.(namespace, key);
      return value === undefined ? undefined : Envelope.parse({ ownerId: this.ownerId, namespace, key, revision: 1, value });
    }
    const saved = Envelope.parse(raw);
    if (saved.ownerId !== this.ownerId || saved.namespace !== namespace || saved.key !== key) throw new IdentityError(409, "record_owner_mismatch");
    this.remember(filePath, meta, saved);
    return saved;
  }
  async write(namespace: OwnedNamespace, key: string, expectedRevision: number, value: unknown, authorized?: () => Promise<boolean>): Promise<void> {
    const run = this.queue.then(async () => {
      const filePath = this.filename(namespace, key);
      const prior = await this.read(namespace, key);
      if ((prior?.revision ?? 0) !== expectedRevision) throw new IdentityError(409, "record_revision_conflict");
      const shape = z.object({ workspaceKey: z.literal(key), revision: z.literal(expectedRevision + 1), ownerId: z.literal(this.ownerId).optional() }).passthrough().parse(value);
      if (Buffer.byteLength(JSON.stringify(shape)) > 8 * 1024 * 1024) throw new IdentityError(413, "record_too_large");
      if (authorized && !await authorized()) throw new IdentityError(403, namespace === "conversation-index" ? "conversation_access_revoked" : "inventory_access_revoked");
      const envelope = Envelope.parse({ ownerId: this.ownerId, namespace, key, revision: expectedRevision + 1, value: shape });
      this.cache.delete(filePath);
      await writePrivateJson(filePath, envelope);
      this.remember(filePath, await this.statMeta(filePath), envelope);
    });
    this.queue = run.catch(() => undefined); return run;
  }
}
