import { HarvestJournalError, type JournalStorage, type JournalTable, type JournalTransaction } from "./harvest-journal-store";
import { JournalRunRowSchema } from "./harvest-journal-schema";
import { isAllowedAtlasOrigin, isAtlasSessionAuth } from "./preview-origin";
import { currentPrincipal } from "../../lib/identity";

const DATABASE = "better-me-atlas-harvest-v1";
const VERSION = 2;
const RUN_TABLES = ["runs", "batches", "providers"] as const;
const TABLES: JournalTable[] = [...RUN_TABLES, "metadata"];

function assertStoreShape(transaction: IDBTransaction, tables: readonly JournalTable[]) {
  if (transaction.objectStoreNames.length !== tables.length) throw new Error("Unexpected journal stores");
  for (const table of tables) {
    const store = transaction.objectStore(table);
    const index = table === "runs" ? "scope" : table === "metadata" ? undefined : "runId";
    if (store.keyPath !== "id" || store.autoIncrement || store.indexNames.length !== (index ? 1 : 0)) throw new Error("Unexpected journal store schema");
    if (index && (!store.indexNames.contains(index) || store.index(index).keyPath !== index || store.index(index).unique || store.index(index).multiEntry)) {
      throw new Error("Unexpected journal index schema");
    }
  }
}

function upgradeJournal(database: IDBDatabase, transaction: IDBTransaction, oldVersion: number) {
  if (oldVersion === 0) {
    for (const table of RUN_TABLES) {
      const index = table === "runs" ? "scope" : "runId";
      database.createObjectStore(table, { keyPath: "id" }).createIndex(index, index, { unique: false });
    }
    database.createObjectStore("metadata", { keyPath: "id" }).put({ id: "total-bytes", bytes: 0 });
    return;
  }
  if (oldVersion !== 1) { transaction.abort(); return; }
  assertStoreShape(transaction, RUN_TABLES);
  const metadata = database.createObjectStore("metadata", { keyPath: "id" });
  // Seed the counter in the versionchange transaction. The original rows and
  // their byte accounting remain valid if the upgrade aborts.
  let total = 0;
  const scan = transaction.objectStore("runs").openCursor();
  scan.onsuccess = () => {
    const cursor = scan.result;
    if (!cursor) { metadata.put({ id: "total-bytes", bytes: total }); return; }
    const row = JournalRunRowSchema.safeParse(cursor.value);
    if (!row.success || !Number.isSafeInteger(total + row.data.bytes)) { transaction.abort(); return; }
    total += row.data.bytes;
    cursor.continue();
  };
}

export async function harvestConnectionScope(endpoint: string, token: string): Promise<string> {
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new HarvestJournalError("unsupported", "采集恢复只支持有效的本机岗位服务地址。"); }
  if (!isAllowedAtlasOrigin(url)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || !token.trim() || token.length > 4096 || /[\r\n\0]/.test(token)) {
    throw new HarvestJournalError("unsupported", "采集恢复需要已授权的本机或同源 HTTPS 服务根地址与有效令牌。");
  }
  if (!globalThis.crypto?.subtle) throw new HarvestJournalError("unsupported", "当前浏览器无法安全隔离采集记录，请使用支持 Web Crypto 的安全页面。");
  // Match service-client's actual Authorization identity, not the raw text field.
  // Under Docker/OIDC sessionAuth mode, isolate IndexedDB records by authenticated principal ID.
  const trimmedToken = token.trim();
  const authIdentity = isAtlasSessionAuth(url, trimmedToken)
    ? `session:${currentPrincipal()?.id ?? "anonymous"}`
    : `Bearer ${trimmedToken}`;
  const material = JSON.stringify(["better-me-atlas-harvest-v1", url.origin, authIdentity]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

function adapt(database: IDBDatabase): JournalStorage {
  let closed = false;
  const close = () => { if (closed) return; closed = true; database.close(); };
  database.onversionchange = close;
  return {
    close,
    transaction<T>(mode: "readonly" | "readwrite", work: (tx: JournalTransaction) => Promise<T>): Promise<T> {
      if (closed) return Promise.reject(new HarvestJournalError("closed", "采集记录连接已关闭，请重新打开后恢复。"));
      return new Promise((resolve, reject) => {
        let transaction: IDBTransaction;
        try { transaction = database.transaction(TABLES, mode); } catch { reject(new HarvestJournalError("storage", "浏览器无法打开采集记录事务。")); return; }
        let value: T;
        let completedWork = false;
        let failure: unknown;
        const store = (table: JournalTable) => transaction.objectStore(table);
        const adapter: JournalTransaction = {
          get: (table, id) => request(store(table).get(id)),
          list: (table, filter) => request(filter ? store(table).index(filter.index).getAll(filter.value) : store(table).getAll()),
          put: async (table, row) => { await request(store(table).put(row)); },
          delete: async (table, id) => { await request(store(table).delete(id)); },
        };
        // A successful request is not a durable write. Only oncomplete resolves
        // the operation, so quota/abort errors cannot acknowledge partial work.
        transaction.oncomplete = () => completedWork ? resolve(value) : reject(new HarvestJournalError("storage", "采集事务提前结束，记录未获确认。"));
        transaction.onabort = () => reject(failure ?? transaction.error ?? new HarvestJournalError("storage", "采集记录事务已取消，记录未获确认。"));
        void work(adapter).then(result => { value = result; completedWork = true; }, error => {
          failure = error;
          try { transaction.abort(); } catch { reject(error); }
        });
      });
    },
  };
}

export async function openJournalStorage(): Promise<JournalStorage> {
  if (!globalThis.indexedDB) throw new HarvestJournalError("unsupported", "当前浏览器无法使用 IndexedDB，不能安全保存与恢复采集；未开始采集。 ");
  return new Promise((resolve, reject) => {
    let opening: IDBOpenDBRequest;
    try { opening = indexedDB.open(DATABASE, VERSION); } catch {
      reject(new HarvestJournalError("storage", "浏览器拒绝打开采集记录，请检查存储权限与空间；未开始采集。")); return;
    }
    let settled = false;
    const fail = (message: string) => { if (settled) return; settled = true; reject(new HarvestJournalError("storage", message)); };
    opening.onupgradeneeded = event => {
      const transaction = opening.transaction;
      if (!transaction) return;
      if (settled) { transaction.abort(); return; }
      try { upgradeJournal(opening.result, transaction, event.oldVersion); }
      catch { transaction.abort(); }
    };
    opening.onerror = () => fail(opening.error?.name === "VersionError"
      ? "采集记录来自更新版本，不能使用当前版本恢复；原记录未改动。"
      : "无法打开浏览器采集记录，请检查存储权限与空间；未开始采集。");
    opening.onblocked = () => fail("采集记录被另一页面的旧连接占用，请先结束该页面的采集再重试；原记录未改动。");
    opening.onsuccess = () => {
      const database = opening.result;
      if (settled) { database.close(); return; }
      try {
        if (database.version !== VERSION || database.objectStoreNames.length !== TABLES.length) throw new Error();
        const transaction = database.transaction(TABLES, "readonly");
        assertStoreShape(transaction, TABLES);
      } catch {
        database.close(); fail("采集记录结构损坏或版本不受支持，未开始网络操作；原记录未改动。"); return;
      }
      settled = true;
      resolve(adapt(database));
    };
  });
}
