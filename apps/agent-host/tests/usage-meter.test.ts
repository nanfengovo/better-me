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
    first.begin("deepseek-chat", "model")({ ok: true, usage: { inputTokens: 100, outputTokens: 25 } });
    await first.flush();

    const reopenedSameDay = new ModelUsageMeter({ now: () => new Date(2026, 10, 18, 18, 0), filePath });
    const sameDaySnap = reopenedSameDay.snapshot();
    assert.equal(sameDaySnap.models.length, 1);
    assert.equal(sameDaySnap.models[0]?.inputTokens, 100);
    assert.equal(sameDaySnap.models[0]?.outputTokens, 25);

    now = new Date(2026, 10, 19, 8, 0);
    const nextDay = new ModelUsageMeter({ now: () => now, filePath });
    assert.deepEqual(nextDay.snapshot().models, []);
    assert.equal(nextDay.snapshot().history?.length, 1);
    assert.equal(nextDay.snapshot().history?.[0]?.day, "2026-11-18");
    assert.equal(nextDay.snapshot().history?.[0]?.inputTokens, 100);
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
});
