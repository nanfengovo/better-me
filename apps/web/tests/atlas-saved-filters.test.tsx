import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import { activatePrincipal, privateKey } from "../src/lib/identity";
import { useAtlasFilterState } from "../src/components/atlas/workspace/useAtlasFilterState";

const window = new Window({ url: "https://saved-filters.invalid" });
const { document, localStorage } = window;
const React = await import("react");
const { act } = React;
const globals = { React, window, document, localStorage, navigator: window.navigator, Element: window.Element,
  HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => new Response(null, { status: 503 }) };
const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { source: "export {};", format: "module", shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { createRoot } = await import("react-dom/client");
const { AtlasSavedFilters } = await import("../src/components/atlas/AtlasSavedFilters");
const { ATLAS_SAVED_FILTERS_KEY, captureAtlasFilters } = await import("../src/components/atlas/atlas-saved-filters");
const alice = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "A" };
const bob = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "B" };
let root: ReturnType<typeof createRoot> | undefined;
let filters: ReturnType<typeof useAtlasFilterState>;
let resets = 0;
function Fixture({ anchor, exploring }: { anchor: boolean; exploring: boolean }) {
  const current = useAtlasFilterState({ theme: "light", locale: "zh", t: zh => zh });
  filters = current;
  return <AtlasSavedFilters filters={current} hasDistanceAnchor={anchor} exploring={exploring}
    onBeforeApply={() => { resets++; current.resetCoreFilters(); }} />;
}
async function render(anchor = true, exploring = true) {
  if (!root) {
    activatePrincipal(alice);
    document.body.innerHTML = "<main></main>";
    root = createRoot(document.querySelector("main")! as unknown as HTMLElement);
  }
  await act(async () => { root!.render(<Fixture anchor={anchor} exploring={exploring} />); });
}
const store = () => localStorage.getItem(privateKey(ATLAS_SAVED_FILTERS_KEY));
const click = async (label: string) => {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(el =>
    el.getAttribute("aria-label") === label || el.textContent?.trim() === label);
  assert.ok(button, "missing " + label);
  await act(async () => button.click());
};
const name = async (value: string) => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="方案名称"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const select = () => document.querySelector<HTMLSelectElement>('select[aria-label="套用筛选方案"]')!;
const apply = async () => {
  const picker = select();
  await act(async () => {
    picker.value = picker.options[1]!.value;
    picker.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};
async function save(value: string) {
  await name(value);
  await click("保存为新方案");
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  activatePrincipal(undefined);
  document.body.innerHTML = "";
  localStorage.clear();
  resets = 0;
});
after(() => {
  hooks.deregister(); void window.happyDOM.abort();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
});

test("only a reusable filter specification survives saving and applying an edited search", async () => {
  await render();
  await act(async () => {
    filters.setText("C#"); filters.setCountry("CN"); filters.setRegionText("上海");
    filters.setMncView("china-mnc"); filters.setOrigin("GROUP_US"); filters.setOwnership("joint");
    filters.setSalaryMin("18"); filters.setSalaryMax("42"); filters.setPubFilter("7d");
    filters.setWeekendsOff(true); filters.setHybridOnly(true); filters.setMatchProfile(true);
    filters.setPlatformFilter("official"); filters.setSort("salary"); filters.setDirection("asc");
    filters.setCustomConditions({ ...filters.customConditions, titleInclude: "后端,软件", titleExclude: "主管",
      companyInclude: "实验室", companyExclude: "示例", statuses: ["open"], employmentTypes: ["social"],
      workModes: ["remote", "hybrid"], searchMode: "exact" });
  });
  const expected = captureAtlasFilters(filters);
  await click("筛选方案");
  await save("  上海研发  ");
  assert.match(document.body.textContent!, /上海研发/);
  assert.match(document.body.textContent!, /后端/);
  const initial = store()!;
  assert.doesNotMatch(initial, /resume|longitude|latitude|anchorRef|jobIds|token|activeFilterPills|prefill|onClear/i);
  await click("关闭筛选方案");
  assert.equal(select().value, select().options[1]!.value);
  await act(async () => { filters.resetCoreFilters(); filters.setText("Python"); filters.setSavedOnly(true); });
  assert.equal(select().value, "");
  assert.equal(store(), initial);
  await apply();
  assert.deepEqual(captureAtlasFilters(filters), expected);
  assert.equal(resets, 1);
  assert.equal(store(), initial);
});

test("a saved empty keyword keeps default relevance and implicit origin, domestic region selection survives", async () => {
  await render();
  await act(async () => {
    filters.setMode("domestic"); filters.setChinaSelection({ provinceCode: "44", cityCode: "4403" });
    filters.setMncView("china-mnc");
  });
  await click("筛选方案"); await save("深圳"); await click("关闭筛选方案");
  await act(async () => { filters.resetCoreFilters(); filters.setMode("global"); });
  await apply();
  assert.equal(filters.mode, "domestic");
  assert.equal(filters.chinaSelection.cityCode, "4403");
  assert.equal(filters.origin, "FOREIGN_ALL");
  assert.equal(filters.explicitOrigin, "");
  assert.equal(filters.sort, "companies");
  await act(async () => { filters.setText("Engineer"); filters.setMncView(""); });
  assert.equal(filters.sort, "relevance");
  assert.equal(filters.origin, "");
});

test("duplicate names, rename, explicit overwrite and confirmed deletion do not lose edits", async () => {
  await render(); await click("筛选方案"); await save("Dev");
  const initial = store();
  await save(" ＤＥＶ ");
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /同名/);
  assert.equal(store(), initial);
  await click("重命名");
  assert.equal(document.activeElement?.getAttribute("aria-label"), "方案名称");
  await name("平台开发"); await click("确认重命名");
  assert.match(store()!, /平台开发/);
  await act(async () => filters.setText("React"));
  await click("更新条件");
  assert.doesNotMatch(store()!, /React/);
  await click("确认更新");
  assert.match(store()!, /React/);
  await click("删除"); await click("取消");
  assert.match(store()!, /平台开发/);
  await click("删除"); await click("确认删除");
  assert.doesNotMatch(store()!, /平台开发/);
});

test("filter names and pending owner operations never appear after a principal change", async () => {
  await render(); await click("筛选方案"); await save("Alice only");
  const initial = store();
  await click("删除");
  await act(async () => activatePrincipal(bob));
  assert.equal(document.querySelector("dialog"), null);
  assert.doesNotMatch(document.body.textContent!, /Alice only/);
  assert.equal(store(), null);
  await click("筛选方案"); await save("Bob only");
  await act(async () => activatePrincipal(alice));
  assert.equal(store(), initial);
  assert.doesNotMatch(document.body.textContent!, /Bob only/);
});

test("invalid storage and foreign-tab edits block stale writes and never silently overwrite the bytes", async () => {
  await render(); await click("筛选方案"); await save("原方案");
  const initial = store()!;
  await click("删除");
  const key = privateKey(ATLAS_SAVED_FILTERS_KEY);
  const newer = initial.replace("原方案", "另一个标签页");
  localStorage.setItem(key, newer);
  await click("确认删除");
  assert.equal(store(), newer);
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /已变化|已更改/);
  localStorage.setItem(key, '{"schemaVersion":1,"entries":[{}]}');
  await act(async () => { window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: localStorage.getItem(key) ?? undefined })); });
  assert.match(document.body.textContent!, /损坏|无法读取/);
  assert.equal(localStorage.getItem(key), '{"schemaVersion":1,"entries":[{}]}');
});

test("a distance preset never broadens to global matches when the anchor is unavailable", async () => {
  await render();
  await act(async () => filters.setMaxKm("10"));
  await click("筛选方案"); await save("通勤"); await click("关闭筛选方案");
  await act(async () => { filters.resetCoreFilters(); filters.setText("保留现有条件"); });
  await render(false);
  await apply();
  assert.match(document.body.textContent!, /参照点/);
  assert.equal(resets, 0);
  assert.equal(filters.text, "保留现有条件");
});

test("a non-ASCII region ID supported by workRegionIds stays reusable", async () => {
  await render();
  await act(async () => { filters.setCountry("CN"); filters.setRegion("CN:上海市"); });
  await click("筛选方案"); await save("上海"); await click("关闭筛选方案");
  await act(async () => filters.resetCoreFilters());
  await apply();
  assert.equal(filters.region, "CN:上海市");
});

test("only filter values are captured, selections are insensitive to click order, invalid pay cannot be saved", async () => {
  await render();
  const first = { ...filters, customConditions: { ...filters.customConditions, workModes: ["remote", "hybrid"] as ("hybrid" | "remote")[] },
    extra: { token: "unrelated secret", resume: "synthetic personal data", latitude: 31.2531 } };
  const second = { ...first, customConditions: { ...first.customConditions, workModes: [...first.customConditions.workModes].reverse() } };
  assert.doesNotMatch(JSON.stringify(captureAtlasFilters(first)), /unrelated secret|synthetic personal data|31\.2531/);
  assert.deepEqual(captureAtlasFilters(first), captureAtlasFilters(second));
  await act(async () => { filters.setSalaryMin("40"); filters.setSalaryMax("20"); });
  await click("筛选方案");
  assert.match(document.body.textContent!, /薪资/);
  assert.equal(store(), null);
});

test("write failures leave the prior version visible and do not lose the entered name", async () => {
  await render(); await click("筛选方案"); await save("原条件");
  const prior = store();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  const unavailable = { getItem: (key: string) => localStorage.getItem(key), setItem() { throw new Error("simulated quota"); } };
  try {
    Object.defineProperty(globalThis, "localStorage", { value: unavailable, configurable: true });
    await save("第二个条件");
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /存储/);
    assert.equal(document.querySelector<HTMLInputElement>('input[aria-label="方案名称"]')!.value, "第二个条件");
    assert.equal(store(), prior);
  } finally { Object.defineProperty(globalThis, "localStorage", descriptor); }
  await click("保存为新方案");
  assert.match(store()!, /第二个条件/);
});

test("a distance filter still depends on the current reference after switching to a different sort", async () => {
  const { requiresAnchor } = await import("../src/components/atlas/atlas-saved-filters");
  await render();
  await act(async () => { filters.setMaxKm("12"); filters.setSort("updated"); });
  assert.equal(requiresAnchor(filters), true);
  await act(async () => { filters.setMaxKm(""); filters.setSort("distance"); });
  assert.equal(requiresAnchor(filters), true);
  await act(async () => filters.setSort("updated"));
  assert.equal(requiresAnchor(filters), false);
});

test("commute and housing views never claim that a regular preset is the whole active scope", async () => {
  await render();
  await click("筛选方案");
  await save("研发");
  await click("关闭筛选方案");
  assert.ok(select().value);
  await render(true, false);
  assert.equal(select().value, "");
  await click("筛选方案");
  assert.doesNotMatch(document.querySelector(".atlas-saved-dialog")!.textContent!, /当前使用/);
  assert.match(document.querySelector(".atlas-saved-dialog")!.textContent!, /岗位探索/);
  await click("套用");
  assert.equal(resets, 1);
});
