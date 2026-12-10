import assert from "node:assert/strict";
import test from "node:test";
import { discoverOfficialJobs, type OfficialJobDiscoveryExecution } from "../src/official-job-discovery.js";
import { inspectOfficialJobPage } from "../src/official-job-page.js";
import type { SourceTransport } from "../src/contracts.js";
import { createControlledSourceTransport } from "../src/transport.js";

const now = "2026-11-21T03:30:00.000Z";
const request = { role: "Backend Engineer", skills: ["C#"], secondarySkills: ["Vue"], region: "Shanghai", preferLowTravel: true };
const detailUrl = "https://careers.firgrove.com/jobs/1681";
const atsUrl = "https://jobs.smartrecruiters.com/Firgrove/744000123456789-backend-engineer";
function detail(url: string, fields: Record<string, unknown> = {}, extra = "") {
  const posting = { "@context": "https://schema.org", "@type": "JobPosting", url, title: "Backend Engineer",
    identifier: { value: "1681" }, hiringOrganization: { "@type": "Organization", name: "Firgrove", sameAs: "https://www.firgrove.com" },
    description: "<p>Build C# systems with Vue. No travel required.</p>",
    jobLocation: { "@type": "Place", address: { addressLocality: "Shanghai", addressCountry: "CN" } }, ...fields };
  return '<html><head><script type="application/ld+json">' + JSON.stringify(posting) + "</script></head><body><main>" + extra + "</main></body></html>";
}
function fixture(urls: string[], pages: Record<string, string>): OfficialJobDiscoveryExecution {
  const context = { requestId: "discover", observedAt: now, actorScope: "local",
    budget: { requests: 20, bytes: 2_000_000, timeoutMs: 10_000 }, signal: new AbortController().signal,
    consumeRequests() {}, consumeBytes() {}, throwIfCancelled() { this.signal.throwIfAborted(); } };
  const detailTransport: SourceTransport = { async request({ url, source }) {
    assert.deepEqual(source.endpointPolicy.allowedHosts, [new URL(url).hostname]);
    assert.equal(source.endpointPolicy.allowRedirects, false);
    return { url, status: pages[url] ? 200 : 404, headers: {}, text: pages[url] ?? "" };
  } };
  return { context, transport: { async request() { throw new Error("Unexpected invocation"); } }, detailTransport,
    searchProvider: { async search({ query, companyName }) {
      assert.equal(companyName, ""); assert.ok(query.includes("Shanghai"));
      return { results: urls.map(url => ({ url, title: "Search result", snippet: "No travel! We hire for C#!" })), partial: false };
    } } };
}
test("discovers employers without registration and keeps distinct publishers with matching document identifiers", async () => {
  const run = fixture([detailUrl, atsUrl, "https://market.example.com/jobs/1681"], {
    [detailUrl]: detail(detailUrl), [atsUrl]: detail(atsUrl), "https://market.example.com/jobs/1681": "<h1>Results</h1>",
  });
  const results = await discoverOfficialJobs(request, run);
  assert.ok(results.queries.some(query => query.includes("site:jobs.smartrecruiters.com")));
  assert.ok(results.queries.some(query => query.includes("site:myworkdayjobs.com")));
  assert.equal(results.candidates.length, 3);
  const [match, ats, lead] = results.candidates;
  assert.equal(ats?.url, atsUrl);
  assert.equal(ats?.jobId, "744000123456789");
  assert.equal(match?.company, "Firgrove"); assert.equal(match?.companyWebsite, "https://www.firgrove.com/"); assert.equal(match?.verification, "official-detail");
  assert.match(match!.location!, /Shanghai/); assert.equal(match!.jobId, "1681");
  assert.deepEqual(match!.matchedSkills, ["C#", "Vue"]); assert.equal(match!.travel, "not-required");
  assert.match(match!.travelEvidence!, /No travel required/); assert.equal(match!.availability, "unknown");
  assert.equal(lead?.verification, "unverified-lead"); assert.equal(lead?.travel, "unknown"); assert.deepEqual(lead?.matchedSkills, []);
});
test("requires employer association even for structured postings; ATS tenant must agree with employer", () => {
  for (const raw of ["https://jobboard.example.org/jobs/1681", "https://jobs.smartrecruiters.com/Different/744000123456789-backend"]) {
    const page = inspectOfficialJobPage(detail(raw), new URL(raw), request, [], now);
    assert.ok(page && typeof page === "object"); assert.equal(page.verification, "unverified-lead");
  }
  const page = inspectOfficialJobPage(detail(atsUrl), new URL(atsUrl), request, [], now);
  assert.ok(page && typeof page === "object"); assert.equal(page.verification, "official-detail");
});
test("explicit expiry, closure and removed pages are excluded; page without JobPosting can still identify an employer JD", async () => {
  const old = detailUrl + "-old", closed = detailUrl + "-closed", missing = detailUrl + "-missing";
  const html = '<html><head><meta property="og:site_name" content="Firgrove"></head><body><main><h1>Backend Engineer</h1><h2>Responsibilities</h2><p>Build services.</p><h2>Qualifications</h2><p>C# required. Travel up to 10%.</p><a href="/apply">Apply now</a></main></body></html>';
  const result = await discoverOfficialJobs(request, fixture([old, closed, missing, detailUrl], {
    [old]: detail(old, { validThrough: "2026-11-01" }),
    [closed]: detail(closed, {}, "<p>This job is no longer available.</p>"), [detailUrl]: html,
  }));
  assert.equal(result.candidates.length, 1); assert.equal(result.candidates[0]?.verification, "official-detail");
  assert.equal(result.candidates[0]?.travel, "low-frequency"); assert.ok(result.warnings.some(warning => warning.includes("3 个结果")));
  assert.ok((inspectOfficialJobPage(detail(detailUrl, {}, "<p>This vacancy has now expired.</p>"), new URL(detailUrl), request, [], now) as { closure?: unknown }).closure);
});
test("a related posting's closure banner does not retire the current open job", () => {
  const url = "https://careers.firgrove.com/jobs/1681";
  const body = '<h1>Software Engineer</h1><p>Currently accepting applications</p><a href="/apply">Apply now</a>' +
    '<div class="related-jobs"><p>招聘已结束</p><p>This position is closed.</p></div>';
  const value = inspectOfficialJobPage(detail(url, {}, body), new URL(url), request, [], now);
  assert.ok(value && typeof value !== "string" && !("closure" in value));
  assert.equal(value.availability, "open");
});

test("public destination policy rejects internal DNS results before dispatch and keeps snippets out of evidence", async () => {
  const run = fixture(["https://careers.unit.example/jobs/1681"], {});
  let sent = false;
  run.detailTransport = createControlledSourceTransport({
    allowFakeIp: false, resolve: async () => [{ address: "127.0.0.1", family: 4 }],
    send: async () => { sent = true; throw new Error("unexpected dispatch"); },
  });
  const result = await discoverOfficialJobs(request, run);
  assert.deepEqual(result.candidates, []); assert.equal(sent, false); assert.equal(result.status, "partial");
});
test("missing provider reports unavailable and a cancelled search cannot issue another query", async () => {
  const run = fixture([], {});
  assert.equal((await discoverOfficialJobs(request, { ...run, searchProvider: undefined })).status, "provider-unavailable");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(discoverOfficialJobs(request, { ...run, context: { ...run.context, signal: controller.signal,
    throwIfCancelled() { this.signal.throwIfAborted(); } } }));
});

test("skills alone can discover employers; a result board is reviewable and keeps the verified tenant", async () => {
  const input = { ...request, role: "" };
  const run = fixture([atsUrl], { [atsUrl]: detail(atsUrl) });
  const result = await discoverOfficialJobs(input, run);
  const board = result.candidates[0]!.sourceProposal!;
  assert.equal(board.adapterId, "smartrecruiters"); assert.equal(board.enabled, false); assert.equal(board.status, "needs-review");
  assert.equal(board.options!.companyIdentifier, "Firgrove");
  const repeat = await discoverOfficialJobs(input, { ...run, registeredSources: [{ ...board, sourceId: "installed" }] });
  assert.equal(repeat.candidates[0]?.sourceId, "installed"); assert.equal(repeat.candidates[0]?.sourceProposal, undefined);
  await assert.rejects(discoverOfficialJobs({ ...request, role: "", skills: [] }, run));
});
test("travel and employer ownership labels use the job's own evidence", async () => {
  const { describeJobPreferences } = await import("../src/official-job-preferences.js");
  const fields = describeJobPreferences("Firgrove is a French multinational. Expected travel: 0–10%.", "Firgrove");
  assert.equal(fields.travel, "low-frequency"); assert.equal(fields.employerNature, "foreign-disclosed");
  assert.match(fields.employerNatureEvidence!, /French multinational/);
  assert.equal(describeJobPreferences("Our client is a French multinational. Travel required up to 40%.", "Firgrove").employerNature, "unknown");
  assert.equal(describeJobPreferences("Our client is a French multinational. Travel required up to 40%.", "Firgrove").travel, "required");
  assert.equal(describeJobPreferences("Travel (required estimated % of time)\nWill travel about 15% of time to work together with global R&D center or local partner.", "Firgrove").travel, "required");
  assert.equal(describeJobPreferences("Cut latency by 50%, no travel required.", "Firgrove").travel, "not-required");
  assert.equal(describeJobPreferences("我们是一家致力服务于德国企业客户的软件团队。", "Firgrove").employerNature, "unknown");
  assert.equal(describeJobPreferences("No travel expenses are reimbursed.", "Firgrove").travel, "mentioned");
  assert.equal(describeJobPreferences("We welcome global customers.", "Firgrove").employerNature, "unknown");
});
test("only a disclosed low-travel requirement enters the low-travel priority list", async () => {
  const { describeJobPreferences } = await import("../src/official-job-preferences.js");
  const { assessJobWatchMatch } = await import("../src/job-watch-match.js");
  const settings = { ...request, role: "Software Engineer", skills: ["C#"], preferLowTravel: true, preferForeignEmployer: false };
  const checks = [
    ["Frequent travel is required, with occasional on-call support.", "required", "related"],
    ["需要经常出差，偶尔参与内部培训。", "required", "related"],
    ["Travel Required: None", "not-required", "priority"],
    ["Travel Required:\r\n0%", "not-required", "priority"],
    ["出差比例：25%", "required", "related"],
    ["Travel Required: 0% – 25%", "required", "related"],
    ["Travel Required: 0% or 25%", "required", "related"],
    ["Occasional domestic travel required.", "low-frequency", "priority"],
    ["没有披露相关条件。", "unknown", "confirm"],
    ["Travel Required: Unknown", "mentioned", "related"],
    ["Travel: None\nOccasional travel required.", "mentioned", "related"],
    ["No travel required except for customer visits.", "mentioned", "related"],
    ["No travel required, except for customer visits.", "mentioned", "related"],
  ] as const;
  for (const [line, expected, tier] of checks) {
    const description = `Requirements:\nProfessional experience in C# is required.\n${line}`;
    const preferences = describeJobPreferences(description, "Firgrove");
    assert.equal(preferences.travel, expected, line);
    if (expected !== "unknown") assert.ok(preferences.travelEvidence, line);
    assert.equal(assessJobWatchMatch({
      url: detailUrl, title: "Software Engineer", company: "Firgrove", description,
      verification: "official-detail", availability: "open", matchedSkills: ["C#"], ...preferences,
    }, settings)?.tier, tier, line);
  }
});
test("recognized public ATS boards preserve the publisher and regional host", async () => {
  const { companyBoardFromOfficialJob } = await import("../src/career-discovery.js");
  for (const [url, kind] of [
    ["https://job-boards.greenhouse.io/firgrove/jobs/11232", "greenhouse"],
    ["https://jobs.lever.co/firgrove/1abd22ac-ef02-4217-8111-aadcbf68ccef", "lever"],
    ["https://jobs.eu.lever.co/firgrove/1abd22ac-ef02-4217-8111-aadcbf68ccef", "lever"],
    ["https://jobs.ashbyhq.com/firgrove/1abd22ac-ef02-4217-8111-aadcbf68ccef", "ashby"],
    [atsUrl, "smartrecruiters"],
  ] as const) {
    const { sourceProposal } = await companyBoardFromOfficialJob({ url, verification: "official-detail", company: "Firgrove" });
    assert.equal(sourceProposal?.adapterId, kind);
    if (url.includes(".eu.lever.")) assert.match(sourceProposal?.entryUrl ?? "", /^https:\/\/api\.eu\.lever\.co\//);
    assert.deepEqual(await companyBoardFromOfficialJob({ url, verification: "unverified-lead", company: "Firgrove" }), {});
  }
});
test("Workable refreshes one identified company; keeps pagination and rejects changed employer", async () => {
  const { workableAdapter, workableCompanyBoard } = await import("../src/adapters/workable.js");
  const id = "05dd971a-afcf-4281-bcb1-151ba421f2cd", name = "Firgrove";
  const { sourceProposal: source } = await workableCompanyBoard(id, name, "https://jobs.workable.com/company/a1b2/jobs-at-firgrove");
  assert.ok(source); assert.equal(source.enabled, false);
  assert.equal((await workableCompanyBoard(id, name, source.attribution.homepageUrl!, [{ ...source, sourceId: "existing" }])).sourceId, "existing");
  const run = fixture([], {});
  const job = { id: "post-a", title: "C# Engineer", company: { id }, state: "published", description: "<p>Develop backend services.</p>",
    url: "https://jobs.workable.com/view/abc/engineer", location: { city: "Shanghai", countryName: "China" } };
  const request = { source, context: run.context, scope: { roles: [], regions: [], companyNames: [] }, transport: {
    async request({ url }: {url: string}) {
      assert.ok(url.startsWith(source.entryUrl!));
      return { url, status: 200, headers: {}, text: JSON.stringify({ id, title: name, workableUid: id, jobs: [job, { ...job, company: { id: "another" } }],
        totalSize: 4, ...(url.endsWith("pageToken=cGFnZQ%3D%3D") ? {} : { nextPageToken: "cGFnZQ==" }) }) };
    } } };
  const result = await workableAdapter.list(request);
  assert.equal(result.records.length, 1); assert.equal(result.records[0]?.companyName, name);
  assert.equal(result.records[0]?.locations[0]?.city, "Shanghai"); assert.equal(result.nextCursor, "cGFnZQ==");
  const second = await workableAdapter.list({ ...request, cursor: result.nextCursor }); assert.equal(second.nextCursor, undefined);
  await assert.rejects(workableAdapter.list({ ...request, source: { ...source, options: { companyId: "different" } } }));
});

test("Chinese city aliases match structured office evidence and a known incompatible city is omitted", async () => {
  const other = detailUrl + "-another";
  const result = await discoverOfficialJobs({ ...request, region: "上海" }, { ...fixture([detailUrl, other], {
    [detailUrl]: detail(detailUrl),
    [other]: detail(other, { jobLocation: { address: { addressLocality: "Beijing", addressCountry: "CN" } } }),
  }), searchProvider: { async search() { return { results: [{ url: detailUrl }, { url: other }], partial: false }; } } });
  assert.deepEqual(result.candidates.map(job => job.url), [detailUrl]);
  assert.ok(result.warnings.some(text => text.includes("地点")));
});

test("a nationwide SmartRecruiters search discovers unrelated tenants dynamically and distinguishes a related technology from a resume skill", async () => {
  const { discoverSmartRecruitersJobs } = await import("../src/smartrecruiters-job-search.js");
  const { interleaveEmployers, discoveryRegion } = await import("../src/official-discovery-coverage.js");
  const employers = ["AtlasOne", "Firgrove", "StaffingDesk"];
  const listed = employers.map((tenant, index) => ({
    id: String(744000178000001 + index), company: { identifier: tenant, name: tenant }, name: "Software Developer",
    location: { country: "cn", city: index ? "Suzhou" : "Shanghai", region: "Jiangsu" },
  }));
  const wrongRegion = { ...listed[0]!, id: "744000178000004", location: { country: "us", city: "Shanghai" } };
  const inactive = { ...listed[0]!, id: "744000178000005" };
  const wrongTenant = { ...listed[0]!, id: "744000178000006" };
  const noSkill = { ...listed[0]!, id: "744000178000007" };
  const all = [...listed, wrongRegion, inactive, wrongTenant, noSkill];
  const actualReads = new Set<string>();
  const run = fixture([], {});
  run.transport = { async request({ url }) {
    actualReads.add(url);
    const target = new URL(url);
    let data;
    if (target.pathname === "/sr-jobs/search") {
      assert.ok(target.searchParams.get("keyword"));
      data = { content: all };
    } else if (target.pathname.endsWith("/postings")) {
      assert.equal(target.searchParams.get("country"), "cn");
      data = { content: all.filter(job => job.company.identifier === target.pathname.split("/")[3]) };
    } else {
      const id = target.pathname.split("/").at(-1), job = all.find(item => item.id === id)!;
      data = { ...job, active: id !== inactive.id, visibility: "PUBLIC", company: id === wrongTenant.id ? listed[1]!.company : job.company,
        postingUrl: "https://jobs.smartrecruiters.com/" + job.company.identifier + "/" + id + "-software",
        jobAd: { sections: { jobDescription: { text: job === listed[2] ? "Our client is hiring a C# developer." : "Develop services." },
          qualifications: { text: job === noSkill ? "Python" : job === listed[0] ? "Experience with .NET." : "Experience with C#." } } } };
    }
    return { url, status: 200, headers: { "content-type": "application/json" }, text: JSON.stringify(data) };
  } };
  const input = { ...request, region: "中国", secondarySkills: ["Python"] };
  const result = await discoverSmartRecruitersJobs(input, run);
  assert.equal(result.candidates.length, 2);
  assert.deepEqual(result.candidates.find(item => item.company === "AtlasOne")!.matchedSkills, []);
  assert.deepEqual(result.candidates.find(item => item.company === "AtlasOne")!.relatedSkills, [".NET"]);
  assert.ok(result.candidates.every(job => job.sourceProposal?.enabled === false && job.sourceProposal.options?.companyIdentifier === job.company));
  assert.ok(![...actualReads].some(url => url.endsWith(wrongRegion.id)));
  const city = await discoverSmartRecruitersJobs({ ...input, region: "上海" }, run);
  assert.deepEqual(city.candidates.map(job => job.company), ["AtlasOne"]);
  assert.equal(discoveryRegion("China").city, undefined);
  assert.deepEqual(interleaveEmployers(["a1","a2","a3","b1","b2","c1"], item => item[0]!), ["a1","b1","c1","a2","b2","a3"]);
});


test("initial web search uses Workday detail evidence for an unknown tenant without falling back to a stale page", async () => {
  const job = "https://unknown-tenant.wd3.myworkdayjobs.com/External/job/Shanghai/Backend-Engineer_1";
  const api = "https://unknown-tenant.wd3.myworkdayjobs.com/wday/cxs/unknown-tenant/External/job/Shanghai/Backend-Engineer_1";
  const execution = fixture([job], { [job]: detail(job), [api]: JSON.stringify({ jobPostingInfo: {
    jobReqId: "1", jobPostingSiteId: "External", externalUrl: job, posted: false,
  } }) });
  const result = await discoverOfficialJobs(request, execution);
  assert.equal(result.candidates.length, 0);
  assert.deepEqual(result.closures, [{ url: job, evidenceUrl: api, observedAt: now, reason: "posting-not-published",
    workday: { tenant: "unknown-tenant", site: "External", nativeJobId: "1" } }]);
});

test("Workable consumes locally capped rows before using the vendor's next-page token", async () => {
  const { workableAdapter, workableCompanyBoard } = await import("../src/adapters/workable.js");
  const id = "05dd971a-afcf-4281-bcb1-151ba421f2cd";
  const { sourceProposal } = await workableCompanyBoard(id, "Firgrove", "https://jobs.workable.com/company/fixture/firgrove");
  assert.ok(sourceProposal);
  const source = { ...sourceProposal, refreshPolicy: { ...sourceProposal.refreshPolicy, maxRecords: 2 } };
  let first = ["a", "b", "c", "d", "e"];
  const tokens: Array<string | null> = [];
  const input = { source, context: fixture([], {}).context, scope: { roles: [], regions: [], companyNames: [] }, transport: {
    async request({ url }: {url: string}) {
      const token = new URL(url).searchParams.get("pageToken");
      tokens.push(token);
      const rows = token ? ["f", "g"] : first;
      return { url, status: 200, headers: {}, text: JSON.stringify({ id, title: "Firgrove", workableUid: id, jobs: rows.map(code => ({
        id: code, title: "C# Engineer " + code, state: "published", company: { id }, url: "https://jobs.workable.com/view/" + code + "/engineer",
      })), ...(!token ? { nextPageToken: "Y29udGludWU=" } : {}) }) };
    },
  } };
  const p1 = await workableAdapter.list(input);
  assert.equal(p1.coverage.fetchedRecords, 2);
  assert.ok(p1.nextCursor);
  const p2 = await workableAdapter.list({ ...input, cursor: p1.nextCursor });
  const p3 = await workableAdapter.list({ ...input, cursor: p2.nextCursor });
  assert.equal(p3.nextCursor, "Y29udGludWU=");
  const p4 = await workableAdapter.list({ ...input, cursor: p3.nextCursor });
  assert.deepEqual(tokens, [null, null, null, "Y29udGludWU="]);
  assert.deepEqual([p1,p2,p3,p4].flatMap(page => page.records.map(item => item.sourceRecordId)), ["a","b","c","d","e","f","g"]);
  first = [...first].reverse();
  const { SourceCursorChangedError } = await import("../src/contracts.js");
  await assert.rejects(workableAdapter.list({ ...input, cursor: p1.nextCursor }), SourceCursorChangedError);
});

test("boutique ATS discovery, education-gate classification, and watch tiering favor degree-friendly smaller foreign employers", async () => {
  const { describeJobPreferences } = await import("../src/official-job-preferences.js");
  const { assessJobWatchMatch } = await import("../src/job-watch-match.js");
  const { rankOfficialJob } = await import("../src/official-job-discovery.js");

  const friendly = describeJobPreferences(
    "Firgrove is a German hidden champion with a small engineering team and flat hierarchy. Requirements: BS in CS or equivalent practical experience.",
    "Firgrove",
  );
  assert.equal(friendly.educationGate, "friendly");
  assert.match(friendly.educationEvidence!, /equivalent practical experience/);
  assert.equal(friendly.companyScale, "boutique");
  assert.equal(friendly.employerNature, "foreign-disclosed");

  const flexible = describeJobPreferences("Requirements: C# experience. Bachelor's degree preferred.", "Firgrove");
  assert.equal(flexible.educationGate, "flexible");

  const strict = describeJobPreferences("任职要求：全日制统招本科及以上学历，熟练掌握 C#。", "Firgrove");
  assert.equal(strict.educationGate, "strict");

  const noGate = describeJobPreferences(
    "Responsibilities: Build distributed C# and .NET backend services, collaborate closely with product engineers across Shanghai and Europe, maintain automated tests and CI pipelines, and ship reliable production releases.",
    "Firgrove",
  );
  assert.equal(noGate.educationGate, "not-mentioned");

  // Personio boutique ATS tenant verification
  const personioUrl = "https://firgrove.jobs.personio.de/job/998877";
  const personioParsed = inspectOfficialJobPage(detail(personioUrl), new URL(personioUrl), request, [], now);
  assert.ok(personioParsed && typeof personioParsed === "object" && !("closure" in personioParsed));
  assert.equal(personioParsed.verification, "official-detail");
  assert.equal(personioParsed.jobId, "998877");

  // Boutique discovery query generation & ranking
  const boutiqueInput = { ...request, preferBoutiqueEmployer: true, avoidStrictDegree: true, preferForeignEmployer: true };
  const ghUrl = "https://boards.greenhouse.io/firgrove/jobs/445566";
  const wdUrl = "https://microsoft.wd5.myworkdayjobs.com/Global/job/Shanghai/Engineer_1";
  const discovery = await discoverOfficialJobs(boutiqueInput, fixture([ghUrl], { [ghUrl]: detail(ghUrl) }));
  assert.ok(discovery.queries.some(q => q.includes("site:boards.greenhouse.io")));
  assert.ok(discovery.queries.some(q => q.includes("site:jobs.personio.de")));
  assert.equal(discovery.queries.some(q => q.includes("site:myworkdayjobs.com")), false);

  const boutiqueCandidate = {
    ...friendly,
    url: ghUrl, title: "C# Engineer", company: "Firgrove", description: "Requirements: C# experience. BS or equivalent practical experience.",
    verification: "official-detail" as const, verificationEvidence: "Greenhouse tenant", availability: "open" as const,
    matchedSkills: ["C#"], travel: "not-required" as const, travelEvidence: "No travel required.",
  };
  const giantStrictCandidate = {
    url: wdUrl, title: "C# Engineer", company: "Microsoft", description: "Requirements: C# experience. 全日制统招本科及以上学历。",
    verification: "official-detail" as const, verificationEvidence: "Workday tenant", availability: "open" as const,
    matchedSkills: ["C#"], travel: "not-required" as const, travelEvidence: "No travel required.",
    educationGate: "strict" as const, educationEvidence: "全日制统招本科及以上学历",
    companyScale: "enterprise" as const, companyScaleEvidence: "大型跨国集团（Microsoft）",
  };
  assert.ok(rankOfficialJob(boutiqueCandidate, boutiqueInput) > rankOfficialJob(giantStrictCandidate, boutiqueInput) + 200);
  assert.equal(assessJobWatchMatch(boutiqueCandidate, boutiqueInput)?.tier, "priority");
  assert.equal(assessJobWatchMatch(giantStrictCandidate, boutiqueInput)?.tier, "related");
  assert.equal(assessJobWatchMatch({ ...boutiqueCandidate, educationGate: flexible.educationGate, educationEvidence: flexible.educationEvidence }, boutiqueInput)?.tier, "confirm");
});

test("boutique ATS direct scanner dynamically discovers boards from live hiring feeds & user-registered sources with zero hardcoded employers", async () => {
  const {
    parseRecognizedAtsUrl,
    sourceFromCustomAtsUrl,
    discoverBoutiqueAtsJobs,
  } = await import("../src/boutique-ats-job-search.js");

  assert.equal(parseRecognizedAtsUrl("https://boards.greenhouse.io/dynamic-firm/jobs/7001")?.adapterId, "greenhouse");
  const customGh = await sourceFromCustomAtsUrl("https://boards.greenhouse.io/acme-craft/jobs/9911", "Acme Craft");
  assert.equal(customGh?.adapterId, "greenhouse");
  assert.equal(customGh?.options?.boardToken, "acme-craft");

  const customEuLever = await sourceFromCustomAtsUrl("https://jobs.eu.lever.co/euro-automation/123", "Euro Automation");
  assert.equal(customEuLever?.adapterId, "lever");
  assert.equal(customEuLever?.entryUrl, "https://api.eu.lever.co/v0/postings/euro-automation?mode=json");

  const customAshby = await sourceFromCustomAtsUrl("https://jobs.ashbyhq.com/tinycloud", "TinyCloud");
  assert.equal(customAshby?.adapterId, "ashby");

  const customSr = await sourceFromCustomAtsUrl("https://careers.smartrecruiters.com/HiddenChamp", "HiddenChamp");
  assert.equal(customSr?.adapterId, "smartrecruiters");
  assert.deepEqual(customSr?.remoteFilters, ["roles"]);

  // Reject unsafe or invalid URLs
  assert.equal(await sourceFromCustomAtsUrl("http://boards.greenhouse.io/acme", "Acme"), undefined);
  assert.equal(await sourceFromCustomAtsUrl("https://user:pass@boards.greenhouse.io/acme", "Acme"), undefined);
  assert.equal(await sourceFromCustomAtsUrl("https://boards.greenhouse.io/bad.slug", "Acme"), undefined);
  assert.equal(await sourceFromCustomAtsUrl("https://unknown.example.com/acme", "Acme"), undefined);

  const run = fixture([], {});
  run.transport = {
    async request({ url }) {
      if (url.startsWith("https://hn.algolia.com/api/v1/search_by_date?tags=story")) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({ hits: [{ objectID: "50338728", title: "Ask HN: Who is hiring? (November 2026)" }] }),
        };
      }
      if (url.startsWith("https://hn.algolia.com/api/v1/search_by_date?tags=comment")) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            hits: [
              {
                objectID: "90001",
                comment_text: "OctoCraft | Remote (APAC / Global) | Full-time | C# / .NET<p>Apply at https:&#x2F;&#x2F;boards.greenhouse.io&#x2F;octocraft",
              },
            ],
          }),
        };
      }
      if (url === "https://boards-api.greenhouse.io/v1/boards/octocraft/jobs?content=true") {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            jobs: [
              {
                id: 7001,
                title: "Senior C# .NET Software Engineer",
                absolute_url: "https://boards.greenhouse.io/octocraft/jobs/7001",
                location: { name: "Remote - APAC" },
                content: "<p>Build distributed systems in C# and .NET with TypeScript. BS or equivalent practical experience.</p>",
              },
              {
                id: 7002,
                title: "Senior C# .NET Software Engineer (US)",
                absolute_url: "https://boards.greenhouse.io/octocraft/jobs/7002",
                location: { name: "Remote - US Only" },
                content: "<p>Build systems in C# and .NET.</p>",
              },
            ],
          }),
        };
      }
      if (url === "https://api.eu.lever.co/v0/postings/euro-automation?mode=json&limit=40") {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify([
            {
              id: "lev-1",
              text: "Industrial C# Automation Engineer",
              hostedUrl: "https://jobs.eu.lever.co/euro-automation/lev-1",
              workplaceType: "onsite",
              categories: { location: "Shanghai, China" },
              descriptionPlain: "Develop C# equipment control software in Shanghai. No degree gate; practical experience valued.",
            },
          ]),
        };
      }
      if (url === "https://api.ashbyhq.com/posting-api/job-board/tinycloud?includeCompensation=true") {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            jobs: [
              {
                id: "ash-1",
                title: "Full Stack Engineer",
                isListed: true,
                isRemote: true,
                location: "Remote (Global)",
                jobUrl: "https://jobs.ashbyhq.com/tinycloud/ash-1",
                descriptionPlain: "Build developer tools with TypeScript and C# integrations.",
              },
            ],
          }),
        };
      }
      if (url.startsWith("https://api.smartrecruiters.com/v1/companies/HiddenChamp/postings?")) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            content: [{ id: "744000999888777", name: "Automation Software Engineer", location: { country: "cn", city: "Shanghai" } }],
          }),
        };
      }
      if (url === "https://api.smartrecruiters.com/v1/companies/HiddenChamp/postings/744000999888777") {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            id: "744000999888777",
            name: "Automation Software Engineer",
            active: true,
            visibility: "PUBLIC",
            company: { identifier: "HiddenChamp", name: "HiddenChamp" },
            postingUrl: "https://jobs.smartrecruiters.com/HiddenChamp/744000999888777-automation-software-engineer",
            location: { city: "Shanghai", country: "CN", fullLocation: "Shanghai, China" },
            jobAd: {
              sections: {
                jobDescription: { text: "<p>Develop control systems using C# and .NET.</p>" },
                qualifications: { text: "<p>3+ years C# experience. Bachelor degree preferred.</p>" },
              },
            },
          }),
        };
      }
      return { url, status: 200, headers: {}, text: JSON.stringify({ jobs: [], content: [] }) };
    },
  };

  const scanned = await discoverBoutiqueAtsJobs(
    { role: "Software Engineer", skills: ["C#", ".NET"], secondarySkills: ["TypeScript"], region: "上海", preferBoutiqueEmployer: true, avoidStrictDegree: true },
    { ...run, registeredSources: [customEuLever!, customAshby!, customSr!] },
  );

  assert.equal(scanned.status, "partial");
  const urls = scanned.candidates.map(item => item.url);
  assert.ok(urls.includes("https://boards.greenhouse.io/octocraft/jobs/7001"), "Dynamically discovered Greenhouse APAC remote role is surfaced");
  assert.ok(!urls.includes("https://boards.greenhouse.io/octocraft/jobs/7002"), "US-only remote role is excluded when searching Shanghai");
  assert.ok(urls.includes("https://jobs.eu.lever.co/euro-automation/lev-1"), "User-registered EU Lever Shanghai role is surfaced");
  assert.ok(urls.includes("https://jobs.ashbyhq.com/tinycloud/ash-1"), "User-registered Ashby Global Remote role is surfaced");
  assert.ok(urls.includes("https://jobs.smartrecruiters.com/HiddenChamp/744000999888777-automation-software-engineer"), "User-registered SmartRecruiters Shanghai role is surfaced");
  const ghMatch = scanned.candidates.find(c => c.jobId === "7001")!;
  assert.equal(ghMatch.educationGate, "friendly");
  assert.equal(ghMatch.companyScale, "boutique");
});

test("embedded recovery is limited to a single inert posting whose explicit URL matches the requested page", () => {
  const posting = {
    "@type": "JobPosting", url: detailUrl, title: "Backend Engineer", description: "C# systems and Vue",
    hiringOrganization: { name: "Firgrove", url: "https://www.firgrove.com" },
    jobLocation: { address: { addressLocality: "Shanghai", addressCountry: "CN" } },
  };
  const page = (pageProps: object, type = "application/json") =>
    `<script id="__NEXT_DATA__" type="${type}">${JSON.stringify({ props: { pageProps } })}</script><div id="__next"></div>`;
  const inspect = (html: string) => inspectOfficialJobPage(html, new URL(detailUrl), request, [], now);
  assert.equal(inspect(page({ jobPosting: { ...posting, url: detailUrl + "-different" } })), undefined);
  assert.equal(inspect(page({ recommendedJobs: [posting] })), undefined);
  assert.equal(inspect(page({ jobPosting: posting, jobPostingJsonLd: posting })), undefined);
  assert.equal(inspect(page({ jobPosting: posting }, "text/javascript")), undefined);
});
