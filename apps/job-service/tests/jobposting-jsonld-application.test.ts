import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SourceTransportError, type SourceTransport } from "@better-me/source-adapters";
import { SourceDefinitionSchema, type ToolResult, type TrustedToolContext } from "@better-me/opportunities";
import { createJobApplication } from "../src/application.js";
import { createJobHttpServer } from "../src/http.js";
import { openJobRepository } from "../src/repository.js";

const at = "2026-10-19T00:00:00.000Z", origin = "https://careers.synthetic.example";
const source = SourceDefinitionSchema.parse({ sourceId: "synthetic-structured", name: "Synthetic structured source", adapterId: "jobposting-jsonld", adapterVersion: "1",
  capabilities: ["list-jobs"], runtime: ["local-service"], entityType: "job-posting", enabled: true, status: "active", remoteFilters: [], entryUrl: `${origin}/sitemap.xml`,
  options: { companyName: "Synthetic Source Company", enumerationKind: "sitemap-urlset", enumerationUrls: [`${origin}/sitemap.xml`], postingPathPrefixes: ["/jobs/"], pageSize: 1 },
  endpointPolicy: { allowedHosts: ["careers.synthetic.example"], allowedPathPrefixes: ["/sitemap.xml", "/jobs/"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "Synthetic source provenance", usage: "unknown", requiresAttribution: true }, refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 2, maxPages: 2, requestsPerMinute: 30 } });
function context(key?: string): TrustedToolContext { return { requestId: `synthetic-jsonld-${key ?? "read"}`, actorScope: "local-owner", allowedEffects: ["read-index", "local-write", "external-read"], signal: new AbortController().signal,
  budget: { requests: 20, bytes: 4_000_000, timeoutMs: 10_000 }, ...(key ? { idempotencyKey: key } : {}) }; }
function value(result: ToolResult): any { assert.equal(result.ok, true, JSON.stringify(result)); if (!result.ok) throw new Error(result.error.code); return result.value; }
function document(id: string, company = true) {
  const record = { "@context": "https://schema.org", "@type": "JobPosting", identifier: { "@type": "PropertyValue", value: id }, url: `${origin}/jobs/${id}`,
    title: `Synthetic ${id === "one" ? "C#" : "C++"} Engineer`, description: `<p>Build ${id === "one" ? "C#" : "C++"} systems with source evidence.</p>`,
    ...(company ? { hiringOrganization: { name: "Synthetic Employer" } } : {}), datePosted: "2026-09-13", employmentType: ["FULL_TIME"],
    jobLocation: { "@type": "Place", address: { addressCountry: "China", addressRegion: "Shanghai", addressLocality: "Shanghai", streetAddress: "Synthetic source street" }, geo: { latitude: 31.22222, longitude: 121.45806 } } };
  return `<html><script type="application/ld+json">${JSON.stringify(record)}</script></html>`;
}

test("the installed JSON-LD adapter flows through register, preview, sync, SQLite, HTTP query and source detail", async () => {
  const repository = openJobRepository(":memory:", { now: () => at }); const calls: string[] = [];
  const application = createJobApplication({ repository, now: () => at, transport: { request: async ({ url }) => {
    calls.push(url); return { url, status: 200, headers: {}, text: url.endsWith("sitemap.xml")
      ? `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/jobs/one</loc></url><url><loc>${origin}/jobs/two</loc></url></urlset>`
      : document(url.endsWith("one") ? "one" : "two") };
  } } });
  const http = createJobHttpServer({ registry: application.registry, token: "synthetic-jsonld-http-token-123456789", allowedOrigins: ["http://localhost:5173"], port: 0 });
  const { url } = await http.listen();
  try {
    const installed = value(await application.registry.execute("sources.list", {}, context()));
    assert.ok(installed.adapters.some((adapter: any) => adapter.adapterId === "jobposting-jsonld"));
    value(await application.registry.execute("sources.register", { source, expectedRevision: 0 }, context("register")));
    const discovery = value(await application.registry.execute("companies.discover-careers", { request: { companyName: "Synthetic Source Company" } }, context()));
    assert.equal(calls.length, 0); assert.equal(discovery.matchedSources[0].sourceId, source.sourceId);
    const before = await repository.backup();
    const query = { sourceId: source.sourceId, scope: { roles: ["C#"], regions: ["Shanghai"], companyNames: [], countryCodes: ["CN"] } };
    const preview = value(await application.registry.execute("sources.preview", query, context()));
    assert.equal(preview.localMatchedRecords, 1); assert.deepEqual(await repository.backup(), before);
    const synced = value(await application.registry.execute("sources.sync", query, context("sync")));
    assert.equal(synced.run.status, "completed"); assert.equal(synced.run.summary.records, 2);
    const count = calls.length;
    const replay = value(await application.registry.execute("sources.sync", query, context("sync")));
    assert.equal(replay.run.runId, synced.run.runId); assert.equal(calls.length, count);
    const snapshot = await repository.readSnapshot(); assert.equal(snapshot.jobs.length, 1); assert.equal(snapshot.locations[0]!.coordinates, undefined);
    assert.deepEqual(snapshot.companies[0]!.names, ["Synthetic Employer"]);
    assert.equal(snapshot.jobs[0]!.employmentType, "unknown"); assert.equal(snapshot.jobs[0]!.status, "unknown");
    const detail = value(await application.registry.execute("jobs.read-detail", { jobId: snapshot.jobs[0]!.id }, context()));
    assert.equal(detail.sources[0].attribution.label, "Synthetic source provenance");
    assert.equal(detail.listings[0].canonicalUrl, `${origin}/jobs/one`); assert.match(detail.job.description, /C#/);
    assert.equal(detail.observations[0].sourcePublishedAt, undefined); assert.equal(detail.observations[0].sourcePublishedRaw, "2026-09-13");
    assert.equal(detail.snapshots[0].completeness, "detail");
    const response = await fetch(`${url}/api/v1/jobs/search`, { method: "POST", headers: { Authorization: "Bearer synthetic-jsonld-http-token-123456789", "Content-Type": "application/json" },
      body: JSON.stringify({ search: { text: "C#" }, market: "domestic", includeUnknownLocations: false, workCountryCodes: ["CN"], workRegionGroups: [["Shanghai"]], mapCityReferences: true }) });
    const result = value(await response.json() as ToolResult); assert.equal(response.status, 200); assert.equal(result.totalJobs, 1); assert.equal(result.mappedJobs, 0);
    assert.equal(result.mapReferenceCoverage.cityReferenceJobs, 1); assert.equal(result.items[0].distance, undefined);
    assert.equal(result.items[0].sources[0].sourceId, source.sourceId);
  } finally { await http.close(); await application.shutdown(); repository.close(); }
});

test("a historical SQLite file resumes capped manifest scans across restarts, retries timeout once and preserves jobs after a manifest change", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-jsonld-continuation-"));
  const path = join(directory, "jobs.sqlite");
  let repository = openJobRepository(path, { now: () => at });
  const calls: string[] = [];
  let ids = ["one", "two", "three", "four"];
  let timeout = false;
  const transport: SourceTransport = { async request({ url }) {
    const id = url.split("/").at(-1)!;
    calls.push(id);
    if (id === "two" && timeout) throw new SourceTransportError("timeout");
    return { url, status: 200, headers: {}, text: id === "sitemap.xml"
      ? `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${ids.map(id => `<url><loc>${origin}/jobs/${id}</loc></url>`).join("")}</urlset>`
      : document(id, id !== "three") };
  } };
  let application = createJobApplication({ repository, now: () => at, transport });
  async function reopen() {
    await application.shutdown();
    repository.close();
    repository = openJobRepository(path, { now: () => at });
    application = createJobApplication({ repository, now: () => at, transport });
  }
  const sync = async (key: string, roles: string[] = [], actorScope = "local-owner") => {
    calls.length = 0;
    return value(await application.registry.execute("sources.sync", {
      sourceId: source.sourceId, maxPages: 1, scope: { roles, regions: [], companyNames: [] },
    }, { ...context(key), actorScope }));
  };
  try {
    value(await application.registry.execute("sources.register", { source, expectedRevision: 0 }, context("register-resume")));
    const before = await repository.backup();
    // Simulate an existing installation whose v7 metadata predates the continuation entry.
    await reopen();
    const legacy = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal((legacy.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 8);
      assert.deepEqual(legacy.prepare("SELECT key FROM metadata WHERE key GLOB 'source-continuation:*'").all(), []);
    } finally { legacy.close(); }
    assert.deepEqual(await repository.backup(), before);

    assert.equal((await sync("first")).run.status, "partial");
    assert.deepEqual(calls, ["sitemap.xml", "one"]);
    await reopen();
    await sync("other-scope", ["C#"]);
    assert.deepEqual(calls, ["sitemap.xml", "one"]);
    await sync("other-actor", [], "other-owner");
    assert.deepEqual(calls, ["sitemap.xml", "one"]);

    timeout = true;
    const partial = await sync("timeout");
    assert.equal(partial.run.status, "partial");
    assert.deepEqual(calls, ["sitemap.xml", "two"]);
    await reopen();
    await sync("retry");
    assert.deepEqual(calls, ["sitemap.xml", "two"]);
    await reopen();
    assert.equal((await sync("lead")).run.summary.leads, 1);
    assert.deepEqual(calls, ["sitemap.xml", "three"]);
    await reopen();
    assert.equal((await sync("tail")).run.status, "partial");
    assert.deepEqual(calls, ["sitemap.xml", "four"]);

    timeout = false;
    await sync("new-cycle");
    assert.deepEqual(calls, ["sitemap.xml", "one"]);
    ids = ["five", "two"];
    const changed = await sync("manifest-changed");
    assert.ok(changed.warnings.includes("source-manifest-changed"));
    assert.deepEqual(calls, ["sitemap.xml", "sitemap.xml", "five"]);
    const snapshot = await repository.readSnapshot();
    assert.deepEqual(snapshot.listings.map(item => item.sourceRecordId).sort(), ["five", "four", "one"]);
    assert.ok(snapshot.jobs.every(job => job.status !== "closed"));

    value(await application.registry.execute("sources.register", {
      source: { ...source, options: { ...source.options, pageSize: 2 } }, expectedRevision: snapshot.revision,
    }, context("reconfigure")));
    await sync("new-config");
    assert.deepEqual(calls, ["sitemap.xml", "five", "two"]);
  } finally { await application.shutdown(); repository.close(); await rm(directory, { recursive: true, force: true }); }
});

test("a rejected checkpoint transaction leaves the same JSON-LD page available for replay", async () => {
  const directory = await mkdtemp(join(tmpdir(), "better-me-jsonld-checkpoint-"));
  const path = join(directory, "jobs.sqlite");
  const repository = openJobRepository(path, { now: () => at });
  const inspector = new DatabaseSync(path);
  const calls: string[] = [];
  const application = createJobApplication({ repository, now: () => at, transport: { async request({ url }) {
    calls.push(url);
    return { url, status: 200, headers: {}, text: url.endsWith("sitemap.xml")
      ? `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/jobs/one</loc></url><url><loc>${origin}/jobs/two</loc></url></urlset>`
      : document(url.endsWith("one") ? "one" : "two") };
  } } });
  try {
    value(await application.registry.execute("sources.register", { source, expectedRevision: 0 }, context("register-atomic")));
    inspector.exec(`CREATE TRIGGER reject_checkpoint BEFORE INSERT ON metadata WHEN new.key GLOB 'source-continuation:*'
      BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;`);
    const query = { sourceId: source.sourceId, maxPages: 1 };
    const rejected = value(await application.registry.execute("sources.sync", query, context("rejected")));
    assert.ok(rejected.sourceError);
    assert.equal((await repository.readSnapshot()).jobs.length, 0);
    inspector.exec("DROP TRIGGER reject_checkpoint");
    calls.length = 0;
    await application.registry.execute("sources.sync", query, context("replay-failed-page"));
    assert.deepEqual(calls, [`${origin}/sitemap.xml`, `${origin}/jobs/one`]);
    assert.equal((await repository.readSnapshot()).jobs.length, 1);
  } finally { inspector.close(); await application.shutdown(); repository.close(); await rm(directory, { recursive: true, force: true }); }
});
