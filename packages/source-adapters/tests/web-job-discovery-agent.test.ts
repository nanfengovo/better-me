import assert from "node:assert/strict";
import test from "node:test";
import { createWebJobDiscoveryState, expandWebJobDiscovery, resumeBlockedWebDiscovery, webDiscoveryReadyAt, type WebJobDiscoveryState } from "../src/web-job-discovery-agent.js";
import { jobPostingJsonLdAdapter } from "../src/adapters/jobposting-jsonld.js";
import { SourceTransportError } from "../src/transport.js";
import { discoverEmployerBackground } from "../src/discovered-employer-background.js";
import type { SourceAdapterContext, SourceTransport } from "../src/contracts.js";
import type { OfficialJobDiscoveryCandidate, OfficialJobDiscoveryResult } from "../src/official-job-discovery-contracts.js";

const observedAt = "2026-11-21T00:00:00Z";
function context(): SourceAdapterContext {
  const signal = new AbortController().signal;
  return { requestId: "synthetic-discovery-exploration", actorScope: "synthetic", observedAt, signal,
    budget: { requests: 144, bytes: 64_000_000, timeoutMs: 120_000 }, consumeRequests() {}, consumeBytes() {}, throwIfCancelled() { signal.throwIfAborted(); } };
}
const input = { role: "软件工程师", skills: ["C#", ".NET"], region: "上海" };
const seed: OfficialJobDiscoveryResult = { observedAt, candidates: [], queries: [], warnings: [], status: "partial" };
function fixturePage(url: string, company: string) {
  const origin = new URL(url).origin;
  return '<html><head><script type="application/ld+json">' + JSON.stringify({
    "@context": "https://schema.org", "@type": "JobPosting", identifier: { value: "role-1" }, title: "Software Engineer",
    url, description: "Develop C# and .NET APIs. No travel required.", validThrough: "2026-12-31",
    hiringOrganization: { "@type": "Organization", name: company, sameAs: origin },
    jobLocation: { "@type": "Place", address: { addressLocality: "Shanghai", addressCountry: "CN" } },
  }) + '</script></head><body><main><h1>Software Engineer</h1><p>Currently accepting applications</p><a href="/apply/role-1">Apply now</a></main></body></html>';
}

test("successive searches discover unrelated, previously unseen official websites and generate a reusable collection from a real directory", async () => {
  const urls = ["https://careers.northstar-example.com/jobs", "https://careers.orbit-example.com/jobs"];
  const companies = ["Northstar Example", "Orbit Example"];
  const calls: string[] = [], queries: string[] = [];
  const transport: SourceTransport = { async request({ url }) {
    calls.push(url);
    const source = urls.find(entry => url.startsWith(entry));
    if (!source) throw new Error("not found");
    const text = url === source ? '<html><body><a href="/jobs/role-1">C# Software Engineer</a><a href="https://127.0.0.1/jobs">Jobs</a></body></html>'
      : fixturePage(url, companies[urls.indexOf(source)]!);
    return { url, text, status: 200, headers: { "content-type": "text/html" } };
  } };
  const state = createWebJobDiscoveryState(input, seed);
  const searchProvider = { async search({ query }: { query: string }) {
    const url = urls[Math.min(1, queries.length)]!;
    queries.push(query);
    return { results: [{ url, title: "C# job openings" }], partial: false };
  } };
  const execution = {
    context: context(),
    transport,
    detailTransport: transport,
    searchProvider,
    allowedDiscoveryHosts: ["careers.northstar-example.com", "careers.orbit-example.com"],
  };
  const first = await expandWebJobDiscovery(input, state, execution);
  assert.equal(first.candidates[0]?.company, companies[0]);
  assert.equal(first.candidates[0]?.availability, "open");
  assert.ok(first.candidates[0]?.sourceProposal);
  const proposal = first.candidates[0]!.sourceProposal!;
  assert.equal(proposal.entryUrl, urls[0]);
  assert.equal(proposal.enabled, false);
  assert.equal(proposal.adapterId, "jobposting-jsonld");
  const preview = await jobPostingJsonLdAdapter.list({ context: context(), transport, source: { ...proposal, enabled: true, status: "active" },
    scope: { roles: [], regions: [], companyNames: [] } });
  assert.equal(preview.records[0]?.url, first.candidates[0]?.url);
  const second = await expandWebJobDiscovery(input, state, execution);
  assert.equal(second.candidates[0]?.company, companies[1]);
  assert.notEqual(queries[0], queries[1]);
  assert.equal(state.knownCompanies.size, 2);
  assert.equal(calls.filter(url => url === urls[0] + "/role-1").length, 2, "only the explicit collection preview re-read the first posting");
  assert.ok(!calls.some(url => url.includes("127.0.0.1") || url.includes("/apply/")));
});

test("public role index leads reach an unknown Workday tenant and only open official postings gain a source proposal", async () => {
  const directory = "https://jobseveryhour.com";
  const home = "https://futurelabs.wd4.myworkdayjobs.com/External";
  const job = home + "/job/Shanghai/Software-Engineer_1";
  const api = "https://futurelabs.wd4.myworkdayjobs.com/wday/cxs/futurelabs/External/job/Shanghai/Software-Engineer_1";
  const manifest = home + "/siteMap.xml";
  const pages = new Map([
    [directory + "/locations/china/", '<a href="/roles/software-engineer/china/">Software Engineer</a>'],
    [directory + "/roles/software-engineer/china/", '<a href="/job/new-company-role/"><span><span class="jt">Software Engineer</span><span class="js">Future Labs · Shanghai China</span></span>C# .NET</a>'],
    [directory + "/job/new-company-role/", '<a id="apply" href="' + job + '">Apply on company site</a>'],
    [api, JSON.stringify({ jobPostingInfo: { title: "Software Engineer", jobDescription: "C# developer. No travel required.", jobReqId: "1",
      jobPostingSiteId: "External", externalUrl: job, location: "Shanghai", country: { descriptor: "China" }, canApply: true, posted: true },
      hiringOrganization: { name: "Future Labs" }, similarJobs: [] })],
    [manifest, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + job + '</loc></url></urlset>'],
  ]);
  const transport: SourceTransport = { async request({ url }) {
    const text = pages.get(url);
    if (!text) throw new Error("unexpected URL");
    return { url, text, status: 200, headers: { "content-type": url === api ? "application/json" : url === manifest ? "application/xml" : "text/html" } };
  } };
  const result = await expandWebJobDiscovery(input, createWebJobDiscoveryState(input, seed), { context: context(), transport, detailTransport: transport, allowedDiscoveryHosts: ["jobseveryhour.com"] });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.url, job);
  assert.equal(result.candidates[0]?.sourceProposal?.entryUrl, manifest);
  assert.equal(result.candidates[0]?.discoveryEvidenceUrl, directory + "/job/new-company-role/");
  const closed = JSON.parse(pages.get(api)!);
  closed.jobPostingInfo.canApply = false;
  pages.set(api, JSON.stringify(closed));
  const again = await expandWebJobDiscovery(input, createWebJobDiscoveryState(input, seed), { context: context(), transport, detailTransport: transport, allowedDiscoveryHosts: ["jobseveryhour.com"] });
  assert.equal(again.candidates.length, 0);
  assert.deepEqual(again.closures, [{ url: job, evidenceUrl: api, observedAt, reason: "applications-disabled",
    workday: { tenant: "futurelabs", site: "External", nativeJobId: "1" } }]);
  assert.equal(again.crawl?.closed, 1);
});

test("public headquarters data requires the new verified ATS tenant and the corporate website to agree", async () => {
  const claim = (value: unknown) => ({ mainsnak: { datavalue: { value } } });
  const label = (en: string) => ({ en: { value: en } });
  const candidate: OfficialJobDiscoveryCandidate = { company: "Nimbus Corporation China", url: "https://nimbus.wd1.myworkdayjobs.com/External/job/Shanghai/Developer_1",
    title: "Software Engineer", verification: "official-detail", travel: "unknown", availability: "open", matchedSkills: ["C#"], description: "C# developer" };
  const transport: SourceTransport = { async request({ url }) {
    const query = new URL(url).searchParams;
    let body: unknown;
    if (query.get("action") === "wbsearchentities") body = { search: [{ id: "Q100" }] };
    else if (query.get("action") === "wbgetclaims") body = { claims: { P17: [claim({ id: "Q30" })] } };
    else if (query.get("ids") === "Q100") body = { entities: { Q100: { labels: label("Nimbus Corporation"),
      claims: { P17: [claim({ id: "Q30" })], P159: [claim({ id: "Q200" })], P31: [claim({ id: "Q4830453" })], P856: [claim("https://nimbus.example.org/")] } } } };
    else body = { entities: { Q200: { labels: label("San Francisco") }, Q30: { labels: label("United States") } } };
    return { url, text: JSON.stringify(body), status: 200, headers: {} };
  } };
  const result = await discoverEmployerBackground(candidate, { transport, context: context() });
  // The URL's host must correspond to the actual corporate name, rather than an arbitrary public entity.
  assert.equal(result?.group.name, "Nimbus Corporation");
  assert.equal(result?.group.evidenceKind, "public-entity");
  assert.equal((await discoverEmployerBackground({ ...candidate, company: "Unrelated Employer" }, { transport, context: context() })), undefined);
});

test("queue checkpoint preserves a 503 Retry-After across restart and reports success only after the detail is read", async () => {
  const job = "https://careers.recovery-example.org/jobs/role-1";
  const sibling = "https://careers.recovery-example.org/jobs/role-2";
  let clock = Date.parse(observedAt), requests = 0;
  const queried: string[] = [];
  let checkpoint: WebJobDiscoveryState | undefined;
  const transport: SourceTransport = { async request({ url }) {
    assert.ok(url === job || url === sibling, url);
    ++requests;
    if (requests === 1) {
      clock += 2500;
      return { url, text: "Unavailable", status: 503, headers: { "retry-after": new Date(clock + 61_500).toUTCString() } };
    }
    return { url, text: fixturePage(url, "Recovery Example"), status: 200, headers: { "content-type": "text/html" } };
  } };
  const state = createWebJobDiscoveryState({ ...input, region: undefined }, seed);
  const execution = {
    context: context(), transport, detailTransport: transport, webDiscoveryNow: () => clock,
    allowedDiscoveryHosts: ["careers.recovery-example.org"],
    searchProvider: { async search({ query }: { query: string }) {
      queried.push(query);
      return { results: [job, sibling].map(url => ({ url, title: "C# Software Engineer" })), partial: false };
    } },
    onWebDiscoveryCheckpoint(state: WebJobDiscoveryState) { checkpoint = structuredClone(state); },
  };
  const criteria = { ...input, region: undefined };
  const first = await expandWebJobDiscovery(criteria, state, execution);
  const attemptAfter = Date.parse(observedAt) + 64_000;
  assert.deepEqual(first.crawl, { status: "partial", attempted: 1, completed: 0, closed: 0, blocked: 0, failed: 0, retrying: 2, nextRetryAt: attemptAfter });
  assert.equal(state.visited.has(job), false);
  assert.equal(checkpoint?.queued.find(item => item.url === job)?.lastErrorCode, "server-error");
  assert.equal(checkpoint?.queued.find(item => item.url === job)?.attempts, 1);
  assert.equal(webDiscoveryReadyAt(checkpoint!, clock, false), attemptAfter);

  // Reload the serialized request metadata and deliver duplicate leads before the retry.
  const restored = { ...checkpoint!, ...JSON.parse(JSON.stringify({ queued: checkpoint!.queued, originRetryAt: checkpoint!.originRetryAt })) };
  clock = attemptAfter - 1;
  await expandWebJobDiscovery(criteria, restored, execution);
  assert.equal(requests, 1);
  assert.equal(restored.queued.length, 2);
  assert.equal(restored.visited.has(job), false);
  clock = attemptAfter;
  const final = await expandWebJobDiscovery(criteria, restored, execution);
  assert.equal(requests, 3);
  assert.equal(final.candidates.length, 2);
  assert.equal(final.crawl?.status, "complete");
  assert.equal(final.crawl?.completed, 2);
  assert.equal(restored.visited.has(job), true);
  assert.equal(queried.length, 3);
});

test("per-request retry is bounded and a verification wall blocks sibling reads until explicit resume", async () => {
  const job = "https://careers.verification-example.org/jobs/role-1", sibling = job.replace("role-1", "role-2");
  let clock = Date.parse(observedAt), verified = false, calls = 0;
  const state = createWebJobDiscoveryState({ ...input, region: undefined }, { ...seed, candidates: [job, sibling].map(url => ({
    url, title: "C# Engineer", verification: "unverified-lead", matchedSkills: [], travel: "unknown", availability: "unknown",
  })) });
  const transport: SourceTransport = { async request({ url }) {
    calls++;
    if (!verified) return { url, status: 200, headers: {}, text: "<title>Just a moment...</title><h1>Verify you are human</h1>" };
    return { url, status: 429, headers: { "retry-after": "90" }, text: "Wait" };
  } };
  const execution = { context: context(), transport, detailTransport: transport, webDiscoveryNow: () => clock, allowedDiscoveryHosts: ["careers.verification-example.org"] };
  const criteria = { ...input, region: undefined };
  const blocked = await expandWebJobDiscovery(criteria, state, execution);
  assert.equal(blocked.crawl?.status, "blocked");
  assert.equal(state.requestFailures?.[0]?.errorCode, "needs-human-verification");
  assert.equal(blocked.closures, undefined);
  assert.equal(webDiscoveryReadyAt(state, clock, false), undefined);
  await expandWebJobDiscovery(criteria, state, execution);
  assert.equal(calls, 1);

  verified = true;
  resumeBlockedWebDiscovery(state);
  assert.equal(state.queued.length, 2);
  for (let count = 0; count < 3; count++) {
    const priorCalls = calls;
    await expandWebJobDiscovery(criteria, state, execution);
    assert.equal(calls, priorCalls + 1);
    clock += 90_000;
  }
  assert.equal(state.requestFailures?.filter(item => item.attempts === 3).length, 1);
  assert.equal(state.requestFailures?.[0]?.outcome, "failed");
  assert.equal(state.requestSummary?.status, "partial");
  assert.equal(state.visited.size, 0);
});

test("search retry reuses the frozen request, and a verified newer JD for a known URL is emitted", async () => {
  const url = "https://careers.search-recovery-example.org/jobs/role-1";
  let clock = Date.parse(observedAt);
  const criteria = { ...input, region: undefined };
  const prior: OfficialJobDiscoveryCandidate = {
    url, title: "Previous Software Engineer", company: "Search Recovery Example",
    verification: "official-detail", verificationEvidence: "fixture", matchedSkills: ["C#"], travel: "unknown",
    availability: "open", jobId: "role-1", description: "Previous JD",
  };
  const state = createWebJobDiscoveryState(criteria, { ...seed, candidates: [prior] });
  const captured: string[] = [];
  const transport: SourceTransport = { async request({ url }) {
    return { url, status: 200, headers: {}, text: fixturePage(url, prior.company!) };
  } };
  const execution = { context: context(), transport, detailTransport: transport, webDiscoveryNow: () => clock,
    allowedDiscoveryHosts: ["careers.search-recovery-example.org"],
    searchProvider: { async search({ query, page }: { query: string; page?: number }) {
      captured.push(query + "#" + page);
      if (captured.length === 1) throw new SourceTransportError("rate-limited", 429, 100);
      return { results: [], partial: false };
    } },
  };
  const first = await expandWebJobDiscovery(criteria, state, execution);
  assert.equal(first.candidates[0]?.description, "Develop C# and .NET APIs. No travel required.");
  assert.equal(state.searched.size, 0);
  assert.equal(state.searchRequest?.lastErrorCode, "rate-limited");
  clock += 99_999;
  await expandWebJobDiscovery(criteria, state, execution);
  assert.equal(captured.length, 1);
  clock += 1;
  await expandWebJobDiscovery(criteria, state, execution);
  assert.deepEqual(captured, [captured[0], captured[0]]);
  assert.equal(state.searchRequest, undefined);
});

test("Workday temporary failure and identity mismatch preserve the prior known posting", async () => {
  const url = "https://futurelabs.wd4.myworkdayjobs.com/External/job/Shanghai/Software-Engineer_1";
  const api = "https://futurelabs.wd4.myworkdayjobs.com/wday/cxs/futurelabs/External/job/Shanghai/Software-Engineer_1";
  const criteria = { ...input, region: undefined };
  const state = createWebJobDiscoveryState(criteria, { ...seed, candidates: [{
    url, title: "Software Engineer", company: "Future Labs", description: "C# developer", jobId: "1",
    verification: "official-detail", verificationEvidence: "fixture", matchedSkills: ["C#"], travel: "unknown", availability: "open",
  }] });
  let clock = Date.parse(observedAt), calls = 0;
  const transport: SourceTransport = { async request({ url: target }) {
    assert.equal(target, api);
    calls++;
    if (calls === 1) return { url: api, status: 503, headers: { "Retry-After": "30" }, text: "Unavailable" };
    return { url: api, status: 200, headers: {}, text: JSON.stringify({ jobPostingInfo: {
      jobReqId: "2", jobPostingSiteId: "External", externalUrl: url.replace("Engineer_1", "Engineer_2"), posted: false,
    } }) };
  } };
  const execution = { context: context(), transport, detailTransport: transport, webDiscoveryNow: () => clock, allowedDiscoveryHosts: ["careers.verification-example.org"] };
  const temporary = await expandWebJobDiscovery(criteria, state, execution);
  assert.equal(temporary.closures, undefined);
  assert.equal(temporary.crawl?.nextRetryAt, clock + 30_000);
  assert.equal(state.knownJobs.get(url)?.availability, "open");
  clock += 30_000;
  const mismatch = await expandWebJobDiscovery(criteria, state, execution);
  assert.equal(mismatch.crawl?.status, "failed");
  assert.equal(mismatch.closures, undefined);
  assert.equal(state.requestFailures?.[0]?.errorCode, "identity-mismatch");
  assert.equal(state.knownJobs.get(url)?.availability, "open");
  assert.equal(calls, 2);
});

test("A6: arbitrary unapproved third-party hosts are rejected with unsafe-endpoint before hitting transport", async () => {
  let called = 0;
  const transport: SourceTransport = {
    async request({ url }) {
      called++;
      return { url, status: 200, headers: {}, text: fixturePage(url, "Rogue Corp") };
    },
  };
  const rogueUrl = "https://unreviewed-thirdparty.example.com/jobs/role-1";
  const state = createWebJobDiscoveryState({ ...input, region: undefined }, {
    ...seed,
    candidates: [{ url: rogueUrl, title: "C# Engineer", verification: "unverified-lead", matchedSkills: [], travel: "unknown", availability: "unknown" }],
  });
  await expandWebJobDiscovery({ ...input, region: undefined }, state, { context: context(), transport, detailTransport: transport });
  assert.equal(called, 0, "unapproved third-party host must never reach transport");
  assert.equal(state.requestFailures?.[0]?.errorCode, "unsafe-endpoint");
});

test("official discovery renders only verified public responses and rechecks the recovered detail", async () => {
  const root = "https://careers.render-example.com/jobs";
  const job = root + "/verified";
  const otherRegion = root + "/different-region";
  const blocked = "https://careers.protected-render-example.com/jobs/login-wall";
  const changed = new Map([
    [job, '<html><body><script data-fixture="public-render"></script></body></html>'],
    [otherRegion, '<html><body><script data-fixture="other-region"></script></body></html>'],
    [blocked, '<html><head><title>Just a moment...</title></head><body><h1>Verify you are human</h1></body></html>'],
  ]);
  const seen: string[] = [];
  const transport: SourceTransport = { async request({ url }) {
    const text = changed.get(url);
    assert.ok(text, url);
    return { url, text, status: 200, headers: { "content-type": "text/html" } };
  } };
  const result = await expandWebJobDiscovery(input, createWebJobDiscoveryState(input, seed), {
    context: context(), transport, detailTransport: transport, allowedDiscoveryHosts: ["careers.render-example.com", "careers.protected-render-example.com"],
    searchProvider: { async search() { return { results: [blocked, job, otherRegion].map(url => ({ url, title: "C# Software Engineer" })), partial: false }; } },
    async renderPublicPage({ html }) {
      seen.push(html);
      assert.ok(!html.includes("Verify you are human"));
      return html.includes("other-region")
        ? fixturePage(otherRegion, "Render Example").replace("Shanghai", "Shenzhen")
        : fixturePage(job, "Render Example");
    },
  });
  assert.equal(result.crawl?.blocked, 1, JSON.stringify(result.crawl));
  assert.equal(seen.length, 2, JSON.stringify(seen));
  assert.deepEqual(result.candidates.map(candidate => candidate.url), [job]);
  assert.match(result.candidates[0]?.verificationEvidence ?? "", /离线浏览器/);
  assert.equal(result.candidates[0]?.sourceProposal, undefined);
});

test("offline directory rendering contributes same-origin leads through the controlled transport", async () => {
  const root = "https://careers.render-navigation-example.com/jobs";
  const job = root + "/positions/engineer";
  const seen: string[] = [];
  const transport: SourceTransport = { async request({ url }) {
    seen.push(url);
    const html = url === root ? "<html><body><script></script></body></html>" : fixturePage(job, "Render Navigation Example");
    return { url, text: html, status: 200, headers: { "content-type": "text/html" } };
  } };
  const result = await expandWebJobDiscovery(input, createWebJobDiscoveryState(input, seed), {
    context: context(), transport, detailTransport: transport, allowedDiscoveryHosts: ["careers.render-navigation-example.com"],
    searchProvider: { async search() { return { results: [{ url: root, title: "C# Software Engineer" }], partial: false }; } },
    async renderPublicPage() {
      return '<html><body><a href="/jobs/positions/engineer">C# Software Engineer</a>' +
        '<a href="https://off-origin-render-example.com/jobs">Careers</a></body></html>';
    },
  });
  assert.deepEqual(seen, [root, job]);
  assert.equal(result.candidates[0]?.url, job);
  assert.equal(result.candidates[0]?.sourceProposal, undefined);
});
