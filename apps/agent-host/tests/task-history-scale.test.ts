import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TaskJournalStore } from "../src/kernel/task-journal-store.js";
import { TaskSummaryScanner } from "../src/kernel/store-and-summary.js";
import { TaskLineageAndBudgetController } from "../src/kernel/lineage-and-budget.js";
import { recordCareerCheckpoint } from "../src/kernel/career-checkpoints.js";
import { restoreCareerNode } from "../src/kernel/career-node-replay.js";
import type { AnyStore, Store } from "../src/kernel/kernel-helpers.js";

test("run pages use compact SQL rows and classify interrupted leases before counting and paging", async t => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-summary-page-"));
  const journal = new TaskJournalStore(dir, "fixture", () => { throw Error("no payload reads"); });
  t.after(async () => { journal.close(); await rm(dir, { recursive: true, force: true }); });
  await journal.prepareSummary();
  const db = new DatabaseSync(join(dir, "task-journal-v1", "journal.sqlite"));
  const id = (i: number) => "ct_" + String(i).padStart(32, "0");
  try {
    db.exec("BEGIN");
    const insert = db.prepare(`INSERT INTO task_journal(id,root_id,payload,payload_hash,pending,kind,title,status,updated_at)
      VALUES (?,?,'{}','unused',0,'resume_tailor',?,?,'2026-12-01T00:00:00.000Z')`);
    for (let i = 0; i < 501; i++) insert.run(id(i), id(i), "Équipe_% " + i, i < 2 ? "running" : "failed");
    db.exec("COMMIT");
  } finally { db.close(); }
  const live = [id(1)];
  const scanner = new TaskSummaryScanner({
    ownerId: "fixture", taskJournal: journal,
    lifecycle: { has: (key: string) => live.includes(key), entries: () => live.map(key => [key, {}]) },
  } as unknown as ConstructorParameters<typeof TaskSummaryScanner>[0]);
  const all = t.mock.method(journal, "summaryRows");
  const page = await scanner.listRuns(0, "éQUIPE_%", "attention");
  assert.equal(page.total, 500);
  assert.equal(page.tasks.length, 50);
  assert.equal(page.tasks[0]!.status, "interrupted");
  assert.equal(page.tasks[1]!.id, id(2));
  assert.deepEqual((await scanner.listRuns(0, "", "active")).tasks.map(task => task.id), live);
  assert.deepEqual((await scanner.listRuns(500, "", "all")).tasks.map(task => task.id), [id(500)]);
  assert.equal((await scanner.listRuns(500, "", "attention")).total, 500);
  assert.equal((await scanner.listRuns(0, "équipe%%", "all")).total, 0);
  assert.equal(all.mock.callCount(), 0);
});

test("running descendant validates each parent edge once and rejects broken sibling chains", async () => {
  const ids = Array.from({ length: 1000 }, (_, i) => String(i));
  let reads = 0;
  const parents = ids.map((_, i) => ids[i - 1]);
  const stores = ids.map((id, i) => ({ task: { id, kind: "free_chat", status: "running", rootTaskId: "0",
    get parentTaskId() { reads++; return parents[i]; },
    budget: {}, usage: { activeMs: 0, modelCalls: 1, toolCalls: 0 },
  } })) as unknown as AnyStore[];
  const controller = new TaskLineageAndBudgetController({
    scopes: { read: () => ({}), scope: () => "scope" },
    taskJournal: { members: () => ids }, loadAny: (id: string) => stores[Number(id)],
  } as unknown as ConstructorParameters<typeof TaskLineageAndBudgetController>[0]);
  assert.equal((await controller.detail(stores.at(-1)!)).rootLedger?.usage.modelCalls, ids.length);
  assert.ok(reads <= 3 * ids.length, String(reads));
  parents[42] = "43";
  await assert.rejects(controller.detail(stores[0]!), /invalid_task_lineage/);
  parents[42] = "missing";
  await assert.rejects(controller.detail(stores[0]!), /invalid_task_lineage/);
});

test("a full checkpoint list cannot silently redirect a newer draft to an older one", () => {
  const store = { task: { id: "ct_" + "1".repeat(32), kind: "resume_tailor", workflow: "resume_text", status: "awaiting_review",
    directories: [], budget: { maxModelCalls: 100 }, materials: [], job: { title: "fixture" }, writingPlan: {},
    writingConfirmation: { selectedFieldIds: [] }, resume: { fields: [], sourceFingerprint: "fixture" },
    events: [], evidence: [], checkpoints: [] }, grants: [], recent: [], runGeneration: 1, reviewHistory: {} } as unknown as Store;
  const task = store.task;
  for (let i = 1; i <= 201; i++) {
    if (i > 2) store.reviewHistory![i - 1] = { draft: task.draft!, evidenceCount: 0 };
    task.draft = { patches: [], hash: String(i).padStart(64, "0"), unknowns: [String(i)] };
    task.events.push({ sequence: i, kind: i === 1 ? "created" : "draft", at: new Date().toISOString(), detail: "fixture" });
    recordCareerCheckpoint(store);
    if (i === 199 || i === 200) assert.equal(task.events.at(-1)!.trace?.restartFrom, i);
  }
  assert.equal(task.checkpoints!.length, 200);
  const last = task.events.at(-1)!;
  assert.equal(last.trace?.restartFrom, undefined);
  // Corrupt bindings already persisted by older releases must also fail closed.
  last.trace = { ...last.trace!, restartFrom: 200, restartMode: "review" };
  assert.throws(() => restoreCareerNode(store, structuredClone(store), last, task.checkpoints!.at(-1)!), /checkpoint_source_unavailable/);
});
