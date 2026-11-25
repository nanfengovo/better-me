import assert from "node:assert/strict";
import test from "node:test";
import { discoverWorkdayJobs, inspectDiscoveredWorkdayJob, workdayBoard, workdaySource } from "../src/workday-job-search.js";
import { withEmployerGroupEvidence } from "../src/employer-group-evidence.js";
import type { SourceAdapterContext, SourceTransport } from "../src/contracts.js";
import { validateJobPostingJsonLdSource } from "../src/jobposting-jsonld-contracts.js";

const observedAt = "2026-11-21T03:00:00Z";
const context: SourceAdapterContext = { requestId: "example", actorScope: "local", observedAt,
  signal: new AbortController().signal, budget: { requests: 40, bytes: 2_000_000, timeoutMs: 20_000 },
  throwIfCancelled() {}, consumeRequests() {}, consumeBytes() {} };

test("Workday reviews current posts from a newly registered tenant, keeps national scope distinct from the city, and checks related vacancies", async () => {
  const board = workdayBoard("https://example.wd3.myworkdayjobs.com/en-US/External")!;
  const source = await workdaySource(board, "Example");
  const paths = ["/job/Shanghai/Software-Developer_1", "/job/Suzhou/Software-Developer_2", "/job/Shanghai/Software-Developer_3", "/job/Berlin/Software-Developer_4"];
  const observed = new Set<string>();
  const transport: SourceTransport = { async request({ url }) {
    if (!url.startsWith(new URL(board.home).origin + "/")) throw new Error("other board unavailable");
    observed.add(url);
    let text: string;
    if (url === board.sitemap) text = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + paths.filter(path => !path.endsWith("_2")).map(path => "<url><loc>" + board.home + path + "</loc></url>").join("") + "</urlset>";
    else {
      const path = paths.find(path => url === board.cxs + path);
      assert.ok(path);
      text = JSON.stringify({ jobPostingInfo: { title: "Software Developer", jobDescription: "Implement .NET services.<p>Travel Required:</p><p>Occasional</p>",
        jobReqId: path.slice(-1), jobPostingSiteId: board.site, externalUrl: board.home + path, location: path.split("/")[2],
        country: { descriptor: path.includes("Berlin") ? "Germany" : "China" }, canApply: !path.endsWith("_3"), posted: true },
        hiringOrganization: { name: "Example Shanghai" }, similarJobs: [{ externalPath: paths[1] }, { externalPath: "//other.example/job/1234" }] });
    }
    return { url, text, status: 200, headers: {} };
  } };
  const query = { role: "软件工程师", skills: ["C#"] };
  const run = (region: string) => discoverWorkdayJobs({ ...query, region }, { context, transport, registeredSources: [source] });
  const local = await run("上海市"), national = await run("中国");
  assert.deepEqual(local.candidates.map(hit => hit.location), ["Shanghai"]);
  assert.deepEqual(national.candidates.map(hit => hit.location).sort(), ["Shanghai", "Suzhou"]);
  assert.ok(national.candidates.every(hit => hit.sourceId === source.sourceId && !hit.sourceProposal && hit.availability === "open"));
  assert.deepEqual(local.candidates[0]!.matchedSkills, []);
  assert.deepEqual(local.candidates[0]!.relatedSkills, [".NET"]);
  assert.equal(local.candidates[0]!.travel, "low-frequency");
  assert.ok(![...observed].some(url => url.includes("other.example")));
  assert.equal(validateJobPostingJsonLdSource(source).enumerationUrls[0], board.sitemap);
  assert.deepEqual(local.closures, [{ url: board.home + paths[2], evidenceUrl: board.cxs + paths[2], observedAt, reason: "applications-disabled",
    workday: { tenant: board.tenant, site: board.site, nativeJobId: "3" } }]);
});

test("group references require the matching official tenant, company and verified posting", () => {
  const job = { company: "Bosch Group", title: ".NET engineer", url: "https://jobs.smartrecruiters.com/BoschGroup/123456", travel: "unknown", availability: "open", matchedSkills: ["C#"], verification: "official-detail" } as const;
  const candidate = { ...job, matchedSkills: [...job.matchedSkills] };
  assert.equal(withEmployerGroupEvidence(candidate).employerGroup?.name, "Bosch");
  assert.equal(withEmployerGroupEvidence({ ...candidate, verification: "unverified-lead" }).employerGroup, undefined);
  assert.equal(withEmployerGroupEvidence({ ...candidate, company: "Other" }).employerGroup, undefined);
  assert.equal(withEmployerGroupEvidence({ ...candidate, url: "https://jobs.smartrecruiters.com/BoschGroup2/123456" }).employerGroup, undefined);
  assert.equal(workdayBoard("https://elekta.wd3.myworkdayjobs.com.other.example/jobs"), undefined);
});

test("Workday closure accepts only the matching posting identity and deadline", async () => {
  const board = workdayBoard("https://workday-demo.wd3.myworkdayjobs.com/en-US/External")!;
  const path = "/job/Shanghai/Engineer_R1", url = board.home + path;
  const localized = new URL("/zh-CN/External" + path + "?source=careers", board.home).href;
  const minimal = { jobReqId: "R1", jobPostingSiteId: board.site, externalUrl: url };
  let payload: unknown = {};
  const transport: SourceTransport = { async request({ url }) {
    assert.equal(url, board.cxs + path);
    return { url, text: JSON.stringify(payload), status: 200, headers: { "content-type": "application/json" } };
  } };
  const run = () => inspectDiscoveredWorkdayJob(localized, { role: "Engineer", skills: [] }, { context, transport });
  for (const [status, reason] of [
    [{ posted: false }, "posting-not-published"],
    [{ canApply: false }, "applications-disabled"],
    [{ posted: true, canApply: true, endDate: "2026-11-20" }, "expired"],
    [{ posted: true, canApply: true, endDate: "2026-11-21T12:00:00+09:00" }, "expired"],
  ] as const) {
    payload = { jobPostingInfo: { ...minimal, ...status } };
    assert.deepEqual((await run())?.closure, {
      url, aliases: [localized], evidenceUrl: board.cxs + path, observedAt, reason,
      workday: { tenant: board.tenant, site: board.site, nativeJobId: "R1" },
    });
  }
  payload = { jobPostingInfo: { ...minimal, jobPostingSiteId: "DifferentSite", posted: false } };
  await assert.rejects(run, { name: "WebDiscoveryRequestError", message: "identity-mismatch" });
  payload = { jobPostingInfo: { ...minimal, externalUrl: url.replace("Engineer_R1", "Engineer_R2"), canApply: false } };
  await assert.rejects(run, { name: "WebDiscoveryRequestError", message: "identity-mismatch" });
  payload = { jobPostingInfo: { ...minimal, posted: true, canApply: true, endDate: "2026-02-30" } };
  await assert.rejects(run, { name: "WebDiscoveryRequestError", message: "source-changed" });
});

test("Workday CXS uses the allowed board query and checks details returned on later pages", async () => {
  const board = workdayBoard("https://fixture.wd3.myworkdayjobs.com/External")!;
  const source = await workdaySource(board, "Fixture");
  const postedPath = "/job/Shanghai/Software-Engineer_FIX01";
  const requests: [string, number, number][] = [];
  const transport: SourceTransport = {
    async searchWorkday(input) {
      if (input.url !== board.cxs + "/jobs") throw new Error("other board offline");
      assert.ok(input.source.endpointPolicy.allowedPathPrefixes.includes(new URL(input.url).pathname));
      requests.push([input.searchText, input.offset, input.limit]);
      const jobPostings = input.offset ? [{ externalPath: postedPath }, { externalPath: "/job/../job/raw" }]
        : Array.from({ length: 20 }, (_, index) => ({ externalPath: "/job/general/support-" + index }));
      return { url: input.url, status: 200, headers: { "content-type": "application/json" },
        text: JSON.stringify({ total: 22, jobPostings }) };
    },
    async request({ url }) {
      assert.ok(!url.endsWith("siteMap.xml"), "CXS selection does not fall back to a sitemap");
      if (url !== board.cxs + postedPath) return { url, status: 404, headers: {}, text: "" };
      return { url, status: 200, headers: { "content-type": "application/json" }, text: JSON.stringify({
        jobPostingInfo: { title: "Software Engineer", jobReqId: "FIX01", jobPostingSiteId: "External", externalUrl: board.home + postedPath,
          jobDescription: "Develop C# services.", location: "Shanghai", country: { descriptor: "China" }, canApply: true, posted: true },
        hiringOrganization: { name: "Fixture" },
      }) };
    },
  };
  const result = await discoverWorkdayJobs({ role: "Software Engineer", skills: ["C#"], region: "上海" }, { context, transport, registeredSources: [source] });
  assert.deepEqual(requests, [["Software Engineer", 0, 20], ["Software Engineer", 20, 20], ["C#", 0, 20], ["C#", 20, 20]]);
  assert.deepEqual(result.candidates.map(candidate => candidate.jobId), ["FIX01"]);
  assert.equal(result.candidates[0]?.sourceId, source.sourceId);
  assert.equal(result.candidates[0]?.availability, "open");
  assert.ok(result.warnings.some(warning => warning.includes("只完成部分覆盖")));
});

test("Workday CXS verification does not issue details or alternate enumeration and exports an origin block", async () => {
  const board = workdayBoard("https://fixture.wd3.myworkdayjobs.com/External")!;
  const source = await workdaySource(board, "Fixture");
  let requests = 0;
  const transport: SourceTransport = {
    async searchWorkday(input) {
      if (input.url !== board.cxs + "/jobs") throw new Error("other board offline");
      requests++;
      return { url: input.url, status: 403, headers: {}, text: "" };
    },
    async request() { assert.fail("The verification response prohibits alternate requests"); },
  };
  const result = await discoverWorkdayJobs({ role: "Engineer", skills: ["C#"] }, { context, transport, registeredSources: [source] });
  assert.equal(requests, 1);
  assert.equal(result.status, "provider-unavailable");
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.sourceDeferrals, [{ url: board.home, outcome: "blocked", code: "needs-human-verification" }]);
});
