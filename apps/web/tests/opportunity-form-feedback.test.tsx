import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window, type HTMLButtonElement, type HTMLInputElement, type HTMLTextAreaElement } from "happy-dom";
import { readOpportunityLibrary } from "../src/lib/opportunities.ts";

const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
} });
const dom = new Window({ url: "https://opportunity-form.invalid" });
const { document } = dom;
const globals = {
  window: dom, document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, CustomEvent: dom.CustomEvent,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog.tsx");
const { OpportunityWorkspace } = await import("../src/components/OpportunityWorkspace.tsx");
let root: ReturnType<typeof createRoot>;
const scrolled: unknown[] = [];
dom.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
const noop = () => {};
async function mount(locale: "zh" | "en" = "zh") {
  document.body.innerHTML = "<main></main>";
  root = createRoot(document.querySelector("main")! as unknown as Element);
  const handoffs: string[] = [];
  const workspace = h(OpportunityWorkspace, {
    onSeedConsumed: noop, onOpenJd: noop, onOpenNetworkSettings: noop, linkedResumeNames: {},
    getCurrentResumeMaterial: () => { throw new Error("Unexpected resume access"); },
    onAnalyze: () => handoffs.push("analyze"), onPrepare: () => handoffs.push("prepare"),
    onCreateResume: () => handoffs.push("create"),
  });
  await act(async () => root.render(h(UiPreferencesProvider, {
    initialPreferences: { locale, theme: "light" }, children: h(ConfirmationProvider, { children: workspace }),
  })));
  await click(locale === "zh" ? "收藏第一个岗位" : "Save your first job");
  return handoffs;
}
afterEach(async () => {
  await act(async () => root.unmount());
  dom.localStorage.clear();
  scrolled.length = 0;
});
after(() => {
  hooks.deregister();
  dom.happyDOM.abort();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function click(name: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === name);
  assert.ok(button && !button.disabled, name);
  await act(async () => { button.focus(); button.click(); });
}
type Field = HTMLInputElement | HTMLTextAreaElement;
function field(name: string) {
  const controls = document.querySelectorAll<Field>(".opportunity-form input, .opportunity-form textarea");
  const control = [...controls].find(item => item.closest("label")?.textContent?.includes(name));
  assert.ok(control, name);
  return control;
}
async function fill(control: Field, value: string) {
  const prototype = control.tagName === "INPUT" ? dom.HTMLInputElement.prototype : dom.HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(control, value);
    control.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
}
function assertError(control: Field, message: RegExp) {
  assert.equal(control.getAttribute("aria-invalid"), "true");
  const errorId = control.getAttribute("aria-describedby");
  assert.ok(errorId);
  assert.match(document.getElementById(errorId)?.textContent ?? "", message);
}
function assertVisibleFocus(control: Field) {
  assert.ok(document.activeElement === control, "focus should move to the field");
  assert.ok(scrolled.at(-1) === control, "the field should be scrolled into view");
}

test("a blank company after expanding details focuses the inline error, then Ctrl+S saves just once without handoff", async () => {
  const handoffs = await mount();
  const company = field("公司名称"), title = field("岗位名称"), jd = field("岗位正文");
  for (const required of [company, title, field("来源平台")]) {
    assert.ok(required.required);
    assert.match(required.closest("label")!.textContent, /必填/);
  }
  assert.equal(jd.required, false);
  await fill(company, " 　 ");
  await fill(title, "合成岗位");
  await fill(jd, "测试职责");
  const details = document.querySelector(".opportunity-form details")!;
  details.open = true;
  await click("保存岗位");
  assertVisibleFocus(company);
  assertError(company, /公司名称/);
  assert.equal(document.querySelectorAll(".opportunity-notice.error, .opportunity-form-error").length, 0);
  assert.ok(details.open);
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
  await fill(company, "合成公司");
  assert.equal(company.hasAttribute("aria-invalid"), false);
  assert.equal(company.hasAttribute("aria-describedby"), false);
  const save = new dom.KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
  await act(async () => { company.dispatchEvent(save); });
  assert.ok(save.defaultPrevented);
  assert.deepEqual(handoffs, []);
  const { library } = readOpportunityLibrary();
  assert.equal(library.revision, 1);
  assert.equal(library.jobs[0]?.description, "测试职责");
});

test("keyboard order, repeated attempts and hidden invalid fields remain actionable in English", async () => {
  await mount("en");
  const company = field("Company name"), title = field("Job title"), platform = field("Source platform");
  await fill(title, "   ");
  await fill(platform, " ");
  await click("Save job");
  assertVisibleFocus(company);
  assertError(company, /company name/i);
  assertError(title, /job title/i);
  await fill(company, "Fixture");
  await click("Save job");
  assertVisibleFocus(title);
  await click("Save job");
  assertVisibleFocus(title);
  await fill(title, "Synthetic role");
  await click("Save job");
  assertVisibleFocus(platform);
  assert.ok(platform.closest("details")!.hasAttribute("open"));
  assertError(platform, /source platform/i);
  await fill(platform, "Synthetic platform");
  await click("Save job");
  await click("Add JD");
  assertVisibleFocus(field("Job description"));
  assert.equal(document.querySelector(".opportunity-form [aria-invalid=true]"), null);
});

test("invalid links reopen their section, and oversized JD feedback is associated with its textarea", async () => {
  const handoffs = await mount();
  await fill(field("公司名称"), "合成公司");
  await fill(field("岗位名称"), "合成岗位");
  const url = field("原始申请链接");
  await fill(url, "ftp://jobs.invalid/original");
  await click("保存岗位");
  assertVisibleFocus(url);
  assert.ok(url.closest("details")!.hasAttribute("open"));
  assertError(url, /HTTPS/);
  await fill(url, "https://jobs.invalid/original");
  const jd = field("岗位正文");
  await fill(jd, "测".repeat(120001));
  await click("收藏并准备简历");
  assertVisibleFocus(jd);
  assertError(jd, /120,000/);
  assert.deepEqual(handoffs, []);
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
});

test("closing details after the first save restores a live list action, then restores the exact row trigger", async () => {
  await mount();
  await fill(field("公司名称"), "合成公司");
  await fill(field("岗位名称"), "合成岗位");
  await click("保存岗位");
  async function cancelDialog() {
    const dialog = document.querySelector("dialog.opportunity-dialog[open]")!;
    await act(async () => { dialog.dispatchEvent(new dom.Event("cancel", { cancelable: true })); });
    assert.equal(dialog.hasAttribute("open"), false);
  }
  await cancelDialog();
  const row = document.querySelector<HTMLButtonElement>(".opportunity-row-main")!;
  assert.ok(document.activeElement === row || document.activeElement?.textContent === "收藏岗位");
  await act(async () => { row.focus(); row.click(); });
  await cancelDialog();
  assert.ok(document.activeElement === row);
});

test("a save failure has a single visible alert outside the scrolling fields and retains the draft", async () => {
  await mount();
  await fill(field("公司名称"), "合成公司");
  await fill(field("岗位名称"), "合成岗位");
  const city = field("工作城市");
  await fill(city, "城".repeat(201));
  await click("保存岗位");
  const alerts = document.querySelectorAll('[role="alert"]');
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0]!.matches(".opportunity-dialog[open] > .opportunity-form-error"));
  assert.match(alerts[0]!.textContent, /城市/);
  assert.equal(field("岗位名称").value, "合成岗位");
  assert.equal(readOpportunityLibrary().library.jobs.length, 0);
  await fill(city, "合成城市");
  assert.equal(document.querySelectorAll('[role="alert"]').length, 0);
  await click("保存岗位");
  assert.equal(document.querySelectorAll('[role="alert"]').length, 0);
  assert.equal(readOpportunityLibrary().library.jobs[0]?.location.city, "合成城市");
});
