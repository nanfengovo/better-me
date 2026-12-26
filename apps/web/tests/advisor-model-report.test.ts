import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { AgentMessageMetaSchema } from "@better-me/agent-contracts";
import { ChatThreadSnapshotSchema } from "../src/lib/advisor-recovery";
import { chatMessagesForRequest } from "../src/services/agent-client";

registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context) });
const { mapFreeChatTaskMessages, mergeFreeChatTaskMessages } = await import("../src/components/agent-workspace/companion-helpers");

const updatedAt = "2026-01-01T00:00:00.000Z";
function snapshot(fields: Record<string, unknown>) {
  return {
    id: "thread", title: "Fixture", updatedAt,
    messages: [
      { id: "q", role: "user", content: "Which day?" },
      { id: "a", role: "assistant", content: "Thursday", meta: {
        provider: "openai-compatible", providerLabel: "Fixture", model: "model",
        source: "agent-host", status: "ready", completeness: "complete", observedAt: updatedAt,
        ...fields,
      } },
    ],
  };
}

test("thread recovery preserves every safe model report on the round trip to the Host", () => {
  for (const modelReport of AgentMessageMetaSchema.shape.modelReport.unwrap().options) {
    const saved = snapshot({ modelReport });
    const restored = ChatThreadSnapshotSchema.parse(JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(restored.messages, saved.messages);
    assert.equal(chatMessagesForRequest(restored.messages).at(-1)?.meta?.modelReport, modelReport);
  }
});

test("sync refreshes model verification even when the visible text did not change", () => {
  const visible = ChatThreadSnapshotSchema.parse(snapshot({ modelReport: "matched" })).messages;
  const task = {
    conversation: snapshot({ modelReport: "different" }), updatedAt,
    id: "ct_" + "1".repeat(32), status: "completed",
  } as unknown as Parameters<typeof mapFreeChatTaskMessages>[0];
  assert.equal(mapFreeChatTaskMessages(task).at(-1)?.meta?.modelReport, "different");
  const messages = mergeFreeChatTaskMessages(task, visible);
  assert.equal(messages.at(-1)?.meta?.modelReport, "different");
  assert.equal(ChatThreadSnapshotSchema.safeParse({ ...snapshot({}), messages }).success, true);
});

test("recovery still accepts old conversations and rejects raw provider metadata", () => {
  assert.deepEqual(ChatThreadSnapshotSchema.parse(snapshot({})).messages, snapshot({}).messages);
  for (const extra of [{ modelReport: "unrecognized" }, { modelReport: { model: "raw" } }, { providerResponseId: "raw" }]) {
    assert.equal(ChatThreadSnapshotSchema.safeParse(snapshot(extra)).success, false);
  }
});
