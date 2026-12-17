import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { ToolError, type TrustedToolContext } from "@better-me/opportunities";
import { EmployerSignalCapabilitiesSchema, EmployerSignalSearchResultSchema } from "@better-me/source-adapters/browser-contracts";
import { SourceTransportError } from "@better-me/source-adapters";
import { createJobApplication, type JobApplicationOptions } from "../src/application.ts";
import { parseJobServiceArgs } from "../src/cli.ts";
import { createEmployerSignalGate } from "../src/employer-signals.ts";
import { createJobHttpServer } from "../src/http.ts";
import { LocalJobServiceError, startLocalJobService, validateJobServiceConfig, type JobServiceConfig } from "../src/lifecycle.ts";
import { openJobRepository } from "../src/repository.ts";
import { jobServiceRuntimeDefaults, localEmployerSignals } from "../src/runtime-defaults.ts";

const origin = "http://127.0.0.1:63713";
const token = "synthetic-employer-signal-http-test-token";
const headers = { Origin: origin, Authorization: "Bearer " + token, "Content-Type": "application/json" };
const input = { query: "Turku optics consortium", consent: true };
const path = "/api/v1/companies/employer-signals";
const tool = "companies.employer-signals";
const observedAt = "2026-05-09T11:26:00.000Z";
const noNetwork = { request: async (): Promise<never> => { throw new Error("Unplanned network request"); } };
const context = (allowedEffects: TrustedToolContext["allowedEffects"]): TrustedToolContext => ({
  requestId: "synthetic-signals", signal: new AbortController().signal, actorScope: "synthetic",
  budget: { bytes: 100_000, requests: 8, timeoutMs: 5000 }, allowedEffects,
});

async function fixture(options: Omit<JobApplicationOptions, "repository">,
  run: (app: ReturnType<typeof createJobApplication>, config: JobApplicationOptions) => Promise<void>) {
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const config = { repository: repo, backgroundEnrichment: false, now: () => observedAt, transport: noNetwork, ...options };
  const app = createJobApplication(config);
  try {
    const before = await repo.backup();
    await run(app, config);
    assert.deepEqual(await repo.backup(), before);
  } finally { await app.shutdown(); repo.close(); }
}

async function capability(app: ReturnType<typeof createJobApplication>) {
  const cap = await app.registry.execute("companies.employer-signal-capabilities", {}, context(["read-index"]));
  assert.ok(cap.ok);
  return EmployerSignalCapabilitiesSchema.parse(cap.value);
}

test("standalone service is disabled with no host provider and enforces read vs external effects", async () => fixture({}, async app => {
  const { provider, revision } = await capability(app);
  assert.equal(provider, null);
  const denied = await app.registry.execute(tool, { ...input, revision }, context(["read-index"]));
  assert.ok(!denied.ok);
  assert.equal(denied.error.code, "not-authorized");
  const disabled = await app.registry.execute(tool, { ...input, revision }, context(["external-read"]));
  assert.ok(!disabled.ok);
  assert.equal(disabled.error.code, "unsupported-capability");
}));

test("an installed provider takes priority and receives only the query and host policy, never a user-selected URL", async () => {
  let calls = 0;
  await fixture({ employerSignals: "bing-rss", careerWebSearchProvider: {
    metadata: { providerId: "host-installed", label: "Synthetic directory" },
    search: async params => {
      calls++;
      assert.equal(params.query, input.query);
      assert.ok(!("revision" in params));
      assert.equal(params.companyName, "");
      assert.equal(params.limit, 8);
      assert.deepEqual(params.source.endpointPolicy.allowedHosts, []);
      assert.equal(params.transport, noNetwork);
      assert.equal(params.context.observedAt, observedAt);
      return { results: [
        { url: "https://observer.example.org/company", title: "Synthetic group", snippet: "New optics facility", evidenceUrl: "https://private.example.org" },
        { url: "https://observer.example.org/company?utm_source=ignored", title: "Duplicate" },
        { url: "https://private.example.org/docs?session=private", title: "Sensitive" },
      ], partial: false };
    },
  } }, async app => {
    const http = createJobHttpServer({ registry: app.registry, token, allowedOrigins: [origin], port: 0 });
    try {
      const url = (await http.listen()).url + path;
      const post = (body: unknown) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      assert.equal((await fetch(url)).status, 401);
      assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://foreign.example.org" } })).status, 403);
      const response = await fetch(url, { headers });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const { provider, revision } = EmployerSignalCapabilitiesSchema.parse((await response.json()).value);
      assert.equal(provider, "Synthetic directory");
      const request = { ...input, revision };
      for (const body of [input, { ...input, revision: "" }, { ...input, revision: "invalid" }, { query: input.query, revision },
        { ...request, consent: false }, { ...request, provider: "other" }, { ...request, query: "person@example.org" },
        { ...request, endpoint: "https://example.org" }, { ...request, resume: "private" }]) {
        const invalid = await post(body);
        assert.equal(invalid.status, 400);
        assert.equal((await invalid.json()).error.code, "invalid-input");
      }
      assert.equal((await post({ ...input, query: "synthetic".repeat(400) })).status, 413);
      assert.equal(calls, 0);
      const result = await post(request);
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("cache-control"), "no-store");
      const body = await result.json();
      assert.deepEqual(EmployerSignalSearchResultSchema.parse(body.value), {
        provider: "Synthetic directory", observedAt, partial: false,
        results: [{ url: "https://observer.example.org/company", title: "Synthetic group", snippet: "New optics facility" }],
      });
      assert.doesNotMatch(JSON.stringify(body), /private|authorization|session=|utm_source/);
      assert.equal(calls, 1);
    } finally { await http.close(); }
  });
});

test("consent expires on application restart and target replacement, even when URL, token and display name remain unchanged", async () => {
  let attempts = 0;
  const installed = { search: async () => { attempts++; return { results: [], partial: false }; } };
  const host = { careerWebSearchProvider: installed };
  await fixture(host, async prior => {
    const previous = await capability(prior);
    await fixture(host, async (app, config) => {
      const http = createJobHttpServer({ registry: app.registry, token, allowedOrigins: [origin], port: 0 });
      try {
        const url = (await http.listen()).url + path;
        const get = async () => EmployerSignalCapabilitiesSchema.parse((await (await fetch(url, { headers })).json()).value);
        const post = (revision: string) => fetch(url, { method: "POST", headers, body: JSON.stringify({ ...input, revision }) });
        const current = await get();
        assert.deepEqual(await get(), current);
        assert.equal(previous.provider, current.provider);
        assert.notEqual(previous.revision, current.revision);
        assert.equal((await post(previous.revision)).status, 409);
        config.careerWebSearchProvider = { ...installed };
        for (let i = 0; i < 6; i++) {
          const stale = await post(current.revision);
          assert.equal(stale.status, 409);
          assert.equal((await stale.json()).error.code, "stale-version");
        }
        assert.equal(attempts, 0);
        const replacement = await get();
        assert.equal(current.provider, replacement.provider);
        assert.notEqual(current.revision, replacement.revision);
        assert.equal((await post(replacement.revision)).status, 200);
        assert.equal(attempts, 1);
      } finally { await http.close(); }
    });
  });
});

test("a failed host search cannot dispatch another provider, expose details or turn into an empty response", async () => {
  let queries = 0, attempts = 0;
  await fixture({ employerSignals: "bing-rss", transport: { request: async () => { queries++; throw new Error("Network"); } },
    careerWebSearchProvider: { search: async () => { attempts++; throw new ToolError("needs-human-verification"); } } }, async app => {
    const { revision } = await capability(app);
    for (const query of ["Turku optics", "other region"]) {
      const result = await app.registry.execute(tool, { ...input, query, revision }, context(["external-read"]));
      assert.ok(!result.ok);
      assert.equal(result.error.code, "needs-human-verification");
    }
    assert.equal(attempts, 1);
    assert.equal(queries, 0);
  });
});

test("the host shares one pending operation, six queries per minute and upstream retry-after across tabs", async () => {
  let now = 0;
  const gate = createEmployerSignalGate(() => now);
  const limited = (e: unknown) => e instanceof ToolError && e.code === "rate-limited";
  let reads = 0;
  const read = async () => ++reads;
  const first = gate(read);
  await assert.rejects(gate(read), limited);
  await first;
  for (let i = 1; i < 6; i++) await gate(read);
  await assert.rejects(gate(read), limited);
  assert.equal(reads, 6);
  now += 60_000;
  await assert.rejects(gate(async () => { throw new SourceTransportError("rate-limited", 429, 300); }), limited);
  now += 80_000;
  await assert.rejects(gate(read), limited);
  now += 220_000;
  assert.equal(await gate(read), 7);
});

test("CLI and container defaults stay off. Only local entry points select the interactive provider", () => {
  const directory = join(tmpdir(), "test-synthetic-unused");
  const args = ["--origin", origin, "--data-dir", directory];
  const off = parseJobServiceArgs(args), on = parseJobServiceArgs([...args, "--employer-signals", "bing-rss"]);
  assert.ok(!off.help && !on.help);
  assert.equal(off.config.employerSignals, undefined);
  assert.equal(on.config.employerSignals, "bing-rss");
  assert.equal(on.config.careerSearch, undefined);
  assert.ok(!("employerSignals" in jobServiceRuntimeDefaults(directory, {})));
  assert.equal(localEmployerSignals({}), "bing-rss");
  assert.equal(localEmployerSignals({ BETTER_ME_EMPLOYER_SIGNALS: "off" }), undefined);
  assert.equal(localEmployerSignals({ BETTER_ME_EMPLOYER_SIGNALS: "bogus" }), undefined);
  assert.throws(() => parseJobServiceArgs([...args, "--employer-signals", "https://other.example.org"]), LocalJobServiceError);
  assert.throws(() => validateJobServiceConfig({ ...off.config, employerSignals: "arbitrary" } as unknown as JobServiceConfig), LocalJobServiceError);
});

test("worker startup exposes interactive search only on the dedicated route without enabling legacy career search", async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "betterme-employer-signals-"));
  let service: Awaited<ReturnType<typeof startLocalJobService>> | undefined;
  try {
    service = await startLocalJobService({ dataDirectory, port: 0, allowedOrigins: [origin], employerSignals: "bing-rss" });
    const auth = { ...headers, Authorization: "Bearer " + (await readFile(service.tokenPath, "utf8")).trim() };
    const cap = await fetch(service.url + path, { headers: auth });
    const value = EmployerSignalCapabilitiesSchema.parse((await cap.json()).value);
    assert.equal(value.provider, "Bing 网页与资讯");
    const again = await fetch(service.url + path, { headers: auth });
    assert.deepEqual((await again.json()).value, value);
    const old = await fetch(service.url + "/api/v1/companies/discovery-capabilities", { headers: auth });
    assert.deepEqual((await old.json()).value.webSearch, { configured: false });
  } finally {
    await service?.close();
    await rm(dataDirectory, { force: true, recursive: true });
  }
});
