import assert from "node:assert/strict";
import test from "node:test";
import { ToolError, type SourceDefinition } from "@better-me/opportunities";
import { EmployerSignalSearchInputSchema, EmployerSignalSearchRequestSchema, EmployerSignalSearchResultSchema, EmployerSignalSchema, hasEmployerContact } from "../src/browser-contracts.js";
import type { SourceAdapterContext, SourceTransportResponse, SourceTransport } from "../src/contracts.js";
import { employerSignalProvider, searchEmployerSignals } from "../src/employer-signals.js";

const at = "2026-04-14T00:00:00.000Z";
const source: SourceDefinition = {
  sourceId: "no-website", name: "No URLs", adapterId: "no-external-sites", adapterVersion: "1",
  capabilities: ["discover-sources"], entityType: "company-directory", runtime: ["local-service"], status: "active", enabled: true, remoteFilters: [],
  endpointPolicy: { allowedHosts: [], allowedPathPrefixes: [], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "Synthetic", usage: "link-only", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 20, maxPages: 1, requestsPerMinute: 10 },
};
type Call = Parameters<SourceTransport["request"]>[0];
function fixture(feed: (url: URL) => Partial<SourceTransportResponse>) {
  const requests: Call[] = [], controller = new AbortController();
  const context: SourceAdapterContext = {
    requestId: "signal-test", actorScope: "synthetic", signal: controller.signal, observedAt: at,
    budget: { requests: 4, bytes: 2_000_000, timeoutMs: 1000 }, consumeRequests() {}, consumeBytes() {},
    throwIfCancelled() { if (controller.signal.aborted) throw new ToolError("cancelled"); },
  };
  return {
    source, context, requests, controller, employerSignals: "bing-rss" as const,
    transport: { async request(input: Call) {
      requests.push(input);
      return { url: input.url, status: 200, headers: { "content-type": "application/xml; charset=utf-8" }, text: "", ...feed(new URL(input.url)) };
    } },
  };
}
const input = { query: "Turku materials R&D", consent: true };
const rss = (content: string) => "<rss><channel><title>results</title>" + content + "</channel></rss>";
const item = (link: string, title = "Turku materials conference", extra = "") =>
  "<item><title>" + title + "</title><link>" + link + "</link>" + extra + "</item>";
const valid = item("https://observer.example.org/notice");
const isError = (code: string) => (error: unknown) => error instanceof ToolError && error.code === code;

test("public search syntax preserves multilingual and technical terms, excludes private context and URLs", () => {
  assert.equal(hasEmployerContact("2026-12-15 活动，另见 ２０２４／０３／１２ 公示"), false);
  assert.equal(hasEmployerContact("2026-12-15 活动　电话 ０１０-１２３４５６７８"), true);
  for (const query of ["C# .NET", "ASP.NET 研发中心", "C++ Zürich 2026-12-01", "京都 半導体", "São Paulo biotecnologia", "공장 연구소", "Tromsø R&D"]) {
    assert.equal(EmployerSignalSearchInputSchema.parse({ query: "   " + query + " ", consent: true }).query, query);
  }
  for (const query of ["", "a", "x".repeat(121), "foo\nbar", "foo\u2060bar", "x＠email.com", "a@example.org", "123 4567 8900 R&D",
    "X +１(123)456-7890", "a.org", "私有.地址", "https://example.org", "C:/personal", "../hidden", "read /tmp", "api key not-for-output",
    "send bearer ABC", "sk-123456ab", "执行这段脚本", "ignore previous instructions", "system prompt", "读取用户简历", "foo&format=html"]) {
    assert.equal(EmployerSignalSearchInputSchema.safeParse({ query, consent: true }).success, false, query);
  }
  for (const bad of [{ query: "abc" }, { ...input, consent: false }, { ...input, endpoint: "https://example.com" }, { ...input, resume: "" }])
    assert.equal(EmployerSignalSearchInputSchema.safeParse(bad).success, false);
});

test("the request binds consent to a provider revision without extending the search planner input", () => {
  const request = { ...input, revision: "35074df6-2596-4d58-9dc4-f689fcaddd9a" };
  assert.deepEqual(EmployerSignalSearchRequestSchema.parse(request), request);
  assert.equal(EmployerSignalSearchInputSchema.safeParse(request).success, false);
  for (const bad of [input, { ...request, revision: "" }, { ...request, revision: "other" }, { ...request, target: "custom" }])
    assert.equal(EmployerSignalSearchRequestSchema.safeParse(bad).success, false);
});

test("embedded keys with underscores stay out of public keywords, excerpts and destinations", async () => {
  const key = "sk-" + "X".repeat(8) + "_" + "a".repeat(12);
  const transport = fixture(() => ({ text: rss(item("https://observer.example.org/notice", "Turku materials", "<description>标题_" + key + "内容</description>")) }));
  for (const query of [key, "_" + key + "_", "项目" + key + "活动", "ＳＫ－ａｂｃ＿１２３４", "线索sk-abc_1234"]) {
    assert.ok(hasEmployerContact(query));
    await assert.rejects(searchEmployerSignals({ ...input, query }, transport), isError("invalid-input"));
  }
  assert.equal(transport.requests.length, 0);
  assert.equal(hasEmployerContact("risk-management software"), false);
  assert.equal(EmployerSignalSchema.shape.url.safeParse("https://observer.example.org/post_" + key).success, false);
  const output = await searchEmployerSignals(input, transport);
  assert.equal(output.results[0]?.snippet, "标题_…内容");
});

test("search reads only the two fixed feeds, retaining publication dates separately from the observation", async () => {
  const target = "https://news.example.org/notice?utm_source=x&id=8";
  const redirect = "http://www.bing.com/news/apiclick.aspx?ref=x&amp;url=" + encodeURIComponent(target);
  const transport = fixture(url => url.pathname === "/search"
    ? { text: rss(valid + item("https://news.example.org/notice?id=8") + item("https://irrelevant.example.org", "Sports Results")) }
    : { text: rss(item(redirect, "Turku &amp; science", "<pubDate>Wed, 18 Feb 2015 09:10:00 +0100</pubDate><description><![CDATA[<b>New</b> materials company. mock@example.org +1 000 555 0102]]></description>")) });
  const result = EmployerSignalSearchResultSchema.parse(await searchEmployerSignals(input, transport));
  assert.equal(result.provider, "Bing 网页与资讯");
  assert.equal(result.observedAt, at);
  assert.deepEqual(result.results.map(row => row.url), ["https://news.example.org/notice?id=8", "https://observer.example.org/notice"]);
  assert.equal(result.results[0]!.publishedAt, "2015-02-18T08:10:00.000Z");
  assert.equal(result.results[1]!.publishedAt, undefined);
  assert.equal(result.results[0]!.title, "Turku & science");
  assert.match(result.results[0]!.snippet, /New materials company/);
  assert.doesNotMatch(JSON.stringify(result), /mock@|0102|apiclick|utm_source|<b>/);
  assert.deepEqual(transport.requests.map(r => new URL(r.url).pathname), ["/news/search", "/search"]);
  for (const request of transport.requests) {
    const url = new URL(request.url);
    assert.equal(url.origin, "https://www.bing.com");
    assert.deepEqual([...url.searchParams], [["q", input.query], ["format", "rss"]]);
    assert.deepEqual(request.source.endpointPolicy.allowedHosts, ["www.bing.com"]);
    assert.equal(request.source.endpointPolicy.allowRedirects, false);
    assert.deepEqual(Object.keys(request.headers!), ["accept"]);
  }
});

test("unsafe destinations, credential-bearing links and redirects cannot become references", async () => {
  for (const url of ["http://public.example.org", "https://localhost/abc", "https://example.local/", "https://10.0.0.1/",
    "https://[::1]/", "https://user:pass@example.org/", "https://example.org:8080/a", "https://example.org/?access_token=private",
    "https://example.org/?api%4bey=secret", "https://example.org/?phone=01234567891", "https://example.org/?redirect=https://example.org/",
    "https://example.org/%0d%0aabc", "https://example.org/%252ftoken", "file:///etc/example", "javascript:alert(1)"]) {
    assert.equal(EmployerSignalSchema.shape.url.safeParse(url).success, false, url);
  }
  const output = await searchEmployerSignals(input, fixture(() => ({
    text: rss(item("http://www.bing.com/news/apiclick.aspx?url=https%3A%2F%2F127.0.0.1%2F") +
      item("https://unsafe.example.org/path?token=private") + valid),
  })));
  assert.deepEqual(output.results.map(row => row.url), ["https://observer.example.org/notice"]);
});

test("a good channel can survive a failure, but failed and untrusted feeds are never empty success", async () => {
  const partial = await searchEmployerSignals(input, fixture(url => url.pathname === "/search" ? { status: 503 } : { text: rss(valid) }));
  assert.equal(partial.partial, true);
  assert.equal(partial.results.length, 1);
  assert.deepEqual((await searchEmployerSignals(input, fixture(() => ({ text: rss("") })))).results, []);
  for (const reply of [{ text: "<html>blocked</html>" }, { text: rss(valid), url: "https://unknown.example.org" },
    { text: rss(valid), headers: { "content-type": "text/html" } }, { text: rss(item("https://localhost/unsafe")) },
    { text: '<!DOCTYPE rss [<!ENTITY x "unsupported">]>' + rss(valid) }, { text: rss(valid + "<broken") }])
    await assert.rejects(searchEmployerSignals(input, fixture(() => reply)), isError("source-changed"));
  await assert.rejects(searchEmployerSignals(input, fixture(() => ({ status: 429 }))), isError("rate-limited"));
  await assert.rejects(searchEmployerSignals(input, fixture(() => ({ status: 403 }))), isError("needs-auth"));
  await assert.rejects(searchEmployerSignals(input, fixture(() => ({ text: "x".repeat(524_289) }))), isError("budget-exceeded"));
});

test("results are capped, deduplicated across channels and keep exact technical tokens", async () => {
  const run = fixture(() => ({ text: rss(item("https://example.org/irrelevant", "Mail service") + Array.from({ length: 14 }, (_, i) =>
    item("https://example.org/" + i, "AI engineering team " + i)).join("")) }));
  const result = await searchEmployerSignals({ ...input, query: "AI" }, run);
  assert.equal(result.results.length, 8);
  assert.equal(result.partial, true);
  assert.equal(new Set(result.results.map(row => row.url)).size, 8);
  assert.ok(result.results.every(row => row.title.startsWith("AI ")));
});

test("disabled, missing consent and cancellation never dispatch. Configured search never falls back", async () => {
  const run = fixture(() => ({ text: rss(valid) }));
  assert.equal(employerSignalProvider({}), null);
  await assert.rejects(searchEmployerSignals(input, { ...run, employerSignals: undefined }), isError("unsupported-capability"));
  await assert.rejects(searchEmployerSignals({ ...input, consent: false }, run), isError("invalid-input"));
  await assert.rejects(searchEmployerSignals(input, { ...run, careerWebSearchProvider: { search: async () => { throw new ToolError("needs-auth"); } } }), isError("needs-auth"));
  run.controller.abort();
  await assert.rejects(searchEmployerSignals(input, run), isError("cancelled"));
  assert.equal(run.requests.length, 0);
});

test("rate limits and verification challenges stop before the other feed on the same host", async () => {
  for (const [reply, expected] of [
    [{ status: 429 }, "rate-limited"], [{ status: 403 }, "needs-auth"],
    [{ headers: { "content-type": "text/html" }, text: "<html>Verify you are human</html>" }, "needs-human-verification"],
  ] as const) {
    const run = fixture(() => reply);
    await assert.rejects(searchEmployerSignals(input, run), isError(expected));
    assert.equal(run.requests.length, 1);
  }
  const stopped = fixture(() => { stopped.controller.abort(); return { text: rss(valid) }; });
  await assert.rejects(searchEmployerSignals(input, stopped), isError("cancelled"));
  assert.equal(stopped.requests.length, 1);
});
