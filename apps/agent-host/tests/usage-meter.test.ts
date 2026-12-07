import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ModelUsageMeter, providerTokenCounts, providerTokenUsage } from "../src/tasks/usage-meter.ts";

test("provider cache observations distinguish reported zero, missing, and contradictory values",()=>{
  const base={input_tokens:100,output_tokens:10};
  assert.deepEqual(providerTokenCounts({...base,cached_input_tokens:40}),{inputTokens:100,outputTokens:10,cachedInputTokens:40});
  assert.deepEqual(providerTokenCounts({...base,input_token_details:{cache_read:0}}),{inputTokens:100,outputTokens:10,cachedInputTokens:0});
  assert.deepEqual(providerTokenCounts({...base,cache_read_input_tokens:20,input_token_details:{cache_read:20}}),{inputTokens:100,outputTokens:10,cachedInputTokens:20});
  for(const invalid of [{cached_input_tokens:101},{cached_input_tokens:-1},{cached_input_tokens:10,input_token_details:{cache_read:20}},{input_token_details:{cache_read:1.5}}])
    assert.deepEqual(providerTokenCounts({...base,...invalid}),{inputTokens:100,outputTokens:10});
  assert.deepEqual(providerTokenCounts({cached_input_tokens:40}),{});
});

test("per-call counts distinguish reported zero, missing sides and invalid counts", () => {
  assert.deepEqual(providerTokenCounts(undefined), {});
  assert.deepEqual(providerTokenCounts({ total_tokens: 10 }), {});
  assert.deepEqual(providerTokenCounts({ input_tokens: 0 }), { inputTokens: 0 });
  assert.deepEqual(providerTokenCounts({ input_tokens: 0.5, output_tokens: 3 }), { outputTokens: 3 });
  assert.deepEqual(providerTokenCounts({ input_tokens: 5, output_tokens: -1 }), { inputTokens: 5 });
});

test("only provider-reported tokens are counted; unmetered runtimes keep calls without estimates", () => {
  let now = new Date(2026, 10, 14, 9, 0);
  const meter = new ModelUsageMeter(() => now);
  const first = meter.begin("deepseek-chat", "model");
  assert.deepEqual(meter.snapshot().active.map(item => item.label), ["deepseek-chat"]);
  first({ ok: true, usage: providerTokenUsage({ input_tokens: 120, output_tokens: 30, total_tokens: 150 }) });
  meter.begin("deepseek-chat", "model")({ ok: false });
  meter.begin("codex", "native")({ ok: true });
  const snapshot = meter.snapshot();
  assert.equal(snapshot.active.length, 0);
  assert.deepEqual(snapshot.models.map(({ lastAt: _lastAt, ...rest }) => rest), [
    { label: "deepseek-chat", kind: "model", calls: 2, failures: 1, metered: true, inputTokens: 120, outputTokens: 30 },
    { label: "codex", kind: "native", calls: 1, failures: 0, metered: false, inputTokens: 0, outputTokens: 0 },
  ]);
  now = new Date(2026, 10, 15, 0, 1);
  assert.deepEqual(meter.snapshot().models, []);
});

test("malformed provider usage is ignored and finishing twice records once", () => {
  assert.equal(providerTokenUsage({ input_tokens: -1, output_tokens: 3 }), undefined);
  assert.equal(providerTokenUsage(null), undefined);
  const meter = new ModelUsageMeter();
  const finish = meter.begin("m", "model");
  finish({ ok: true }); finish({ ok: true });
  assert.equal(meter.snapshot().models[0]?.calls, 1);
});

test("ModelUsageMeter persists same-day usage to private JSON across restarts and resets on next local day", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-usage-meter-"));
  const filePath = path.join(dir, "usage-metrics.json");
  try {
    let now = new Date(2026, 10, 18, 10, 0);
    const first = new ModelUsageMeter({ now: () => now, filePath });
    first.begin("deepseek-chat", "model")({ ok: true, usage: { inputTokens: 100, outputTokens: 25, cachedInputTokens: 40 } });
    await first.flush();

    const reopenedSameDay = new ModelUsageMeter({ now: () => new Date(2026, 10, 18, 18, 0), filePath });
    const sameDaySnap = reopenedSameDay.snapshot();
    assert.equal(sameDaySnap.models.length, 1);
    assert.equal(sameDaySnap.models[0]?.inputTokens, 100);
    assert.equal(sameDaySnap.models[0]?.outputTokens, 25);

    assert.equal(sameDaySnap.recentCalls?.[0]?.cachedInputTokens, 40);
    assert.equal(sameDaySnap.history?.[0]?.estimatedCostUsd, 0.000047);
    const persisted = JSON.parse(await fs.readFile(filePath, "utf8"));
    assert.equal(persisted.recentCalls[0].cachedInputTokens, 40);
    assert.equal(persisted.history[0].estimatedCostUsd, 0.000047);

    now = new Date(2026, 10, 19, 8, 0);
    const nextDay = new ModelUsageMeter({ now: () => now, filePath });
    assert.deepEqual(nextDay.snapshot().models, []);
    assert.equal(nextDay.snapshot().history?.length, 1);
    assert.equal(nextDay.snapshot().history?.[0]?.day, "2026-11-18");
    assert.equal(nextDay.snapshot().history?.[0]?.inputTokens, 100);
    assert.equal(nextDay.snapshot().history?.[0]?.estimatedCostUsd, 0.000047);

    // A legacy snapshot can archive costs using its existing model telemetry.
    delete persisted.recentCalls[0].cachedInputTokens;
    delete persisted.history[0].estimatedCostUsd;
    await fs.writeFile(filePath, JSON.stringify(persisted));
    assert.equal(new ModelUsageMeter({ now: () => now, filePath }).snapshot().history?.[0]?.estimatedCostUsd, 0.000047);

    // A stored estimate is retained even if the reference catalog changes.
    persisted.history[0].estimatedCostUsd = 0.000042;
    await fs.writeFile(filePath, JSON.stringify(persisted));
    assert.equal(new ModelUsageMeter({ now: () => now, filePath }).snapshot().history?.[0]?.estimatedCostUsd, 0.000042);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("ModelUsageMeter records per-call duration telemetry, recent call trace ring, and rolling 7-day history", () => {
  let now = new Date(2026, 10, 20, 10, 0, 0);
  const meter = new ModelUsageMeter(() => now);
  const finish = meter.begin("codex", "native");
  now = new Date(2026, 10, 20, 10, 0, 2); // +2000ms
  finish({ ok: true, usage: { inputTokens: 800, outputTokens: 200, cachedInputTokens: 300 } });

  const snap = meter.snapshot();
  assert.equal(snap.telemetry?.["codex"]?.lastDurationMs, 2000);
  assert.equal(snap.telemetry?.["codex"]?.totalDurationMs, 2000);
  assert.equal(snap.telemetry?.["codex"]?.cachedInputTokens, 300);
  assert.equal(snap.recentCalls?.length, 1);
  assert.equal(snap.recentCalls?.[0]?.label, "codex");
  assert.equal(snap.recentCalls?.[0]?.durationMs, 2000);
  assert.equal(snap.history?.length, 1);
  assert.equal(snap.history?.[0]?.inputTokens, 800);
  assert.equal(snap.history?.[0]?.providers?.codex?.inputTokens, 800);
  assert.equal(snap.history?.[0]?.providers?.codex?.calls, 1);
});

test("ModelUsageMeter records and archives per-provider daily history breakdown", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-usage-providers-"));
  const filePath = path.join(dir, "usage-metrics.json");
  try {
    let now = new Date(2026, 10, 21, 9, 0, 0);
    const meter = new ModelUsageMeter({ now: () => now, filePath });
    meter.begin("gemini-4-hydrogen", "model")({ ok: true, usage: { inputTokens: 20_000, outputTokens: 5_000 } });
    meter.begin("deepseek-chat", "model")({ ok: true, usage: { inputTokens: 10_000, outputTokens: 2_000 } });
    await meter.flush();

    const snap = meter.snapshot();
    const todayProviders = snap.history?.[0]?.providers;
    assert.ok(todayProviders);
    assert.equal(todayProviders?.gemini?.inputTokens, 20_000);
    assert.equal(todayProviders?.gemini?.outputTokens, 5_000);
    assert.equal(todayProviders?.gemini?.calls, 1);
    assert.equal(todayProviders?.deepseek?.inputTokens, 10_000);
    assert.equal(todayProviders?.deepseek?.calls, 1);
    assert.equal(todayProviders?.codex, undefined);

    now = new Date(2026, 10, 22, 8, 0, 0);
    const nextDay = new ModelUsageMeter({ now: () => now, filePath });
    const archived = nextDay.snapshot().history?.find((entry) => entry.day === "2026-11-21");
    assert.equal(archived?.providers?.gemini?.inputTokens, 20_000);
    assert.equal(archived?.providers?.deepseek?.outputTokens, 2_000);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
