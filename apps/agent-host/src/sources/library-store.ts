import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AccountSourceLibraryCreateSchema,
  AccountSourceLibraryItemSchema,
  ContentEgressPolicySchema,
  type AccountSourceLibraryCreate,
  type AccountSourceLibraryItem,
  type ContentEgressPolicy,
} from "@better-me/agent-contracts";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { RemoteSourceError } from "./errors.js";

const LibraryFileSchema = z.object({
  version: z.literal(1),
  ownerId: z.string().min(1),
  items: z.array(AccountSourceLibraryItemSchema).max(200),
}).strict();

/**
 * Per-account saved external IP source library ("我的外部来源库").
 * Sources are saved once per BetterMe account and selected per task without
 * re-pasting URLs or tokens. Personal contribution still requires explicit human
 * confirmation before entering FactBase.
 */
type LibraryMeta = { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };

export class AccountSourceLibraryStore {
  private readonly filePath: string;
  private writes: Promise<unknown> = Promise.resolve();
  private cached?: LibraryMeta & { items: AccountSourceLibraryItem[] };

  constructor(private readonly opts: { ownerId: string; directory: string }) {
    this.filePath = path.join(opts.directory, "library.json");
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writes.then(fn, fn);
    this.writes = next.catch(() => {});
    return next;
  }

  private async statSafeMeta(): Promise<LibraryMeta | "missing" | "unsafe"> {
    try {
      const st = await fs.lstat(this.filePath, { bigint: true });
      const safe =
        st.isFile() &&
        !st.isSymbolicLink() &&
        st.nlink === 1n &&
        st.size <= 16n * 1024n * 1024n &&
        (process.platform === "win32" || (st.mode & 0o077n) === 0n);
      return safe ? { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs } : "unsafe";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    }
  }

  private async readAll(): Promise<AccountSourceLibraryItem[]> {
    const meta = await this.statSafeMeta();
    if (meta === "missing") {
      this.cached = undefined;
      return [];
    }
    if (
      meta !== "unsafe" &&
      this.cached &&
      this.cached.ino === meta.ino &&
      this.cached.size === meta.size &&
      this.cached.mtimeNs === meta.mtimeNs &&
      this.cached.ctimeNs === meta.ctimeNs
    ) {
      return structuredClone(this.cached.items);
    }
    this.cached = undefined;
    const raw = await readPrivateJson(this.filePath);
    if (!raw) return [];
    const parsed = LibraryFileSchema.safeParse(raw);
    if (!parsed.success || parsed.data.ownerId !== this.opts.ownerId) {
      throw new RemoteSourceError("invalid_source_library", "账号外部来源库文件校验失败。", 503);
    }
    if (meta !== "unsafe") {
      this.cached = { ...meta, items: structuredClone(parsed.data.items) };
    }
    // S9: Account Source Library stores source metadata only, never reusable cloud egress consent.
    return parsed.data.items.map(item =>
      item.visibility === "private" || item.visibility === "intranet"
        ? { ...item, contentEgressPolicy: { mode: "local_only" as const } }
        : item,
    );
  }

  private async saveAll(items: AccountSourceLibraryItem[]): Promise<void> {
    this.cached = undefined;
    await privateDirectory(this.opts.directory);
    await writePrivateJson(this.filePath, {
      version: 1,
      ownerId: this.opts.ownerId,
      items,
    });
    const meta = await this.statSafeMeta();
    if (meta !== "missing" && meta !== "unsafe") {
      this.cached = { ...meta, items: structuredClone(items) };
    }
  }

  async list(): Promise<AccountSourceLibraryItem[]> {
    return this.serial(() => this.readAll());
  }

  async get(id: string): Promise<AccountSourceLibraryItem | undefined> {
    const items = await this.list();
    return items.find(item => item.id === id);
  }

  async save(rawInput: AccountSourceLibraryCreate): Promise<AccountSourceLibraryItem> {
    const input = AccountSourceLibraryCreateSchema.parse(rawInput);
    // S9: Private/intranet library entries NEVER persist one-time cloud egress consent;
    // cloud consent must be granted per-task with bounded TTL.
    const defaultPolicy: ContentEgressPolicy | undefined =
      input.visibility === "private" || input.visibility === "intranet"
        ? { mode: "local_only" }
        : input.contentEgressPolicy;
    return this.serial(async () => {
      const items = await this.readAll();
      const now = new Date().toISOString();
      const existingIndex = items.findIndex(
        item => item.url === input.url && item.scope.branch === input.scope.branch && item.sourceKind === input.sourceKind,
      );
      if (existingIndex >= 0) {
        const updated: AccountSourceLibraryItem = {
          ...items[existingIndex]!,
          ...input,
          ...(defaultPolicy ? { contentEgressPolicy: defaultPolicy } : {}),
          updatedAt: now,
        };
        const next = [...items];
        next[existingIndex] = updated;
        await this.saveAll(next);
        return updated;
      }
      if (items.length >= 200) {
        throw new RemoteSourceError("source_library_limit", "外部来源库数量已达上限（200）。", 422);
      }
      const created: AccountSourceLibraryItem = {
        ...input,
        ...(defaultPolicy ? { contentEgressPolicy: defaultPolicy } : {}),
        id: `src_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
        ownerId: this.opts.ownerId,
        createdAt: now,
        updatedAt: now,
      };
      await this.saveAll([created, ...items]);
      return created;
    });
  }

  async updatePolicy(id: string, rawPolicy: ContentEgressPolicy): Promise<AccountSourceLibraryItem> {
    const policy = ContentEgressPolicySchema.parse(rawPolicy);
    return this.serial(async () => {
      const items = await this.readAll();
      const index = items.findIndex(item => item.id === id);
      if (index < 0) throw new RemoteSourceError("source_library_item_not_found", "外部来源条目不存在。", 404);
      const current = items[index]!;
      if ((current.visibility === "private" || current.visibility === "intranet") && policy.mode === "allow_specific_cloud") {
        throw new RemoteSourceError(
          "library_cloud_consent_forbidden",
          "外部来源库仅保存来源地址，不持久化云端出境授权；请在具体任务中按次显式授权。",
          422,
        );
      }
      const updated: AccountSourceLibraryItem = {
        ...current,
        contentEgressPolicy: policy,
        updatedAt: new Date().toISOString(),
      };
      const next = [...items];
      next[index] = updated;
      await this.saveAll(next);
      return updated;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.serial(async () => {
      const items = await this.readAll();
      const next = items.filter(item => item.id !== id);
      if (next.length === items.length) return false;
      await this.saveAll(next);
      return true;
    });
  }
}
