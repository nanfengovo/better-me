import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import React, { act, createElement } from "react";
import type { DrawerJobContext } from "../src/components/JdMatchDrawer";

test("a paused inbox ages with the clock and opens JD match only with the saved version receipt", async t => {
  const dom = new Window({ url: "http://127.0.0.1:5173" });
  const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Event: dom.Event, React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  const hooks = registerHooks({ load(url, context, nextLoad) {
    return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
  } });
  t.after(() => {
    hooks.deregister(); dom.happyDOM.abort();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { activatePrincipal, capturePrivateStorage } = await import("../src/lib/identity");
  const { writeAtlasConnectionSession } = await import("../src/components/atlas/connection-session");
  const { BackgroundJobWatchCenter } = await import("../src/components/BackgroundJobWatch");
  const handle = { watchId: "00000000-0000-4000-8000-000000000001", watchKey: "00000000-0000-4000-8000-000000000002" };
  const config = { criteria: { role: "C# Engineer", skills: ["C#"] }, intervalMinutes: 30 };
  const origin = "http://127.0.0.1:5178";
  const token = "synthetic-watch-token";
  const observedAt = "2026-11-24T00:00:00.000Z";
  let now = Date.parse(observedAt) + 23 * 60 * 60_000;
  t.mock.method(Date, "now", () => now);
  activatePrincipal({ id: "00000000-0000-4000-8000-000000000003", username: "synthetic", displayName: "Synthetic" });
  writeAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: origin, token });
  capturePrivateStorage().setItem("betterme:background-job-watches:v1", JSON.stringify([{ scopeKey: "synthetic-resume", name: "Synthetic resume", handle, config }]));
  const job = { title: "Synthetic C# engineer", company: "Synthetic Employer", description: "Operate internal C# and Python services.",
    url: "https://careers.example.test/jobs/128", verification: "official-detail", verificationEvidence: "Verified public employer details",
    matchedSkills: [], travel: "unknown", availability: "open" };
  const hit = { id: "a".repeat(64), job, match: { tier: "priority", skillEvidence: [], foreignConfirmed: false },
    firstSeenAt: observedAt, lastObservedAt: observedAt, unread: false };
  const reply = (value: unknown) => Response.json({ ok: true, requestId: "synthetic", value });
  const slowHandle = { watchId: "00000000-0000-4000-8000-000000000011", watchKey: "00000000-0000-4000-8000-000000000012" };
  let phase: "paused" | "scheduled" | "searching" = "paused";
  let nextRunAt: string | undefined;
  let releaseSlow: (() => void) | undefined;
  let expectedToken = token;
  let failPage = false;
  const statusBodies: unknown[] = [];
  const imports: Array<{ body: unknown; key: string | null }> = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string, init?: RequestInit) => {
    const location = String(url), body = JSON.parse(String(init?.body));
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${expectedToken}`);
    if (location.endsWith("/jobs/watch/status")) {
      statusBodies.push(body);
      if (failPage && body.offset !== undefined) return new Response(null, { status: 503 });
      if (body.watchId === slowHandle.watchId) await new Promise<void>(resolve => { releaseSlow = resolve; });
      const visibleHit = body.view === "related" ? { ...hit, job: { ...job, title: "Synthetic related role" } } : hit;
      return reply({ watchId: body.watchId, config, phase, nextRunAt, lastRunAt: observedAt,
        rounds: 1, pages: 1, pendingPages: 0, companies: 1, total: 2, priority: 1, confirm: 0, unread: 0, warnings: [],
        ...(body.offset === undefined ? {} : { hits: [visibleHit] }) });
    }
    assert.equal(location, `${origin}/api/v1/jobs/watch/import`);
    imports.push({ body, key: new Headers(init?.headers).get("Idempotency-Key") });
    if (imports.length === 1) return Response.json({ error: "synthetic transport loss" }, { status: 503 });
    return reply({ receipt: { ok: true, revision: 1, jobIds: ["job-128"], snapshotIds: ["jd-128-v1"],
      counts: { newJobs: 1, updatedJobs: 0, unchangedJobs: 0, newListings: 1, newObservations: 1, newSnapshots: 1 } },
      jobId: "job-128", snapshotId: "jd-128-v1", title: job.title, description: job.description, url: job.url });
  });
  const node = dom.document.createElement("main");
  dom.document.body.append(node);
  const root = createRoot(node as unknown as Element);
  const opened: DrawerJobContext[] = [];
  const saveButton = () => [...dom.document.querySelectorAll("button")].find(button => /保存并进入 JD 匹配|Save and open JD match/.test(button.textContent ?? ""));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await act(async () => root.render(createElement(BackgroundJobWatchCenter, {
      onCloseTarget() {}, onOpenMap() {}, onAnalyzeJob(selected) { opened.push(selected); },
    })));
    statusBodies.length = 0;
    for (let tick = 0; tick < 5; tick++) {
      await act(async () => { t.mock.timers.tick(12_000); });
    }
    t.diagnostic(`Closed paused watch, 60 s: ${statusBodies.length} HTTP request(s)`);
    assert.equal(statusBodies.length, 1, "a paused inbox polls once per minute");

    phase = "scheduled";
    nextRunAt = new Date(now + 24_000).toISOString();
    await act(async () => { dom.dispatchEvent(new dom.Event("focus")); });
    assert.equal(statusBodies.length, 2, "focus refreshes immediately while idle");
    statusBodies.length = 0;
    now += 23_999;
    await act(async () => { t.mock.timers.tick(23_999); });
    assert.equal(statusBodies.length, 0);
    phase = "searching";
    nextRunAt = undefined;
    now += 1;
    await act(async () => { t.mock.timers.tick(1); });
    assert.deepEqual(statusBodies, [handle], "the inbox wakes when the next round is due");
    phase = "paused";
    now += 12_000;
    await act(async () => { t.mock.timers.tick(12_000); });
    assert.equal(statusBodies.length, 2, "an active search is refreshed on the normal interval");
    await act(async () => dom.document.querySelector<HTMLButtonElement>(".job-watch-bell")!.click());
    assert.ok(saveButton());
    await act(async () => { dom.dispatchEvent(new dom.Event("focus")); });
    // Both the global inbox and the open first page remain live during this interval.
    statusBodies.length = 0;
    await act(async () => { t.mock.timers.tick(12_000); });
    t.diagnostic(`Open watch, one 12 s interval: ${statusBodies.length} HTTP request(s)`);
    assert.deepEqual(statusBodies, [{ ...handle, offset: 0, view: "matches" }], "the page response already includes the inbox counts");
    capturePrivateStorage().setItem("betterme:background-job-watches:v1:" + slowHandle.watchId,
      JSON.stringify({ scopeKey: "second-scope", name: "Slow watch", handle: slowHandle, config }));
    await act(async () => { dom.dispatchEvent(new dom.Event("focus")); });
    assert.ok(releaseSlow, "the second watch's summary request is still in flight");
    const tab = (label: RegExp) => [...dom.document.querySelectorAll("button")].find(button => label.test(button.textContent ?? ""))!;
    await act(async () => { tab(/其他相关线索|Other related roles/).click(); });
    assert.match(dom.document.body.textContent ?? "", /Synthetic related role/, "the selected page updates before the other watch returns");
    assert.deepEqual(statusBodies.at(-1), { ...handle, offset: 0, view: "related" });
    await act(async () => { tab(/优先及待确认|Priority and review/).click(); });
    assert.ok(saveButton());
    assert.doesNotMatch(dom.document.body.textContent ?? "", /Synthetic related role/, "the previous view's hits never leak into matches");
    await act(async () => { releaseSlow!(); });
    capturePrivateStorage().removeItem("betterme:background-job-watches:v1:" + slowHandle.watchId);
    expectedToken = "another-synthetic-watch-token";
    writeAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: origin, token: expectedToken });
    statusBodies.length = 0;
    await act(async () => { dom.dispatchEvent(new dom.Event("focus")); });
    assert.deepEqual(statusBodies, [handle], "a page read with an old credential must not suppress the new connection's summary");
    expectedToken = token;
    writeAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: origin, token });
    failPage = true;
    await act(async () => { tab(/其他相关线索|Other related roles/).click(); });
    statusBodies.length = 0;
    await act(async () => { dom.dispatchEvent(new dom.Event("focus")); });
    assert.deepEqual(statusBodies, [handle], "a failed page read restores inbox polling for that watch");
    failPage = false;
    await act(async () => { tab(/优先及待确认|Priority and review/).click(); });
    assert.doesNotMatch(dom.document.body.textContent ?? "", /超过一天|Over a day ago/);
    now += 2 * 60 * 60_000;
    await act(async () => { dom.dispatchEvent(new dom.Event("focus")); });
    assert.match(dom.document.body.textContent ?? "", /超过一天|Over a day ago/);
    await act(async () => saveButton()!.click());
    assert.equal(opened.length, 0);
    await act(async () => saveButton()!.click());
    assert.deepEqual(imports.map(entry => entry.body), Array(2).fill({ ...handle, hitId: hit.id, lastObservedAt: observedAt }));
    assert.ok(imports[0]?.key);
    assert.equal(imports[1]?.key, imports[0]?.key);
    assert.deepEqual(opened, [{ id: "job-128", sourceSnapshotId: "jd-128-v1", title: job.title, company: job.company,
      description: job.description, sourceUrl: job.url, sourcePlatform: "企业官网", location: undefined }]);
    assert.equal(dom.document.querySelector(".background-job-watch-dialog"), null);
  } finally {
    await act(async () => root.unmount());
    activatePrincipal(undefined);
  }
});
