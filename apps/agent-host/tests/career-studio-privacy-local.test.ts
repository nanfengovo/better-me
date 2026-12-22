import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fixture, marker, sourceA, embedding } from "./fixtures/studio-privacy-local.js";
test("production privacy catalog accepts only a completed committee's original grant/range; HTTP cannot add a root/path or local body", async t => {
  const f = await fixture(t); assert.equal((await f.catalog()).data.sources.length, 0); await f.completeCommittee(); const catalog = await f.catalog();
  assert.equal(catalog.data.sources.length, 2); assert.equal(catalog.data.revision, 0); assert.equal(JSON.stringify(catalog.data).includes(marker), false); assert.equal(JSON.stringify(catalog.data).includes(f.project), false);
  assert.ok(catalog.data.sources.every((item: Record<string, unknown>) => item.classification === "local_only" && item.startLine === 1 && item.endLine === 1));
  const selection = { operationId: catalog.data.sources[0].operationId, evidenceId: catalog.data.sources[0].evidenceId };
  assert.equal((await f.post("/privacy/local/configure", { contextId: f.context.id, expectedRevision: 0, selections: [{ ...selection, path: "new.ts" }], privateTerms: [], consent: true })).status, 400);
  assert.equal((await f.post("/privacy/local/configure", { contextId: f.context.id, expectedRevision: 0, selections: [{ ...selection, evidenceId: "not-authorized" }], privateTerms: [], consent: true })).status, 403);
  assert.equal((await f.post("/privacy/local/catalog", { contextId: f.context.id }, "different-session")).status, 409);
  const accepted = await f.configure(false, 1); assert.equal(accepted.status, 200); assert.equal(accepted.data.privateTermCount, 1); assert.equal(accepted.data.privateTerms, undefined); assert.equal(accepted.data.embeddingRuntime, undefined);
});

test("actual local prepare/redaction/cloud seam excludes selected local_only source and private names from both generator prompt and cloud body", async t => {
  const f = await fixture(t); await f.completeCommittee(); assert.equal((await f.configure(false)).status, 200); const before = f.generatePrompts.length;
  const metadata = await f.post("/privacy/context", { contextId: f.context.id }); assert.equal(metadata.status, 200); assert.equal(metadata.data.localOnlySourceCount, 2);
  const prepared = await f.post("/privacy/prepare", { contextId: f.context.id, expectedTaskRevision: metadata.data.taskRevision, requestedFields: ["evidence_summary", "limitations"] });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.data)); assert.equal(f.generatePrompts.length, before + 1); assert.equal(f.generatePrompts.at(-1)!.includes(marker), false);
  assert.equal(JSON.stringify(prepared.data).includes("InternalName"), false); assert.ok(prepared.data.draft.redactions.length);
  const approved = await f.post("/privacy/approve", { operationId: prepared.data.operationId, expectedDraftHash: prepared.data.draft.hash, approvedFields: prepared.data.draft.requestedFields, expectedRecipientFingerprint: prepared.data.recipientFingerprint, consent: true }); assert.equal(approved.status, 200);
  const sent = await f.post("/privacy/dispatch", { operationId: prepared.data.operationId, approvalId: approved.data.approval.id, expectedDraftHash: prepared.data.draft.hash, expectedRecipientFingerprint: prepared.data.recipientFingerprint });
  assert.equal(sent.status, 200, JSON.stringify(sent.data)); assert.equal(f.cloudBodies.length, 1); assert.equal(JSON.stringify(f.cloudBodies).includes(marker), false); assert.equal(JSON.stringify(f.cloudBodies).includes("InternalName"), false);
  assert.ok(f.cloudBodies[0]!.sources.every(source => /^fact-[a-f0-9]{48}$/.test(source.id))); assert.equal(JSON.stringify(f.cloudBodies).includes("claim-1"), false); assert.equal(f.embedBodies.length, 0);
});

test("explicit exact-pinned embedding uses real Ollama /api/embed vectors, metered SQLite CAS, idempotent no-replay and no source/query persistence", async t => {
  const f = await fixture(t, { searchCalls: 1 }); await f.completeCommittee(); const configured = await f.configure(true); assert.equal(configured.status, 200); assert.equal(f.embedBodies.length, 0);
  const body = { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "search-1", query: "synthetic query never persist 1726", topK: 2, consent: true };
  const searched = await f.post("/privacy/local/search", body); assert.equal(searched.status, 200, JSON.stringify(searched.data)); assert.equal(searched.data.operation.phase, "completed"); assert.equal(searched.data.usedCalls, 1); assert.equal(searched.data.operation.results.length, 2);
  assert.equal(f.embedBodies.length, 1); assert.equal(f.embedBodies[0]!.model, embedding.model); assert.equal(f.embedBodies[0]!.input[0], body.query); assert.ok(f.embedBodies[0]!.input.includes(sourceA));
  assert.equal((await f.post("/privacy/local/search", body)).status, 200); assert.equal(f.embedBodies.length, 1);
  assert.equal((await f.post("/privacy/local/search", { ...body, query: "changed" })).status, 409);
  assert.equal((await f.post("/privacy/local/search", { ...body, operationId: "search-2" })).status, 429); assert.equal(f.embedBodies.length, 1);
  const stored = JSON.stringify(f.studio.store.get("privacy-local-search", f.context.id)); assert.equal(stored.includes(marker), false); assert.equal(stored.includes(body.query), false); assert.equal(stored.includes('"embeddings"'), false); assert.equal(f.cloudBodies.length, 0);
});

test("no implicit embedding, missing separate consent, forged model digest, source drift and CAS changes stop before vector transport", async t => {
  const f = await fixture(t); await f.completeCommittee(); const configured = await f.configure(false);
  const request = { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "denied-1", query: "lease", consent: true };
  assert.equal((await f.post("/privacy/local/search", request)).status, 422);
  const current = await f.catalog(), configure = { contextId: f.context.id, expectedRevision: current.data.revision, selections: current.data.selected, privateTerms: [], consent: true, embeddingRuntime: embedding };
  assert.equal((await f.post("/privacy/local/configure", configure)).status, 400);
  assert.notEqual((await f.post("/privacy/local/configure", { ...configure, embeddingConsent: true, embeddingRuntime: { ...embedding, modelDigest: "d".repeat(64) } })).status, 200);
  assert.equal(f.embedBodies.length, 0); const pinned = await f.configure(true); assert.equal(pinned.status, 200);
  assert.equal((await f.post("/privacy/local/configure", { ...configure, embeddingConsent: true })).status, 409);
  await fs.writeFile(path.join(f.project, "lease.ts"), "export const lease = 'changed';");
  assert.notEqual((await f.post("/privacy/local/search", { ...request, expectedRevision: pinned.data.revision })).status, 200);
  assert.notEqual((await f.post("/privacy/context", { contextId: f.context.id })).status, 200); assert.equal(f.embedBodies.length, 0);
});
