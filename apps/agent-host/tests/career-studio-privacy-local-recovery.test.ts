import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { CareerStudio } from "../src/career-studio/service.js";
import { fixture, deferred, marker } from "./fixtures/studio-privacy-local.js";
test("revoking the context aborts a pending local search and no new session can resurrect its old grant or result", async t => {
  const wait = deferred(), f = await fixture(t, { waitEmbed: wait.promise }); await f.completeCommittee(); const configured = await f.configure(true);
  const pending = f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "revoke-1", query: "lease", consent: true }); await f.started.promise;
  assert.equal((await f.post("/context/revoke", { contextId: f.context.id })).status, 200); wait.resolve(); assert.notEqual((await pending).status, 200);
  assert.equal((await f.catalog()).status, 409); assert.equal((await f.post("/privacy/local/catalog", { contextId: f.context.id }, "session-2")).status, 409);
  const operation = f.studio.store.get<any>("privacy-local-search", f.context.id)!.value.operations[0]; assert.equal(operation.phase, "cancelled"); assert.equal(operation.results, undefined); assert.equal(f.embedBodies.length, 1);
});

test("a generation-only or malformed embedding response cannot become vectors, similarity or a fallback generation call", async t => {
  const f = await fixture(t, { invalidEmbedding: true }); await f.completeCommittee(); const configured = await f.configure(true), generations = f.generatePrompts.length;
  const searched = await f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "invalid-vector", query: "lease", consent: true });
  assert.notEqual(searched.status, 200); assert.equal(f.generatePrompts.length, generations); assert.equal(f.embedBodies.length, 1); assert.equal(f.cloudBodies.length, 0);
  const operation = f.studio.store.get<any>("privacy-local-search", f.context.id)!.value.operations[0]; assert.equal(operation.phase, "stopped"); assert.equal(operation.results, undefined);
});

test("real SQLite restart retains hashed search receipts but revokes old context/source/embedding authorization instead of restoring it", async t => {
  const f = await fixture(t); await f.completeCommittee(); const configured = await f.configure(true);
  assert.equal((await f.post("/privacy/local/search", { contextId: f.context.id, expectedRevision: configured.data.revision, operationId: "durable-1", query: "lease", consent: true })).status, 200);
  const before = f.studio.store.get("privacy-local-search", f.context.id)!; await f.api.close();
  const restored = new CareerStudio({ ownerId: "owner-1", directory: path.join(f.directory, "private"), broker: f.broker, localClient: () => { throw Error("restart must not restore a model call"); } });
  try {
    assert.equal(restored.store.get("privacy-local-search", f.context.id)!.hash, before.hash);
    await assert.rejects(restored.getContext(f.context.id, f.ownerAccess)); assert.equal(f.embedBodies.length, 1);
    assert.equal(JSON.stringify(restored.store.get("privacy-local-search", f.context.id)).includes(marker), false);
  } finally { restored.close(); }
});
