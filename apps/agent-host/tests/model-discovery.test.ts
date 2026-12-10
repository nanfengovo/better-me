import assert from "node:assert/strict";
import test from "node:test";
import {
  parseClaudeHelpText,
  parseCodexModelListResponse,
  parseGeminiModelsModuleText,
} from "../src/native-tools/model-discovery.js";
import {
  parseLmStudioModelsPayload,
  parseOllamaTagsPayload,
  parseOpenCodeModelsOutput,
} from "../src/capabilities/local-free-models.js";

test("parseCodexModelListResponse maps live Codex app-server model/list response and skips hidden models", () => {
  const models = parseCodexModelListResponse({
    jsonrpc: "2.0",
    id: 2,
    result: {
      data: [
        {
          id: "gpt-6.2-sol",
          model: "gpt-6.2-sol",
          displayName: "GPT-6.2-Sol",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
        {
          id: "gpt-hidden-internal",
          displayName: "Hidden",
          hidden: true,
        },
        {
          id: "gpt-6.2-astra",
          displayName: "GPT-6.2-Astra",
          hidden: false,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "high" },
          ],
        },
      ],
    },
  });

  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, "gpt-6.2-sol");
  assert.equal(models[0]?.name, "GPT-6.2-Sol");
  assert.equal(models[0]?.recommended, true);
  assert.equal(models[0]?.defaultEffort, "medium");
  assert.deepEqual(models[0]?.supportedEfforts, ["low", "medium", "high", "xhigh"]);
  assert.equal(models[1]?.id, "gpt-6.2-astra");
});

test("parseGeminiModelsModuleText extracts dynamic Gemini CLI constants in flagship order", () => {
  const sampleJs = `
    export const PREVIEW_GEMINI_MODEL = 'gemini-3-pro-preview';
    export const PREVIEW_GEMINI_3_1_MODEL = 'gemini-3.1-pro-preview';
    export const PREVIEW_GEMINI_FLASH_MODEL = 'gemini-3-flash-preview';
    export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-pro';
    export const DEFAULT_GEMINI_FLASH_MODEL = 'gemini-2.5-flash';
    export const DEFAULT_GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';
    export const VALID_GEMINI_MODELS = new Set([
      PREVIEW_GEMINI_MODEL,
      PREVIEW_GEMINI_3_1_MODEL,
      PREVIEW_GEMINI_FLASH_MODEL,
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_FLASH_MODEL,
    ]);
  `;
  const models = parseGeminiModelsModuleText(sampleJs);
  assert.deepEqual(
    models.map((m) => m.id),
    [
      "gemini-3.1-pro-preview",
      "gemini-3-pro-preview",
      "gemini-3-flash-preview",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
    ],
  );
  assert.equal(models[0]?.recommended, true);
});

test("parseClaudeHelpText extracts advertised Claude aliases and effort tiers", () => {
  const help = `
    Options:
      --effort <level>    Effort level for the current session (low, medium, high, xhigh, max)
      --model <model>     Model for the current session. Use an alias for the latest model (e.g. 'fable', 'opus', or 'sonnet')
  `;
  const models = parseClaudeHelpText(help);
  assert.deepEqual(
    models.map((m) => m.id),
    ["opus", "sonnet", "fable"],
  );
  assert.deepEqual(models[0]?.supportedEfforts, ["low", "medium", "high", "xhigh"]);
});

test("Local free model parsers exclude -cloud proxied Ollama models and keep local weights + LM Studio + OpenCode free", () => {
  const ollama = parseOllamaTagsPayload({
    models: [
      {
        name: "gemma4:e2b-it-qat",
        details: { family: "gemma4", parameter_size: "4.5B", quantization_level: "Q4_0" },
      },
      {
        name: "gemma4:31b-cloud",
        remote_host: "https://ollama.com:443",
        remote_model: "gemma4:31b",
      },
    ],
  });
  assert.equal(ollama.length, 1);
  assert.equal(ollama[0]?.id, "gemma4:e2b-it-qat");
  assert.equal(ollama[0]?.source, "ollama");
  assert.equal(ollama[0]?.parameterSize, "4.5B");
  assert.equal(ollama[0]?.isLocalWeights, true);

  const lms = parseLmStudioModelsPayload({
    data: [{ id: "qwen3-14b-instruct" }, { id: "text-embedding-nomic" }],
  });
  assert.equal(lms.length, 1);
  assert.equal(lms[0]?.source, "lmstudio");

  const openCode = parseOpenCodeModelsOutput("openai/gpt-5\nopencode/deepseek-v4.1-flash-free\nopencode/nemotron-3.5-lightning-free\n");
  assert.deepEqual(
    openCode.map((m) => m.id),
    ["opencode/deepseek-v4.1-flash-free", "opencode/nemotron-3.5-lightning-free"],
  );
});
