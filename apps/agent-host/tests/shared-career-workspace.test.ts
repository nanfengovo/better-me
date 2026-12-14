import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { CareerTaskSchema } from "@better-me/agent-contracts";
import { careerTaskSourceFingerprint } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import { SharedCareerWorkspace } from "../src/kernel/shared-career-workspace.js";
import { readPrivateJson, writePrivateJson } from "../src/identity/private-json.js";
import { digest, evidence } from "../src/tasks/evidence.js";

async function fixture(t: TestContext, locale: "zh" | "en", proposedText: string, version?: string) {
  const directory = await mkdtemp(path.join(tmpdir(), "betterme-shared-review-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const document = createInitialDocument();
  const view = document.resumeViews[0]!;
  view.locale = locale;
  document.factBase.experiences = [];
  document.factBase.skills = [];
  const headline = { en: "Platform Engineer", zh: "平台工程师" };
  document.factBase.profile = {
    displayName: { zh: "示例", en: "Test User" }, headline, links: [], traits: [], targetRoles: [], constraints: [],
  };
  const originalText = headline[locale];
  const targetRef = { kind: "profile_headline", locale };
  const source = evidence("resume", "resume:f", "Source", originalText);
  const patch = { id: "p", fieldId: "f", targetRef, originalText, proposedText, evidenceIds: [source.id], rationale: "Tighten headline" };
  const task = CareerTaskSchema.parse({
    id: "shared-review", ownerId: "synthetic", workspaceKey: document.documentId, kind: "resume_tailor", workflow: "text_v1",
    status: "awaiting_review", revision: 1, objective: "用英文撰写适合目标岗位的 ATS 简历。", createdAt: "now", updatedAt: "now",
    runtimeBinding: { id: "fixture", label: "fixture", location: "local" }, budget: { maxModelCalls: 2, maxToolCalls: 1, maxActiveMs: 10000 },
    job: { id: "payments", title: "Engineer", company: "Example", description: "Payments platform", version },
    resume: { id: view.id, name: view.name, sourceFingerprint: await careerTaskSourceFingerprint(document, view.id),
      fields: [{ id: "f", originalText, targetRef }] },
    materials: [], directories: [], usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [], evidence: [source], facts: [],
    draft: { hash: digest(patch), patches: [patch], unknowns: [] },
  });
  const store = new SharedCareerWorkspace(directory, task.ownerId);
  const adopt = () => store.adopt(task, task.draft!.hash, ["p"], [], async () => {});
  return { directory, document, task, store, adopt };
}

test("shared approval binds the job revision, detects removed version metadata and preserves legacy receipts", async t => {
  const current = await fixture(t, "en", "Payments Engineer", "jd-v1");
  await current.store.bind(current.task, current.document);
  const receipt = await current.adopt();
  assert.equal(receipt.job.version, "jd-v1");
  assert.deepEqual(await current.adopt(), receipt);
  const name = (await readdir(current.directory)).find(file => file.startsWith("edition-"))!;
  const filename = path.join(current.directory, name);
  const record = await readPrivateJson(filename) as { document: typeof current.document };
  delete record.document.resumeViews.find(row => row.id === receipt.resumeId)!.careerTaskReceipt!.job.version;
  await writePrivateJson(filename, record);
  await assert.rejects(current.store.readEdition(current.task), /shared_workspace_receipt_invalid/);

  const legacy = await fixture(t, "en", "Payments Engineer");
  await legacy.store.bind(legacy.task, legacy.document);
  const original = await legacy.adopt();
  legacy.task.job.version = "existed-only-on-the-task";
  assert.deepEqual(await legacy.adopt(), original);
  assert.equal((await legacy.store.readEdition(legacy.task))!.receipt.job.version, undefined);
});

test("shared English delivery checks the actual approved projection before write and permits correction", async t => {
  const wrongLocale = await fixture(t, "zh", "支付平台工程师", "v1");
  await assert.rejects(wrongLocale.store.bind(wrongLocale.task, wrongLocale.document), /shared_english_translation_required/);
  assert.equal(await wrongLocale.store.source(wrongLocale.task), undefined);
  const mixed = await fixture(t, "en", "Payments 支付工程师", "v1");
  await mixed.store.bind(mixed.task, mixed.document);
  await assert.rejects(mixed.adopt(), /shared_english_translation_required/);
  assert.equal(await mixed.store.readEdition(mixed.task), undefined);
  mixed.task.draft!.patches[0]!.proposedText = "Payments Engineer";
  mixed.task.draft!.hash = digest(mixed.task.draft!.patches[0]);
  assert.equal((await mixed.adopt()).job.version, "v1");
});
