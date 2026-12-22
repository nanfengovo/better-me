import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fixture, deferred } from "./fixtures/studio-privacy-local.js";
test("online cancellation aborts local vector transport and refuses delayed results; digest/session drift never adopts vectors", async t => {
  const wait = deferred(), f = await fixture(t, { waitEmbed: wait.promise }); await f.completeCommittee(); const configured = await f.configure(true);
  const pending = f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "cancel-1", query: "lease", consent: true }); await f.started.promise;
  const cancelled = await f.post("/privacy/local/cancel", { contextId: f.context.id, operationId: "cancel-1" }); assert.equal(cancelled.status, 200); assert.equal(cancelled.data.operation.phase, "cancelled"); wait.resolve();
  assert.notEqual((await pending).status, 200); assert.equal(f.studio.store.get<any>("privacy-local-search", f.context.id)!.value.operations[0].results, undefined);
  f.driftEmbedding(); assert.notEqual((await f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "drift-2", query: "lease", consent: true })).status, 200); assert.equal(f.embedBodies.length, 1);
  await f.invalidate(); assert.equal((await f.post("/privacy/local/catalog", { contextId: f.context.id })).status, 403); assert.equal(f.cloudBodies.length, 0);
});

test("selected original source changed while embedding is pending invalidates the entire late result", async t => {
  const wait = deferred(), f = await fixture(t, { waitEmbed: wait.promise }); await f.completeCommittee(); const configured = await f.configure(true);
  const pending = f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "stale-1", query: "lease", consent: true }); await f.started.promise;
  await fs.writeFile(path.join(f.project, "lease.ts"), "export const lease = 'late-change';"); wait.resolve(); assert.notEqual((await pending).status, 200);
  const operation = f.studio.store.get<any>("privacy-local-search", f.context.id)!.value.operations[0]; assert.equal(operation.phase, "stopped"); assert.equal(operation.results, undefined); assert.equal(operation.claimed, true); assert.equal(f.embedBodies.length, 1);
});

test("changing the exact source/private-term policy invalidates old cloud approval and never silently preserves embedding authority", async t => {
  const f = await fixture(t); await f.completeCommittee(); const configured = await f.configure(true); assert.equal(configured.status, 200);
  const metadata = await f.post("/privacy/context", { contextId: f.context.id }), prepared = await f.post("/privacy/prepare", { contextId: f.context.id, expectedTaskRevision: metadata.data.taskRevision, requestedFields: ["evidence_summary", "limitations"] }); assert.equal(prepared.status, 200);
  const replacement = await f.post("/privacy/local/configure", { contextId: f.context.id, expectedRevision: configured.data.revision, selections: configured.data.selected.slice(0, 1), privateTerms: ["NewInternalName"], consent: true });
  assert.equal(replacement.status, 200); assert.equal(replacement.data.embeddingRuntime, undefined);
  const approved = await f.post("/privacy/approve", { operationId: prepared.data.operationId, expectedDraftHash: prepared.data.draft.hash, approvedFields: prepared.data.draft.requestedFields, expectedRecipientFingerprint: prepared.data.recipientFingerprint, consent: true });
  assert.notEqual(approved.status, 200); assert.equal(f.cloudBodies.length, 0);
  assert.equal((await f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: replacement.data.revision, operationId: "old-embedding", query: "lease", consent: true })).status, 422); assert.equal(f.embedBodies.length, 0);
});
