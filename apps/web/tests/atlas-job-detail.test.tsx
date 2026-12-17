import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import { queryJobs } from "@better-me/opportunities";
import { createAtlasDemo } from "../src/components/atlas/demo.ts";
import { createMapReferenceFixture } from "./fixtures/atlas-map-references.ts";
import { buildAtlasListingPresentations } from "../src/components/atlas/presentation.ts";
import type { AtlasJobDetailProps } from "../src/components/atlas/AtlasJobDetail.tsx";
import { officeConfirmed } from "./fixtures/atlas-office-address.ts";

const dom = new Window({ url: "http://atlas-job-detail-fixture.invalid" });
const React = await import("react");
const { act, createElement: h } = React;
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
  Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { createRoot } = await import("react-dom/client");
const { AtlasJobDetail } = await import("../src/components/atlas/AtlasJobDetail.tsx");
let root: ReturnType<typeof createRoot> | undefined;
const noAction = () => {};

async function fixture(): Promise<AtlasJobDetailProps> {
  const data = createAtlasDemo();
  data.observations[0]!.sourcePublishedRaw = "2026-10-10";
  const item = (await queryJobs(data, { jobIds: [data.jobs[0]!.id] }, { now: "2026-10-19T00:00:00Z" })).items[0]!;
  return { item, data, demo: false, originalCurrency: false,
    presentations: buildAtlasListingPresentations(data, item, { now: "2026-10-19T00:00:00Z" }),
    onClose: noAction, onLocate: noAction, onSave: noAction, onAnalyze: noAction };
}
async function render(props: AtlasJobDetailProps) {
  if (!root) {
    dom.document.body.innerHTML = '<button id="job-card">A job card</button><main></main>';
    dom.document.getElementById("job-card")!.focus();
    root = createRoot(dom.document.querySelector("main")! as unknown as Element);
  }
  await act(async () => { root!.render(h(AtlasJobDetail, props)); });
  return dom.document.querySelector(".atlas-job-detail")!;
}
function button(label: string) {
  const node = [...dom.document.querySelectorAll<HTMLButtonElement>(".atlas-job-detail button")].find((entry) => entry.textContent?.trim() === label);
  assert.ok(node, `Missing button: ${label}`); return node;
}
function descriptionFixture(props: AtlasJobDetailProps, completeness: "detail" | "excerpt") {
  const observation = props.data.observations.find((entry) => entry.listingId === props.item.sources[0]!.listingId)!;
  props.item.job.selectedSnapshotId = "snapshot.synthetic";
  observation.snapshotId = "snapshot.synthetic"; observation.completeness = completeness;
  props.data.snapshots.push({ id: "snapshot.synthetic", listingId: observation.listingId, observationId: observation.id,
    text: props.item.job.description, contentHash: "a".repeat(64), createdAt: "2026-10-19T00:00:00Z", extractionMethod: "manual", completeness });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; dom.document.body.innerHTML = "";
});
after(() => {
  hooks.deregister(); void dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
});

test("the non-modal pane leaves card focus intact and closes by its visible button or Escape", async () => {
  const props = await fixture(); let closes = 0; props.onClose = () => { closes++; };
  const pane = await render(props);
  assert.equal(pane.id, "atlas-job-detail"); assert.equal(pane.tagName, "ASIDE");
  assert.equal(pane.getAttribute("aria-modal"), null);
  assert.equal(dom.document.activeElement?.id, "job-card", "mounting must not steal the second click/double-click focus");
  assert.equal(pane.querySelector("h2")?.textContent, props.item.job.title.value);
  const close = pane.querySelector<HTMLButtonElement>('[aria-label="关闭岗位详情"]')!;
  assert.ok(close); await act(async () => close.click()); assert.equal(closes, 1);
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" }))); assert.equal(closes, 2);
  const handled = new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true }); handled.preventDefault();
  await act(async () => dom.dispatchEvent(handled)); assert.equal(closes, 2);
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", isComposing: true }))); assert.equal(closes, 2);
  await act(async () => root!.unmount()); root = undefined;
  dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape" })); assert.equal(closes, 2, "unmount removes the listener");
});

test("working-condition evidence stays a literal, source-linked disclosure in the reading pane", async () => {
  const props = await fixture();
  props.item.job.description = "周末双休；每天8小时；混合办公";
  const pane = await render(props);
  const conditions = pane.querySelector(".atlas-working-conditions")!;
  assert.ok(conditions);
  assert.match(conditions.querySelector("summary")!.textContent!, /双休.*日工时8小时.*混合办公.*岗位文本声明/);
  assert.match(conditions.textContent!, /不代表劳动合同或实际执行情况/);
  assert.match(conditions.textContent!, /原句：每天8小时/);
  const source = conditions.querySelector("a")!;
  assert.ok(source && props.presentations.some(entry => entry.url === source.getAttribute("href")));
  assert.equal(pane.querySelector("button .atlas-working-conditions"), null);
});

test("a city distribution reference is labelled separately, links its place source and never supplies an office or home distance", async () => {
  const props = await fixture(), location = props.data.locations[0]!; delete location.coordinates; location.precision = "unknown";
  const before = structuredClone(props.data), batch = await createMapReferenceFixture(props.data);
  props.item = (await queryJobs(props.data, { jobIds: [props.data.jobs[0]!.id] }, { now: "2026-10-19T00:00:00Z", mapReferences: batch })).items[0]!;
  let located: string | undefined; props.onLocate = id => { located = id; };
  const pane = await render(props); assert.match(pane.textContent!, /城市分布参考.*城市估算，非办公地址；不用于离家距离/);
  const link = [...pane.querySelectorAll<HTMLAnchorElement>("a")].find(entry => entry.textContent?.includes("地名数据出处")); assert.ok(link);
  assert.equal(link.getAttribute("href"), "https://places.example.invalid/0"); assert.equal(link.getAttribute("rel"), "noopener noreferrer");
  await act(async () => button("定位城市参考").click()); assert.equal(located, location.id);
  assert.equal(props.item.distance, undefined); assert.equal(props.item.locations[0]!.coordinates, undefined); assert.deepEqual(props.data, before);
  props.item.mapReferences![0]!.sourceRecordUrl = "javascript:syntheticUnsafe()"; await render(props);
  assert.equal([...pane.querySelectorAll("a")].some(entry => entry.textContent?.includes("地名数据出处")), false);
  props.item.locations[0]!.coordinates = { latitude: 40, longitude: 116, coordinateSystem: "WGS84" }; props.item.locations[0]!.precision = "address";
  await render(props); assert.equal([...pane.querySelectorAll("button")].some(entry => entry.textContent?.includes("定位城市参考")), false);
  assert.ok(button("地图定位"));
});

test("published streets with only a coarse point label the next action as address review; precise points keep locate", async () => {
  const props = await fixture(), location = props.item.locations[0]!;
  location.kind = "office"; location.streetAddress = "Synthetic Source Road 10"; location.precision = "city";
  location.coordinates = {latitude: 31.2, longitude: 121.4, coordinateSystem: "WGS84"};
  props.onConfirmOffice = noAction;
  let located: string | undefined; props.onLocate = id => { located = id; };
  await render(props); await act(async () => button("核对地址后定位").click()); assert.equal(located, location.id);
  location.precision = "address"; await render(props); assert.ok(button("地图定位"));
  location.precision = "city"; props.onConfirmOffice = undefined;
  await render(props); assert.ok(button("地图定位"), "a disconnected reading pane does not promise the local review flow");
});

test("local office records do not claim individual review and retain source text, structured street/postal fields, unverified labels and their own evidence link", async () => {
  const props = await fixture();
  props.item.locations = [structuredClone(officeConfirmed)];
  let chosen: typeof officeConfirmed | undefined; props.onConfirmOffice = location => { chosen = location; };
  const pane = await render(props), location = props.item.locations[0]!;
  assert.match(pane.textContent!, /本机记录.*办公位置.*待核实.*非来源认证/);
  assert.match(pane.textContent!, /本机记录的街道／门牌.*Synthetic Example Road 10/); assert.match(pane.textContent!, /本机记录的邮政编码.*200000/);
  assert.doesNotMatch(pane.textContent!, /来源披露的街道／门牌|来源披露的邮政编码/);
  assert.match(pane.textContent!, /本机记录的地址.*待核实/);
  assert.doesNotMatch(pane.textContent!, /本人核对|手工核对|本人确认的行政范围/);
  assert.ok(pane.textContent!.includes(location.raw), "the publisher location remains visible next to the local address");
  const evidence = [...pane.querySelectorAll<HTMLAnchorElement>("a")].find(link => link.textContent?.includes("地址核对出处"))!;
  assert.equal(evidence.href, location.officeResolution!.evidenceUrl); assert.equal(evidence.target, "_blank"); assert.match(evidence.rel, /noopener/);
  await act(async () => button("核对办公地址").click()); assert.equal(chosen, location);
  location.officeResolution!.evidenceUrl = "javascript:syntheticUnsafe()";
  await render(props); assert.equal([...pane.querySelectorAll("a")].some(link => link.getAttribute("href")?.startsWith("javascript:")), false);
});

test("publisher-disclosed street and postal fields retain their source label without a local office decision", async () => {
  const props = await fixture();
  props.item.locations = [{ ...props.item.locations[0]!, streetAddress: "Synthetic published street 20", postalCode: "100000" }];
  const pane = await render(props);
  assert.match(pane.textContent!, /来源披露的街道／门牌.*Synthetic published street 20/);
  assert.match(pane.textContent!, /来源披露的邮政编码.*100000/);
  assert.doesNotMatch(pane.textContent!, /本机记录的街道／门牌|本机记录的邮政编码/);
  const maps = [...pane.querySelectorAll<HTMLAnchorElement>("a")].find(link => link.textContent?.includes("Google"))!;
  assert.ok(new URL(maps.href).searchParams.get("query")!.startsWith("Synthetic published street 20"), "a disclosed street takes priority over a coarse city point in the external maps query");
});

test("office review is offered only for real office locations with source evidence", async () => {
  const props = await fixture(); props.onConfirmOffice = () => {};
  for (const value of [{ ...officeConfirmed, kind: "remote-region" as const }, { ...officeConfirmed, kind: "unknown" as const }, { ...officeConfirmed, evidence: [] }]) {
    props.item.locations = [value]; const pane = await render(props);
    assert.equal([...pane.querySelectorAll("button")].some(node => node.textContent === "核对办公地址"), false);
  }
  props.item.locations = [structuredClone(officeConfirmed)]; props.demo = true;
  const pane = await render(props); assert.equal([...pane.querySelectorAll("button")].some(node => node.textContent === "核对办公地址"), false);
});

test("the prominent original link is bound to this listing, safe and accompanied by source/date badges", async () => {
  const props = await fixture(); const pane = await render(props);
  const original = pane.querySelector<HTMLAnchorElement>(".atlas-job-detail-original")!;
  assert.ok(original); assert.match(original.textContent!, /打开岗位原文/);
  assert.equal(original.href, props.presentations[0]!.url); assert.equal(original.target, "_blank");
  assert.equal(original.rel, "noopener noreferrer");
  assert.equal(pane.querySelector(".job-source-badge")?.textContent, props.presentations[0]!.label);
  assert.equal(pane.querySelector(".job-publication-badge")?.getAttribute("data-publication-precision"), "date");
  assert.equal(pane.querySelector<HTMLAnchorElement>(".job-source-badge")?.href, original.href);
});

test("unsafe or unrelated original URLs never become anchors", async () => {
  const props = await fixture();
  for (const url of ["javascript:alert(1)", "https://user:password@example.invalid/job", "https://unrelated.example.invalid/job"]) {
    props.presentations = [{ ...props.presentations[0]!, url }];
    const pane = await render(props);
    assert.equal(pane.querySelector(".atlas-job-detail-original"), null);
    assert.equal(pane.querySelector("a.job-source-badge"), null);
    assert.match(pane.textContent!, /尚未提供可核对的岗位原文链接/);
  }
  props.presentations = [{ ...props.presentations[0]!, listingId: "another-job-listing", url: "https://example.invalid/another-job" }];
  const pane = await render(props); assert.equal(pane.querySelector(".job-source-badge"), null);
});

test("locations use existing coordinates or original text and missing coordinates remain actionable", async () => {
  const props = await fixture(); const calls: Array<string | undefined> = []; props.onLocate = (id) => calls.push(id);
  let pane = await render(props);
  let maps = pane.querySelector<HTMLAnchorElement>('.atlas-job-detail-location a')!;
  assert.equal(new URL(maps.href).searchParams.get("query"), "31.23,121.47");
  assert.match(pane.querySelector(".atlas-job-detail-location small")!.textContent!, /城市估算.*非办公地址/);
  assert.doesNotMatch(pane.textContent!, /办公楼/);
  await act(async () => button("地图定位").click()); assert.deepEqual(calls, [props.item.locations[0]!.id]);
  delete props.item.locations[0]!.coordinates;
  pane = await render(props); maps = pane.querySelector<HTMLAnchorElement>('.atlas-job-detail-location a')!;
  assert.equal(new URL(maps.href).searchParams.get("query"), props.item.locations[0]!.raw);
  await act(async () => button("查找城市位置").click()); assert.equal(calls[1], props.item.locations[0]!.id);
  props.item.locations = []; await render(props);
  await act(async () => button("查找岗位位置").click()); assert.equal(calls[2], undefined);
});

test("remote eligibility is not offered as an office coordinate or city candidate", async () => {
  const props = await fixture(); props.item.locations[0]!.kind = "remote-region";
  const pane = await render(props);
  assert.match(pane.querySelector(".atlas-job-detail-location small")!.textContent!, /远程资格范围.*非办公地点/);
  assert.equal(pane.querySelector(".atlas-job-detail-location button"), null);
  const maps = pane.querySelector<HTMLAnchorElement>(".atlas-job-detail-location a")!;
  assert.equal(new URL(maps.href).searchParams.get("query"), props.item.locations[0]!.raw);
});

test("source excerpts stay labelled and untrusted description text never becomes markup", async () => {
  const props = await fixture(); props.item.job.description = '<script>bad()</script>\nResponsibilities from a synthetic source.';
  descriptionFixture(props, "excerpt");
  let pane = await render(props);
  assert.match(pane.querySelector(".atlas-job-detail-section-heading")!.textContent!, /来源摘录/);
  assert.match(pane.querySelector(".atlas-job-detail-excerpt")!.textContent!, /可能缺少任职要求/);
  assert.equal(pane.querySelector("script"), null); assert.match(pane.querySelector(".atlas-job-detail-copy")!.textContent!, /<script>/);
  props.data.snapshots[0]!.text = "An unrelated snapshot body";
  pane = await render(props); assert.match(pane.querySelector(".atlas-job-detail-section-heading")!.textContent!, /完整性未核实/);
});

test("a matching full snapshot, actions and the root-owned candidate slot retain their business behavior", async () => {
  const props = await fixture(); descriptionFixture(props, "detail");
  let saves = 0; let analyses = 0; let candidates = 0;
  props.onSave = () => { saves++; }; props.onAnalyze = () => { analyses++; };
  props.children = h("div", { "data-root-candidate-state": true }, h("button", { onClick: () => { candidates++; } }, "选择测试城市候选"));
  const pane = await render(props);
  assert.equal(pane.querySelector(".atlas-job-detail-excerpt"), null);
  assert.match(pane.querySelector(".atlas-job-detail-section-heading")!.textContent!, /来源正文/);
  await act(async () => { button("收藏到机会与投递").click(); button("用这份 JD 分析简历").click(); button("选择测试城市候选").click(); });
  assert.equal(saves, 1); assert.equal(analyses, 1); assert.equal(candidates, 1);
  assert.ok(pane.querySelector(".atlas-job-detail-locations [data-root-candidate-state]"));
});

test("demo records and empty descriptions cannot invoke live career actions", async () => {
  const props = await fixture(); let writes = 0; props.demo = true; props.onSave = props.onAnalyze = () => { writes++; };
  let pane = await render(props);
  assert.equal(pane.querySelector(".atlas-job-detail-original"), null); assert.equal(pane.querySelector("a.job-source-badge"), null);
  assert.equal(button("收藏到机会与投递").disabled, true); assert.equal(button("用这份 JD 分析简历").disabled, true);
  await act(async () => { button("收藏到机会与投递").click(); button("用这份 JD 分析简历").click(); }); assert.equal(writes, 0);
  props.demo = false; props.item.job.description = "   "; pane = await render(props);
  assert.equal(button("收藏到机会与投递").disabled, false); assert.equal(button("用这份 JD 分析简历").disabled, true);
  assert.match(pane.querySelector(".atlas-job-detail-copy")!.textContent!, /未提供岗位正文/);
});

test("switching to another job resets only the pane scroll and preserves outside focus", async () => {
  const props = await fixture(); await render(props);
  const body = dom.document.querySelector<HTMLDivElement>(".atlas-job-detail-body")!;
  body.scrollTop = 260;
  const other = (await queryJobs(props.data, { jobIds: [props.data.jobs[1]!.id] }, { now: "2026-10-19T00:00:00Z" })).items[0]!;
  props.item = other; props.presentations = buildAtlasListingPresentations(props.data, other);
  await render(props);
  assert.equal(body.scrollTop, 0); assert.equal(dom.document.activeElement?.id, "job-card");
  assert.equal(dom.document.querySelector(".atlas-job-detail")!.getAttribute("data-job-id"), other.job.id);
});

test("foreign decision signals section renders verbatim quotes from item.foreignSignals and falls back to full JD evidence", async () => {
  const props = await fixture();
  const emptyPane = await render(props);
  assert.equal(emptyPane.querySelector(".atlas-job-detail-foreign-signals"), null, "plain jobs without explicit signals omit the section");

  // Fallback path: item.foreignSignals absent, full JD present on data.jobs (e.g. post-evidence load).
  const fullJob = props.data.jobs.find((entry) => entry.id === props.item.job.id)!;
  fullJob.description = "本岗位为正式编制，混合办公每周2天到岗，英语作为日常工作语言，加入上海研发中心。";
  props.item = { ...props.item, job: { ...props.item.job, description: "" }, foreignSignals: undefined };
  const fallbackPane = await render(props);
  const section = fallbackPane.querySelector(".atlas-job-detail-foreign-signals")!;
  assert.ok(section);
  assert.match(section.textContent!, /外企信号/);
  assert.match(section.textContent!, /正编 FTE/);
  assert.match(section.textContent!, /混合办公（每周 2 天到岗）/);
  assert.match(section.textContent!, /英文工作环境/);
  assert.match(section.textContent!, /研发中心/);
  assert.match(section.textContent!, /混合办公每周2天到岗/);

  // Preferred path: item.foreignSignals supplied directly by queryJobs takes precedence.
  props.item = {
    ...props.item,
    foreignSignals: {
      employment: { value: "contractor", quote: "Employed through a vendor." },
    },
  };
  const preferredPane = await render(props);
  const preferredSection = preferredPane.querySelector(".atlas-job-detail-foreign-signals")!;
  assert.match(preferredSection.textContent!, /外包 \/ 驻场/);
  assert.match(preferredSection.textContent!, /Employed through a vendor\./);
  assert.doesNotMatch(preferredSection.textContent!, /研发中心/);
});

const wdExample = "Responsibilities\nMaintain production equipment.\n已有的中文职责保持原样。";
async function bilingualFixture() {
  const props = await fixture();
  props.item.job.title.value = "Manufacturing Engineer";
  props.item.job.description = wdExample;
  descriptionFixture(props, "detail");
  return props;
}
function fakeLocalTranslator(t: import("node:test").TestContext, translate: (text: string) => Promise<string>) {
  const api = { availability: async () => "available", create: async () => ({ translate, destroy() {} }) };
  for (const target of [globalThis, dom]) {
    const original = Object.getOwnPropertyDescriptor(target, "Translator");
    Object.defineProperty(target, "Translator", { value: api, configurable: true });
    t.after(() => { if (original) Object.defineProperty(target, "Translator", original); else Reflect.deleteProperty(target, "Translator"); });
  }
}

test("source section titles stand out in long job descriptions without editing or interpreting the source", async () => {
  const props = await bilingualFixture();
  const text = "岗位职责：\r\nMake fixtures.\n\nQualifications\nWork on devices.\n其他信息\n<em>Source</em>";
  props.item.job.description = text;
  const pane = await render(props);
  const copy = pane.querySelector(".atlas-job-detail-copy")!;
  assert.equal(copy.textContent, text);
  assert.deepEqual([...copy.querySelectorAll("strong")].map(node => node.textContent), ["岗位职责：", "Qualifications", "其他信息"]);
  assert.equal(copy.querySelector("em"), null);
});

test("JD Chinese reading is opt-in, reversible, keeps original evidence and works without a second inference", async t => {
  const props = await bilingualFixture();
  const before = JSON.stringify(props.item);
  const calls: string[] = [];
  fakeLocalTranslator(t, async text => {
    calls.push(text);
    return text.replace("Manufacturing Engineer", "制造工程师").replace("Responsibilities", "岗位职责").replace("Maintain production equipment.", "维护生产设备。");
  });
  const pane = await render(props);
  assert.equal(calls.length, 0);
  assert.ok(pane.querySelector(".atlas-job-detail-header")!.contains(button("翻译为中文")));
  await act(async () => { button("翻译为中文").click(); await new Promise(resolve => setTimeout(resolve, 5)); });
  assert.equal(pane.querySelector("h2")!.textContent, "制造工程师");
  const copy = () => pane.querySelector(".atlas-job-detail-copy")!.textContent!;
  assert.match(copy(), /维护生产设备。/);
  assert.match(copy(), /已有的中文职责保持原样。/);
  assert.match(pane.querySelector(".atlas-job-detail-description")!.textContent!, /机器翻译/);
  const originBadge = () => pane.querySelector(".atlas-job-detail-description .atlas-job-detail-section-heading > span")!.textContent;
  assert.equal(originBadge(), "正文译文");
  assert.equal(JSON.stringify(props.item), before);
  const count = calls.length;
  assert.ok(count > 0);
  await act(async () => button("查看原文").click());
  assert.equal(originBadge(), "来源正文");
  assert.equal(copy(), wdExample);
  assert.equal(pane.querySelector("h2")!.textContent, "Manufacturing Engineer");
  await act(async () => button("翻译为中文").click());
  assert.equal(calls.length, count);
  assert.equal(pane.querySelector("h2")!.textContent, "制造工程师");
  await render({ ...props, evidenceLoading: true });
  assert.equal(pane.querySelector("h2")!.textContent, "Manufacturing Engineer");
  assert.equal(pane.querySelector(".atlas-translate-jd"), null);
  const newer = { ...props, data: { ...props.data, revision: props.data.revision + 1 } };
  await render({ ...newer, evidenceError: "正在重新核对" });
  assert.equal(pane.querySelector("h2")!.textContent, "Manufacturing Engineer");
  await render(newer);
  assert.equal(pane.querySelector("h2")!.textContent, "制造工程师", "unchanged text should resume after an unrelated refresh");
  assert.equal(calls.length, count);
  await render({ ...newer, item: { ...newer.item, job: { ...newer.item.job, description: "Replacement content." } } });
  assert.equal(copy(), "Replacement content.");
  assert.equal(pane.querySelector("h2")!.textContent, "Manufacturing Engineer");
});

test("an in-flight translation is hidden during a background recheck and only resumes on identical verified evidence", async t => {
  const props = await bilingualFixture();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  fakeLocalTranslator(t, async text => {
    await wait;
    return text.replace("Manufacturing Engineer", "制造工程师").replace("Responsibilities", "岗位职责").replace("Maintain production equipment.", "维护生产设备。");
  });
  const pane = await render(props);
  await act(async () => { button("翻译为中文").click(); });
  await render({ ...props, item: { ...props.item, job: { ...props.item.job, description: "" } }, evidenceLoading: true });
  await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 5)); });
  assert.equal(pane.querySelector(".atlas-translate-jd"), null);
  assert.doesNotMatch(pane.textContent!, /制造工程师/);
  await render({ ...props, data: { ...props.data, revision: props.data.revision + 1 } });
  assert.equal(pane.querySelector("h2")!.textContent, "制造工程师");
  await render({ ...props, item: { ...props.item, job: { ...props.item.job, selectedSnapshotId: "updated" } } });
  assert.equal(pane.querySelector("h2")!.textContent, "Manufacturing Engineer");
});

test("late translations cannot cross an account switch, even for the identical posting", async t => {
  const { activatePrincipal } = await import("../src/lib/identity");
  const first = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Synthetic Alice" };
  const second = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Synthetic Bob" };
  activatePrincipal(first);
  t.after(async () => { await act(async () => activatePrincipal(undefined)); });
  const props = await bilingualFixture();
  const pending: ((value: string) => void)[] = [];
  fakeLocalTranslator(t, () => new Promise(resolve => pending.push(resolve)));
  const pane = await render(props);
  await act(async () => { button("翻译为中文").click(); });
  assert.ok(pending.length, "the first owner has started a local translation");
  await act(async () => activatePrincipal(second));
  assert.ok(button("翻译为中文"));
  await act(async () => { pending.forEach(finish => finish("前一账号的迟到译文")); });
  assert.equal(pane.querySelector("h2")!.textContent, "Manufacturing Engineer");
  assert.equal(pane.querySelector(".atlas-job-detail-copy")!.textContent, wdExample);
  assert.doesNotMatch(pane.textContent!, /迟到译文|查看原文/);
  await act(async () => activatePrincipal(first));
  assert.ok(button("翻译为中文"));
});

test("JD Chinese reading can be cancelled and never applies a late result to different text", async t => {
  const props = await bilingualFixture();
  const pending: ((value:string) => void)[] = [];
  fakeLocalTranslator(t, () => new Promise(resolve => pending.push(resolve)));
  const pane = await render(props);
  await act(async () => { button("翻译为中文").click(); });
  await act(async () => { button("取消翻译").click(); });
  assert.ok(button("翻译为中文"));
  await act(async () => { button("翻译为中文").click(); });
  props.item.job.description = "Replacement job description.";
  props.item.job.title.value = "New role";
  await render({ ...props, item: { ...props.item } });
  await act(async () => { pending.forEach(finish => finish("过期的翻译")); });
  assert.equal(pane.querySelector("h2")!.textContent, "New role");
  assert.doesNotMatch(pane.textContent!, /过期的翻译/);
  assert.ok(button("翻译为中文"));
});

test("JD Chinese reading reports a recoverable local failure without hiding the original", async t => {
  const props = await bilingualFixture();
  fakeLocalTranslator(t, async () => { throw new Error("SENSITIVE_PROVIDER_DATA"); });
  const prev = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  t.after(() => { globalThis.fetch = prev; });
  const pane = await render(props);
  await act(async () => { button("翻译为中文").click(); await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.match(pane.querySelector(".atlas-translation-feedback")?.textContent ?? "", /翻译|模型/);
  assert.doesNotMatch(pane.textContent!, /SENSITIVE_PROVIDER_DATA/);
  assert.equal(pane.querySelector(".atlas-job-detail-copy")!.textContent, wdExample);
  assert.ok(button("翻译为中文"));
});

test("a search-card observation preserves its raw evidence without posing as the original JD", async () => {
  const props = await fixture();
  props.item.job.description = "软件工程师\n某设备公司\nC#\n五险一金\n员工旅游";
  descriptionFixture(props, "excerpt");
  props.data.observations.find(entry => entry.snapshotId === "snapshot.synthetic")!.warnings =
    ["人工核对的搜索卡片仅作为摘要入索引，不代表完整 JD、核实在招或全站覆盖。"];
  const pane = await render(props);
  assert.match(pane.querySelector(".atlas-job-detail-section-heading")!.textContent!, /仅搜索卡片/);
  assert.doesNotMatch(pane.querySelector(".atlas-job-detail-copy")!.textContent!, /员工旅游|五险一金/);
  const evidence = pane.querySelector("details.atlas-job-card-evidence")!;
  assert.equal(evidence.hasAttribute("open"), false);
  assert.equal(evidence.querySelector(".atlas-job-detail-copy")?.textContent, props.item.job.description);
  assert.equal(button("用这份 JD 分析简历").disabled, true);
});

test("in-page original posting preview keeps the selected detail mounted and does not open a tab", async () => {
  const props = await fixture();
  const pane = await render(props);
  const trigger = button("在此预览源岗位");
  await act(async () => trigger.click());
  const dialog = dom.document.querySelector<HTMLDialogElement>("dialog.atlas-original-preview")!;
  assert.ok(dialog?.open);
  assert.equal(dialog.querySelector("iframe"), null, "dialog opens before the third-party renderer");
  await act(async () => {
    for (let i = 0; i < 2; i += 1) {
      await new Promise<void>(resolve => dom.requestAnimationFrame(() => resolve()));
    }
  });
  const frame = dialog.querySelector<HTMLIFrameElement>("iframe")!;
  assert.equal(frame.getAttribute("src"), props.presentations[0]!.url);
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(dom.document.querySelector(".atlas-job-detail"), pane);
  const tab = dialog.querySelector<HTMLAnchorElement>(".atlas-original-open-tab")!;
  assert.equal(tab.getAttribute("target"), "_blank");
  assert.equal(tab.getAttribute("rel"), "noopener noreferrer");
  await act(async () => dialog.querySelector<HTMLButtonElement>("button[aria-label=\"关闭原站预览\"]")!.click());
  assert.equal(dom.document.querySelector("dialog.atlas-original-preview"), null);
  assert.equal(dom.document.querySelector(".atlas-job-detail"), pane);
});

test("phone OCR without a captured body is card-only; a captured detail is retained", async () => {
  for (const completeness of ["excerpt", "detail"] as const) {
    const props = await fixture();
    const source = props.data.sources.find(entry => entry.sourceId === props.item.sources[0]!.sourceId)!;
    source.adapterId = "phone-use-vision-ocr";
    props.item.job.description = completeness === "excerpt" ? "软件工程师\n员工旅游" : "岗位职责：\n开发控制软件。";
    descriptionFixture(props, completeness);
    const pane = await render(props);
    assert.equal(Boolean(pane.querySelector("details.atlas-job-card-evidence")), completeness === "excerpt");
    assert.equal(button("用这份 JD 分析简历").disabled, completeness === "excerpt");
    if (completeness === "detail") assert.equal(pane.querySelector(".atlas-job-detail-copy")!.textContent, props.item.job.description);
  }
});

test("desktop preview commits the latest resize and queues a reopen behind only its old session", async (context) => {
  const href = "https://jobs.51job.com/shanghai-pdxq/123456789.html";
  const props = await fixture();
  props.data.listings[0]!.canonicalUrl = href;
  props.item = (await queryJobs(props.data, { jobIds: [props.data.jobs[0]!.id] })).items[0]!;
  props.presentations = buildAtlasListingPresentations(props.data, props.item);
  const savedLocation = dom.location.href;
  dom.happyDOM.setURL("http://127.0.0.1:5173/");
  Object.defineProperties(dom, {
    desktopApi: { configurable: true, value: {} },
    __BETTER_ME_RUNTIME__: { configurable: true, value: { mode: "desktop", origin: dom.location.origin + "/", sessionAuth: true } },
  });
  let unpauseFocus: (() => void) | undefined;
  let unpauseClose: (() => void) | undefined;
  const focusGate = new Promise<void>(resolve => { unpauseFocus = resolve; });
  const closeGate = new Promise<void>(resolve => { unpauseClose = resolve; });
  const requests: { action: string; sessionId?: string; bounds?: { x: number; y: number; width: number; height: number } }[] = [];
  const count = (action: string) => requests.filter(request => request.action === action).length;
  context.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, options?: RequestInit) => {
    const request = JSON.parse(String(options?.body)) as (typeof requests)[number];
    requests.push(request);
    switch (request.action) {
      case "start-preview":
        return Response.json({ sessionId: `session-desktop-preview-${count("start-preview")}`, url: href, platform: "51JOB", expiresAt: new Date(Date.now() + 60_000).toISOString() });
      case "focus":
        if (count("focus") === 1) await focusGate;
        return Response.json({ activationRequested: true });
      case "close":
        if (count("close") === 1) await closeGate;
        return Response.json({ closed: true });
      default: throw new Error(`Unexpected synthetic action: ${request.action}`);
    }
  });
  const dialog = () => dom.document.querySelector("dialog.atlas-original-preview");
  const close = () => dialog()!.querySelector<HTMLButtonElement>('[aria-label="关闭原站预览"]')!.click();
  const wait = async (predicate: () => boolean) => {
    for (let n = 0; n < 80 && !predicate(); n++) await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
    assert.ok(predicate(), JSON.stringify(requests));
  };
  let size = { x: 18, y: 105, width: 1080, height: 500 };
  const originalMeasure = dom.HTMLElement.prototype.getBoundingClientRect;
  context.mock.method(dom.HTMLElement.prototype, "getBoundingClientRect", function (this: HTMLElement) {
    return this.hasAttribute("data-native-preview-slot")
      ? new dom.DOMRect(size.x, size.y, size.width, size.height)
      : originalMeasure.call(this);
  });
  try {
    const pane = await render(props);
    await act(async () => button("在此预览源岗位").click());
    await wait(() => count("focus") === 1);
    size = { x: 18, y: 138, width: 840, height: 410 };
    await act(async () => {
      dom.dispatchEvent(new dom.Event("resize"));
      await new Promise(resolve => setTimeout(resolve, 80));
    });
    assert.equal(count("focus"), 1, "resize while IPC is pending must not send in parallel");
    await act(async () => unpauseFocus?.());
    await wait(() => count("focus") >= 2);
    assert.deepEqual(requests.filter(request => request.action === "focus").at(-1)?.bounds, size);
    await act(async () => close());
    await wait(() => count("close") === 1);
    await act(async () => button("在此预览源岗位").click());
    assert.ok(dialog(), "reopening shows the modal immediately, even during cleanup");
    assert.equal(count("start-preview"), 1);
    await act(async () => unpauseClose?.());
    await wait(() => count("start-preview") === 2 && dialog()?.textContent?.includes("内容来自招聘网站") === true);
    assert.equal(dom.document.querySelector(".atlas-job-detail"), pane);
    await act(async () => close());
    await wait(() => count("close") === 2);
    assert.deepEqual(requests.filter(request => request.action === "close").map(request => request.sessionId), [
      "session-desktop-preview-1", "session-desktop-preview-2",
    ]);
  } finally {
    unpauseFocus?.(); unpauseClose?.();
    if (dialog()) await act(async () => close());
    Reflect.deleteProperty(dom, "desktopApi");
    Reflect.deleteProperty(dom, "__BETTER_ME_RUNTIME__");
    dom.happyDOM.setURL(savedLocation);
  }
});
