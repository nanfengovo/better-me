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
  assert.equal(formatCardDistance({ ...item, distance: undefined }, false, "en").label, "Home not set");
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
  assert.equal(countries, 0);
  for (let index = 0; index < 10; index++) {
    await render(props, { selected: index % 2 === 1, filtersOpen: index % 2 === 0, originalCurrency: index % 2 === 1 });
  }
  assert.equal(card.getAttribute("aria-expanded"), "true", "the parent still updates selection immediately");
  assert.equal(card.innerHTML, before, "reading content and RMB card salary preserve their established semantics");
  assert.equal(presentations, 1, "parent-only state never calls the real listing presenter again");
  assert.equal(countries, 0, "parent-only state never rebuilds static country labels");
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
  assert.equal(countries, 0);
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
