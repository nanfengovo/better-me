import assert from "node:assert/strict";
import test from "node:test";
import {
  computeCompanionPerfScore,
  describeAgentCompanionTelemetry,
  resolveCompanionPose,
  resolveSpeedTier,
} from "@better-me/agent-contracts/agent-companion-telemetry";
import { AgentCompanionTelemetrySchema } from "@better-me/agent-contracts/agent-companion-telemetry-schema";
import { agentPetTelemetry } from "../src/lib/use-agent-pet-telemetry";
import type { PetAgentIdentity } from "../src/lib/pet-agent-identity";
import type { UsageSnapshot } from "../src/services/system-status-client";

test("resolveSpeedTier maps tok/s cleanly across all four title themes and bilingual labels", () => {
  assert.equal(resolveSpeedTier(0, "vehicle", "zh").label, "待机");
  assert.equal(resolveSpeedTier(0, "vehicle", "zh").pose, "idle");
  assert.equal(resolveSpeedTier(8, "vehicle", "zh").label, "步行");
  assert.equal(resolveSpeedTier(8, "vehicle", "zh").pose, "focus");
  assert.equal(resolveSpeedTier(30, "vehicle", "zh").label, "汽车");
  assert.equal(resolveSpeedTier(30, "vehicle", "zh").pose, "cruise");
  assert.equal(resolveSpeedTier(72, "vehicle", "zh").label, "高铁");
  assert.equal(resolveSpeedTier(72, "vehicle", "zh").pose, "boost");
  assert.equal(resolveSpeedTier(130, "vehicle", "en").label, "Maglev");
  assert.equal(resolveSpeedTier(130, "vehicle", "en").pose, "overdrive");
  assert.equal(resolveSpeedTier(420, "vehicle", "zh").label, "火箭");
  assert.equal(resolveSpeedTier(420, "vehicle", "zh").pose, "redline");

  assert.equal(resolveSpeedTier(420, "cosmos", "zh").label, "超新星");
  assert.equal(resolveSpeedTier(420, "cultivation", "zh").label, "飞升");
  assert.equal(resolveSpeedTier(420, "rank", "en").label, "Apex");
});

test("resolveCompanionPose drives all 11 published AI character poses from live state and speed", () => {
  assert.equal(resolveCompanionPose({ phase: "idle" }), "idle");
  assert.equal(resolveCompanionPose({ phase: "idle", isResting: true }), "sleepy");
  assert.equal(resolveCompanionPose({ phase: "running", wakingUp: true }), "greet");
  assert.equal(resolveCompanionPose({ phase: "idle", celebrating: true }), "cheer");
  assert.equal(resolveCompanionPose({ phase: "running", stage: "thinking" }), "think");
  assert.equal(resolveCompanionPose({ phase: "running", stage: "retry" }), "wait");
  assert.equal(resolveCompanionPose({ phase: "attention" }), "wait");
  assert.equal(resolveCompanionPose({ phase: "running", tokenRate: 8 }), "focus");
  assert.equal(resolveCompanionPose({ phase: "running", tokenRate: 30 }), "cruise");
  assert.equal(resolveCompanionPose({ phase: "running", tokenRate: 70 }), "boost");
  assert.equal(resolveCompanionPose({ phase: "running", tokenRate: 160 }), "overdrive");
  assert.equal(resolveCompanionPose({ phase: "running", tokenRate: 380 }), "redline");
});

test("computeCompanionPerfScore incorporates throughput, TTFT, cache hit, and retries honestly", () => {
  assert.equal(computeCompanionPerfScore({ rate: 50, baselineRate: 0 }), undefined);
  const neutral = computeCompanionPerfScore({ rate: 50, baselineRate: 50 })!;
  assert.equal(neutral.score, 1000);
  assert.equal(neutral.deltaPct, 0);

  const boosted = computeCompanionPerfScore({
    rate: 60,
    baselineRate: 50,
    firstTokenMs: 400,
    cacheHitPct: 80,
    retries: 0,
  })!;
  assert.ok(boosted.score > 1200, "fast TTFT + high cache hit lift score above raw throughput ratio");
  assert.ok(boosted.deltaPct > 20);

  const penalized = computeCompanionPerfScore({
    rate: 50,
    baselineRate: 50,
    firstTokenMs: 12_000,
    retries: 2,
  })!;
  assert.ok(penalized.score < 900, "slow TTFT + retries reduce composite performance score");
  assert.ok(penalized.deltaPct < 0);
});

test("describeAgentCompanionTelemetry exposes speed tier, perf delta, and system CPU/RAM summary", () => {
  const desc = describeAgentCompanionTelemetry(
    {
      stage: "generating",
      tokenRate: 112,
      rateKind: "live",
      speedTheme: "cultivation",
      score: 1180,
      perfDeltaPct: 18,
      cacheHitPct: 64.5,
      cpuPct: 31.4,
      memPct: 58.2,
    },
    "zh",
  );
  assert.equal(desc.tierLabel, "化神");
  assert.equal(desc.tierLevel, 5);
  assert.match(desc.perf, /性能 1180 \(\+18%\)/);
  assert.match(desc.perfLabel, /缓存命中 64\.5%/);
  assert.equal(desc.systemLabel, "CPU 31% · RAM 58%");
});

test("computeCompanionPerfScore clamps extreme baseline ratios within telemetry schema bounds and describe guards NaN/negative inputs", () => {
  const extreme = computeCompanionPerfScore({ rate: 500, baselineRate: 0.1, firstTokenMs: 100, cacheHitPct: 100 })!;
  assert.ok(extreme.score <= 9999 && extreme.deltaPct <= 900);
  const parsed = AgentCompanionTelemetrySchema.safeParse({ score: extreme.score, perfDeltaPct: extreme.deltaPct });
  assert.equal(parsed.success, true, "extreme perf score must remain strictly valid for IPC schema");

  const broken = describeAgentCompanionTelemetry(
    {
      tokenRate: Number.NaN,
      score: Number.NaN,
      perfDeltaPct: Number.NaN,
      costUsd: -5,
      todayUsd: Number.POSITIVE_INFINITY,
      download: -10,
      upload: Number.NaN,
      cpuPct: Number.NaN,
    },
    "zh",
  );
  assert.equal(broken.speed, "— tok/s");
  assert.equal(broken.perf, "性能 —");
  assert.equal(broken.currentCost, "费用 —");
  assert.equal(broken.today, "今日 —");
  assert.equal(broken.network, "↓ —  ↑ —");
  assert.equal(broken.systemLabel, undefined);
});

test("agentPetTelemetry keeps live streaming isolated from prior call cacheHitPct and preserves score on rateKind=last", () => {
  const identity: PetAgentIdentity = {
    family: "deepseek",
    provider: "DeepSeek",
    model: "deepseek-chat",
    label: "deepseek-chat",
    location: "cloud",
    phase: "running",
    effortForm: "default",
  };
  const usage: UsageSnapshot = {
    day: "2026-12-13",
    since: "2026-12-13T00:00:00Z",
    models: [],
    active: [],
    recentCalls: [
      { at: "2026-12-13T09:03:00Z", label: "deepseek-chat", kind: "model", ok: true, durationMs: 2_000, inputTokens: 10_000, outputTokens: 100, cachedInputTokens: 9_000 },
      { at: "2026-12-13T09:02:00Z", label: "deepseek-chat", kind: "model", ok: true, durationMs: 2_000, inputTokens: 10_000, outputTokens: 100 },
      { at: "2026-12-13T09:01:00Z", label: "deepseek-chat", kind: "model", ok: true, durationMs: 2_000, inputTokens: 10_000, outputTokens: 100 },
    ],
  };

  // Live streaming must NOT inherit previous completed call's 90% cacheHitPct
  const live = agentPetTelemetry(
    identity,
    { stage: "generating", tokenRate: 50, rateKind: "live" },
    usage,
    { at: Date.now(), download: 1024, upload: 512, cpuPct: 22, memPct: 48 },
    "cosmos",
  );
  assert.equal(live.cacheHitPct, undefined);
  assert.equal(live.score, 1000);
  assert.equal(live.perfDeltaPct, 0);

  // Completed stream with rateKind="last" keeps composite score visible instead of dropping to undefined
  const last = agentPetTelemetry(
    { ...identity, phase: "selected" },
    { stage: "ready", tokenRate: 75, rateKind: "last" },
    usage,
    null,
    "cosmos",
  );
  assert.ok(last.score !== undefined && last.score > 1400);
  assert.ok(last.perfDeltaPct !== undefined && last.perfDeltaPct >= 40);
});

test("agentPetTelemetry matches Antigravity effort slugs, default-model Native CLIs, disambiguated tails, symmetric local/cloud endpoints, and avoids fake per-second CLI billing", () => {
  const usage: UsageSnapshot = {
    day: "2026-12-13",
    since: "2026-12-13T00:00:00Z",
    models: [],
    active: [],
    recentCalls: [
      // Antigravity with profile + effort suffix + disambiguation tail
      {
        at: "2026-12-13T10:05:00Z",
        label: "Antigravity (work) · gemini-4-neon-high · antigravity/cloud 2",
        kind: "native",
        source: { provider: "antigravity", location: "cloud" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 4_000,
        outputTokens: 120,
      },
      {
        at: "2026-12-13T10:04:00Z",
        label: "Antigravity · gemini-4-neon-medium",
        kind: "native",
        source: { provider: "antigravity", location: "cloud" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 4_000,
        outputTokens: 100,
      },
      {
        at: "2026-12-13T10:03:00Z",
        label: "Antigravity · gemini-4-neon-high",
        kind: "native",
        source: { provider: "antigravity", location: "cloud" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 4_000,
        outputTokens: 100,
      },
      {
        at: "2026-12-13T10:02:30Z",
        label: "Antigravity · gemini-4-neon-low",
        kind: "native",
        source: { provider: "antigravity", location: "cloud" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 4_000,
        outputTokens: 100,
      },
      // Default-model Codex CLI (no ` · model` in label)
      {
        at: "2026-12-13T10:02:00Z",
        label: "codex@work",
        kind: "native",
        source: { provider: "codex", location: "unknown" },
        ok: true,
        durationMs: 2_000,
        inputTokens: 5_000,
        outputTokens: 90,
      },
      // Explicit-model OpenCode CLI with same model name as Codex — must NOT match Codex
      {
        at: "2026-12-13T10:01:30Z",
        label: "opencode · gpt-5.4",
        kind: "native",
        source: { provider: "opencode", location: "unknown" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 5_000,
        outputTokens: 200,
      },
      // Local endpoint vs Cloud endpoint with identical model name + disambiguation tail ` 2`
      {
        at: "2026-12-13T10:01:00Z",
        label: "qwen2.5-coder:7b",
        kind: "model",
        source: { provider: "openai-compatible", location: "local" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 2_000,
        outputTokens: 35,
      },
      {
        at: "2026-12-13T10:00:30Z",
        label: "qwen2.5-coder:7b · openai-compatible/cloud 2",
        kind: "model",
        source: { provider: "openai-compatible", location: "cloud" },
        ok: true,
        durationMs: 1_000,
        inputTokens: 2_000,
        outputTokens: 88,
      },
    ],
  };

  // 1. Antigravity baseModelId matches effort-suffixed & profile-prefixed disambiguated calls
  const agy = agentPetTelemetry(
    { family: "antigravity", provider: "Antigravity", label: "Antigravity · gemini-4-neon", model: "gemini-4-neon", phase: "selected" },
    undefined,
    usage,
    null,
  );
  assert.equal(agy.tokenRate, 120);
  assert.equal(agy.rateKind, "average");
  assert.equal(agy.score, 1200);
  assert.equal(agy.costKind, "plan");

  // 2. Default-model Native CLI (`model: undefined`) matches its own `codex@work` call (45 tok/s)
  const defaultCodex = agentPetTelemetry(
    { family: "codex", provider: "Codex", label: "Codex", phase: "selected" },
    undefined,
    usage,
    null,
  );
  assert.equal(defaultCodex.tokenRate, 45);
  assert.equal(defaultCodex.rateKind, "average");

  // 3. Explicit-model Codex CLI does NOT cross-match `opencode · gpt-5.4` AND does NOT fabricate per-second API cost on first live run
  const firstRunCodex = agentPetTelemetry(
    { family: "codex", provider: "Codex", label: "Codex · gpt-5.4", model: "gpt-5.4", phase: "running" },
    { stage: "generating", tokenRate: 64, rateKind: "live" },
    usage,
    null,
  );
  assert.equal(firstRunCodex.costKind, undefined, "Native CLI subscription streaming must not report per-second API USD charges");
  assert.equal(firstRunCodex.costUsd, undefined);

  // 4. Cloud OpenAI-compatible agent skips `location: "local"` call (35 tok/s) and matches `... · openai-compatible/cloud 2` (88 tok/s)
  const cloudCompat = agentPetTelemetry(
    {
      family: "qwen",
      provider: "OpenAI-compatible API",
      label: "OpenAI-compatible API · qwen2.5-coder:7b",
      model: "qwen2.5-coder:7b",
      phase: "selected",
    },
    undefined,
    usage,
    null,
  );
  assert.equal(cloudCompat.tokenRate, 88);
});
