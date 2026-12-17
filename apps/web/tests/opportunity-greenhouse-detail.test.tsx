import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { fetchOpportunitySource } from "../server/opportunity-sources.ts";
import type { OpportunityInput } from "../src/lib/opportunities";

test("Greenhouse 详情粘贴只发公司与编号，可重试且需要主动勾选后收藏", async context => {
  const dom = new Window({ url: "https://opportunity-fixture.invalid/" });
  const React = await import("react");
  const hooks = registerHooks({ load(url, options, next) {
    return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, options);
  } });
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, HTMLInputElement: dom.HTMLInputElement,
    React, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const originals = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  context.after(async () => {
    hooks.deregister();
    await dom.happyDOM.cancelAsync();
    dom.happyDOM.abort();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
  const { OpportunitySourcePanel } = await import("../src/components/OpportunitySourcePanel");
  const { act, createElement: h } = React;
  const host = dom.document.createElement("main");
  dom.document.body.append(host);
  const root = createRoot(host);
  const requests: unknown[] = [];
  const upstream: string[] = [];
  const imports: OpportunityInput[][] = [];
  const job = {
    id: 42, title: "Fixture engineer", company_name: "Example Board",
    absolute_url: "https://boards.greenhouse.io/example-board/jobs/42",
    content: "<p>Develop and test C# applications.</p>", location: { name: "Fixture city" },
  };
  context.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), "/api/opportunities/source");
    const input = JSON.parse(String(init?.body));
    requests.push(input);
    if (requests.length === 1) return Response.json({ error: "职位暂时不可读" }, { status: 422 });
    // A previous server version could ignore the job ID and return a whole board.
    const target = requests.length === 2 ? { provider: "greenhouse", company: input.company } : input;
    const parsed = await fetchOpportunitySource(target, async apiUrl => {
      upstream.push(String(apiUrl));
      return Response.json(target.jobId ? job : { jobs: [job] });
    });
    return Response.json(parsed);
  });
  const flush = (action: () => void) => act(async () => { action(); await nextTurn(); await nextTurn(); });
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(OpportunitySourcePanel, { onOpenNetworkSettings() {}, onImport(jobs) { imports.push(jobs); return true; } }))));
    host.querySelector<HTMLDetailsElement>("details")!.open = true;
    const input = host.querySelector<HTMLInputElement>(".opportunity-source-field input")!;
    const enter = (value: string) => flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    const submit = () => flush(() => host.querySelector("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })));
    const board = "https://job-boards.greenhouse.io/Example-Board";
    for (const invalid of [
      board + "/jobs/", board + "/jobs/abc", board + "/jobs/42/../..", board + "/jobs/42/more",
      board + "/jobs/42%2F1", board + "/jobs/" + "9".repeat(21), board.replace("https:", "http:"),
      board.replace(".io/", ".io.evil.invalid/"), board.replace("https://", "https://user@"),
    ]) {
      await enter(invalid);
      await submit();
      assert.ok(host.querySelector('[role="alert"]'), invalid);
    }
    assert.equal(requests.length, 0);
    await enter(board + "/jobs/42/?gh_src=private&utm_source=ignored#apply");
    await submit();
    assert.match(host.textContent ?? "", /职位暂时不可读/);
    await submit();
    assert.match(host.textContent ?? "", /与指定职位不符/);
    assert.equal(host.querySelector(".opportunity-source-job-row"), null);
    await submit();
    const target = { provider: "greenhouse", company: "example-board", jobId: "42" };
    assert.deepEqual(requests, [target, target, target]);
    assert.equal(upstream.at(-1), "https://boards-api.greenhouse.io/v1/boards/example-board/jobs/42");
    assert.match(host.textContent ?? "", /单个职位 #42.*在招状态待核对/);
    assert.match(host.textContent ?? "", /Fixture city/);
    assert.equal(host.querySelectorAll('input[type="checkbox"]').length, 1);
    const save = host.querySelector<HTMLButtonElement>(".opportunity-source-import-btn")!;
    assert.equal(save.disabled, true);
    await flush(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    assert.equal(imports.length, 0);
    await flush(() => save.click());
    assert.equal(imports.length, 1);
    assert.equal(imports[0]!.length, 1);
    assert.equal(imports[0]![0]?.sourceUrl, job.absolute_url);
    assert.equal(imports[0]![0]?.status, "unknown");
    assert.equal(save.disabled, true);
    await enter(job.absolute_url);
    await submit();
    assert.deepEqual(requests.at(-1), target);
    await enter("example-board");
    await submit();
    assert.deepEqual(requests.at(-1), { provider: "greenhouse", company: "example-board" });
    assert.equal(upstream.at(-1), "https://boards-api.greenhouse.io/v1/boards/example-board/jobs?content=true");
    assert.equal(imports.length, 1);
  } finally {
    await flush(() => root.unmount());
  }
});
