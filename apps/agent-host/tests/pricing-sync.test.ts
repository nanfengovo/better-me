import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { EventEmitter } from "node:events";
import { gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { BUILT_IN_PRICING_ALIASES, BUILT_IN_PRICING_SEED, summarizeUsageCost } from "@better-me/core";
import { fetchProviderPricing, parseGeminiPricing, parseModelsDevRegistry, parseOpenRouterPricing } from "../src/pricing/fetchers.js";
import { PRICING_PROVIDERS, type PricingProvider } from "../src/pricing/sources.js";
import { SqlitePricingStore } from "../src/pricing/sqlite-store.js";
import { PricingSyncService } from "../src/pricing/sync-service.js";
import { createAgentServer } from "../src/server.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";

const openai = `
### Standard pricing data
| Model | Short context input | Short context output | Short context cached input | Long context input |
| --- | --- | --- | --- | --- |
| gpt-5.4 (<272K context length) | $3 | $15 | $0.30 | $6 |
| gpt-5.6-sol | $4 | $20 | $0.40 | $8 |
| gpt-4o | $2.50 | $10 | $1.25 | - |
| o4-mini | $1.10 | $4.40 | $0.275 | - |
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| o3-pro | $20 | $80 | - |
| o3 | $2 | $8 | $0.5 |
### Batch pricing data
| Model | Input | Cached input | Output |
| --- | --- | --- | --- |
| gpt-5.4 | $1.50 | $0.15 | $7.50 |
`;

const deepseek = `
<table><tr><th>MODEL</th><th>deepseek-flash<sup>1</sup></th><th>deepseek-v4-pro</th></tr>
<tr><td rowspan="6">PRICING</td><td rowspan="2">1M INPUT TOKENS<br>(CACHE HIT)</td><td>OFF-PEAK</td><td>$0.003</td><td>$0.022</td></tr>
<tr><td>PEAK</td><td>$0.006</td><td>$0.044</td></tr>
<tr><td rowspan="2">1M INPUT TOKENS (CACHE MISS)</td><td>OFF-PEAK</td><td>$0.15</td><td>$0.66</td></tr>
<tr><td>PEAK</td><td>$0.30</td><td>$1.32</td></tr>
<tr><td rowspan="2">1M OUTPUT TOKENS</td><td>OFF-PEAK</td><td>$0.60</td><td>$1.98</td></tr>
<tr><td>PEAK</td><td>$1.20</td><td>$3.96</td></tr></table>`;

const anthropic = `
## Model pricing
| Model | Base input tokens | 5m cache writes | Cache hits and refreshes | Output tokens |
| :--- | --- | --- | --- | --- |
| Claude Opus 4.5 | $5 / MTok | $6.25 / MTok | $0.50 / MTok<sup>1</sup> | $25 / MTok |
| Claude Sonnet 4.5 | $3 / MTok | $3.75 / MTok | $0.30 / MTok | $15 / MTok |
| Claude 3.5 Haiku | $0.80 / MTok | $1 / MTok | $0.08 / MTok | $4 / MTok |
`;

const geminiModels = ["gemini-3.1-pro", "gemini-3.1-flash-lite", "gemini-2.5-flash"];
const gemini = geminiModels.map(id => `
## ${id}
{% tabs %}
{% tab title="Standard" %}
{% table %}
* Feature
* Free Tier
* Paid Tier, per 1M tokens in USD

---

* Input price
* Free of charge
* $0.56 (<= 200K tokens)
  $1.12 (> 200K tokens)

---

* Output price (including thinking tokens)
* Free of charge
* $4

---

* Context caching price
* Not available
* $0.07 (text / image / video)
  $1.00 / 1,000,000 tokens per hour (storage price)
{% /table %}
{% /tab %}
{% /tabs %}`).join("\n");

function registryModels(ids: string[]) {
  return { models: Object.fromEntries(ids.map(id => [id, { id, cost: { input: 1, output: 2, cache_read: 0.2 } }])) };
}
const registry = JSON.stringify({
  openai: registryModels(["gpt-5.4", "gpt-5.6-sol", "gpt-6.1-test"]),
  deepseek: registryModels(["deepseek-chat", "deepseek-reasoner"]),
  google: registryModels(geminiModels),
  anthropic: registryModels(["claude-opus-4-5", "claude-haiku-4-5"]),
});

function routerEntry(id: string, prompt = "0.00000002", completion = "0.00000004") {
  return { id, name: id, pricing: { prompt, completion, input_cache_read: "0.00000001" } };
}
const routerData = { data: [
  ...Array.from({ length: 9 }, (_, index) => routerEntry(`openai/gpt-catalog-${index}`)),
  routerEntry("openai/gpt-5.4", "0.000001", "0.000002"),
  routerEntry("openai/gpt-5.6-sol"),
  routerEntry("google/gemma-4-e2b-it"),
  routerEntry("qwen/qwen-2.5-72b-instruct"),
  routerEntry("google/gemma-4-e2b-it:free"),
  routerEntry("google/gemma-4-31b-it", "0", "0"),
  routerEntry("microsoft/phi-4", "0.000501", "0.000001"),
] };
const openrouter = JSON.stringify(routerData);

const documents: Record<PricingProvider, string> = { openai, deepseek, anthropic, gemini, registry, openrouter };
function providerForUrl(input: RequestInfo | URL): PricingProvider {
  const host = new URL(String(input)).hostname;
  if (host.endsWith("openai.com")) return "openai";
  if (host.endsWith("deepseek.com")) return "deepseek";
  if (host.endsWith("claude.com") || host.endsWith("anthropic.com")) return "anthropic";
  if (host.endsWith("google.dev") || host.endsWith("google.com")) return "gemini";
  if (host === "openrouter.ai") return "openrouter";
  assert.equal(host, "models.dev");
  return "registry";
}

function storeFixture(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "betterme-pricing-"));
  const file = path.join(directory, "db", "model-pricing.sqlite");
  const store = new SqlitePricingStore(file);
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { store, file, directory };
}

test("initializes three seed tables with private permissions and rejects linked databases", t => {
  const { store, file, directory } = storeFixture(t);
  const snapshot = store.snapshot();
  assert.equal(snapshot.rates.length, BUILT_IN_PRICING_SEED.length);
  assert.ok(snapshot.rates.every(rate => rate.sourceTier === "seed"));
  assert.equal(snapshot.aliases?.length, BUILT_IN_PRICING_ALIASES.length);
  assert.deepEqual(Object.keys(snapshot.sources ?? {}).sort(), [...PRICING_PROVIDERS].sort());
  assert.ok(Object.values(snapshot.sources ?? {}).every(source => source.status === "pending"));
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  const linked = path.join(directory, "linked.sqlite");
  fs.symlinkSync(file, linked);
  assert.throws(() => new SqlitePricingStore(linked), /unsafe_pricing_store/);
  fs.symlinkSync(file, path.join(directory, "unsafe.sqlite-wal"));
  assert.throws(() => new SqlitePricingStore(path.join(directory, "unsafe.sqlite")), /unsafe_pricing_store/);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
    assert.equal(db.prepare("SELECT count(*) AS count FROM pricing_model_aliases").get()?.count, BUILT_IN_PRICING_ALIASES.length);
  } finally {
    db.close();
  }
});

test("official provider fixtures and registry populate SQLite with standard rates", async t => {
  const { store, file } = storeFixture(t);
  const service = new PricingSyncService(store, {
    fetchFn: async input => new Response(documents[providerForUrl(input)], { headers: { etag: '"v1"' } }),
  });
  const snapshot = await service.refresh();
  for (const provider of PRICING_PROVIDERS) assert.equal(snapshot.sources?.[provider]?.status, "ok", provider);
  const byId = (id: string) => snapshot.rates.find(model => model.id === id);
  assert.equal(byId("gpt-5.4")?.sourceTier, "official");
  assert.equal(byId("gpt-5.4")?.inputPerMillionUsd, 3);
  assert.equal(byId("gpt-5.6-sol")?.outputPerMillionUsd, 20);
  assert.equal(byId("o3")?.outputPerMillionUsd, 8);
  assert.equal(byId("o3-pro")?.outputPerMillionUsd, 80);
  assert.equal(byId("deepseek-flash")?.inputPerMillionUsd, 0.30);
  assert.equal(byId("deepseek-v4-pro")?.cachedInputPerMillionUsd, 0.044);
  assert.equal(byId("gemini-3.1-pro")?.inputPerMillionUsd, 0.56);
  assert.equal(byId("gemini-3.1-pro")?.cachedInputPerMillionUsd, 0.07);
  assert.equal(byId("claude-sonnet-4-5")?.cachedInputPerMillionUsd, 0.30);
  assert.equal(byId("claude-3-5-haiku")?.outputPerMillionUsd, 4);
  assert.equal(byId("gpt-6.1-test")?.sourceTier, "registry");
  service.close();
  const reopened = new SqlitePricingStore(file);
  try { assert.deepEqual(reopened.snapshot(), snapshot); } finally { reopened.close(); }
});

test("Gemini also accepts Markdown and HTML tables and excludes paid batch rates", () => {
  const markdown = `
### Standard prices
| Model | Input | Output | Context caching |
| --- | --- | --- | --- |
| gemini-3.1-pro | $2 | $12 | $0.20 |
| gemini-3.1-flash-lite | $0.25 | $1.50 | $0.025 |
### Batch
| Model | Input | Output |
| --- | --- | --- |
| gemini-3.9-pro | $1 | $2 |
<h2>Gemini 2.5 Flash</h2>
<table><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr>
<tr><td>Input price</td><td>Free</td><td>$0.30</td></tr>
<tr><td>Output price</td><td>Free</td><td>$2.50</td></tr>
<tr><td>Context caching price</td><td>Not available</td><td>$0.03<br>$1 per hour (storage price)</td></tr></table>`;
  const rates = parseGeminiPricing(markdown);
  assert.deepEqual(rates.map(rate => rate.id), geminiModels);
  assert.equal(rates[2]?.cachedInputPerMillionUsd, 0.03);
});

test("conditional 304 updates confirmation time without rewriting price or override rows", async t => {
  const { store } = storeFixture(t);
  let time = new Date("2026-11-24T08:00:00Z");
  let calls = 0;
  const lastModified = "Tue, 24 Nov 2026 07:00:00 GMT";
  const service = new PricingSyncService(store, { now: () => time, fetchFn: async (_input, init) => {
    if (++calls === 1) return new Response(openai, { headers: { etag: '"v1"', "Last-Modified": lastModified } });
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("If-None-Match"), '"v1"');
    assert.equal(headers.get("If-Modified-Since"), lastModified);
    return new Response(null, { status: 304 });
  } });
  const options = { providers: ["openai"], force: true };
  await service.refresh(options);
  store.setUserOverride({ id: "gpt-5.6-sol", provider: "openai", inputPerMillionUsd: 7, outputPerMillionUsd: 9 });
  const before = service.snapshot();
  time = new Date("2026-11-24T09:00:00Z");
  const after = await service.refresh(options);
  assert.equal(calls, 2);
  assert.equal(after.sources?.openai?.lastSuccessAt, time.toISOString());
  assert.deepEqual(after.rates, before.rates.map(model =>
    model.sourceTier === "official" ? { ...model, fetchedAt: time.toISOString() } : model));
});

test("network, HTTP and parse failures preserve prices and mark cached usage", async t => {
  const { store } = storeFixture(t);
  let response = 0;
  const service = new PricingSyncService(store, { fetchFn: async () => {
    if (response === 1) throw new Error("private-proxy-user:secret");
    if (response === 2) return new Response("", { status: 500 });
    if (response === 3) return new Response("<html>Verify you are human</html>");
    if (response === 4) return new Response(openai.replace("$3 |", "$501 |"));
    return new Response(openai, { headers: { etag: '"v1"' } });
  } });
  const options = { providers: ["openai"], force: true };
  const before = await service.refresh(options);
  for (const code of ["network_error", "http_error", "parse_failed", "parse_failed"]) {
    response++;
    const after = await service.refresh(options);
    assert.deepEqual(after.rates, before.rates);
    const source = after.sources?.openai;
    assert.equal(source?.status, "failed");
    assert.equal(source.lastErrorCode, code);
    assert.ok(source.lastErrorMessage);
    assert.doesNotMatch(source.lastErrorMessage, /secret/);
    assert.equal(source.lastSuccessAt, before.sources?.openai?.lastSuccessAt);
    assert.equal(source.modelsParsed, before.sources?.openai?.modelsParsed);
    assert.equal(store.getSyncSource("openai")?.etag, '"v1"');
    const summary = summarizeUsageCost([{ label: "gpt-5.4", inputTokens: 1_000_000 }], undefined, after);
    assert.equal(summary.freshness, "cached_fallback");
    assert.equal(summary.apiCostUsd, 3);
    assert.deepEqual(summary.failedProviders, ["openai"]);
  }
});

test("override and recent official precedence survives refresh, with atomic rollback on invalid SQL input", t => {
  const { store } = storeFixture(t);
  const provider = "openai" as const;
  const sourceUrl = "https://openai.com";
  const fetchedAt = "2026-11-24T08:00:00Z";
  const official = { provider, id: "gpt-5.4", inputPerMillionUsd: 8, outputPerMillionUsd: 10 };
  const override = { ...official, id: "gpt-5.6-sol", inputPerMillionUsd: 9 };
  store.setUserOverride(override);
  store.applyProviderSyncSuccess("openai", { rates: [official, { ...official, id: override.id }], sourceUrl, fetchedAt, sourceTier: "official" });
  store.applyProviderSyncSuccess("registry", { rates: [{ ...official, inputPerMillionUsd: 1 }], sourceUrl, fetchedAt, sourceTier: "registry" });
  const before = store.snapshot();
  assert.equal(before.rates.find(rate => rate.id === official.id)?.inputPerMillionUsd, 8);
  assert.equal(before.rates.find(rate => rate.id === override.id)?.sourceTier, "user_override");
  assert.throws(() => store.applyProviderSyncSuccess("openai", {
    rates: [{ ...official, inputPerMillionUsd: 20 }, { ...official, id: "gpt-test", outputPerMillionUsd: -1 }],
    sourceUrl, fetchedAt, sourceTier: "official",
  }));
  assert.deepEqual(store.snapshot(), before);
  store.deleteUserOverride(provider, override.id);
  assert.equal(store.snapshot().rates.some(rate => rate.id === override.id), false);
  store.applyProviderSyncSuccess("registry", {
    rates: [{ ...official, inputPerMillionUsd: 1 }], sourceUrl,
    fetchedAt: "2026-12-02T08:00:00Z", sourceTier: "registry",
  });
  assert.equal(store.snapshot().rates.find(rate => rate.id === official.id)?.sourceTier, "registry");
});

test("refresh shares active providers, respects both cooldowns, and allows forced checks", async t => {
  const { store } = storeFixture(t);
  let calls = 0;
  let fail = false;
  let time = Date.parse("2026-11-24T08:00:00Z");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const service = new PricingSyncService(store, { now: () => new Date(time), fetchFn: async () => {
    calls++;
    await gate;
    if (fail) throw new Error("offline");
    return new Response(openai);
  } });
  const providers = ["openai"];
  const first = service.refresh({ providers });
  const second = service.refresh({ providers, force: true });
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await first, await second);
  await service.refresh({ providers });
  assert.equal(calls, 1);
  fail = true;
  await service.refresh({ providers, force: true });
  assert.equal(calls, 2);
  time += 14_999;
  await service.refresh({ providers });
  assert.equal(calls, 2);
  time++;
  fail = false;
  await service.refresh({ providers });
  assert.equal(calls, 3);
});

test("usage history uses the current catalog and signals only missing exact metered rates", t => {
  const { store } = storeFixture(t);
  const unknown: string[] = [];
  const meter = new ModelUsageMeter({
    getPricingCatalog: () => store.snapshot(),
    onUnknownModel: label => unknown.push(label),
  });
  store.setUserOverride({ provider: "openai", id: "gpt-5.4", inputPerMillionUsd: 3, outputPerMillionUsd: 7, cachedInputPerMillionUsd: 1 });
  meter.begin("gpt-5.4", "model")({ ok: true, usage: { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 500_000 } });
  assert.equal(meter.snapshot().history?.at(-1)?.estimatedCostUsd, 9);
  meter.begin("gpt-5.6-sol", "chatgpt")({ ok: true, usage: { inputTokens: 1_000_000, outputTokens: 0 } });
  meter.begin("codex", "native")({ ok: true });
  meter.begin("local:llama3", "model")({ ok: true, usage: { inputTokens: 100, outputTokens: 10 } });
  assert.equal(meter.snapshot().history?.at(-1)?.estimatedCostUsd, 12);
  assert.deepEqual(unknown, ["gpt-5.6-sol"]);
  store.setUserOverride({ provider: "openai", id: "gpt-5.6-sol", inputPerMillionUsd: 4, outputPerMillionUsd: 7 });
  assert.equal(meter.snapshot().history?.at(-1)?.estimatedCostUsd, 13);
});

test("fetcher rejects external redirects and oversized streaming bodies", async () => {
  await assert.rejects(fetchProviderPricing("gemini", {
    fetchFn: async (_input, init) => {
      assert.equal(init?.redirect, "manual");
      assert.equal(init.credentials, "omit");
      return new Response(null, { status: 302, headers: { location: "https://example.com/pricing" } });
    },
  }), { code: "unsafe_url" });
  await assert.rejects(fetchProviderPricing("registry", {
    fetchFn: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(12 * 1024 * 1024 + 1)); controller.close(); },
    })),
  }), { code: "response_too_large" });
});

test("snapshot cache observes writes from another SQLite connection", t => {
  const { store, file } = storeFixture(t);
  const snapshot = store.snapshot();
  assert.equal(store.snapshot(), snapshot);
  const second = new SqlitePricingStore(file);
  try {
    second.setUserOverride({ provider: "custom", id: "my-model", inputPerMillionUsd: 1, outputPerMillionUsd: 2 });
    assert.equal(store.snapshot().rates.find(rate => rate.id === "my-model")?.sourceTier, "user_override");
  } finally {
    second.close();
  }
});

test("Agent Host pricing routes require bearer and owner credentials and keep fixture usage offline", async t => {
  const { file, directory, store } = storeFixture(t);
  store.close();
  const listen = t.mock.method(http.Server.prototype, "listen", function (this: http.Server) { return this; });
  let fetches = 0;
  let server: http.Server;
  try {
    server = createAgentServer({
      port: 0, host: "127.0.0.1", allowedOrigins: [], authToken: "pricing-fixture",
      checkpointer: new MemorySaver() as never, identityDirectory: path.join(directory, "accounts"),
      pricingDbPath: file, pricingFetchFn: async () => { fetches++; return new Response(openai); },
    });
  } finally {
    listen.mock.restore();
  }
  const handle = server.listeners("request")[0]!;
  let cookie: string | undefined;
  let ownerId: string | undefined;
  const call = async (route: string, method = "GET", input?: unknown, auth = true, session = cookie) => {
    const request = Object.assign(Readable.from(input === undefined ? [] : [Buffer.from(JSON.stringify(input))]), {
      method, url: "/api/v1/agent/" + route, socket: { remoteAddress: "127.0.0.1" },
      headers: {
        ...(auth && { authorization: "Bearer pricing-fixture" }),
        ...(session && { cookie: session }),
        ...(ownerId && { "x-betterme-owner": ownerId }),
      },
    });
    const headers = new Map<string, string>();
    let status = 0, body: any;
    await Reflect.apply(handle, server, [request, {
      setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
      writeHead: (code: number) => { status = code; },
      end: (text: string) => { body = JSON.parse(text); },
    }]);
    return { status, body, headers };
  };
  try {
    assert.equal((await call("pricing", "GET", undefined, false)).status, 401);
    assert.equal((await call("pricing")).status, 401);
    assert.equal((await call("pricing/refresh", "POST")).status, 401);
    assert.equal((await call("pricing/override", "PUT", {})).status, 401);
    const registration = await call("identity/register", "POST", {
      username: "pricing-fixture", password: "synthetic-only-password-2026", displayName: "Pricing fixture",
    });
    assert.equal(registration.status, 200, JSON.stringify(registration.body));
    cookie = registration.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    ownerId = registration.body.principal.id;
    const usage = await call("usage");
    assert.equal(usage.status, 200);
    assert.equal(usage.body.ownerId, registration.body.principal.id);
    assert.equal(usage.body.pricing.sources.openai.status, "pending");
    assert.equal(fetches, 0);
    assert.equal((await call("pricing/refresh", "POST", { providers: ["unknown"] })).status, 400);
    const refresh = await call("pricing/refresh", "POST", { providers: ["openai"], force: true });
    assert.equal(refresh.status, 200);
    assert.equal(refresh.body.pricing.sources.openai.status, "ok");
    assert.equal(fetches, 1);
    assert.equal((await call("pricing/override", "PUT", {
      provider: "custom", modelId: "My-Model", inputPerMillionUsd: -1, outputPerMillionUsd: 2,
    })).status, 400);
    const override = await call("pricing/override", "PUT", {
      provider: "custom", modelId: "My-Model", inputPerMillionUsd: 1, outputPerMillionUsd: 2, notes: "Fixture rate",
    });
    assert.equal(override.status, 200);
    assert.equal(override.body.pricing.rates.find((rate: { id: string }) => rate.id === "my-model")?.sourceTier, "user_override");
    assert.deepEqual((await call("pricing")).body, override.body);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => {
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
      else resolve();
    }));
  }
});

test("live HTTPS pricing inflates gzip and limits the decoded response", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pricing-gzip-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const networkSettingsPath = path.join(directory, "network-settings.json");
  fs.writeFileSync(networkSettingsPath, JSON.stringify({ mode: "direct" }));
  let payload = gzipSync(openai);
  t.mock.method(https, "get", (_url: URL, options: https.RequestOptions, receive: (response: unknown) => void) => {
    const reqHeaders = options.headers as Record<string, string | string[] | undefined> | undefined;
    assert.equal(reqHeaders?.["accept-encoding"], "gzip, deflate, br");
    assert.equal(reqHeaders?.["user-agent"], "BetterMe-AgentHost/1.0");
    const response = Object.assign(Readable.from([payload]), {
      statusCode: 200,
      headers: { "content-encoding": "gzip", "content-length": String(payload.length) },
    });
    queueMicrotask(() => receive(response));
    return new EventEmitter();
  });

  const result = await fetchProviderPricing("openai", { networkSettingsPath });
  assert.equal(result.kind, "prices");
  payload = gzipSync(registry + " ".repeat(6 * 1024 * 1024));
  assert.equal((await fetchProviderPricing("registry", { networkSettingsPath })).kind, "prices");
  payload = gzipSync(Buffer.alloc(2 * 1024 * 1024 + 1));
  await assert.rejects(fetchProviderPricing("openai", { networkSettingsPath }), { code: "response_too_large" });
});

test("OpenRouter collects paid rates and enforces the catalog sanity gate", () => {
  const rates = parseOpenRouterPricing(routerData);
  const gemma = rates.find(rate => rate.id === "gemma-4-e2b");
  assert.deepEqual(gemma, {
    id: "gemma-4-e2b", provider: "open-weights", inputPerMillionUsd: 0.02, outputPerMillionUsd: 0.04,
    cachedInputPerMillionUsd: 0.01, displayName: "google/gemma-4-e2b-it",
  });
  assert.equal(rates.find(rate => rate.id === "qwen-2.5-72b")?.provider, "open-weights");
  assert.equal(rates.find(rate => rate.id === "gpt-5.4")?.provider, "openai");
  assert.ok(!rates.some(rate => /free|31b|phi-4/.test(rate.id)));
  assert.throws(() => parseOpenRouterPricing({ data: routerData.data.slice(0, 9) }), /pricing_parse_sanity_gate/);
});

test("models.dev prefers direct hosts before aggregators for canonical open-weight rates", () => {
  const rates = parseModelsDevRegistry({
    ...JSON.parse(registry),
    google: registryModels([...geminiModels, "gemma-4-e2b-it"]),
    "amazon-bedrock": registryModels(["qwen.qwen3-14b-v1:0"]),
    deepinfra: registryModels(["meta-llama/Llama-3.3-70B-Instruct", "deepseek-ai/DeepSeek-R1-Distill-Llama-8B"]),
    "fireworks-ai": registryModels(["accounts/fireworks/models/qwen2p5-32b-instruct"]),
    together: {
      ...registryModels([]),
      models: {
        mistral: { id: "mistralai/Mistral-Small-24B-Instruct", cost: { input: 0, output: 0.24 } },
        qwen: { id: "qwen/qwen3-14b", cost: { input: 2, output: 3 } },
      },
    },
  }).filter(rate => rate.provider === "open-weights");
  assert.deepEqual(rates.map(rate => rate.id), ["gemma-4-e2b", "qwen-3-14b", "llama-3.3-70b", "deepseek-r1-8b", "mistral-small-24b", "qwen-2.5-32b"]);
  assert.equal(rates[1]?.inputPerMillionUsd, 1);
});

test("OpenRouter sync preserves official rates for seven days and never replaces overrides", async t => {
  const { store } = storeFixture(t);
  let now = new Date("2026-11-24T00:00:00Z");
  let unchanged = false;
  const service = new PricingSyncService(store, {
    now: () => now,
    fetchFn: async input => unchanged ? new Response(null, { status: 304 }) : new Response(documents[providerForUrl(input)], { headers: { etag: '"v1"' } }),
  });
  await service.refresh({ providers: ["openai"] });
  store.setUserOverride({ id: "gpt-5.6-sol", provider: "openai", inputPerMillionUsd: 7, outputPerMillionUsd: 9 });
  const current = () => service.snapshot().rates;
  const refresh = () => service.refresh({ providers: ["openrouter"], force: true });
  await refresh();
  assert.equal(current().find(rate => rate.id === "gpt-5.4")?.sourceTier, "official");
  assert.equal(current().find(rate => rate.id === "gemma-4-e2b")?.sourceTier, "registry");
  now = new Date("2026-12-02T00:00:00Z");
  await refresh();
  assert.equal(current().find(rate => rate.id === "gpt-5.4")?.inputPerMillionUsd, 1);
  assert.equal(current().find(rate => rate.id === "gpt-5.6-sol")?.inputPerMillionUsd, 7);
  unchanged = true;
  now = new Date("2026-12-03T00:00:00Z");
  await refresh();
  assert.equal(current().find(rate => rate.id === "gemma-4-e2b")?.fetchedAt, now.toISOString());
});

test("local open-weight usage refreshes both registries and honors their cooldowns", async t => {
  const { store } = storeFixture(t);
  const calls: PricingProvider[] = [];
  const service = new PricingSyncService(store, {
    fetchFn: async input => {
      const provider = providerForUrl(input);
      calls.push(provider);
      return new Response(documents[provider]);
    },
  });
  service.ensureFreshForModels(["gemma4:e2b-it-qat", "unlisted:cloud"]);
  assert.deepEqual(calls.sort(), ["openrouter", "registry"]);
  await service.refresh({ providers: ["openrouter", "registry"] });
  service.ensureFreshForModels(["gemma4:e2b-it-qat"]);
  assert.equal(calls.length, 2);
  assert.equal(service.snapshot().sources?.openrouter?.status, "ok");
});
