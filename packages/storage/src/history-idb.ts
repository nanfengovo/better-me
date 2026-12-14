import { DocumentSchema } from "./local-json.js";
import type { BetterMeDocument } from "./types.js";
import {
  AUTO_SNAPSHOT_COALESCE_MS,
  HISTORY_LIMIT,
  VersionSchema,
  cloneValue,
  documentFingerprint,
  type DocumentVersion,
  type DraftRepository,
  type VersionKind,
  type VersionRepository,
} from "./history-fingerprint.js";

function assertDeletionTarget(current: DocumentVersion | undefined, expected?: DocumentVersion) {
  if (expected ? !current || current.id !== expected.id || current.createdAt !== expected.createdAt ||
      current.kind !== expected.kind || current.label !== expected.label ||
      JSON.stringify(current.protectedBy) !== JSON.stringify(expected.protectedBy) ||
      documentFingerprint(current.document) !== documentFingerprint(expected.document)
    : current?.protectedBy !== undefined) {
    throw Error("历史版本或关联任务已变化，请刷新后重新确认。");
  }
}

function isConnectionClosingError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof Error || (typeof error === "object" && error !== null && "name" in error)) {
    const name = String((error as { name?: string }).name || "");
    const msg = String((error as { message?: string }).message || "").toLowerCase();
    return (
      name === "InvalidStateError" ||
      msg.includes("closing") ||
      msg.includes("closed") ||
      msg.includes("connection is closing")
    );
  }
  return false;
}

type IndexedDbClientMessages = {
  unavailable: string;
  openFailed: string;
  blocked: string;
  readFailed: string;
  writeFailed: string;
  readAborted: string;
  writeAborted: string;
  retryFailed: string;
};

class IndexedDbStoreClient {
  private database: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly databaseName: string,
    private readonly storeName: string,
    private readonly initStore: (db: IDBDatabase) => void,
    private readonly messages: IndexedDbClientMessages,
  ) {}

  reset(): void {
    if (this.database) {
      const pending = this.database;
      this.database = null;
      void pending.then(
        (db) => {
          try {
            db.close();
          } catch {
            /* The connection may already be closed by the browser. */
          }
        },
        () => {},
      );
    }
  }

  private open(): Promise<IDBDatabase> {
    if (!this.database) {
      this.database = new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
          reject(new Error(this.messages.unavailable));
          return;
        }
        const request = indexedDB.open(this.databaseName, 1);
        request.onupgradeneeded = () => {
          this.initStore(request.result);
        };
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => {
            this.reset();
          };
          database.onclose = () => {
            this.database = null;
          };
          database.onerror = () => {
            this.database = null;
          };
          resolve(database);
        };
        request.onerror = () => {
          this.database = null;
          reject(request.error ?? new Error(this.messages.openFailed));
        };
        request.onblocked = () => {
          this.database = null;
          reject(new Error(this.messages.blocked));
        };
      });
    }
    return this.database;
  }

  async withStore<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore, transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let database: IDBDatabase;
      try {
        database = await this.open();
      } catch (err) {
        this.reset();
        throw err;
      }

      let transaction: IDBTransaction;
      try {
        transaction = database.transaction(this.storeName, mode);
      } catch (err) {
        this.reset();
        if (attempt === 0 && isConnectionClosingError(err)) {
          continue;
        }
        throw err;
      }

      try {
        return await new Promise<T>((resolve, reject) => {
          const onError = () => {
            if (isConnectionClosingError(transaction.error)) {
              this.reset();
            }
            reject(transaction.error ?? new Error(mode === "readonly" ? this.messages.readFailed : this.messages.writeFailed));
          };
          const onAbort = () => {
            if (isConnectionClosingError(transaction.error)) {
              this.reset();
            }
            reject(transaction.error ?? new Error(mode === "readonly" ? this.messages.readAborted : this.messages.writeAborted));
          };

          transaction.addEventListener?.("error", onError, { once: true });
          transaction.onerror = onError;
          transaction.addEventListener?.("abort", onAbort, { once: true });
          transaction.onabort = onAbort;

          const store = transaction.objectStore(this.storeName);
          operation(store, transaction)
            .then(resolve)
            .catch((err) => {
              reject(err);
              try {
                transaction.abort();
              } catch {
                /* A settled transaction cannot be aborted again. */
              }
            });
        });
      } catch (err) {
        if (attempt === 0 && isConnectionClosingError(err)) {
          this.reset();
          continue;
        }
        throw err;
      }
    }
    throw new Error(this.messages.retryFailed);
  }
}

function scopedIdbName(baseName: string, namespace?: string): string {
  const ns = namespace?.trim();
  return ns ? `${baseName}:${ns}` : baseName;
}

/** IndexedDB avoids duplicating large portrait snapshots in localStorage's small quota. */
export class IndexedDbVersionRepository implements VersionRepository {
  private readonly client: IndexedDbStoreClient;

  constructor(databaseName = "better-me:document-history:v1", namespace?: string) {
    this.client = new IndexedDbStoreClient(
      scopedIdbName(databaseName, namespace),
      "versions",
      (db) => {
        if (!db.objectStoreNames.contains("versions")) {
          db.createObjectStore("versions", { keyPath: "id" });
        }
      },
      {
        unavailable: "浏览器未提供 IndexedDB，当前草稿仍会独立保存。",
        openFailed: "版本库打开失败。",
        blocked: "版本库被另一标签页占用，请关闭旧页面后重试。",
        readFailed: "版本列表读取失败。",
        writeFailed: "版本保存失败。",
        readAborted: "版本读取被中断。",
        writeAborted: "版本保存被中断。",
        retryFailed: "版本库操作失败，请重试。",
      },
    );
  }

  reset(): void {
    this.client.reset();
  }

  async list(): Promise<DocumentVersion[]> {
    return this.client.withStore("readonly", (store) => {
      return new Promise<DocumentVersion[]>((resolve, reject) => {
        const request = store.getAll();
        request.onsuccess = () => resolve((request.result as DocumentVersion[]) || []);
        request.onerror = () => reject(request.error ?? new Error("版本列表读取失败。"));
      });
    });
  }

  /**
   * Single-scan atomic read + decide + put + prune inside one readwrite transaction.
   * Eliminates the previous double `getAll()` scan per append (once in `LocalDocumentHistory.append`
   * and a second time in `putAndPrune`).
   */
  async appendWithPrune(
    decide: (existingSortedDesc: DocumentVersion[]) => DocumentVersion | null,
    limit: number,
  ): Promise<void> {
    return this.client.withStore("readwrite", (store, transaction) => {
      return new Promise<void>((resolve, reject) => {
        let scanDone = false;
        let txDone = false;
        const maybeResolve = () => {
          if (scanDone && txDone) resolve();
        };

        const request = store.getAll();
        request.onsuccess = () => {
          try {
            const existing = ((request.result as DocumentVersion[]) || []).sort((a, b) =>
              b.createdAt.localeCompare(a.createdAt),
            );
            const next = decide(existing);
            if (next !== null) {
              const cloned = cloneValue(next);
              store.put(cloned);
              const updated = existing.filter((item) => item.id !== cloned.id);
              updated.push(cloned);
              updated.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
              for (const old of updated.filter(item => !item.protectedBy?.length).slice(limit)) {
                store.delete(old.id);
              }
            }
            scanDone = true;
            maybeResolve();
          } catch (error) {
            reject(error);
          }
        };
        request.onerror = () => reject(request.error ?? new Error("版本保存失败。"));
        const onComplete = () => {
          txDone = true;
          maybeResolve();
        };
        transaction.addEventListener?.("complete", onComplete, { once: true });
        transaction.oncomplete = onComplete;
      });
    });
  }

  async putAndPrune(version: DocumentVersion, limit: number): Promise<void> {
    return this.appendWithPrune(() => version, limit);
  }

  async delete(id: string, expected?: DocumentVersion): Promise<void> {
    return this.client.withStore("readwrite", (store, transaction) => {
      return new Promise<void>((resolve, reject) => {
        // Compare and delete in the same transaction. Another tab may have
        // retained this exact ID while the confirmation dialog was open.
        let checked = false, committed = false;
        const request = store.get(id);
        request.onerror = () => reject(request.error ?? new Error("读取版本失败。"));
        request.onsuccess = () => {
          try {
            assertDeletionTarget(request.result && VersionSchema.parse(request.result), expected);
            store.delete(id);
            checked = true;
            if (committed) resolve();
          } catch (error) { reject(error); }
        };
        const onComplete = () => { committed = true; if (checked) resolve(); };
        transaction.addEventListener?.("complete", onComplete, { once: true });
        transaction.oncomplete = onComplete;
      });
    });
  }
}

/** Keeps an overflow draft outside localStorage's small per-origin quota. */
export class IndexedDbDraftRepository implements DraftRepository {
  private readonly client: IndexedDbStoreClient;

  constructor(private readonly slot = "active", databaseName = "better-me:document-draft:v1", namespace?: string) {
    this.client = new IndexedDbStoreClient(
      scopedIdbName(databaseName, namespace),
      "drafts",
      (db) => {
        if (!db.objectStoreNames.contains("drafts")) {
          db.createObjectStore("drafts");
        }
      },
      {
        unavailable: "浏览器未提供 IndexedDB。",
        openFailed: "IndexedDB 草稿库打开失败。",
        blocked: "IndexedDB 草稿库被其他标签页占用。",
        readFailed: "IndexedDB 草稿读取失败。",
        writeFailed: "IndexedDB 草稿保存失败。",
        readAborted: "IndexedDB 草稿读取被中断。",
        writeAborted: "IndexedDB 草稿保存被中断。",
        retryFailed: "IndexedDB 草稿库操作失败，请重试。",
      },
    );
  }

  reset(): void {
    this.client.reset();
  }

  async load(): Promise<string | null> {
    return this.client.withStore(
      "readonly",
      (store) =>
        new Promise<string | null>((resolve, reject) => {
          const request = store.get(this.slot);
          request.onsuccess = () => resolve(typeof request.result === "string" ? request.result : null);
          request.onerror = () => reject(request.error ?? new Error("IndexedDB 草稿读取失败。"));
        }),
    );
  }

  async save(raw: string): Promise<void> {
    return this.client.withStore(
      "readwrite",
      (store, transaction) =>
        new Promise<void>((resolve, reject) => {
          const request = store.put(raw, this.slot);
          request.onerror = () => reject(request.error ?? new Error("IndexedDB 草稿保存失败。"));
          const onComplete = () => resolve();
          transaction.addEventListener?.("complete", onComplete, { once: true });
          transaction.oncomplete = onComplete;
        }),
    );
  }
}

export class LocalDocumentHistory {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly repository: VersionRepository;
  constructor(repository?: VersionRepository, namespace?: string) {
    this.repository = repository ?? new IndexedDbVersionRepository(undefined, namespace);
  }

  reset(): void {
    this.repository.reset?.();
  }

  async list(): Promise<DocumentVersion[]> {
    await this.queue;
    const versions = await this.repository.list();
    return versions
      .map((version) => VersionSchema.parse(version) as DocumentVersion)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async retainCheckpoint(document: BetterMeDocument, reference: string, label: string): Promise<DocumentVersion> {
    const validated = DocumentSchema.parse(document) as BetterMeDocument;
    const fingerprint = documentFingerprint(validated);
    const task = this.queue.then(async () => {
      const update = this.repository.appendWithPrune?.bind(this.repository);
      if (!update) throw Error("版本库不支持原子快照保护。");
      let protectedVersion: DocumentVersion | undefined;
      await update(existing => {
        const assigned = existing.find(version => version.protectedBy?.includes(reference));
        if (assigned && documentFingerprint(assigned.document) !== fingerprint) throw Error("已有断点指向不同的历史版本。");
        const same = assigned ?? existing.find(version => version.kind !== "automatic" && documentFingerprint(version.document) === fingerprint);
        const now = new Date(Math.max(Date.now(), existing[0] ? Date.parse(existing[0].createdAt) + 1 : 0)).toISOString();
        protectedVersion = VersionSchema.parse(same
          ? { ...same, protectedBy: [...new Set([...(same.protectedBy ?? []), reference])] }
          : { id: `version-${globalThis.crypto.randomUUID()}`, createdAt: now, label, kind: "checkpoint", document: validated, protectedBy: [reference] }) as DocumentVersion;
        return protectedVersion;
      }, HISTORY_LIMIT);
      if (!protectedVersion) throw Error("未能读取已保护的历史版本。");
      return protectedVersion;
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  setCheckpointProtection(id: string, reference: string, retain: boolean): Promise<void> {
    const task = this.queue.then(async () => {
      const update = this.repository.appendWithPrune?.bind(this.repository);
      if (!update) throw Error("版本库不支持原子快照保护。");
      await update(existing => {
        const version = existing.find(item => item.id === id);
        if (!version) {
          if (retain) throw Error("断点的历史版本已经不可用。");
          return null;
        }
        if (retain && version.kind === "automatic") throw Error("请先生成可重复读取的历史检查点。");
        const references = new Set(version.protectedBy);
        if (retain) references.add(reference);
        else if (!references.delete(reference)) return null;
        return VersionSchema.parse({ ...version, protectedBy: [...references] }) as DocumentVersion;
      }, HISTORY_LIMIT);
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  append(
    document: BetterMeDocument,
    label = "自动保存",
    kind: VersionKind = "automatic",
    historyIntervalMs = AUTO_SNAPSHOT_COALESCE_MS,
  ): Promise<void> {
    const validated = DocumentSchema.parse(document) as BetterMeDocument;
    const validatedFingerprint = documentFingerprint(validated);
    const decideNextVersion = (sortedDesc: DocumentVersion[]): DocumentVersion | null => {
      const latest = sortedDesc[0];
      if (kind === "automatic" && latest && documentFingerprint(latest.document) === validatedFingerprint) {
        return null;
      }
      const now = new Date(Math.max(Date.now(), latest ? Date.parse(latest.createdAt) + 1 : 0));
      const coalesce =
        kind === "automatic" &&
        latest?.kind === "automatic" &&
        now.getTime() - Date.parse(latest.coalesceStartedAt ?? latest.createdAt) < historyIntervalMs;
      return {
        id: coalesce
          ? latest.id
          : `version-${globalThis.crypto?.randomUUID?.() ?? `${now.getTime()}-${Math.random().toString(36).slice(2)}`}`,
        createdAt: now.toISOString(),
        coalesceStartedAt:
          kind === "automatic"
            ? coalesce
              ? latest.coalesceStartedAt ?? latest.createdAt
              : now.toISOString()
            : undefined,
        label: label.trim().slice(0, 100) || (kind === "checkpoint" ? "手动检查点" : "自动保存"),
        kind,
        document: validated,
      };
    };

    const task = this.queue.then(async () => {
      if (this.repository.appendWithPrune) {
        await this.repository.appendWithPrune(decideNextVersion, HISTORY_LIMIT);
        return;
      }
      const versions = (await this.repository.list()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const next = decideNextVersion(versions);
      if (next) {
        await this.repository.putAndPrune(next, HISTORY_LIMIT);
      }
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  delete(id: string, expected?: DocumentVersion, revoke?: () => Promise<void>): Promise<void> {
    const task = this.queue.then(async () => {
      if (expected?.protectedBy !== undefined) {
        const current = (await this.repository.list()).find(row => row.id === id);
        assertDeletionTarget(current, expected);
        if (!revoke) throw Error("请先撤回关联任务的原稿读取权限。");
        await revoke();
      }
      await this.repository.delete(id, expected);
    });
    this.queue = task.catch(() => undefined);
    return task;
  }
}
