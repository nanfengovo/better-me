import assert from "node:assert/strict";
import { test } from "node:test";
import { A2UI_BASIC as catalogId, A2UI_CAPABILITIES, A2UI_TASK } from "@better-me/agent-contracts";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { a2uiSession } from "../src/components/agent-workspace/a2ui-runtime";

const version = "1.0";
const surfaceId = "form";
const create = { version, createSurface: { surfaceId, catalogId, sendDataModel: true, dataModel: { name: "initial" } } };
const update = { version, updateComponents: { surfaceId, components: [{ id: "root", component: "Text", text: { "@path": "/name" } }] } };
const invoke = { version, callRendererFunction: {
  functionCallId: "renderer-1", surfaceId, callFunction: { "@call": "openUrl", catalogId, args: { url: "https://example.invalid" } },
} };
test("official 1.0 processor, scoped snapshots, activation-only RPC rejection, bidirectional correlation and disposal", async () => {
  const events: Record<string, unknown>[] = [];
  const session = a2uiSession(message => events.push(message));
  assert.equal(basicCatalog.id, catalogId);
  assert.equal(basicCatalog.components.size, 18);
  assert.deepEqual(session.receive([create, update]), []);
  assert.deepEqual(session.receive([{ version, updateDataModel: { surfaceId, path: "/name", value: "choice" } }, invoke]), []);
  await new Promise(resolve => setImmediate(resolve));
  const snap = session.submission("a", 0, events);
  assert.deepEqual(snap.a2uiRendererCapabilities, A2UI_CAPABILITIES);
  assert.deepEqual(snap.a2uiRendererDataModel, { version, surfaces: { form: { name: "choice" } } });
  assert.equal(events.length, 1);
  assert.match(JSON.stringify(events), /INVALID_FUNCTION_CALL/);
  const promise = session.callAgentFunction(surfaceId, { "@call": "answer", catalogId, args: {} }, { functionCallId: "agent-1", version, timeoutMs: 1000 });
  assert.match(JSON.stringify(session.submission("a", 0, events)), /callAgentFunction/);
  assert.deepEqual(session.receive([{ version, agentFunctionResponse: { functionCallId: "agent-1", value: 42 } }]), []);
  assert.equal(await promise, 42);
  assert.deepEqual(session.receive([{ version, deleteSurface: { surfaceId } }]), []);
  assert.equal(session.submission("a", 0, events).a2uiRendererDataModel, undefined);
  assert.equal(snap.messages.length, 1);
  session.dispose();
  assert.throws(() => session.receive([create]));
});
test("catalog errors are structured and no raw script, legacy operation or alternate catalog is accepted", () => {
  const events: Record<string, unknown>[] = [];
  const session = a2uiSession(message => events.push(message));
  const invalid = { version, updateComponents: { surfaceId, components: [{ id: "root", component: "Text", text: 23 }] } };
  const errors = session.receive([create, invalid]);
  assert.equal(errors.length, 1);
  assert.match(JSON.stringify(events), /VALIDATION_FAILED/);
  assert.throws(() => session.receive([{ type: "createSurface", surfaceId: "internal" }]));
  assert.throws(() => session.receive([{ version, createSurface: { surfaceId: "extra", catalogId: "file:///tmp/other" } }]));
  assert.throws(() => session.receive([{ version, updateComponents: { surfaceId, components: [{ id: "root", component: "script" }] } }]));
  session.dispose();
});

test("negotiated task catalog supports agent-initiated rendering calls without opening links", async () => {
  const events: Record<string, unknown>[] = [];
  const session = a2uiSession(message => events.push(message));
  try {
    const call = { functionCallId: "renderer-2", surfaceId, callFunction: { "@call": "rendererVersion", catalogId: A2UI_TASK, args: {} } };
    assert.deepEqual(session.receive([create, update, { version, callRendererFunction: call }]), []);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, [{ version, rendererFunctionResponse: { functionCallId: "renderer-2", value: version } }]);
    assert.deepEqual(session.submission("reply", 0, events).a2uiRendererCapabilities, A2UI_CAPABILITIES);
  } finally { session.dispose(); }
});
