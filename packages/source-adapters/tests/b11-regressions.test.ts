import assert from "node:assert/strict";
import test from "node:test";
import { ToolError, type SourceDefinition } from "@better-me/opportunities";
import type { SourceAdapterContext, SourceTransport } from "../src/contracts.js";
import { discoverBoutiqueAtsJobs } from "../src/boutique-ats-job-search.js";
import { reviewedCardIdentity } from "../src/platform-job-identity.js";
import { assessJobWatchMatch } from "../src/job-watch-match.js";
import { inspectOfficialJobPage } from "../src/official-job-page.js";
import { discoverWorkableJobs } from "../src/workable-job-search.js";
import { leverAdapter, leverSalary } from "../src/adapters/lever.js";
import { mappedJsonAdapter } from "../src/adapters/mapped-json.js";
import { inspectSourceCandidate, type SourceCandidate } from "../src/discovery.js";

const now = "2026-11-21T00:00:00.000Z";
function ctx(): SourceAdapterContext {
  const signal = new AbortController().signal;
  return {
    requestId: "req-b11",
    actorScope: "local",
    observedAt: now,
    signal,
    budget: { requests: 50, bytes: 10_000_000, timeoutMs: 10_000 },
    consumeRequests() {},
    consumeBytes() {},
    throwIfCancelled() {},
  };
}

test("B11: reviewedCardIdentity extracts jk from Indeed /viewjob & /rc/clk and rejects search pages", () => {
  assert.equal(reviewedCardIdentity("https://www.indeed.com/viewjob?jk=abc123def&from=serp", "indeed")?.id, "abc123def");
  assert.equal(reviewedCardIdentity("https://au.indeed.com/rc/clk?jk=xyz_789", "indeed")?.id, "xyz_789");
  assert.equal(reviewedCardIdentity("https://www.indeed.com/jobs/view/dev-9988", "indeed")?.id, "9988");
  assert.equal(reviewedCardIdentity("https://www.indeed.com/jobs?q=dev&jk=abc123", "indeed"), undefined);
});

test("B11: assessJobWatchMatch slices snippet around NFKC-normalized fullwidth match", () => {
  const prefix = "a".repeat(260);
  const match = assessJobWatchMatch(
    {
      url: "https://careers.example.org/jobs/1",
      title: "Backend Engineer",
      company: "Example",
      verification: "official-detail",
      availability: "open",
      matchedSkills: ["C#"],
      travel: "unknown",
      description: `Requirements:\n- ${prefix}精通 Ｃ＃ 开发与服务治理。`,
    },
    { role: "Backend Engineer", skills: ["C#"] },
  );
  assert.ok(match);
  assert.ok(match.skillEvidence[0]?.quote.includes("C#"), "snippet window must capture normalized fullwidth token");
});

test("B11: inspectOfficialJobPage falls back to plainJob when JSON-LD throws source-changed", () => {
  const html = `<html><head>
    <meta property="og:site_name" content="Example Corp" />
    <script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title: "", description: "bad" })}</script>
  </head><body><main><h1>Senior TypeScript Engineer</h1><p>Responsibilities: Build services.</p><p>Requirements: 3+ years TypeScript.</p><a href="/apply">Apply now</a></main></body></html>`;
  const parsed = inspectOfficialJobPage(html, new URL("https://careers.example.org/jobs/123"), { skills: ["TypeScript"] }, [], now);
  assert.ok(parsed && typeof parsed === "object" && !("closure" in parsed));
  assert.equal(parsed.title, "Senior TypeScript Engineer");
});

test("B11: discoverWorkableJobs evicts rejected organization promises from cache", async () => {
  let orgCalls = 0;
  const companyId = "11111111-1111-4111-8111-111111111111";
  const jobId = "workablejob1234";
  const companyUrl = `https://jobs.workable.com/company/${companyId}`;
  const jobUrl = `https://jobs.workable.com/view/${jobId}`;
  const jobRecord = {
    id: jobId,
    state: "published",
    title: "C# Engineer",
    url: jobUrl,
    description: "Build C# APIs",
    requirementsSection: "C# experience",
    linkoutUrl: null,
    company: { id: companyId, title: "Acme", url: companyUrl },
  };
  const transport: SourceTransport = {
    async request({ url }) {
      if (url.includes("/api/v1/jobs?")) {
        return {
          url,
          status: 200,
          headers: { "content-type": "application/json" },
          text: JSON.stringify({ jobs: [jobRecord], totalSize: 1 }),
        };
      }
      if (url.includes(`/api/v1/jobs/${jobId}`)) {
        return {
          url,
          status: 200,
          headers: { "content-type": "application/json" },
          text: JSON.stringify(jobRecord),
        };
      }
      if (url.includes(`/api/v1/companies/${companyId}`)) {
        orgCalls++;
        if (orgCalls === 1) throw new Error("transient failure");
        return {
          url,
          status: 200,
          headers: { "content-type": "application/json" },
          text: JSON.stringify({
            id: companyId,
            workableUid: companyId,
            title: "Acme",
            url: companyUrl,
            isHidden: false,
            website: "https://acme.example.com",
          }),
        };
      }
      return { url, status: 404, headers: {}, text: "" };
    },
  };
  const first = await discoverWorkableJobs({ skills: ["C#"], role: "Engineer" }, { context: ctx(), transport });
  assert.equal(first.candidates.length, 0);
  const second = await discoverWorkableJobs({ skills: ["C#"], role: "Engineer" }, { context: ctx(), transport });
  assert.equal(orgCalls, 2, "rejected org promise must be evicted so next run retries");
  assert.equal(second.candidates.length, 1);
});

test("B11: leverSalary drops inverted range while leverAdapter retains valid listing", async () => {
  assert.equal(leverSalary({ min: 200_000, max: 150_000, currency: "USD", interval: "per-year-salary" }), undefined);
  const source: SourceDefinition = {
    sourceId: "lever-test",
    name: "Lever Test",
    adapterId: "lever",
    adapterVersion: "1",
    capabilities: ["list-jobs"],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled: true,
    status: "active",
    entryUrl: "https://api.lever.co/v0/postings/acme?mode=json",
    options: { companyName: "Acme", boardToken: "acme" },
    remoteFilters: [],
    endpointPolicy: { allowedHosts: ["api.lever.co"], allowedPathPrefixes: ["/v0/postings/acme"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: "Acme", homepageUrl: "https://jobs.lever.co/acme", usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 20, maxPages: 1, requestsPerMinute: 30 },
  };
  const res = await leverAdapter.list({
    context: ctx(),
    source,
    scope: { roles: [], regions: [], companyNames: [] },
    transport: {
      async request({ url }) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify([{
            id: "l-1",
            text: "Backend Engineer",
            hostedUrl: "https://jobs.lever.co/acme/l-1",
            descriptionPlain: "Build services",
            salaryRange: { min: 300_000, max: 100_000, currency: "USD", interval: "per-year-salary" },
          }]),
        };
      },
    },
  });
  assert.equal(res.records.length, 1);
  assert.deepEqual(res.records[0]!.compensations, []);
});

test("B11: mappedJson nextPageUrl checks hostname case-insensitively and enforces path-segment boundary", async () => {
  const source: SourceDefinition = {
    sourceId: "mapped-test",
    name: "Mapped Test",
    adapterId: "mapped-json",
    adapterVersion: "1",
    capabilities: ["list-jobs"],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled: true,
    status: "active",
    entryUrl: "https://Feeds.Example.test/api/jobs",
    options: { recordsPath: "items", idPath: "id", titlePath: "title", nextPageUrlPath: "next" },
    remoteFilters: [],
    endpointPolicy: { allowedHosts: ["FEEDS.EXAMPLE.TEST"], allowedPathPrefixes: ["/api/jobs"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: "Mapped", homepageUrl: "https://feeds.example.test", usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 20, maxPages: 2, requestsPerMinute: 30 },
  };
  const validNext = await mappedJsonAdapter.list({
    context: ctx(),
    source,
    scope: { roles: [], regions: [], companyNames: [] },
    transport: {
      async request({ url }) {
        return { url, status: 200, headers: {}, text: JSON.stringify({ items: [{ id: "1", title: "Dev" }], next: "https://feeds.example.test/api/jobs/page2" }) };
      },
    },
  });
  assert.ok(validNext.nextCursor);

  const prefixBypass = await mappedJsonAdapter.list({
    context: ctx(),
    source,
    scope: { roles: [], regions: [], companyNames: [] },
    transport: {
      async request({ url }) {
        return { url, status: 200, headers: {}, text: JSON.stringify({ items: [{ id: "1", title: "Dev" }], next: "https://feeds.example.test/api/jobs-evil" }) };
      },
    },
  });
  assert.equal(prefixBypass.nextCursor, undefined);
});

test("B11: discovery csvRows trims headers before duplicate check", async () => {
  const candidate: SourceCandidate = {
    candidateId: "csv-dup",
    provider: "seed-links",
    homeUrl: "https://feeds.example.test/jobs.csv",
    discoveredAt: now,
    status: "needs-review",
    entryHints: [{ url: "https://feeds.example.test/jobs.csv", format: "csv" }],
    evidenceUrls: ["https://feeds.example.test/jobs.csv"],
    warnings: [],
  };
  const source: SourceDefinition = {
    sourceId: "disc",
    name: "Disc",
    adapterId: "source-discovery",
    adapterVersion: "1",
    capabilities: ["discover-sources"],
    runtime: ["local-service"],
    entityType: "company-directory",
    enabled: true,
    status: "active",
    remoteFilters: [],
    endpointPolicy: { allowedHosts: ["feeds.example.test"], allowedPathPrefixes: ["/"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: "Disc", usage: "link-only", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 20, maxPages: 1, requestsPerMinute: 30 },
  };
  await assert.rejects(
    inspectSourceCandidate({ candidate }, {
      source,
      context: ctx(),
      transport: { async request({ url }) { return { url, status: 200, headers: {}, text: "title, title\nEngineer,Dev" }; } },
    }),
    (err: unknown) => err instanceof ToolError && err.code === "source-changed",
  );
});

test("A6: discoverBoutiqueAtsJobs rejects unapproved third-party HN career page links unless allowlisted", async () => {
  const requested: string[] = [];
  const transport: SourceTransport = {
    async request({ url }) {
      requested.push(url);
      if (url.includes("tags=story")) {
        return { url, status: 200, headers: {}, text: JSON.stringify({ hits: [{ objectID: "100", title: "Ask HN: Who is hiring?" }] }) };
      }
      if (url.includes("tags=comment")) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            hits: [{ objectID: "200", comment_text: "Acme | C# | https:&#x2F;&#x2F;rogue-careers.example.com&#x2F;jobs&#x2F;1" }],
          }),
        };
      }
      return { url, status: 200, headers: {}, text: "<html></html>" };
    },
  };
  await discoverBoutiqueAtsJobs(
    { role: "Engineer", skills: ["C#"], preferBoutiqueEmployer: true },
    { context: ctx(), transport, detailTransport: transport },
  );
  assert.equal(requested.some((u) => u.includes("rogue-careers.example.com")), false);
});
