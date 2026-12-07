import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AGENT_CHAT_INSTRUCTIONS, ChatRequestBodySchema, processAgentChat } from "../src/chat/index.js";
import { buildCareerOrchestrator } from "../src/graphs/career/index.js";
import { buildJdMatchGraph } from "../src/graphs/jd-match/graph.js";
import { MemorySaver } from "@langchain/langgraph";

describe("retired chat-service and LangGraph workflow tombstones", () => {
  it("preserves ChatRequestBodySchema and de-personalized AGENT_CHAT_INSTRUCTIONS while failing closed on retired executors", async () => {
    const parsed = ChatRequestBodySchema.safeParse({
      messages: [
        { id: "user-1", role: "user", content: "你好" },
        {
          id: "assistant-1",
          role: "assistant",
          content: "你好，有什么可以帮你？",
          meta: {
            provider: "ollama",
            providerLabel: "Ollama · 本地",
            model: "qwen2.5:7b",
            source: "browser-direct",
            status: "fallback",
            completeness: "complete",
            observedAt: "2026-10-27T12:00:00.000Z",
          },
        },
      ],
      modelSettings: { provider: "ollama", model: "qwen2.5:7b", apiKey: "" },
    });
    assert.equal(parsed.success, true);
    assert.doesNotMatch(AGENT_CHAT_INSTRUCTIONS, /OpenIddict|Associate Degree|1 月中旬|PLC/);

    await assert.rejects(
      () => processAgentChat({} as never, parsed.data!),
      (err: { code?: string; status?: number }) => err.code === "free_chat_moved_to_tasks" && err.status === 410,
    );
    await assert.rejects(
      () => buildCareerOrchestrator(new MemorySaver()).invoke({}),
      (err: { code?: string; status?: number }) => err.code === "career_workflow_moved_to_tasks" && err.status === 410,
    );
    await assert.rejects(
      () => buildJdMatchGraph({} as never, new MemorySaver()).invoke({}),
      (err: { code?: string; status?: number }) => err.code === "jd_match_workflow_moved_to_tasks" && err.status === 410,
    );
  });
});
