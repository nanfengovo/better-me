import { strict as assert } from "node:assert";
import { test } from "node:test";
import { extractLangChainUsage } from "../src/evals/adapters.js";

test("missing token measurements are unknown, while explicit zero is retained", () => {
  const read = (usage_metadata: object) => extractLangChainUsage({ usage_metadata });
  assert.equal(read({ input_tokens: 5 }), undefined);
  assert.equal(read({ output_tokens: 5 }), undefined);
  assert.equal(read({ output_tokens: -1, input_tokens: 12 }), undefined);
  assert.deepEqual(read({ input_tokens: 12, output_tokens: 0 }), { inputTokens: 12, outputTokens: 0 });
});
