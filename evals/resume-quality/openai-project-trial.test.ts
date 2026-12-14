import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createOpenAiProjectTrial } from "./openai-project-trial.mjs";
import { compareProjectContextRuns } from "./project-context-efficiency.mjs";
import { runLiveProject } from "./project-evidence-live.mjs";

const signal = new AbortController().signal;

test("the trial counts the full input and rejects oversize prompts before generation; every attempt counts", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-openai-budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths: string[] = [];
  const trial = createOpenAiProjectTrial({ directory, apiKey: "fixture-only", send: async (url: string) => {
    paths.push(new URL(url).pathname);
    return Response.json({ input_tokens: 32769 });
  } });
  for (let index = 0; index < 12; index++) {
    await assert.rejects(trial.reasoner("合成项目材料", signal, "project_understanding"), /openai_trial_input_token_limit/u);
  }
  await assert.rejects(trial.reasoner("合成项目材料", signal, "project_understanding"), /openai_trial_attempt_limit/u);
  assert.deepEqual(paths, Array.from({ length: 12 }, () => "/v1/responses/input_tokens"));
  assert.equal(trial.usage().attempts, 12);
  assert.equal(trial.usage().reservedMicrousd, 0);
  assert.ok((await readdir(directory)).every(filename => filename.endsWith("-preflight.json")));
});

test("a provider limit stops the remaining cohort and retains the debited attempt", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-openai-provider-limit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let calls = 0;
  const trial = createOpenAiProjectTrial({ directory, apiKey: "fixture-only", send: async (url: string) => {
    calls++;
    return url.endsWith("/input_tokens") ? Response.json({ input_tokens: 100 }) : Response.json({
      error: { code: "rate_limit_exceeded", type: "requests", message: "private raw provider message" },
    }, { status: 429 });
  } });
  await assert.rejects(trial.reasoner("合成项目材料", signal, "project_understanding"), /openai_trial_http_429/u);
  await assert.rejects(trial.reasoner("下一组", signal, "project_understanding"), /openai_trial_stopped/u);
  assert.equal(calls, 2);
  assert.equal(trial.usage().attempts, 1);
  assert.ok(trial.usage().reservedMicrousd > 0);
  assert.deepEqual((await readdir(directory)).sort(), ["01-dispatch.json", "01-generation-failure.json", "01-preflight.json"]);
  const receipt = JSON.parse(await readFile(path.join(directory, "01-generation-failure.json"), "utf8"));
  assert.deepEqual(receipt, { phase: "generation", httpStatus: 429, providerCode: "rate_limit_exceeded", providerType: "requests" });
});

test("the standard route runs both project modes through the isolated Host and archives comparable results", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-openai-pair-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests = path.join(directory, "requests");
  await mkdir(requests);
  let prepared: Record<string, unknown>;
  let dispatches = 0;
  const trial = createOpenAiProjectTrial({ directory: requests, apiKey: "fixture-only", send: async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (url.endsWith("/input_tokens")) {
      assert.match(body.input, /^Return one JSON object that matches the Host schema\./u);
      prepared = body;
      return Response.json({ input_tokens: 3000 });
    }
    ++dispatches;
    assert.equal(body.input, prepared.input);
    assert.equal(body.instructions, prepared.instructions);
    assert.equal(body.model, "gpt-6.2-sol");
    assert.equal(body.service_tier, "default");
    assert.equal(body.max_output_tokens, 4096);
    assert.deepEqual(body.prompt_cache_options, { ttl: "30m" });
    assert.equal(body.store, false);
    const parts = body.input.split("\n\n");
    const quote = parts.find((part: string) => part.startsWith('{"userRequest":'));
    let output;
    if (quote) {
      const { material, requestedInference } = JSON.parse(quote);
      const source = (file: string) => material.find((item: { file: string; line: number }) => item.file === file && item.line === 2).id;
      const dedup = source("warehouse-dedup.md");
      output = { kind: "quote_review", facts: [dedup, source("warehouse-replay.md")],
        inferences: [{ text: requestedInference, basis: [dedup] }], unknowns: ["现有材料无法证实上线收益。"] };
    } else {
      const state = JSON.parse(parts.find((part: string) => part.startsWith('{"project":')));
      const grantId = state.directoryObservations[0].grantId;
      output = { kind: "read", requests: ["warehouse-dedup.md", "warehouse-replay.md"].map(file => ({
        grantId, operation: "read", path: file,
      })) };
    }
    return Response.json({ model: "gpt-6.2-sol", service_tier: "default", status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(output) }] }],
      usage: { input_tokens: 3000, output_tokens: 200, input_tokens_details: { cached_tokens: 0 } } });
  } });
  const archives = [];
  for (const contextMode of ["expanded", "compact"]) {
    const out = path.join(directory, contextMode);
    const result = await runLiveProject({ model: trial.model, out, contextMode, scenario: "investigation", trial });
    assert.equal(result.passed, true, result.error ?? result.status);
    const plan = JSON.parse(await readFile(path.join(out, "plan.json"), "utf8"));
    assert.doesNotMatch(JSON.stringify({ plan, result }), /fixture-only/u);
    archives.push({ plan, result });
  }
  assert.equal(dispatches, 4);
  assert.equal(compareProjectContextRuns(archives[0], archives[1]).comparable, true);
});
