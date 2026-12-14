import assert from "node:assert/strict";
import test from "node:test";
import { MessageProcessor } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { basicCatalog as catalog09 } from "@a2ui/web_core/v0_9/basic_catalog";
import { A2uiMessageListSchema, A2uiClientMessageSchema } from "@a2ui/web_core/v0_9";
import { AgentToRendererMessageSchema, RendererToAgentMessageSchema } from "@a2ui/web_core/v1_0";
import { A2uiMessageSchema as message08 } from "@a2ui/web_core/v0_8";
import { summarySurface, summaryEvent, uiEvent, uiVersions } from "../../agent-host/src/kernel/a2ui-interop";
import { continueA2ui } from "../../agent-host/src/kernel/a2ui-session";
import { a2uiSession } from "../src/components/agent-workspace/a2ui-runtime";
import { A2uiCardSchema } from "@better-me/agent-contracts";

for (const version of uiVersions) {
  test("official web_core " + version + " accepts the summary, resolves the action and applies the response", async () => {
    const events: unknown[] = [];
    const processor = new MessageProcessor([version === "1.0" ? basicCatalog : catalog09], undefined, {
      version, unifiedOutbound: true, outboundListener: message => { events.push(message); },
    });
    try {
      const input = summarySurface("client", version, "Synthetic");
      const checked = version === "1.0" ? input.map(m => AgentToRendererMessageSchema.parse(m)) : A2uiMessageListSchema.parse(input);
      assert.deepEqual(processor.processMessagesWithErrors(checked), []);
      const surface = processor.getSurfaces().get(input[0]!.createSurface!.surfaceId);
      assert.ok(surface);
      for (const name of ["explain", "dismiss"]) {
        await surface.dispatchAction({ name, context: {} }, name);
        const message = version === "1.0" ? RendererToAgentMessageSchema.parse(events.shift()) : A2uiClientMessageSchema.parse(events.shift());
        assert.ok("action" in message);
        const response = summaryEvent("client", version, uiEvent.parse(message.action), "The explanation.");
        assert.ok(response);
        assert.deepEqual(processor.processMessagesWithErrors(response), []);
      }
      assert.equal(processor.getSurfaces().size, 0);
    } finally { processor.dispose(); }
  });
}

test("official v0.8 static Basic example converts into a validated local 1.0 surface", () => {
  const old = [
    { surfaceUpdate: { surfaceId: "hello", components: [
      { id: "greeting", component: { Text: { text: { literalString: "Hello A2UI" } } } },
    ] } },
    { beginRendering: { surfaceId: "hello", root: "greeting" } },
  ].map(message => message08.parse(message));
  const card = A2uiCardSchema.parse(continueA2ui(old, []));
  const session = a2uiSession(() => { throw Error("Unexpected event"); });
  try { assert.deepEqual(session.receive(card.messages), []); } finally { session.dispose(); }
});

test("v0.9.1 Basic bindings import into an existing reply without executing any other action", () => {
  const version = "v0.9.1";
  const surfaceId = "legacy";
  const messages = A2uiMessageListSchema.parse([
    { version, createSurface: { surfaceId, catalogId: catalog09.id, sendDataModel: true } },
    { version, updateComponents: { surfaceId, components: [
      { id: "root", component: "Column", children: ["field", "confirm"] },
      { id: "field", component: "TextField", label: "Name", value: { path: "/name" } },
      { id: "confirm", component: "Button", child: "label", action: { event: { name: "confirm", context: { name: { path: "/name" } } } } },
      { id: "label", component: "Text", text: "Confirm" },
    ] } },
    { version, updateDataModel: { surfaceId, path: "/", value: { name: "synthetic" } } },
  ]);
  const nested = continueA2ui({ kind: "reply", content: "hello", actions: [{ type: "a2ui", messages }] }, []);
  const card = A2uiCardSchema.parse((nested as { actions: unknown[] }).actions[0]);
  assert.match(JSON.stringify(card), /"@path":"\/name"/);
  const events: unknown[] = [];
  const session = a2uiSession(message => { events.push(message); });
  try {
    assert.deepEqual(session.receive(card.messages), []);
    assert.deepEqual(events, []);
  } finally { session.dispose(); }
});
