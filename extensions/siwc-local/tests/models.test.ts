import assert from "node:assert/strict";
import test from "node:test";
import { listModels } from "../src/models.js";

test("model catalog keeps every valid account model instead of treating visibility as availability", async () => {
  const result = await listModels(
    "synthetic-access-token",
    new AbortController().signal,
    async () => new Response(JSON.stringify({
      models: [
        { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
        { slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "hidden" },
        { slug: "gpt-5.6-sol", display_name: "GPT-5.6 Sol" },
        { slug: "gpt-5.5", display_name: "GPT-5.5", visibility: "experimental" },
        { slug: "gpt-5.5", display_name: "Duplicate GPT-5.5", visibility: "list" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } }),
  );

  assert.deepEqual(result, [
    { slug: "gpt-6.2-sol", displayName: "GPT-6.2 Sol" },
    { slug: "gpt-6.1-sol", displayName: "GPT-6.1 Sol" },
    { slug: "gpt-5.6-sol", displayName: "GPT-5.6 Sol" },
    { slug: "gpt-5.5", displayName: "GPT-5.5" },
  ]);
});
