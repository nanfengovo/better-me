/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { ProjectedResume } from "@better-me/core";

registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context) });
const dom = new Window({ url: "https://precheck-fixture.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { ExportCompliancePrecheckPopover } = await import("../src/components/ExportCompliancePrecheckPopover");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const urls = ["https://a.example.invalid/", "https://b.example.invalid/"];
const resume: ProjectedResume = { locale: "zh", templateId: "fixture", profile: { displayName: "Fixture", links: urls.map(url => ({ label: url, url })), targetRoles: [], traits: [] }, experiences: [] };
const flush = (action: () => void = () => {}) => React.act(async () => { action(); await nextTurn(); });
const click = async (label: string, parent: ParentNode = dom.document as unknown as ParentNode) => {
  const button = [...parent.querySelectorAll("button")].find(node => node.textContent === label || node.getAttribute("aria-label") === label);
  assert.ok(button, label);
  await flush(() => button.click());
};
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test("precheck merges concurrent retries by URL and reports clipboard writes only after receipt", async (t) => {
  type Pending = { urls: string[]; resolve: (response: Response) => void };
  const pending: Pending[] = [];
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = deferred<Response>();
    pending.push({ urls: JSON.parse(String(init?.body)).urls, resolve: request.resolve });
    return request.promise;
  });
  const respond = (index: number, ok: boolean) => pending[index]!.resolve(Response.json({ results: pending[index]!.urls.map(url => ({ url, ok, status: ok ? 200 : 404 })) }));
  const container = dom.document.createElement("main"); dom.document.body.append(container); const root = createRoot(container);
  t.after(async () => { await flush(() => root.unmount()); await dom.happyDOM.close(); });
  await flush(() => root.render(<UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}><ExportCompliancePrecheckPopover resume={resume} /></UiPreferencesProvider>));
  await click("导出前保密与外链 404 预检"); await click("检测 404 死链");
  assert.deepEqual(pending[0]?.urls, urls);
  await flush(() => respond(0, false));
  const row = (url: string) => dom.document.querySelector(`[title="${url}"]`)!.closest("li")! as unknown as HTMLElement;
  const first = row(urls[0]!); const second = row(urls[1]!);
  const copy = deferred<void>();
  Object.defineProperty(dom.navigator, "clipboard", { configurable: true, value: { writeText: () => copy.promise } });
  await click("复制链接", first);
  assert.doesNotMatch(first.textContent ?? "", /已复制/);
  await flush(() => copy.resolve());
  assert.match(first.textContent ?? "", /已复制/);
  Object.defineProperty(dom.navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("clipboard denied"); } } });
  await click("复制链接", second);
  assert.doesNotMatch(second.textContent ?? "", /已复制/);
  assert.match(dom.document.body.textContent ?? "", /复制失败/);
  await click("重试", first); await click("重试", second);
  assert.deepEqual(pending.slice(1).map(item => item.urls), urls.map(url => [url]));
  assert.equal(first.querySelector<HTMLButtonElement>("button")?.disabled, true, "first retry stays disabled while second is pending");
  await flush(() => respond(2, true));
  assert.match(row(urls[1]!).textContent ?? "", /200 OK/);
  assert.equal(row(urls[0]!).querySelector<HTMLButtonElement>("button")?.disabled, true);
  await flush(() => respond(1, true));
  assert.match(row(urls[0]!).textContent ?? "", /200 OK/);
  assert.match(row(urls[1]!).textContent ?? "", /200 OK/, "late first retry must not undo newer second retry");
});
