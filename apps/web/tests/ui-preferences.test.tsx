import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { createDemoFactBase, createDefaultResumeView, projectResume } from "@better-me/core";

const defaultDesktopPreferences = {
  dockPosition: "bottom",
  dockSize: 48,
  dockMagnification: true,
  dockMagScale: 1.45,
  dockOpacity: 0.28,
  dockBlur: 24,
  dockAutoHide: true,
  menuBarAutoHide: false,
  wallpaperOpacity: 1,
  wallpaperBlur: 0,
  windowOpacity: 0.92,
  windowBlur: 24,
  menuOpacity: 0.9,
  agentPetId: "pixar-corgi",
  agentPetAccessory: "none",
};

const dom = new Window({ url: "http://ui-fixture.invalid" });
const React = await import("react");
const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, HTMLElement: dom.HTMLElement, Element: dom.Element, React, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider, UI_PREFERENCES_KEY, parseUiPreferences, initializeUiAppearance, useUiPreferences } = await import("../src/lib/ui-preferences.tsx");
const { WorkspacePreferences } = await import("../src/components/WorkspacePreferences.tsx");
const { ResumeTemplate } = await import("../src/components/ResumeTemplate.tsx");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("No network permitted in UI preference tests"); };
let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void = () => {}) { await act(async () => { action(); await nextTurn(); await nextTurn(); }); }
async function mount(children: React.ReactNode = h(WorkspacePreferences)) {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(UiPreferencesProvider, null, children)));
}
function button(label: string) {
  const target = [...dom.document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label);
  assert.ok(target, `missing ${label}`); return target;
}
async function click(label: string) { await flush(() => button(label).click()); }
afterEach(async () => {
  if (root) await flush(() => root!.unmount()); root = undefined;
  dom.document.body.replaceChildren(); dom.localStorage.clear();
});
after(() => {
  globalThis.fetch = originalFetch; dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
});

test("invalid preference data recovers each setting without accepting extra values", () => {
  for (const raw of [null, "broken", "[]", "null"]) {
    assert.deepEqual(parseUiPreferences(raw), { locale: "zh", theme: "light", ...defaultDesktopPreferences });
  }
  assert.deepEqual(parseUiPreferences('{"locale":"fr","theme":"auto"}'), { locale: "zh", theme: "light" });
  assert.deepEqual(parseUiPreferences('{"locale":"en","theme":"dark","apiKey":"ignored"}'), { locale: "en", theme: "dark" });
  assert.deepEqual(parseUiPreferences('{"locale":"zh","theme":"dark"}'), { locale: "zh", theme: "dark" });
  for (const invalidDesktopPreferences of [
    {
      dockAutoHide: "true", dockPosition: "top", dockSize: 31, dockMagnification: "true",
      dockMagScale: 0.99, dockOpacity: 0.09, dockBlur: -1, reduceMotion: "false", wallpaper: 42,
      wallpaperOpacity: 0.04, wallpaperBlur: -1, windowOpacity: 0.19, windowBlur: -1, menuOpacity: 0.19,
      agentPetId: "unknown-pet", agentPetAccessory: 42,
    },
    {
      dockSize: 81, dockMagScale: 2.21, dockOpacity: 1.01, dockBlur: 41,
      wallpaperOpacity: 1.01, wallpaperBlur: 41, windowOpacity: 1.01, windowBlur: 41, menuOpacity: 1.01,
    },
  ]) {
    assert.deepEqual(parseUiPreferences(JSON.stringify({
      locale: "en", theme: "dark", ...invalidDesktopPreferences, apiKey: "ignored", unknownSetting: true,
    })), { locale: "en", theme: "dark" });
  }
});

test("saved appearance is applied before React mount and survives remount", async () => {
  dom.localStorage.setItem(UI_PREFERENCES_KEY, '{"locale":"en","theme":"dark"}');
  assert.deepEqual(initializeUiAppearance(), { locale: "en", theme: "dark" });
  assert.equal(dom.document.documentElement.lang, "en");
  assert.equal(dom.document.documentElement.dataset.theme, "dark");
  await mount();
  assert.equal(button("English").getAttribute("aria-pressed"), "true");
  assert.equal(button("Dark theme").getAttribute("aria-pressed"), "true");
});

test("the legacy Dock default migrates to 28% without rewriting other opacity choices", () => {
  assert.equal(parseUiPreferences(null).dockOpacity, 0.28);
  assert.equal(parseUiPreferences('{"dockOpacity":0.85}').dockOpacity, 0.28);
  for (const dockOpacity of [0.12, 0.28, 0.45, 0.65]) {
    assert.equal(parseUiPreferences(JSON.stringify({ dockOpacity })).dockOpacity, dockOpacity);
  }
});

test("global controls change only browser preferences while Chinese resume content stays intact", async () => {
  const factBase = createDemoFactBase("2000-01-01T00:00:00.000Z");
  const view = createDefaultResumeView(factBase); view.locale = "zh";
  const before = structuredClone({ factBase, view });
  dom.localStorage.setItem("betterme.official.fixture", "unchanged resume");
  dom.localStorage.setItem("betterme.draft.fixture", "unchanged draft");
  await mount(h(React.Fragment, null, h(WorkspacePreferences), h(ResumeTemplate, { resume: projectResume(factBase, view), templateId: "zh-classic" })));
  const paperBefore = dom.document.querySelector(".resume-document")!.textContent;
  await click("English"); await click("Dark theme");
  assert.equal(dom.document.documentElement.lang, "en");
  assert.equal(dom.document.documentElement.dataset.theme, "dark");
  assert.equal(dom.document.querySelector(".resume-document")!.textContent, paperBefore);
  assert.deepEqual({ factBase, view }, before);
  assert.equal(dom.localStorage.getItem("betterme.official.fixture"), "unchanged resume");
  assert.equal(dom.localStorage.getItem("betterme.draft.fixture"), "unchanged draft");
  assert.deepEqual(JSON.parse(dom.localStorage.getItem(UI_PREFERENCES_KEY)!), { locale: "en", theme: "dark", ...defaultDesktopPreferences });
  await click("中文");
  assert.equal(button("深色主题").getAttribute("aria-pressed"), "true");
  await click("浅色主题");
  assert.equal(button("中文").getAttribute("aria-pressed"), "true");
});

test("resume output can change without changing the English dark workspace", async () => {
  function Harness() {
    const [locale, setLocale] = React.useState<"zh" | "en">("zh");
    const preferences = useUiPreferences();
    const factBase = createDemoFactBase("2000-01-01T00:00:00.000Z");
    const view = { ...createDefaultResumeView(factBase), locale };
    return h(React.Fragment, null, h(WorkspacePreferences), h("button", { onClick: () => setLocale("en") }, "English resume"), h("output", null, preferences.locale + "/" + preferences.theme), h(ResumeTemplate, { resume: projectResume(factBase, view), templateId: "zh-classic" }));
  }
  dom.localStorage.setItem(UI_PREFERENCES_KEY, '{"locale":"en","theme":"dark"}');
  await mount(h(Harness));
  assert.match(dom.document.querySelector(".resume-document")!.textContent!, /工作经历/);
  await click("English resume");
  assert.match(dom.document.querySelector(".resume-document")!.textContent!, /Experience/);
  assert.equal(dom.document.querySelector("output")!.textContent, "en/dark");
  assert.equal(button("Dark theme").getAttribute("aria-pressed"), "true");
});

test("another window updates appearance without consuming unrelated resume storage events", async () => {
  await mount();
  await flush(() => dom.dispatchEvent(new dom.StorageEvent("storage", { key: "better-me:document", newValue: '{"locale":"en","theme":"dark"}' })));
  assert.equal(button("中文").getAttribute("aria-pressed"), "true");
  dom.localStorage.setItem(UI_PREFERENCES_KEY, '{"locale":"en","theme":"dark"}');
  await flush(() => dom.dispatchEvent(new dom.StorageEvent("storage", { key: UI_PREFERENCES_KEY, newValue: '{"locale":"en","theme":"dark"}' })));
  assert.equal(button("English").getAttribute("aria-pressed"), "true");
  assert.equal(button("Dark theme").getAttribute("aria-pressed"), "true");
});

test("queued older preference events cannot overwrite the latest stored choice or echo writes", async () => {
  await mount();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  let writes = 0;
  const proxy = { getItem: (key: string) => dom.localStorage.getItem(key), setItem: () => { writes += 1; throw new Error("Remote changes must not be written back"); } };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: proxy });
  try {
    dom.localStorage.setItem(UI_PREFERENCES_KEY, '{"locale":"en","theme":"light"}');
    await flush(() => dom.dispatchEvent(new dom.StorageEvent("storage", { key: UI_PREFERENCES_KEY, newValue: '{"locale":"zh","theme":"dark"}' })));
    assert.equal(button("English").getAttribute("aria-pressed"), "true");
    assert.equal(button("Light theme").getAttribute("aria-pressed"), "true");
    assert.equal(writes, 0);
    assert.deepEqual(JSON.parse(dom.localStorage.getItem(UI_PREFERENCES_KEY)!), { locale: "en", theme: "light" });
  } finally { Object.defineProperty(globalThis, "localStorage", original); }
});

test("blocked storage still allows switching and explains the persistence limitation", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("storage blocked"); } });
  try {
    await mount(); await click("English"); await click("Dark theme");
    assert.equal(dom.document.documentElement.lang, "en");
    assert.equal(dom.document.documentElement.dataset.theme, "dark");
    assert.match(dom.document.body.textContent!, /preferences could not be saved/);
  } finally { Object.defineProperty(globalThis, "localStorage", original); }
});

function palettePicker() {
  const select = dom.document.querySelector<HTMLSelectElement>(".workspace-theme-picker select");
  assert.ok(select, "workspace palette selector is missing");
  return select;
}
async function choosePalette(id: string) {
  await flush(() => {
    palettePicker().value = id;
    palettePicker().dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
}

test("old preferences use the original atelier palette and unsafe palette IDs are ignored", async () => {
  assert.deepEqual(parseUiPreferences('{"locale":"en","theme":"dark","workspaceThemeId":"url(evil)"}'), { locale: "en", theme: "dark" });
  dom.localStorage.setItem(UI_PREFERENCES_KEY, '{"locale":"en","theme":"dark"}');
  initializeUiAppearance();
  assert.equal(dom.document.documentElement.dataset.workspaceTheme, "atelier");
  assert.equal(dom.document.documentElement.style.getPropertyValue("--workspace-action"), "#1864d9");
  await mount();
  assert.equal(palettePicker().value, "atelier");
  assert.equal(palettePicker().getAttribute("aria-label"), "Workspace color palette");
});

test("workspace palette persists independently of language, light mode, and resume style", async () => {
  const facts = createDemoFactBase("2000-01-01T00:00:00.000Z");
  const view = createDefaultResumeView(facts);
  const before = structuredClone({ facts, view });
  dom.localStorage.setItem("betterme.resume.fixture", "unchanged official resume");
  await mount(h(React.Fragment, null, h(WorkspacePreferences), h(ResumeTemplate, { resume: projectResume(facts, view), templateId: "zh-classic" })));
  const paperBefore = dom.document.querySelector(".resume-document")!.outerHTML;
  await choosePalette("navy");
  assert.equal(dom.document.documentElement.dataset.workspaceTheme, "navy");
  assert.equal(dom.document.documentElement.dataset.theme, "light");
  assert.equal(dom.document.documentElement.style.getPropertyValue("--workspace-action"), "#294e80");
  await click("English"); await click("Dark theme");
  assert.equal(palettePicker().value, "navy");
  assert.equal(dom.document.documentElement.style.getPropertyValue("--workspace-action"), "#2f5c9e");
  assert.deepEqual(JSON.parse(dom.localStorage.getItem(UI_PREFERENCES_KEY)!), { locale: "en", theme: "dark", ...defaultDesktopPreferences, workspaceThemeId: "navy" });
  assert.equal(dom.document.querySelector(".resume-document")!.outerHTML, paperBefore);
  assert.deepEqual({ facts, view }, before);
  assert.equal(dom.localStorage.getItem("betterme.resume.fixture"), "unchanged official resume");
  await flush(() => root!.unmount()); root = undefined;
  dom.document.body.replaceChildren();
  initializeUiAppearance(); await mount();
  assert.equal(palettePicker().value, "navy");
  assert.equal(button("Dark theme").getAttribute("aria-pressed"), "true");
});

test("palette-only remote changes apply the latest storage value without echo writes", async () => {
  await mount();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  let writes = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => dom.localStorage.getItem(key), setItem: () => { writes += 1; },
  } });
  try {
    dom.localStorage.setItem(UI_PREFERENCES_KEY, '{"locale":"zh","theme":"light","workspaceThemeId":"plum"}');
    await flush(() => dom.dispatchEvent(new dom.StorageEvent("storage", { key: UI_PREFERENCES_KEY, newValue: '{"locale":"zh","theme":"light","workspaceThemeId":"navy"}' })));
    assert.equal(palettePicker().value, "plum");
    assert.equal(dom.document.documentElement.style.getPropertyValue("--workspace-action"), "#744381");
    assert.equal(writes, 0);
    dom.localStorage.removeItem(UI_PREFERENCES_KEY);
    await flush(() => dom.dispatchEvent(new dom.StorageEvent("storage", { key: undefined, newValue: undefined })));
    assert.equal(palettePicker().value, "atelier");
    assert.equal(writes, 0);
  } finally { Object.defineProperty(globalThis, "localStorage", original); }
});

test("blocked preference storage still applies workspace palette changes for this session", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("storage blocked"); } });
  try {
    await mount(); await choosePalette("graphite");
    assert.equal(palettePicker().value, "graphite");
    assert.equal(dom.document.documentElement.dataset.workspaceTheme, "graphite");
    assert.equal(dom.document.documentElement.style.getPropertyValue("--workspace-action"), "#494d5c");
    assert.match(dom.document.body.textContent!, /偏好未能保存/);
  } finally { Object.defineProperty(globalThis, "localStorage", original); }
});
