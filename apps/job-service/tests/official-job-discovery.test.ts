import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry, type TrustedToolContext, type ToolResult } from "@better-me/opportunities";
import type { OfficialJobDiscoveryResult } from "@better-me/source-adapters";
import { createOfficialJobDiscoveryTools } from "../src/official-job-discovery.ts";
import { applyOfficialJobAvailability } from "../src/official-job-closure.ts";
import { openJobRepository } from "../src/repository.ts";
import { projectSourcePage } from "../src/projection.ts";
import type { ImportReceipt } from "../src/repository-schema.ts";

function context(key?: string, actorScope = "local-owner"): TrustedToolContext {
  return { requestId: "job-discovery", actorScope, allowedEffects: ["external-read", "read-index", "local-write"],
    signal: new AbortController().signal, budget: { requests: 8, bytes: 1_000_000, timeoutMs: 5000 }, ...(key ? { idempotencyKey: key } : {}) };
}
function success<T>(result: ToolResult<T>): T {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

test("a continuation expands the same criteria and cannot be attached to another actor or modified resume", async () => {
  const observedAt = "2026-11-21T05:00:00Z";
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const transport: SourceTransport = { async request() { throw new Error("No public result in this fixture."); } };
  const queries: string[] = [];
  const app = createToolRegistry([...createOfficialJobDiscoveryTools({
    repository: repo, now: () => observedAt, transport, detailTransport: transport,
    searchProvider: { async search(input) { queries.push(input.query); return { results: [], partial: false }; } },
  }, async () => ({ observedAt, status: "partial", candidates: [], queries: [], warnings: [] }))]);
  try {
    const input = { role: "Software Engineer", skills: ["C#"] };
    const first = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", input, context()));
    assert.equal(first.discovery?.round, 0);
    const next = { ...input, continueDiscovery: first.discovery!.sessionId };
    const foreign = await app.execute("jobs.discover-official", next, context(undefined, "other-owner"));
    const modified = await app.execute("jobs.discover-official", { ...next, skills: ["Java"] }, context());
    assert.ok(!foreign.ok && foreign.error.code === "stale-version");
    assert.ok(!modified.ok && modified.error.code === "stale-version");
    const second = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", next, context()));
    const third = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", next, context()));
    assert.equal(second.discovery?.sessionId, first.discovery?.sessionId);
    assert.equal(third.discovery?.round, 2);
    assert.notEqual(queries[0], queries[1]);
    const snapshot = await repo.readSnapshot();
    assert.equal(snapshot.jobs.length, 0);
    assert.equal(snapshot.sources.length, 0);
  } finally { repo.close(); }
});

test("human recheck resumes only the blocked public posting, then verifies its same-page JD and original city after the service storage reopens", async () => {
  const observedAt = "2026-11-21T05:00:00Z";
  const dir = await mkdtemp(join(tmpdir(), "betterme-official-resume-"));
  const path = join(dir, "jobs.sqlite");
  let repo = openJobRepository(path, { now: () => observedAt });
  const reopen = () => { repo.close(); repo = openJobRepository(path, { now: () => observedAt }); };
  const url = "https://apply.workable.com/orbit-example/j/NETFULLSTACK";
  const other = "https://api.lever.co/jobs/wrong-region";
  const hits: string[] = [];
  let publicPage = false;
  const transport: SourceTransport = { async request({ url: asked }) {
    hits.push(asked);
    if (asked === url && !publicPage) return { status: 200, headers: { "content-type": "text/html" }, url: asked, text: "<title>Verify you are human</title>" };
    const data = { props: { pageProps: { jobPosting: {
      "@type": "JobPosting", url: asked, title: ".NET Full Stack Engineer", description: "C# ASP.NET Core and Vue 3 product development.",
      hiringOrganization: { name: asked === url ? "Orbit Example" : "Other Example", url: new URL(asked).origin },
      jobLocation: { address: { addressLocality: asked === url ? "Shanghai" : "Shenzhen", addressCountry: "CN" } },
    } } } };
    return { status: 200, headers: { "content-type": "text/html" }, url: asked,
      text: `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script><body><div id="__next"></div></body></html>` };
  } };
  const application = () => createToolRegistry([...createOfficialJobDiscoveryTools({
    repository: repo, now: () => observedAt, transport, detailTransport: transport,
    searchProvider: { async search() { return { results: [{ url, title: ".NET Full Stack Engineer" }, { url: other, title: ".NET Full Stack Engineer" }], partial: false }; } },
  }, async () => ({ observedAt, status: "partial", candidates: [], queries: [], warnings: [] }))]);
  let app = application();
  try {
    const criteria = { role: ".NET Full Stack Engineer", skills: ["C#", ".NET"], region: "上海" };
    const call = (args: unknown, actor?: string) => app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", args, context(undefined, actor));
    const first = success(await call(criteria));
    const next = { ...criteria, continueDiscovery: first.discovery!.sessionId };
    const blocked = success(await call(next));
    assert.deepEqual(blocked.discovery?.blockedPages, [{ url, reason: "needs-human-verification", canRetry: true }]);
    assert.equal(blocked.candidates.length, 0);
    reopen();
    app = application();
    const before = hits.length;
    assert.equal((await call({ ...next, resumeBlockedUrl: other })).ok, false);
    assert.equal((await call({ ...next, resumeBlockedUrl: url }, "other-owner")).ok, false);
    assert.equal(hits.length, before);
    publicPage = true;
    const recovered = success(await call({ ...next, resumeBlockedUrl: url }));
    assert.equal(recovered.discovery?.sessionId, next.continueDiscovery);
    const verified = recovered.candidates.find(job => job.url === url);
    assert.equal(verified?.verification, "official-detail");
    assert.match(verified?.description ?? "", /ASP.NET Core and Vue 3/);
    assert.match(verified?.verificationEvidence ?? "", /同页的结构化发布数据/);
    assert.equal(recovered.candidates.some(job => job.url === other), false);
    assert.equal((await repo.readSnapshot()).jobs.length, 0);
    assert.ok(verified?.candidateId);
    reopen();
    app = application();
    const blockedOwner = await app.execute("jobs.import-discovered-official", { candidateId: verified.candidateId }, context("attempt", "another-owner"));
    assert.ok(!blockedOwner.ok && blockedOwner.error.code === "stale-version");
    const receipt = success(await app.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: verified.candidateId }, context("import")));
    assert.equal(receipt.counts.newJobs, 1);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test("role-led discovery accepts no client-supplied posting, keeps evidence separate, and reuses job and receipt", async () => {
  let observedAt = "2026-11-21T05:00:00.000Z";
  const url = "https://jobs.lever.co/example/employer-job-1";
  const job = { url, title: "Backend Engineer", company: "Example", description: "C# platform development with no travel.", location: "Shanghai",
    verification: "official-detail" as const, verificationEvidence: "Employer posting API", availability: "unknown" as const,
    matchedSkills: ["C#"], travel: "not-required" as const, travelEvidence: "no travel" };
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const noNetwork = { request: async () => { throw new Error("Unexpected network request"); } };
  const application = () => createToolRegistry([...createOfficialJobDiscoveryTools({ repository: repo, now: () => observedAt,
    transport: noNetwork, detailTransport: noNetwork }, async () => ({
    observedAt, status: "partial", queries: ["C# Shanghai"], candidates: [job,
      { url: "https://example.org/careers", title: "Careers", verification: "unverified-lead", matchedSkills: [], travel: "unknown", availability: "unknown" }],
    warnings: [],
  }))]);
  const query = { role: "Backend Engineer", skills: ["C#"] };
  try {
    const app = application();
    const results = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", query, context()));
    const candidateId = results.candidates[0]!.candidateId;
    assert.ok(candidateId); assert.equal(results.candidates[1]!.candidateId, undefined);
    assert.equal((await repo.readSnapshot()).revision, 0);
    const command = { candidateId };
    assert.equal((await app.execute("jobs.import-discovered-official", { ...command, company: "Injected" }, context("bad"))).ok, false);
    assert.equal((await app.execute("jobs.import-discovered-official", command, context("bad-owner", "another-owner"))).ok, false);
    const receipt = success(await app.execute<ImportReceipt>("jobs.import-discovered-official", command, context("first")));
    assert.equal(receipt.counts.newJobs, 1);
    const saved = await repo.readSnapshot();
    assert.equal(saved.jobs.length, 1);
    assert.equal(saved.snapshots[0]?.text, job.description);
    assert.equal(saved.listings[0]?.canonicalUrl, url);
    assert.equal(saved.listings[0]?.sourceId, "official-job-discovery");
    assert.equal(saved.jobs[0]?.status, "unknown");
    assert.equal(saved.locations[0]?.kind, "unknown");
    assert.equal(saved.companies[0]?.ultimateControllers.verification, "unknown");
    assert.deepEqual(saved.sources[0]?.capabilities, []);
    const next = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", query, context()));
    const duplicate = success(await app.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: next.candidates[0]!.candidateId }, context("second")));
    assert.equal(duplicate.counts.newJobs, 0);
    assert.deepEqual(duplicate.jobIds, receipt.jobIds);
    assert.equal((await repo.readSnapshot()).observations.length, 1);
    observedAt = "2026-11-21T06:00:00.000Z";
    const expired = await app.execute("jobs.import-discovered-official", command, context("expired"));
    assert.ok(!expired.ok && expired.error.code === "stale-version");
    const restarted = application();
    assert.deepEqual(success(await restarted.execute("jobs.import-discovered-official", command, context("first"))), receipt);
    const conflict = await restarted.execute("jobs.import-discovered-official", { candidateId: next.candidates[0]!.candidateId }, context("first"));
    assert.ok(!conflict.ok);
  } finally { repo.close(); }
});

test("official saves append observations and versioned JD text, even with concurrent or late receipts", async () => {
  let observedAt = "2026-11-25T02:00:00.000Z";
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const transport = { async request() { throw new Error("Fixture must not reach the network."); } };
  const job = { url: "https://careers.example.org/jobs/1", company: "Example", title: "Software Engineer",
    description: "3 years of C# experience. No travel required.", jobId: "1", availability: "open" as const,
    verification: "official-detail" as const, verificationEvidence: "Official employer posting", travel: "unknown" as const, matchedSkills: ["C#"] };
  const app = createToolRegistry([...createOfficialJobDiscoveryTools({ repository: repo, now: () => observedAt, transport, detailTransport: transport },
    async () => ({ observedAt, status: "partial", queries: [], candidates: [{ ...job }], warnings: [] }))]);
  const discover = async () => success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", { role: "Software Engineer", skills: ["C#"] }, context())).candidates[0]!.candidateId!;
  const save = async (candidateId: string, key: string) => success(await app.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId }, context(key)));
  try {
    const first = await save(await discover(), "first-details");
    observedAt = "2026-11-25T02:05:00.000Z";
    const nextRead = await discover();
    const same = await save(nextRead, "same-text-new-read");
    assert.equal(same.counts.newObservations, 1);
    assert.equal(same.counts.newSnapshots, 0);
    assert.equal(first.snapshotIds.length, 1);
    assert.deepEqual(same.snapshotIds, first.snapshotIds, "reuse the exact original JD snapshot on a subsequent analysis");
    assert.deepEqual(await save(nextRead, "same-text-new-read"), same);
    const originalText = job.description;
    job.description = "Intermediate unpublished revision of the job responsibilities.";
    observedAt = "2026-11-25T02:10:00.000Z";
    const intermediate = await discover();
    job.description = "8 years of C# architecture experience. Frequent travel is mandatory.";
    observedAt = "2026-11-25T02:20:00.000Z";
    const current = await discover(), equivalent = await discover();
    const changes = await Promise.all([save(current, "new-1"), save(equivalent, "new-2")]);
    assert.ok(changes.every(item => item.jobIds[0] === first.jobIds[0]));
    assert.equal(changes.reduce((total, item) => total + item.counts.newSnapshots, 0), 1);
    assert.equal(changes.reduce((total, item) => total + item.counts.newObservations, 0), 1);
    assert.equal(changes.reduce((total, item) => total + item.counts.updatedJobs, 0), 1);
    const late = await save(intermediate, "read-before-latest");
    assert.equal(late.counts.newSnapshots, 1);
    assert.equal(late.counts.updatedJobs, 0);
    const snapshot = await repo.readSnapshot();
    assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.jobs[0]!.description, job.description);
    assert.equal(snapshot.jobs[0]!.selectedSnapshotId, changes.flatMap(item => item.snapshotIds)[0]);
    assert.equal(snapshot.snapshots.find(item => item.id === first.snapshotIds[0])?.text, originalText);
    assert.equal(snapshot.snapshots.length, 3);
    assert.equal(snapshot.observations.length, 4);
    assert.equal(snapshot.listings[0]!.recordLastSeenAt, observedAt);
  } finally { repo.close(); }
});

test("an established publisher alias extends one job without changing its previous immutable detail", async () => {
  let observedAt = "2026-11-25T02:00:00.000Z";
  const original = "https://jobs.lever.co/example/software-engineer";
  const alias = "https://jobs.lever.co/example/software-engineer-localized";
  const job = { url: original, company: "Example", title: "Software Engineer", jobId: "req-1",
    description: "C# software engineering role.", verification: "official-detail" as const, availability: "open" as const,
    verificationEvidence: "Employer's Lever tenant", matchedSkills: ["C#"], travel: "unknown" as const, urlAliases: [] as string[] };
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const transport = { async request() { throw new Error("Fixture must not reach the network."); } };
  const app = createToolRegistry([...createOfficialJobDiscoveryTools({ repository: repo, now: () => observedAt, transport, detailTransport: transport },
    async () => ({ observedAt, status: "partial", queries: [], candidates: [{ ...job }], warnings: [] }))]);
  const save = async (key: string) => {
    const result = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", { role: "Software Engineer", skills: ["C#"] }, context()));
    return success(await app.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: result.candidates[0]!.candidateId }, context(key)));
  };
  try {
    const first = await save("original-alias");
    observedAt = "2026-11-25T02:05:00.000Z";
    job.url = alias;
    job.urlAliases = [original];
    job.description = "C# and React software engineering role.";
    const next = await save("second-alias");
    assert.deepEqual(next.jobIds, first.jobIds);
    const snapshot = await repo.readSnapshot();
    assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.listings.length, 1);
    assert.equal(snapshot.listings[0]?.canonicalUrl, alias);
    assert.deepEqual(snapshot.listings[0]?.discoveredViaUrls, [original]);
    assert.equal(snapshot.snapshots.find(item => item.id === first.snapshotIds[0])?.sourceUrl, original);
    assert.equal(snapshot.snapshots.find(item => item.id === first.snapshotIds[0])?.text, "C# software engineering role.");
  } finally { repo.close(); }
});

test("a Workday requisition survives locale URL changes, while URL reuse with a new requisition keeps separate history", async () => {
  let observedAt = "2026-11-25T02:00:00.000Z";
  const url = "https://example.wd3.myworkdayjobs.com/External/job/Shanghai/Software-Engineer";
  const alternate = url.replace("/External/", "/zh-CN/External/");
  const job = { url, company: "Example", title: "Software Engineer", jobId: "R-01", description: "C# job 01.",
    verification: "official-detail" as const, availability: "open" as const, verificationEvidence: "Employer's Workday tenant",
    matchedSkills: ["C#"], travel: "unknown" as const };
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const transport = { async request() { throw new Error("Fixture must not reach the network."); } };
  const app = createToolRegistry([...createOfficialJobDiscoveryTools({ repository: repo, now: () => observedAt, transport, detailTransport: transport },
    async () => ({ observedAt, status: "partial", queries: [], candidates: [{ ...job }], warnings: [] }))]);
  const save = async (key: string) => {
    const result = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", { role: "Software Engineer", skills: ["C#"] }, context()));
    return success(await app.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: result.candidates[0]!.candidateId }, context(key)));
  };
  try {
    const first = await save("workday-original");
    observedAt = "2026-11-25T03:00:00.000Z";
    job.url = alternate;
    job.description = "C# job 01 updated.";
    const same = await save("workday-locale-switch");
    assert.deepEqual(same.jobIds, first.jobIds);
    observedAt = "2026-11-25T04:00:00.000Z";
    job.jobId = "R-02";
    job.description = "Distinct C# job 02.";
    const replacement = await save("workday-reused-url");
    assert.notDeepEqual(replacement.jobIds, first.jobIds);
    const snapshot = await repo.readSnapshot();
    assert.equal(snapshot.jobs.length, 2);
    assert.equal(snapshot.jobs.find(item => item.id === first.jobIds[0])?.description, "C# job 01 updated.");
    assert.equal(snapshot.snapshots.find(item => item.id === first.snapshotIds[0])?.text, "C# job 01.");
    assert.deepEqual(snapshot.listings.map(item => item.canonicalUrl), [alternate, alternate]);
  } finally { repo.close(); }
});

test("a generic employer URL with a replacement publishing number preserves both posting histories", async () => {
  let observedAt = "2026-11-25T02:00:00.000Z";
  let url = "https://example.org/careers/job?lang=en&dept=dev";
  let jobId: string | undefined;
  let description = "Archived posting from a legacy URL-only source.";
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const transport = { async request() { throw new Error("Fixture must not reach the network."); } };
  const app = createToolRegistry(createOfficialJobDiscoveryTools({ repository: repo, now: () => observedAt, transport, detailTransport: transport },
    async () => ({ observedAt, status: "partial", queries: [], warnings: [], candidates: [{ url, ...(jobId ? { jobId } : {}), description,
      company: "Example", title: "Software Engineer", verification: "official-detail", availability: "open",
      verificationEvidence: "Employer's public posting page", matchedSkills: [], travel: "unknown" }] })));
  async function save(key: string) {
    const found = success(await app.execute<OfficialJobDiscoveryResult>("jobs.discover-official", { role: "Engineer", skills: [] }, context()));
    return success(await app.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: found.candidates[0]!.candidateId }, context(key)));
  }
  try {
    const legacy = await save("old-generic-url");
    jobId = "req-01";
    description = "First independently identified posting.";
    observedAt = "2026-11-25T03:00:00.000Z";
    const first = await save("first-generic-number");
    assert.notDeepEqual(first.jobIds, legacy.jobIds);
    url = "https://example.org/careers/job?dept=dev&lang=en&utm_source=careers";
    const reordered = await save("same-generic-number");
    assert.deepEqual(reordered.jobIds, first.jobIds);
    jobId = "req-02";
    description = "Replacement posting from the same URL.";
    observedAt = "2026-11-25T04:00:00.000Z";
    const next = await save("new-generic-number");
    assert.notDeepEqual(next.jobIds, first.jobIds);
    assert.notDeepEqual(next.jobIds, legacy.jobIds);
    const saved = await repo.readSnapshot();
    assert.equal(saved.jobs.length, 3);
    assert.equal(saved.jobs.find(job => job.id === legacy.jobIds[0])?.description, "Archived posting from a legacy URL-only source.");
    assert.equal(saved.jobs.find(job => job.id === first.jobIds[0])?.description, "First independently identified posting.");
    assert.equal(saved.jobs.find(job => job.id === next.jobIds[0])?.description, "Replacement posting from the same URL.");
  } finally { repo.close(); }
});

import { createJobApplication } from "../src/application.ts";
import { createJobHttpServer } from "../src/http.ts";
import type { SourceTransport } from "@better-me/source-adapters";

for (const order of ["job-first", "source-first", "concurrent"] as const) {
  test("cross-company Workable discovery and board refresh keep one canonical job: " + order, async () => {
    const company = { id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", title: "Example Labs", url: "https://jobs.workable.com/company/example/example-labs" };
    const org = { ...company, workableUid: company.id, website: "https://example.org/" };
    const id = "170614f6-a1e6-4701-9d7d-489486d1b763";
    const row = { id, company, title: "Software Engineer", state: "published", description: "<p>C# and .NET, with React.</p>", requirementsSection: "No travel required.",
      url: "https://jobs.workable.com/view/unique-id/software-engineer", linkoutUrl: null, location: { city: "Shanghai", countryName: "China" } };
    const agency = { ...row, id: "170614f6-a1e6-4701-9d7d-489486d1b764", company: { ...company, title: "Example Recruitment" }, url: "https://jobs.workable.com/view/agency/other" };
    const outside = { ...row, id: "170614f6-a1e6-4701-9d7d-489486d1b765", location: { city: "Berlin", countryName: "Germany" } };
    const transport: SourceTransport = { request: async ({ url }) => {
      const target = new URL(url);
      assert.equal(target.hostname, "jobs.workable.com");
      const headers = { "content-type": "application/json" };
      if (target.pathname === "/api/v1/jobs") {
        assert.equal(target.searchParams.get("location"), "Shanghai, China");
        return { url, status: 200, headers, text: JSON.stringify({ totalSize: 3, jobs: [row, agency, outside] }) };
      }
      if (target.pathname === "/api/v1/jobs/" + id || target.pathname === "/api/v1/jobs/" + agency.id)
        return { url, status: 200, headers, text: JSON.stringify(target.pathname.endsWith(agency.id) ? agency : row) };
      if (target.pathname === "/api/v1/companies/" + company.id)
        return { url, status: 200, headers, text: JSON.stringify({ ...org, totalSize: 1, jobs: [row] }) };
      throw new Error("unexpected external request");
    } };
    const repo = openJobRepository(":memory:");
    const app = createJobApplication({ repository: repo, transport, officialJobDetailTransport: transport, backgroundEnrichment: false,
      careerWebSearchProvider: { search: async () => ({ results: [], partial: false }) } });
    const http = createJobHttpServer({ token: "synthetic-discovery-service-token", allowedOrigins: [], registry: app.registry, port: 0 });
    const address = await http.listen();
    async function post<Output>(path: string, body: object, key?: string): Promise<Output> {
      const res = await fetch(address.url + "/api/v1/" + path, { method: "POST", headers: {
        authorization: "Bearer synthetic-discovery-service-token", "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}),
      }, body: JSON.stringify(body) });
      return success(await res.json() as ToolResult<Output>);
    }
    try {
      const discovered = await post<OfficialJobDiscoveryResult>("jobs/discover-official", { role: "软件工程师", skills: ["C#", ".NET"], region: "上海" });
      assert.equal(discovered.candidates.length, 2);
      const found = discovered.candidates.find(job => job.candidateId)!;
      assert.equal(found.company, company.title); assert.equal(found.companyWebsite, org.website); assert.equal(found.travel, "not-required");
      assert.equal(found.detailEvidenceUrl, "https://jobs.workable.com/api/v1/jobs/" + id);
      assert.ok(found.sourceProposal); assert.equal(found.sourceProposal.enabled, false);
      const lead = discovered.candidates.find(job => job.verification === "unverified-lead");
      assert.equal(lead?.company, agency.company.title); assert.equal(lead?.sourceProposal, undefined);
      assert.equal((await repo.readSnapshot()).sources.length, 0);
      const save = () => post<ImportReceipt>("jobs/discover-official/import", { candidateId: found.candidateId }, "one-job");
      if (order === "job-first") { await save(); assert.deepEqual((await repo.readSnapshot()).sources.map(s => s.enabled), [false]); }
      const source = { ...found.sourceProposal, enabled: true, status: "active" as const };
      await repo.registerSource(source, { actorScope: "local-owner", idempotencyKey: "one-board" });
      const sync = () => post<{ run: { status: string } }>("sources/" + source.sourceId + "/sync", { maxPages: 1 }, "refresh");
      if (order === "concurrent") {
        const [, refreshed] = await Promise.all([save(), sync()]);
        assert.ok(["succeeded", "complete", "completed", "partial"].includes(refreshed.run.status), refreshed.run.status);
      } else {
        await sync();
        if (order === "source-first") await save();
      }
      const saved = await repo.readSnapshot();
      assert.equal(saved.jobs.length, 1);
      assert.ok(saved.listings.some(listing => listing.sourceId === source.sourceId), JSON.stringify(saved.listings));
      assert.equal(saved.jobs[0]?.listingIds.length, saved.listings.length);
      assert.ok(saved.listings.every(listing => listing.canonicalJobId === saved.jobs[0]?.id));
      assert.equal(saved.jobs[0]?.description, "C# and .NET, with React.\n\nNo travel required.");
    } finally { await http.close(); await app.shutdown(); repo.close(); }
  });
}

test("saving a Greenhouse alias and syncing its verified board keep one job regardless of ordering", async () => {
  const { companyBoardFromOfficialJob } = await import("@better-me/source-adapters");
  const original = "https://boards.greenhouse.io/example/jobs/5512";
  const localized = "https://job-boards.greenhouse.io/example/jobs/5512";
  const discovered = { url: original, company: "Example", title: "Software Engineer", description: "Build C# services.",
    jobId: "5512", verification: "official-detail" as const, availability: "open" as const,
    verificationEvidence: "Publisher job board", travel: "unknown" as const, matchedSkills: ["C#"] };
  const { sourceProposal } = await companyBoardFromOfficialJob(discovered);
  assert.ok(sourceProposal);
  const source = { ...sourceProposal, enabled: true, status: "active" as const };
  const transport: SourceTransport = { async request({ url }) {
    assert.equal(url, source.entryUrl);
    return { status: 200, url, headers: {}, text: JSON.stringify({ jobs: [{
      id: 5512, title: "Software Engineer", company_name: "Example", content: "Build C# services.", absolute_url: localized,
    }] }) };
  } };
  for (const sourceFirst of [false, true]) {
    const now = () => "2026-11-25T09:00:00Z";
    const repo = openJobRepository(":memory:", { now });
    const app = createJobApplication({ repository: repo, transport, now, backgroundEnrichment: false });
    const discovery = createToolRegistry([...createOfficialJobDiscoveryTools({ repository: repo, now, transport, detailTransport: transport },
      async () => ({ observedAt: now(), status: "partial", candidates: [{ ...discovered, sourceProposal }], queries: [], warnings: [] }))]);
    const research = async () => {
      const result = success(await discovery.execute<OfficialJobDiscoveryResult>("jobs.discover-official", { role: "Software Engineer", skills: ["C#"] }, context()));
      return success(await discovery.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: result.candidates[0]?.candidateId }, context("greenhouse-single")));
    };
    const refresh = async () => success(await app.registry.execute("sources.sync", { sourceId: source.sourceId, maxPages: 1 }, context("greenhouse-sync")));
    try {
      await repo.registerSource(source, { actorScope: "local-owner", idempotencyKey: "greenhouse-board" });
      if (sourceFirst) await refresh();
      const saved = await research();
      if (!sourceFirst) await refresh();
      const snapshot = await repo.readSnapshot();
      assert.equal(snapshot.jobs.length, 1);
      assert.equal(snapshot.jobs[0]?.id, saved.jobIds[0]);
      assert.deepEqual(new Set(snapshot.listings.map(listing => listing.canonicalUrl)), new Set([original, localized]));
      assert.ok(snapshot.listings.every(listing => listing.canonicalJobId === saved.jobIds[0]));
    } finally { await app.shutdown(); repo.close(); }
  }
});

test("official discovery preserves disclosed offices, and a later unknown observation cannot keep a closed job on the map", async () => {
  let observedAt = "2026-11-25T01:00:00.000Z";
  const job = { url: "https://jobs.lever.co/example/posting", company: "Example", title: "Software Engineer", jobId: "req-map",
    description: "C# software development.", verification: "official-detail" as const, availability: "open" as "open" | "unknown",
    verificationEvidence: "Employer tenant", matchedSkills: ["C#"], travel: "unknown" as const,
    locations: [
      { raw: "上海市浦东新区", city: "上海", countryCode: "CN" },
      { raw: "深圳市南山区", city: "深圳", countryCode: "CN" },
    ] };
  const repo = openJobRepository(":memory:", { now: () => observedAt });
  const transport = { async request() { throw new Error("No external reads"); } };
  const tools = createToolRegistry(createOfficialJobDiscoveryTools({ repository: repo, now: () => observedAt, transport, detailTransport: transport },
    async () => ({ observedAt, status: "partial", queries: [], candidates: [job], warnings: [] })));
  const app = createJobApplication({ repository: repo, now: () => observedAt, transport });
  const save = async (key: string) => {
    const result = success(await tools.execute<OfficialJobDiscoveryResult>("jobs.discover-official", { role: "Software Engineer", skills: ["C#"] }, context()));
    return success(await tools.execute<ImportReceipt>("jobs.import-discovered-official", { candidateId: result.candidates[0]!.candidateId }, context(key)));
  };
  try {
    await save("multi-office");
    const current = await repo.readSnapshot();
    assert.deepEqual(current.locations.map(place => place.city).sort(), ["上海", "深圳"]);
    for (const location of current.locations) assert.deepEqual(location.evidence.map(ref => ref.quote), [location.raw]);
    const shenzhen = success(await app.registry.execute<{ totalJobs: number; mapBuckets: { label: string }[] }>(
      "jobs.search", { workRegionGroups: [["深圳"], ["南山区"]], mapCityReferences: true }, context(),
    ));
    assert.equal(shenzhen.totalJobs, 1);
    assert.deepEqual(shenzhen.mapBuckets.map(row => row.label), ["深圳"]);
    observedAt = "2026-11-25T03:00:00.000Z";
    job.availability = "unknown";
    await save("unknown-detail");
    const closure = { url: job.url, evidenceUrl: job.url, observedAt: "2026-11-25T02:00:00.000Z", reason: "page-disclosure" as const, nativeJobId: job.jobId };
    assert.equal(await applyOfficialJobAvailability(repo, job, closure, "local-owner", () => {}), "applied");
    const closed = await repo.readSnapshot();
    assert.equal(closed.jobs[0]!.status, "closed");
    assert.deepEqual(closed.observations.map(row => row.availability).sort(), ["closed", "open", "unknown"]);
    const filtered = success(await app.registry.execute<{ totalJobs: number; mapBuckets: unknown[] }>("jobs.search", { mapCityReferences: true }, context()));
    assert.equal(filtered.totalJobs, 0);
    assert.deepEqual(filtered.mapBuckets, []);
  } finally { await app.shutdown(); repo.close(); }
});

test("verified publisher closure applies to every historical listing of the same official identity", async () => {
  const at = "2026-11-25T01:00:00.000Z";
  const later = "2026-11-25T02:00:00.000Z";
  const job = { verification: "official-detail" as const, company: "Synthetic", description: "C# development",
    verificationEvidence: "Employer job detail", availability: "open" as const, title: "C# Engineer",
    url: "https://jobs.lever.co/example/office-1234", jobId: "office-1234", matchedSkills: ["C#"], travel: "unknown" as const };
  const repo = openJobRepository(":memory:", { now: () => later });
  async function index(sourceId: string) {
    const source = {
      sourceId, name: sourceId, adapterId: "lever", adapterVersion: "1", capabilities: ["list-jobs" as const],
      runtime: ["local-service" as const], entityType: "job-posting" as const, enabled: true, status: "active" as const, remoteFilters: [],
      options: { company: "example" }, endpointPolicy: {
        allowedHosts: ["jobs.lever.co"], allowedPathPrefixes: ["/"], requireHttps: true, allowRedirects: false, maxRedirects: 0,
      }, attribution: { label: sourceId, usage: "metadata" as const, requiresAttribution: true },
      refreshPolicy: { mode: "manual" as const, minIntervalSeconds: 0, maxRecords: 10, maxPages: 1, requestsPerMinute: 10 },
    };
    const record = { url: job.url, sourceRecordId: job.jobId, entityType: "job-posting" as const, companyName: job.company, title: job.title,
      description: job.description, availability: "open" as const, availabilityBasis: "source-explicit" as const, completeness: "detail" as const,
      locations: [{ raw: "上海", countryCode: "CN", city: "上海" }], workMode: "on-site" as const, employmentType: "social" as const,
      remoteEligibleRegions: [], compensations: [], evidence: [], warnings: [] };
    const page = { observedAt: at, records: [record],
      coverage: { complete: true, partial: false, fetchedRecords: 1, appliedFilters: [], ignoredFilters: [] }, warnings: [] };
    const result = await projectSourcePage(await repo.readProjectionSnapshot(), source, page, "synthetic-" + sourceId);
    await repo.importSnapshot(result.delta, { actorScope: "local-owner", idempotencyKey: "synthetic-" + sourceId });
  }
  try {
    await index("historic-lever");
    await index("replacement-lever");
    assert.deepEqual((await repo.readSnapshot()).jobs.map(row => row.status), ["open", "open"]);
    const closure = { url: job.url, evidenceUrl: job.url, observedAt: later, reason: "page-disclosure" as const, nativeJobId: job.jobId };
    assert.equal(await applyOfficialJobAvailability(repo, job, closure, "local-owner", () => {}), "applied");
    const closed = await repo.readSnapshot();
    assert.deepEqual(closed.jobs.map(row => row.status), ["closed", "closed"]);
    assert.equal(closed.observations.filter(row => row.availability === "closed").length, 2);
    assert.equal(await applyOfficialJobAvailability(repo, job, closure, "local-owner", () => {}), "applied");
    assert.deepEqual(await repo.readSnapshot(), closed);
    await index("restored-lever");
    assert.equal(await applyOfficialJobAvailability(repo, job, closure, "local-owner", () => {}), "applied");
    const afterReplay = await repo.readSnapshot();
    assert.deepEqual(afterReplay.jobs.map(row => row.status), ["closed", "closed", "closed"]);
    assert.equal(afterReplay.observations.filter(row => row.availability === "closed").length, 3);
  } finally { repo.close(); }
});
