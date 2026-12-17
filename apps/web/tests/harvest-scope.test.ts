import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { BrowseQuerySchema, BrowseQueryResultSchema, queryJobPage } from "@better-me/opportunities";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { classifyHarvestLocation, harvestCardUrl, harvestMarketScope, scopeLiveHarvestCards, selectHarvestIndexJobIds } from "../src/components/atlas/harvest-scope";
import { createAtlasDemo } from "../src/components/atlas/demo";
import { buildChinaRegionFilter } from "../src/components/atlas/china-regions";

test("domestic geography uses disclosed location, not platform or company nationality", () => {
  const query = { ...harvestMarketScope("domestic", ""), keyword: "" };
  assert.equal(classifyHarvestLocation("美国 俄亥俄州 哥伦布", query), "outside");
  assert.equal(classifyHarvestLocation("Columbus, Ohio, United States", query), "outside");
  assert.equal(classifyHarvestLocation("上海市浦东新区", query), "matching");
  assert.equal(classifyHarvestLocation("Shanghai, China", query), "matching");
  assert.equal(classifyHarvestLocation(undefined, query), "unknown");
  assert.equal(classifyHarvestLocation("Remote / Worldwide", query), "unknown");
  assert.equal(classifyHarvestLocation("未披露", query), "unknown");
  assert.equal(classifyHarvestLocation("China Grove, United States", query), "unknown");
  assert.equal(classifyHarvestLocation("中国香港 中环", { keyword: "", countryCodes: ["HK"] }), "matching");
  assert.equal(classifyHarvestLocation("印度尼西亚", { keyword: "", countryCodes: ["ID"] }), "matching");
  assert.equal(classifyHarvestLocation("内蒙古自治区呼和浩特市", query), "matching");
  assert.equal(classifyHarvestLocation("Inner Mongolia, China", query), "matching");
  assert.equal(classifyHarvestLocation("广东省", query), "matching");
  assert.equal(classifyHarvestLocation("蒙古 乌兰巴托", query), "outside");
});

test("country, city and district are independent required filters", () => {
  const query = { ...harvestMarketScope("domestic", ""), keyword: "", regionGroups: [["上海", "Shanghai"], ["浦东", "Pudong"]] };
  assert.equal(classifyHarvestLocation("中国 上海 浦东", query), "matching");
  assert.equal(classifyHarvestLocation("中国 上海 闵行", query), "outside");
  assert.equal(classifyHarvestLocation("United States, Shanghai", query), "outside");
  assert.equal(classifyHarvestLocation("United States, Columbus", { ...harvestMarketScope("global", "US"), keyword: "" }), "matching");
  assert.equal(classifyHarvestLocation("Berlin, Germany", { ...harvestMarketScope("global", "US"), keyword: "" }), "outside");
});

test("a single office with conflicting cities, provinces or districts needs review before auto-import", () => {
  const sh = { ...harvestMarketScope("domestic", ""), keyword: "C#", region: "上海" };
  for (const raw of ["江苏 上海 浦东", "吉林 上海 松江区", "江苏省 上海 浦东", "北京 上海 松江区", "上海·天河区",
    "江苏省上海市松江区", "本科 上海 松江区 南京市鼓楼区"]) {
    assert.equal(classifyHarvestLocation(raw, sh), "unknown", raw);
  }
  assert.equal(classifyHarvestLocation("江苏省 南京市 鼓楼区", { ...sh, region: "南京" }), "matching");
  assert.equal(classifyHarvestLocation("上海·浦东新区 / 北京市", sh), "matching");
});

test("a unique full district can satisfy harvest filters without changing the disclosed location", () => {
  const query = { ...harvestMarketScope("domestic", ""), keyword: "C#", region: "上海" };
  const filter = buildChinaRegionFilter({ provinceCode: "31", cityCode: "3101", districtCode: "310117" });
  const grouped = { ...query, regionGroups: filter.workRegionGroups };
  assert.equal(classifyHarvestLocation("松江区", query), "matching");
  assert.equal(classifyHarvestLocation(" 松江区 ", grouped), "matching");
  assert.equal(classifyHarvestLocation("闵行区", grouped), "outside");
  assert.equal(classifyHarvestLocation("天河区", { ...query, regionGroups: [["广东省"], ["Guangzhou"], ["天河区"]] }), "matching");
  assert.equal(classifyHarvestLocation("天河区", query), "outside");
  const entry = (locationText?: string) => ({ provider: "linkedin" as const, platform: "LinkedIn" as const,
    card: { company: "松江区合成公司", title: "C#工程师", url: "https://www.linkedin.com/jobs/view/123456",
      platform: "LinkedIn" as const, cardText: `C#工程师 松江区合成公司 ${locationText ?? ""}`,
      evidence: { pageUrl: "https://www.linkedin.com/jobs/search", cardSelector: ".card", fields: [] },
      ...(locationText ? { locationText } : {}) } });
  const scoped = scopeLiveHarvestCards([entry("松江区"), entry()], query);
  assert.deepEqual(scoped.matching.map(entry => entry.card.locationText), ["松江区"]);
  assert.equal(scoped.unknown.length, 1);
});

test("the domestic live workspace preserves unambiguous Shanghai IDs through the browse wire contract", async t => {
  const css = registerHooks({ load: (url, context, next) => url.endsWith(".css")
    ? { format: "module", source: "", shortCircuit: true } : next(url, context) });
  t.after(() => css.deregister());
  const { useAtlasFilterState } = await import("../src/components/atlas/workspace/useAtlasFilterState");
  const { useAtlasSearchQueryEngine } = await import("../src/components/atlas/workspace/useAtlasSearchQueryEngine");
  const data = createAtlasDemo();
  const locations = ["上海", "松江区", "上海市松江区", "上海-松江区", "上海·松江区", "南京市", "未知", "南京市松江区", "上海-鼓楼区", "上海市松江区公司"];
  for (const [i, raw] of locations.entries()) {
    data.locations[i] = { id: data.locations[i]!.id, raw, precision: "unknown", verification: "unverified", evidence: [] };
    data.jobs[i]!.title.value = "C#工程师";
  }
  const liveIndexJobIds = data.jobs.slice(0, locations.length).map(job => job.id);
  const chinaFilter = buildChinaRegionFilter({ provinceCode: "31", cityCode: "3101" });
  const capture = (liveScopeActive: boolean, mode: "domestic" | "global") => {
    let wire = "";
    function Probe() {
      const filters = useAtlasFilterState({ theme: "light", locale: "zh", t: zh => zh });
      const { query, queryOptions } = useAtlasSearchQueryEngine({
        data, liveScopeActive, liveIndexJobIds, chinaFilter, filters: { ...filters, mode }, dataMode: "live",
        endpoint: "", token: "", publicationNow: "2026-10-18T12:00:00.000Z", hasBaselinePreview: false,
        mapReferences: { loading: false, stale: false, eligible: false, result: undefined, error: undefined, retry() {}, cancel() {} },
        anchor: undefined, colors: undefined, foreignOrigins: [], nearbySelection: undefined, nearbyScope: undefined,
        selectedBucketId: undefined, setSelectedBucketId() {}, userLocationFix: null,
        adminBoundary: null, activeRef: { current: true }, mapInteractingRef: { current: false },
        deferredMapIdleTasksRef: { current: new Map() }, runWhenMapIdle() {},
      });
      wire = JSON.stringify({ snapshot: "a".repeat(32), query, options: queryOptions });
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    return BrowseQuerySchema.parse(JSON.parse(wire));
  };
  const { query, options } = capture(true, "domestic");
  assert.equal(query.disclosedChinaScope, true);
  assert.deepEqual(query.jobIds, liveIndexJobIds);
  assert.equal(capture(false, "domestic").query.disclosedChinaScope, undefined);
  assert.equal(capture(true, "global").query.disclosedChinaScope, undefined);
  const response = BrowseQueryResultSchema.parse(JSON.parse(JSON.stringify(await queryJobPage(data, query, options))));
  assert.deepEqual(response.page.items.map(item => item.job.id).sort(), liveIndexJobIds.slice(0, 5));
  assert.equal(response.summary.totalJobs, 5);
  assert.equal(response.summary.mappedJobs, 0);
});

test("ambiguous, incomplete or conflicting district text cannot establish an implied city", () => {
  const query = { keyword: "C#", region: "上海", countryCodes: ["CN"] };
  for (const value of ["松江", "松江区科技园", "松江区合成公司", "南京市松江区", "松江区, United States", "日本 松江区", "市辖区"]) {
    assert.notEqual(classifyHarvestLocation(value, query), "matching", value);
  }
  assert.equal(classifyHarvestLocation("松江区", { ...query, countryCodes: ["US"] }), "outside");
  assert.equal(classifyHarvestLocation("松江区", { keyword: "C#", region: "美国" }), "outside");
  assert.equal(classifyHarvestLocation("松江区", { keyword: "C#", region: "中国" }), "matching");
  for (const [district, city] of [["朝阳区", "北京"], ["南山区", "深圳"], ["江北区", "重庆"], ["西湖区", "杭州"]] as const) {
    assert.notEqual(classifyHarvestLocation(district, { ...query, region: city }), "matching", district);
  }
});

test("employer labels in a location field cannot supply a city or poison the location cache", () => {
  const query = { keyword: "C#", region: "上海", countryCodes: ["CN"] };
  for (const value of ["上海市松江区公司", "上海-松江区合成集团", "合成有限公司（上海）", "Shanghai Synthetic Co., Ltd."]) {
    assert.equal(classifyHarvestLocation(value, query), "unknown", value);
  }
  for (const value of ["上海市松江区", "上海-松江区", "上海市松江区示例路 1 号", "上海市松江区公司 / 上海市浦东新区"]) {
    assert.equal(classifyHarvestLocation(value, query), "matching", value);
  }
  const entry = (company: string) => ({ provider: "linkedin" as const, platform: "LinkedIn" as const,
    card: { company, title: "C#工程师", url: "https://www.linkedin.com/jobs/view/123456", locationText: "Shanghai",
      platform: "LinkedIn" as const, cardText: "C#工程师 Shanghai",
      evidence: { pageUrl: "https://www.linkedin.com/jobs/search", cardSelector: ".card", fields: [] } } });
  for (const cards of [[entry("SHANGHAI"), entry("Example")], [entry("Example"), entry("SHANGHAI")]]) {
    const scope = scopeLiveHarvestCards(cards, query);
    assert.deepEqual(scope.matching.map(item => item.card.company), ["Example"]);
    assert.deepEqual(scope.unknown.map(item => item.card.company), ["SHANGHAI"]);
  }
});

test("each matched city and district must belong to the same disclosed office", () => {
  const query = { ...harvestMarketScope("domestic", ""), keyword: "", regionGroups: [["江苏", "南京", "徐州"], ["南京市", "南京"], ["鼓楼区"]] };
  assert.equal(classifyHarvestLocation("南京市建邺区 · 徐州市鼓楼区", query), "outside");
  assert.equal(classifyHarvestLocation("南京市鼓楼区 · 徐州市泉山区", query), "matching");
  assert.equal(classifyHarvestLocation("南京市鼓楼区 / Berlin, Germany", query), "matching");
  assert.equal(classifyHarvestLocation("上海·浦东", { ...harvestMarketScope("domestic", ""), keyword: "", regionGroups: [["上海"], ["浦东"]] }), "matching");
});

test("live map joins only captured listing URLs, never matching employer names", () => {
  const data = createAtlasDemo();
  const listing = data.listings[0]!;
  const card = { card: { url: `${listing.canonicalUrl}#tracking` } };
  // Only the URL field is read by this join; deliberately use a small structural fixture.
  const cards = [card] as unknown as Parameters<typeof selectHarvestIndexJobIds>[1];
  assert.deepEqual(selectHarvestIndexJobIds(data, cards), data.jobs.filter(job => job.listingIds.includes(listing.id)).map(job => job.id));
  assert.deepEqual(selectHarvestIndexJobIds(data, []), []);
  assert.deepEqual(selectHarvestIndexJobIds(null, cards), []);
});

test("listing identity drops tracking but retains job IDs and SPA routes", () => {
  assert.equal(harvestCardUrl("https://example.test/job?id=42&utm_source=fixture#section"), "https://example.test/job?id=42");
  assert.equal(harvestCardUrl("https://example.test/#/jobs/42"), "https://example.test/#/jobs/42");
  assert.notEqual(harvestCardUrl("https://example.test/#/jobs/42"), harvestCardUrl("https://example.test/#/jobs/43"));
});

test("live map joins platform IDs across title slugs and tracking, but not lookalike hosts or other providers", () => {
  const data = createAtlasDemo();
  const listing = data.listings[0]!;
  listing.canonicalUrl = "https://cn.linkedin.com/jobs/view/csharp-4483096821?trackingId=old";
  const expected = data.jobs.filter(job => job.listingIds.includes(listing.id)).map(job => job.id);
  const cards = (provider: "linkedin" | "liepin", url: string) => [{ provider, card: { url } }] as unknown as Parameters<typeof selectHarvestIndexJobIds>[1];
  assert.deepEqual(selectHarvestIndexJobIds(data, cards("linkedin", "https://www.linkedin.com/jobs/view/new-slug-4483096821?trackingId=new")), expected);
  assert.deepEqual(selectHarvestIndexJobIds(data, cards("linkedin", "https://linkedin.com.evil.test/jobs/view/4483096821")), []);
  assert.deepEqual(selectHarvestIndexJobIds(data, cards("liepin", "https://www.liepin.com/job/4483096821.shtml")), []);
  assert.deepEqual(selectHarvestIndexJobIds(data, cards("linkedin", "https://www.linkedin.com/jobs/view/4483096822")), []);
});

test("title-backed Liepin locations are recovered before geography filtering without inventing company locations", () => {
  const entry = (title: string, extra = {}) => ({ provider: "liepin" as const, platform: "猎聘" as const,
    card: { url: "https://www.liepin.com/job/123456.shtml", title, company: "上海合成公司", platform: "猎聘" as const,
      cardText: `${title} 上海合成公司`, evidence: { pageUrl: "https://www.liepin.com/zhaopin/?key=C%23", cardSelector: ".card",
        fields: [{ field: "title" as const, selector: ".title", text: title }] }, ...extra } });
  const district = entry(".net开发工程师【上海-静安区】");
  const city = entry("C#工程师【上海】");
  const unproven = entry("上海平台 C#开发", { evidence: { pageUrl: "https://www.liepin.com/zhaopin/?key=C%23", cardSelector: ".card", fields: [] } });
  const conflict = entry("C#工程师【上海】", { locationText: "深圳市南山区" });
  const forged = entry("C#工程师【上海】", { evidence: { pageUrl: "https://www.liepin.com/zhaopin/?key=C%23", cardSelector: ".card", fields: [{ field: "title" as const, selector: ".title", text: "C#工程师" }] } });
  const scoped = scopeLiveHarvestCards([district, city, unproven, conflict, forged], { keyword: "C#", countryCodes: ["CN"], regionGroups: [["上海", "Shanghai"]] });
  assert.deepEqual(scoped.matching.map(e=>e.card.locationText), ["上海-静安区", "上海"]);
  assert.equal(scoped.outside.length, 1);
  assert.equal(scoped.unknown.length, 2);
  assert.equal((district.card as { locationText?: string }).locationText, undefined, "source input is not rewritten");
  assert.deepEqual(scoped.matching[0]!.card.evidence.fields.at(-1), { field: "locationText", selector: ".title", text: "上海-静安区" });
});
