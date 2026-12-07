import assert from "node:assert/strict";
import test from "node:test";
import {
  DRAFT_STORAGE_KEY,
  PREVIOUS_DRAFT_STORAGE_KEY,
  STORAGE_KEY,
  DocumentPersistenceController,
  IndexedDbDraftRepository,
  IndexedDbVersionRepository,
  LocalDocumentHistory,
  createInitialDocument,
  getDocumentFieldChanges,
} from "../src/index.js";

test("A8: namespace scopes IndexedDB database names and localStorage keys while preserving legacy defaults", async (t) => {
  const openedDbs: string[] = [];
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open(name: string) {
        openedDbs.push(name);
        const req: Record<string, any> = {};
        queueMicrotask(() => {
          req.onerror?.();
        });
        return req;
      },
    },
  });
  t.after(() => {
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  await assert.rejects(new IndexedDbVersionRepository().list());
  await assert.rejects(new IndexedDbVersionRepository(undefined, "owner-1").list());
  await assert.rejects(new IndexedDbDraftRepository().load());
  await assert.rejects(new IndexedDbDraftRepository("active", undefined, "owner-1").load());
  await assert.rejects(new LocalDocumentHistory(undefined, "owner-2").list());

  assert.deepEqual(openedDbs, [
    "better-me:document-history:v1",
    "better-me:document-history:v1:owner-1",
    "better-me:document-draft:v1",
    "better-me:document-draft:v1:owner-1",
    "better-me:document-history:v1:owner-2",
  ]);

  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
  const controller = new DocumentPersistenceController({
    namespace: "owner-a",
    storage,
    history: new LocalDocumentHistory({
      list: async () => [],
      putAndPrune: async () => {},
      delete: async () => {},
    }),
    draftRepository: { load: async () => null, save: async () => {} },
    previousDraftRepository: { load: async () => null, save: async () => {} },
  });
  t.after(() => controller.dispose());
  await controller.load();
  const doc = structuredClone(controller.getState().doc!);
  doc.factBase.profile.displayName.zh = "Scoped Owner";
  controller.update(doc);
  assert.equal(await controller.flush(true), true);
  assert.ok(map.has(`${STORAGE_KEY}:owner-a`));
  assert.ok(map.has(`${DRAFT_STORAGE_KEY}:owner-a`));
  assert.equal(map.has(STORAGE_KEY), false);
});

test("B15: replace, restoreField, and handleStorageChange fall back to previousDraftRepository on QuotaExceededError", async () => {
  const data = new Map<string, string>();
  const failPreviousDraftWrite = true;
  const quotaStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (failPreviousDraftWrite && k === PREVIOUS_DRAFT_STORAGE_KEY) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      data.set(k, v);
    },
    removeItem: (k: string) => { data.delete(k); },
  };
  const savedPrevious: string[] = [];
  const controller = new DocumentPersistenceController({
    storage: quotaStorage,
    history: new LocalDocumentHistory({
      list: async () => [],
      putAndPrune: async () => {},
      delete: async () => {},
    }),
    draftRepository: { load: async () => null, save: async () => {} },
    previousDraftRepository: {
      load: async () => savedPrevious.at(-1) ?? null,
      save: async (raw) => { savedPrevious.push(raw); },
    },
    delayMs: 60_000,
  });
  await controller.load();

  // 1. replace() with invalid draft current doc falls back to previousDraftRepository
  const draftCurrent = structuredClone(controller.getState().doc!);
  draftCurrent.factBase.profile.displayName.zh = ""; // invalid official, valid draft
  controller.update(draftCurrent);
  const replacement = createInitialDocument("2026-11-28T00:00:00.000Z");
  replacement.factBase.profile.displayName.zh = "Replaced User";
  assert.equal(await controller.replace(replacement, "导入", "import"), true);
  assert.equal(savedPrevious.length, 1);

  // 2. restoreField() with invalid draft current doc falls back to previousDraftRepository
  const invalidCurrent = structuredClone(controller.getState().doc!);
  invalidCurrent.factBase.profile.displayName.zh = "";
  controller.update(invalidCurrent);
  const targetDoc = createInitialDocument("2026-11-28T01:00:00.000Z");
  targetDoc.factBase.profile.displayName.zh = "Target Name";
  const changes = getDocumentFieldChanges(invalidCurrent, targetDoc);
  const nameChange = changes[0];
  assert.ok(nameChange);
  assert.equal(await controller.restoreField(nameChange), true);
  assert.equal(savedPrevious.length, 2);

  // 3. handleStorageChange() falls back asynchronously to previousDraftRepository
  const external = structuredClone(controller.getState().doc!);
  external.factBase.profile.displayName.zh = "External Tab";
  controller.handleStorageChange(STORAGE_KEY, JSON.stringify(external));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(savedPrevious.length, 3);
  assert.ok(controller.getState().status.rawPreviousDraftRecovery);
  controller.dispose();
});
