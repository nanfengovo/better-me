import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import { queryJobs } from "@better-me/opportunities";
import { createAtlasDemo } from "../src/components/atlas/demo";
import { createAtlasListingPresenter } from "../src/components/atlas/presentation";
import type { AtlasJobCardContentProps } from "../src/components/atlas/AtlasJobCardContent";

const dom = new Window({ url: "http://synthetic-atlas-card-content.invalid" });
const React = await import("react");
const globals = { React, window: dom, document: dom.document, navigator: dom.navigator,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { createRoot } = await import("react-dom/client");
const { AtlasJobCardContent } = await import("../src/components/atlas/AtlasJobCardContent");
let root: ReturnType<typeof createRoot> | undefined;
async function fixture() {
  const data = createAtlasDemo();
  const job = data.jobs[0]!;
  job.title = { ...job.title, value: "软件开发工程师" };
  job.description = "任职要求：熟练掌握 C# 和 ASP.NET Core，负责业务系统开发。";
  const item = (await queryJobs(data, { jobIds: [job.id] }, { now: "2026-10-28T00:00:00Z" })).items[0]!;
  return { item, data, hasAnchor: false, keyword: "", countryName: (code: string) => code } satisfies AtlasJobCardContentProps;
}
async function render(props: AtlasJobCardContentProps, controls = { selected: false, filtersOpen: false, originalCurrency: false }) {
  if (!root) {
    dom.document.body.innerHTML = "<main></main>";
    root = createRoot(dom.document.querySelector("main")! as unknown as HTMLElement);
  }
  await React.act(async () => {
    root!.render(<section data-filters-open={controls.filtersOpen} data-original-currency={controls.originalCurrency}>
      <button className={`atlas-job-card ${controls.selected ? "selected" : ""}`} aria-expanded={controls.selected}>
        <AtlasJobCardContent {...props} />
      </button>
    </section>);
  });
  return dom.document.querySelector(".atlas-job-card")!;
}
afterEach(async () => { if (root) await React.act(async () => root!.unmount()); root = undefined; dom.document.body.innerHTML = ""; });
after(() => {
  hooks.deregister(); void dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("English badges distinguish missing, conflicting and normalized amounts without changing source data", async () => {
  const { formatCardSalaryRMB, formatCardDistance, formatCardPublication } = await import("../src/components/atlas/card-badges");
  const { item } = await fixture();
  const missing = { ...item, salary: undefined, salarySelection: undefined, salaryCandidates: [] } as unknown as typeof item;
  assert.equal(formatCardSalaryRMB(missing, "en").label, "Salary undisclosed");
  assert.equal(formatCardDistance({ ...item, distance: undefined }, false, "en").label, "Reference point not set");
  assert.equal(formatCardPublication(missing, [], undefined, "en").label, "Publication unknown");
  const disclosed = { ...item, salary: { ...item.salary!, cnyAnnual: { currency: "CNY" as const, min: 120000, max: 240000 } } };
  const before = JSON.stringify(disclosed);
  assert.equal(formatCardSalaryRMB(disclosed, "en").label, "CNY 120,000–240,000/year");
  assert.equal(formatCardSalaryRMB(disclosed).label, "¥12–24万/年");
  assert.equal(JSON.stringify(disclosed), before);
});

test("card reading content stays cached for parent selection, filters and currency-control changes", async () => {
  const props: AtlasJobCardContentProps = await fixture();
  const present = createAtlasListingPresenter(props.data!, { now: "2026-10-28T00:00:00Z" });
  let presentations = 0, countries = 0;
  props.presentListing = item => { presentations++; return present(item); };
  props.countryName = code => { countries++; return `来源国家 ${code}`; };
  const card = await render(props);
  const before = card.innerHTML;
  assert.equal(presentations, 1);
  assert.equal(countries, 1, "the verified controller is resolved once per card");
  for (let index = 0; index < 10; index++) {
    await render(props, { selected: index % 2 === 1, filtersOpen: index % 2 === 0, originalCurrency: index % 2 === 1 });
  }
  assert.equal(card.getAttribute("aria-expanded"), "true", "the parent still updates selection immediately");
  assert.equal(card.innerHTML, before, "reading content and RMB card salary preserve their established semantics");
  assert.equal(presentations, 1, "parent-only state never calls the real listing presenter again");
  assert.equal(countries, 1, "parent-only state never rebuilds static country labels");
  assert.equal(dom.document.querySelectorAll("button").length, 1, "the content seam adds no nested button or interaction owner");
});

test("raw keyword changes update the rule match fragment without rebuilding heading, salary and accuracy summary", async () => {
  const props: AtlasJobCardContentProps = await fixture();
  const present = createAtlasListingPresenter(props.data!);
  let presentations = 0, countries = 0;
  props.presentListing = item => { presentations++; return present(item); };
  props.countryName = code => { countries++; return code; };
  const card = await render(props);
  const title = card.querySelector("strong");
  const salary = card.querySelector(".atlas-job-salary");
  const disclosure = card.querySelector(".atlas-card-hint");
  assert.equal(card.querySelector(".atlas-ai-penetration-tag"), null);
  await render({ ...props, keyword: "C#" });
  assert.match(card.querySelector(".atlas-ai-penetration-tag")?.textContent ?? "", /关键词规则命中/);
  await render({ ...props, keyword: "Java" });
  assert.equal(card.querySelector(".atlas-ai-penetration-tag"), null, "keywords are never debounced or held stale by the presentation cache");
  assert.equal(card.querySelector("strong"), title);
  assert.equal(card.querySelector(".atlas-job-salary"), salary);
  assert.equal(card.querySelector(".atlas-card-hint"), disclosure);
  assert.equal(presentations, 1);
  assert.equal(countries, 1, "the verified controller is resolved once per card");
});

test("a source city-only location retains its more specific published text without claiming an office address", async () => {
  const props = await fixture();
  const item = { ...props.item, locations: props.item.locations.map(location => ({ ...location, city: "上海", raw: "上海·浦东新区", streetAddress: undefined })) };
  const card = await render({ ...props, item });
  assert.match(card.querySelector(".atlas-job-meta")!.textContent!, /上海·浦东新区/);
  assert.doesNotMatch(card.querySelector(".atlas-job-meta")!.textContent!, /办公地址/);
});

test("immutable item, data, anchor and publication changes remain visible while classification stays in details", async () => {
  let props: AtlasJobCardContentProps = await fixture();
  const card = await render(props);
  assert.equal(card.querySelector(".atlas-badge-distance"), null, "distance is hidden until a reference point is chosen");
  assert.match(card.querySelector(".atlas-card-hint")!.textContent ?? "", /非已核验办公点/);
  props = { ...props, hasAnchor: true };
  await render(props);
  assert.match(card.querySelector(".atlas-badge-distance")!.textContent ?? "", /直线距离未知/);
  props = { ...props, item: { ...props.item,
    job: { ...props.item.job, title: { ...props.item.job.title, value: "更新后的岗位" } },
    company: { ...props.item.company, names: ["更新后的公司"] },
    locations: props.item.locations.map(location => ({ ...location, streetAddress: "合成测试路 66 号" })),
    salary: { ...props.item.salary!, cnyAnnual: { currency: "CNY" as const, min: 860_000, max: 960_000 } },
  } };
  await render(props);
  assert.equal(card.querySelector("strong")!.textContent, "更新后的岗位");
  assert.match(card.querySelector(".atlas-company-line")!.textContent ?? "", /更新后的公司/);
  assert.match(card.querySelector(".atlas-job-meta")!.textContent ?? "", /合成测试路 66 号/);
  assert.equal(card.querySelector(".atlas-job-salary")!.textContent, "¥86–96万/年");
  props = { ...props, data: { ...props.data!, observations: props.data!.observations.map(observation => ({ ...observation, sourcePublishedAt: "2025-01-12T00:00:00Z" })) } };
  await render(props);
  assert.equal(card.querySelector(".atlas-badge-publication")!.textContent, "2025-01-12");
  const present = createAtlasListingPresenter(props.data!);
  props = { ...props, presentListing: item => present(item).map(presentation => ({ ...presentation, publication: { ...presentation.publication, label: "已更新来源日期" } })), countryName: () => "更新后的国家名称" };
  await render(props);
  assert.match(card.querySelector(".job-publication-badge")!.textContent ?? "", /已更新来源日期/);
  assert.equal(card.querySelector(".atlas-job-classification"), null, "classification belongs in the detail view");
  assert.match(card.querySelector(".atlas-card-hint")!.textContent ?? "", /来源、精度及风险见详情/);
});

test("foreign decision signal badges render with verbatim quote tooltips without recomputing on keyword changes", async () => {
  const { formatCardForeignSignals } = await import("../src/components/atlas/card-badges");
  const data = createAtlasDemo();
  const job = data.jobs[0]!;
  job.title = { ...job.title, value: "Senior Platform Engineer" };
  job.description = "Full-time, permanent role. Hybrid 3 days in office. Report directly to a global director at our Shanghai R&D center.";
  const item = (await queryJobs(data, { jobIds: [job.id] }, { now: "2026-10-28T00:00:00Z" })).items[0]!;
  const zhBadges = formatCardForeignSignals(item, "zh");
  assert.deepEqual(zhBadges.map((b) => b.label), ["正编", "混合·3天到岗", "英文环境", "研发中心"]);
  assert.equal(formatCardForeignSignals(item, "zh"), zhBadges, "signal badges are WeakMap-memoized per signals object");
  const enBadges = formatCardForeignSignals(item, "en");
  assert.deepEqual(enBadges.map((b) => b.label), ["FTE", "Hybrid · 3d office", "English env", "R&D center"]);

  const props: AtlasJobCardContentProps = { item, data, hasAnchor: false, keyword: "", countryName: (code) => code };
  const card = await render(props);
  const renderedSignals = [...card.querySelectorAll(".atlas-badge-signal")];
  assert.deepEqual(renderedSignals.map((node) => node.textContent), ["正编", "混合·3天到岗", "英文环境", "研发中心"]);
  assert.match(renderedSignals[1]!.getAttribute("title") ?? "", /Hybrid 3 days in office/);
  const firstBadge = renderedSignals[0];
  await render({ ...props, keyword: "Platform" });
  assert.equal(card.querySelector(".atlas-badge-signal"), firstBadge, "keyword updates must not rebuild static signal badges");
});

test("unpublished jobs disclose record updates separately and preserve publication conflicts and source dates", async () => {
  const props = await fixture();
  const item = { ...props.item, job: { ...props.item.job, updatedAt: "2026-10-27T20:00:00Z" } };
  const presentListing = createAtlasListingPresenter(props.data, { now: "2026-10-28T00:00:00Z", timeZone: "Asia/Shanghai" });
  const card = await render({ ...props, item, presentListing });
  assert.equal(card.querySelector(".atlas-record-update")?.textContent, "记录更新 2026-10-28");
  assert.equal(card.querySelector(".atlas-record-update")?.getAttribute("datetime"), item.job.updatedAt);
  assert.equal(card.querySelector(".atlas-source-with-update [data-publication-status=unknown]")?.textContent, "发布时间未知");
  const { formatAtlasPublication } = await import("../src/components/atlas/presentation");
  for (const publishedRaw of ["2025-01-12", "2028-02-30", "周二"]) {
    const publication = formatAtlasPublication({ publishedRaw }, { now: "2026-10-28T00:00:00Z" });
    await render({ ...props, item, presentListing: job => presentListing(job).map(value => ({ ...value, publication })) });
    assert.equal(card.querySelector(".atlas-record-update"), null);
    assert.equal(card.querySelector(".job-publication-badge")?.textContent, publication.label);
  }
});

test("card separates city references, unlocated street text, street coordinates, mixed locations and remote eligibility", async () => {
  const props = await fixture();
  const { item } = props;
  const card = await render(props);
  const precision = () => card.querySelector(".atlas-card-precision")?.textContent;
  assert.equal(precision(), "城市参考");
  const source = item.locations[0]!;
  const city = { ...source, coordinates: undefined };
  await render({ ...props, item: { ...item, locations: [city] } });
  assert.equal(precision(), "仅城市");
  await render({ ...props, item: { ...item, locations: [city], mapReferences: [{
    locationId: city.id, locationFingerprint: "a".repeat(64), placeId: "city-test", label: city.city!, countryCode: city.countryCode!,
    coordinates: source.coordinates!, precision: "city", estimated: true, coordinateMeaning: "populated-place-reference-point",
    providerId: "test", datasetVersion: "1", sourceRecordUrl: "https://example.invalid/test",
  }] } });
  assert.equal(precision(), "城市参考");
  assert.equal(card.querySelector(".atlas-badge-distance"), null);
  const street = { ...source, precision: "street" as const, streetAddress: "演示街道" };
  await render({ ...props, item: { ...item, locations: [{ ...street, coordinates: undefined }] } });
  assert.equal(precision(), "街址待定位");
  await render({ ...props, item: { ...item, locations: [street] } });
  assert.equal(precision(), "街道级");
  await render({ ...props, item: { ...item, locations: [{ ...street, kind: "unknown" }] } });
  assert.equal(precision(), "街址待定位");
  await render({ ...props, item: { ...item, locations: [{ ...street, verification: "conflicting" }] } });
  assert.equal(precision(), "地点有冲突");
  await render({ ...props, item: { ...item, locations: [street, { ...source, id: "city" }] } });
  assert.equal(precision(), "多种精度");
  await render({ ...props, hasAnchor: true, item: { ...item, job: { ...item.job, workMode: "remote" } } });
  assert.equal(precision(), "远程范围");
  assert.equal(card.querySelector(".atlas-badge-distance"), null);
});

test("work conditions come from the posting and conflicting or missing evidence clears them", async () => {
  const props = await fixture();
  const { item } = props;
  const card = await render({ ...props, item: { ...item, job: { ...item.job, workMode: "hybrid", description: "周末双休，无需出差。" } } });
  assert.deepEqual([...card.querySelectorAll(".atlas-work-claim")].map(el => el.textContent), ["混合办公", "双休", "少出差"]);
  await render({ ...props, item: { ...item, job: { ...item.job, description: "周末双休，实际为大小周。每月频繁出差。" } } });
  assert.equal(card.querySelector(".atlas-work-claim"), null);
});

test("controller chip exposes verified control and joint origins without guessing from the work location", async () => {
  const props = await fixture();
  const { classification } = props.item.color;
  const withControl = (patch: Partial<typeof classification>) => render({ ...props, item: { ...props.item,
    color: { ...props.item.color, classification: { ...classification, ...patch } } } });
  const verified = await withControl({ status: "verified", jurisdictions: ["US"], jointControl: false, jurisdictionComplete: true });
  assert.match(verified.querySelector(".atlas-card-controller")?.textContent ?? "", /US.*控股/);
  const joint = await withControl({ status: "verified", jurisdictions: ["DE", "US"], jointControl: true });
  assert.match(joint.querySelector(".atlas-card-controller")?.textContent ?? "", /DE.*US.*共同控制/);
  const unknown = await withControl({ status: "unknown", jurisdictions: ["US"] });
  assert.equal(unknown.querySelector(".atlas-card-controller"), null);
});

test("compact salary headlines require an amount and do not promote benefits or multi-location text", async () => {
  const { isCompactPay } = await import("../src/components/atlas/card-badges");
  for (const pay of ["15-25K·14薪", "1.5万–2万元/月", "USD 120,000 – 135,000 / year", "$28.50/hr", "面议"]) {
    assert.ok(isCompactPay(pay), pay);
  }
  for (const pay of ["13薪", "带薪休假 10 天", "3 weeks paid leave", "$10k SF / $20k NY", "USD 12,000 bonus", "20% 提成", "2026"]) {
    assert.equal(isCompactPay(pay), false, pay);
  }
});
