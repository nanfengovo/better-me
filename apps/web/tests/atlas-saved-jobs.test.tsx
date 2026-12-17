import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { projectBrowseRows, queryJobs, type AtlasDataset } from "@better-me/opportunities";
import { syntheticAtlas, SYNTHETIC_AT } from "../../job-service/tests/synthetic-atlas";
import { indexAtlasSavedJobs, setAtlasJobStarred } from "../src/components/atlas/atlas-saved-jobs";
import { useAtlasPersonalScope, useAtlasFocusRequest } from "../src/components/atlas/workspace/useAtlasPersonalScope";
import { buildAtlasJobAction } from "../src/components/atlas/client";
import { useAtlasSavedJobs } from "../src/components/atlas/use-atlas-saved-jobs";
import { projectCurrentOpportunities } from "../src/components/atlas/local-opportunities";
import { useAtlasIndexConnection } from "../src/components/atlas/workspace/useAtlasIndexConnection";
import { activatePrincipal, privateKey } from "../src/lib/identity";
import {
  addOpportunity, createOpportunity, emptyOpportunityLibrary, OPPORTUNITY_STORAGE_KEY, readOpportunityLibrary,
  saveOpportunityLibrary, setOpportunityStarred, updateApplication,
} from "../src/lib/opportunities";
import { emitShellEvent, subscribeShellEvent } from "../src/lib/shell-bus";

const dom = new Window({ url: "https://atlas-saved.example.test/" });
const globals = { window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  dom.localStorage.clear();
  dom.sessionStorage.clear();
  activatePrincipal(undefined);
});
after(async () => {
  for (const [key, value] of descriptors) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

function read() {
  const { library, error } = readOpportunityLibrary();
  assert.equal(error, undefined);
  return library;
}
async function first(data: AtlasDataset) {
  return (await queryJobs(data, { jobIds: [data.jobs[0]!.id] }, { now: SYNTHETIC_AT })).items[0]!;
}

test("browse saves one evidenced posting, preserves original fields, reports committed state once, and never submits", async () => {
  const evidence = syntheticAtlas(2);
  const job = evidence.jobs[0]!;
  Object.assign(evidence.locations[0]!, { region: "上海市", city: "上海" });
  const pay = { id: "pay-1", raw: "24–33K·14薪", period: "month", tax: "unknown", kind: "base", verification: "unverified", evidence: [] } as const;
  evidence.compensations.push({ ...pay, evidence: [] });
  job.compensationIds = [pay.id];
  evidence.listings[0]!.compensationIds = [pay.id];
  evidence.observations[0]!.sourcePublishedRaw = "2026/10/22";
  const data = { ...evidence, ...projectBrowseRows(evidence), view: "browse" as const };
  const item = await first(evidence);
  const before = read();
  let count = 0;
  const off = subscribeShellEvent("betterme:opportunities-updated", () => { count++; assert.equal(read().jobs.length, 1); });
  const compact = { ...item, job: data.jobs[0]! };
  assert.throws(() => setAtlasJobStarred(data, "live", before, compact, data, true), /变化/);
  const saved = setAtlasJobStarred(data, "live", before, item, evidence, true);
  assert.deepEqual(setAtlasJobStarred(data, "live", before, item, evidence, true), saved);
  off();
  assert.equal(count, 1);
  assert.equal(read().revision, 1);
  const [row] = read().jobs;
  assert.equal(row!.id, saved.opportunityId);
  assert.equal(row!.description, job.description);
  assert.equal(row!.sourcePlatform, item.sources[0]!.label);
  assert.equal(row!.sourceJobId, job.id);
  assert.equal(row!.sourceUrl, evidence.snapshots[0]!.sourceUrl);
  assert.equal(row!.sourcePublishedText, "2026/10/22");
  assert.equal(row!.collectedAt, SYNTHETIC_AT);
  assert.deepEqual(row!.location, { country: "CN", region: "上海市", city: "上海" });
  assert.equal(row!.salaryText, pay.raw);
  assert.equal(row!.market, "domestic");
  assert.equal(row!.application.stage, "saved");
  assert.equal(row!.application.submittedAt, undefined);
  assert.ok(!JSON.stringify(data).includes(row!.id));
  assert.deepEqual(indexAtlasSavedJobs(data, "live", [row!]).savedJobIds, [job.id]);
});

test("updated JD, star removal and restoration retain the exact saved snapshot, material and follow-up history", async () => {
  const data = syntheticAtlas(1);
  const item = await first(data);
  const saved = setAtlasJobStarred(data, "live", read(), item, data, true);
  const library = read();
  library.jobs[0]!.materials.push({ id: "material", markdown: "private", createdAt: SYNTHETIC_AT, resumeName: "private", resumeViewId: "resume", resumeUpdatedAt: SYNTHETIC_AT, locale: "zh" });
  const original = saveOpportunityLibrary(updateApplication(library, saved.opportunityId, { stage: "preparing", notes: "personal notes" })).jobs[0]!;
  const latest = structuredClone(data);
  latest.jobs[0]!.description = "More recent JD";
  latest.snapshots[0]!.text = latest.jobs[0]!.description;
  latest.revision++;
  const next = await first(latest);
  assert.deepEqual(setAtlasJobStarred(latest, "live", read(), next, latest, false), { ...saved, stage: "preparing", starred: false });
  const unstarred = indexAtlasSavedJobs(latest, "live", read().jobs);
  assert.deepEqual(unstarred.savedJobIds, []);
  assert.deepEqual(unstarred.linkedJobIds(saved.opportunityId), [item.job.id]);
  assert.equal(unstarred.lookup(next)?.starred, false);
  setAtlasJobStarred(latest, "live", read(), next, latest, true);
  const { jobs } = read();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.id, original.id);
  assert.deepEqual(jobs[0]!.application, original.application);
  assert.deepEqual(jobs[0]!.jdSnapshots, original.jdSnapshots);
  assert.equal(jobs[0]!.description, original.description);
  assert.deepEqual(jobs[0]!.materials, original.materials);
});

test("match source-scoped IDs and legacy detail URLs only, never same titles, different records, ambiguous URLs or portals", async () => {
  const data = syntheticAtlas(2);
  const item = await first(data);
  const fields = { company: item.company.names[0]!, title: item.job.title.value, sourcePlatform: item.sources[0]!.label, sourceUrl: item.sources[0]!.url };
  for (const input of [
    { ...fields, sourceUrl: "" },
    { ...fields, sourceJobId: "a-different-source-id" },
    { ...fields, sourceJobId: item.job.id, sourcePlatform: "another platform" },
  ]) assert.deepEqual(indexAtlasSavedJobs(data, "live", [createOpportunity(input)]).savedJobIds, []);
  const legacy = createOpportunity({ ...fields, sourceUrl: fields.sourceUrl + "?utm_campaign=x" });
  assert.deepEqual(indexAtlasSavedJobs(data, "live", [legacy]).linkedJobIds(legacy.id), [item.job.id]);
  data.listings[1]!.canonicalUrl = fields.sourceUrl;
  const ambiguous = indexAtlasSavedJobs(data, "live", [legacy]);
  assert.deepEqual(ambiguous.linkedJobIds(legacy.id), []);
  assert.deepEqual(ambiguous.savedJobIds, []);
  const library = saveOpportunityLibrary({ ...read(), jobs: [legacy] });
  assert.throws(() => setAtlasJobStarred(data, "live", library, item, data, false), /核对/);
  assert.deepEqual(read(), library);
  const portal = syntheticAtlas(1);
  const home = "https://careers.example.test/jobs/";
  portal.listings[0]!.canonicalUrl = home;
  assert.deepEqual(indexAtlasSavedJobs(portal, "live", [createOpportunity({ ...fields, sourceUrl: home })]).savedJobIds, []);
});

test("official search uses the same indexed posting identity even after a link change", async () => {
  const data = syntheticAtlas(1);
  data.sources[0]!.sourceId = data.listings[0]!.sourceId = "official-job-discovery";
  const item = await first(data);
  const original = createOpportunity({ title: item.job.title.value, company: item.company.names[0]!, sourcePlatform: "企业官网",
    sourceJobId: item.job.id, sourceUrl: "https://careers.example.test/old-link" });
  const library = saveOpportunityLibrary({ ...read(), jobs: [original] });
  assert.equal(setAtlasJobStarred(data, "live", library, item, data, true).opportunityId, original.id);
  assert.deepEqual(read(), library);
});

test("demo, invalid evidence, stale revisions and unreadable libraries fail without a write", async () => {
  const data = syntheticAtlas(1);
  const item = await first(data);
  const initial = read();
  assert.throws(() => setAtlasJobStarred(data, "demo", initial, item, data, true), /演示/);
  assert.throws(() => setAtlasJobStarred(data, "live", initial, item, { ...data, revision: 42 }, true), /变化/);
  assert.throws(() => setAtlasJobStarred(data, "live", initial, item, { ...data, snapshots: [] }, true), /变化/);
  assert.throws(() => setAtlasJobStarred(data, "live", initial, { ...item, sources: [] }, data, true), /变化/);
  assert.equal(dom.localStorage.length, 0);
  const current = saveOpportunityLibrary(addOpportunity(initial, { company: "Other", title: "Other" }).library);
  assert.throws(() => setAtlasJobStarred(data, "live", initial, item, data, true), /更新/);
  assert.deepEqual(read(), current);
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, "broken");
  assert.throws(() => setAtlasJobStarred(data, "live", current, item, data, true), /读取失败/);
  assert.equal(dom.localStorage.getItem(OPPORTUNITY_STORAGE_KEY), "broken");
});

test("a private projection links exactly by private ID, even when no source URL exists", async () => {
  const rows = ["first", "second"].map(id => ({ ...createOpportunity({ title: "same", company: "same" }), id }));
  const library = saveOpportunityLibrary({ ...emptyOpportunityLibrary(), schemaVersion: 7, jobs: rows });
  const { dataset } = await projectCurrentOpportunities(library);
  const item = await first(dataset);
  const links = indexAtlasSavedJobs(dataset, "local", library.jobs);
  assert.equal(links.lookup(item)?.opportunityId, "first");
  assert.deepEqual(links.linkedJobIds("second"), [dataset.jobs[1]!.id]);
  assert.throws(() => setAtlasJobStarred(structuredClone(dataset), "local", library, item, dataset, false), /移除/);
  setAtlasJobStarred(dataset, "local", library, item, dataset, false);
  assert.ok(read().jobs[0]!.unstarredAt);
  assert.equal(read().jobs[1]!.unstarredAt, undefined);
});

test("map hook follows same-window and scoped cross-window saves, rejects a stale owner or inactive action", async () => {
  const data = syntheticAtlas(1);
  const item = await first(data);
  const owner = { id: crypto.randomUUID(), username: "synthetic", displayName: "Synthetic" };
  activatePrincipal(owner);
  let view!: ReturnType<typeof useAtlasSavedJobs>;
  function Probe({ active }: { active: boolean }) {
    view = useAtlasSavedJobs({ active, dataMode: "live", data });
    return null;
  }
  root = createRoot(dom.document.createElement("div") as unknown as Element);
  const render = (active: boolean) => act(async () => root!.render(createElement(Probe, { active })));
  await render(true);
  assert.deepEqual(view.savedJobIds, []);
  assert.equal(view.ready, true);
  await act(async () => { view.setStarred(item, data, true); });
  const id = view.lookup(item)!.opportunityId;
  assert.deepEqual(view.savedJobIds, [item.job.id]);
  saveOpportunityLibrary(setOpportunityStarred(read(), id, false));
  const storage = (key: string) => act(async () => { dom.dispatchEvent(new dom.StorageEvent("storage", { key })); });
  await storage(OPPORTUNITY_STORAGE_KEY);
  assert.equal(view.lookup(item)?.starred, true);
  await storage(privateKey(OPPORTUNITY_STORAGE_KEY));
  assert.equal(view.lookup(item)?.starred, false);
  const prior = view;
  await render(false);
  assert.equal(view.ready, false);
  assert.throws(() => prior.setStarred(item, data, true), /变化/);
  saveOpportunityLibrary(setOpportunityStarred(read(), id, true));
  await render(true);
  assert.equal(view.ready, true);
  assert.equal(view.lookup(item)?.starred, true);
  const before = view;
  await act(async () => activatePrincipal({ ...owner, id: crypto.randomUUID() }));
  assert.deepEqual(view.savedJobIds, []);
  assert.throws(() => before.setStarred(item, data, false), /身份/);
  assert.equal(read().jobs.length, 0);
});

test("local index connection refreshes on opportunity updates and discards damaged or foreign projections", async () => {
  let conn!: ReturnType<typeof useAtlasIndexConnection>;
  const noop = () => {};
  const options = {
    active: true, activeRef: { current: true }, mapInteractingRef: { current: false }, deferredMapIdleTasksRef: { current: new Map() },
    runWhenMapIdle: noop, searchAbort: { current: null }, locationAbort: { current: null }, onResetConnectionPanels: noop,
    onConnectedCleanup: noop, onOpenConnectionSettings: noop, onResetFilters: noop,
  };
  function Probe() {
    conn = useAtlasIndexConnection(options);
    return null;
  }
  root = createRoot(dom.document.createElement("div") as unknown as Element);
  await act(async () => root!.render(createElement(Probe)));
  const wait = async (revision: number) => {
    const deadline = performance.now() + 5000;
    while (conn.localData?.revision !== revision) {
      assert.ok(performance.now() < deadline, conn.localError || "missing revision " + revision);
      await act(async () => { await delay(10); });
    }
    return conn.localData;
  };
  await wait(0);
  saveOpportunityLibrary(addOpportunity(read(), { company: "A", title: "Job A" }).library);
  await act(async () => emitShellEvent("betterme:opportunities-updated"));
  await wait(1);
  assert.equal(conn.localData?.jobs[0]?.title.value, "Job A");
  saveOpportunityLibrary(addOpportunity(read(), { company: "B", title: "Job B" }).library);
  await act(async () => { dom.dispatchEvent(new dom.StorageEvent("storage", { key: OPPORTUNITY_STORAGE_KEY })); });
  await wait(2);
  assert.equal(conn.localData?.jobs.length, 2);
  dom.localStorage.setItem(OPPORTUNITY_STORAGE_KEY, "broken");
  await act(async () => emitShellEvent("betterme:opportunities-updated"));
  assert.equal(conn.localData, null);
  assert.match(conn.localError, /读取失败/);
  await act(async () => activatePrincipal({ id: crypto.randomUUID(), username: "local2", displayName: "Local two" }));
  const newAccountData = await wait(0);
  assert.equal(newAccountData.jobs.length, 0);
});

test("a partial market never identifies a private Agent task, including a failed load after the preview", async () => {
  const data = syntheticAtlas(1);
  const item = await first(data);
  const record = setAtlasJobStarred(data, "live", read(), item, data, true);
  const action = buildAtlasJobAction(data, item);
  const focus = { requestId: "return-to-saved", opportunityId: record.opportunityId };
  let view!: ReturnType<typeof useAtlasPersonalScope>;
  const seen: string[][] = [];
  function Probe({ active, partial, failed }: { active: boolean; partial: boolean; failed: boolean }) {
    view = useAtlasPersonalScope({
      active, focus, filters: { savedOnly: true, matchProfile: false },
      conn: { data, dataMode: "live", hasBaselinePreview: partial, connected: !partial, endpoint: "", token: "",
        indexError: failed ? "Synthetic failure" : "", dataLoading: partial && !failed },
    });
    seen.push(view.linked ?? []);
    return null;
  }
  root = createRoot(dom.document.createElement("div") as unknown as Element);
  const render = (active: boolean, partial: boolean, failed = false) =>
    act(async () => root!.render(createElement(Probe, { active, partial, failed })));
  await render(true, true);
  assert.equal(view.focusPending, true);
  assert.deepEqual(view.linked, []);
  assert.equal(view.saved.lookup(item), undefined);
  const incomplete = view.saved.forAnalysis(action);
  assert.equal(incomplete.atlasLinkChecked, true);
  assert.equal(incomplete.opportunityId, undefined);
  await render(true, true, true);
  assert.equal(view.focusPending, false);
  assert.equal(view.focusFailed, true);
  assert.equal(view.saved.forAnalysis(action).opportunityId, undefined);
  assert.equal(view.saved.ready, false);
  await render(true, false);
  assert.equal(view.saved.forAnalysis(action).opportunityId, focus.opportunityId);
  assert.deepEqual(view.linked, [item.job.id]);
  seen.length = 0;
  await render(false, false);
  assert.equal(view.saved.ready, false);
  await render(true, false);
  assert.equal(view.saved.ready, true);
  assert.ok(seen.length >= 2 && seen.every(ids => ids.length === 1 && ids[0] === item.job.id),
    "visiting the advisor must not clear the selected posting for one frame");
});

test("one-shot library focus is scoped to the signed-in identity and cannot reopen after a user dismissal", async () => {
  const first = { id: crypto.randomUUID(), username: "first", displayName: "First" };
  activatePrincipal(first);
  const request = { requestId: "atlas-closing", opportunityId: "synthetic" };
  let view!: ReturnType<typeof useAtlasFocusRequest>;
  const consumed: string[] = [];
  function Probe({ id }: { id: string }) {
    view = useAtlasFocusRequest(true, { ...request, requestId: id }, key => consumed.push(key));
    return null;
  }
  root = createRoot(dom.document.createElement("div") as unknown as Element);
  const render = (id: string) => act(async () => root!.render(createElement(Probe, { id })));
  await render(request.requestId);
  assert.equal(view.focus?.opportunityId, request.opportunityId);
  await act(async () => view.showPersonalLibrary());
  assert.equal(view.temporaryLocal, true);
  await act(async () => view.clear());
  await render(request.requestId);
  assert.equal(view.focus, undefined);
  await render("second-request");
  await act(async () => view.showPersonalLibrary());
  assert.equal(view.temporaryLocal, true);
  await act(async () => { activatePrincipal({ ...first, id: crypto.randomUUID() }); });
  assert.equal(view.focus, undefined);
  assert.equal(view.temporaryLocal, false);
  assert.deepEqual(consumed, [request.requestId, "second-request"]);
});

test("the detail bridge saves a source-bound posting and opens its exact private record", async () => {
  const { AtlasCareerBridge, AtlasSavedAction, AtlasSaveReceipt } = await import("../src/components/atlas/AtlasCareerBridge");
  const data = syntheticAtlas(1);
  const item = await first(data);
  const reached: string[] = [];
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  function Probe() {
    const saved = useAtlasSavedJobs({ active: true, data, dataMode: "live" });
    return createElement(AtlasCareerBridge, { data, narrow: false, writable: true, saved, onViewOpportunity: id => reached.push(id),
      children: [
        createElement(AtlasSavedAction, { key: "save", item, evidence: data }),
        createElement(AtlasSaveReceipt, { key: "receipt" }),
      ] });
  }
  await act(async () => root!.render(createElement(Probe)));
  assert.equal(read().jobs.length, 0);
  const action = host.querySelector<HTMLButtonElement>("button.atlas-detail-star");
  assert.ok(action);
  assert.equal(action.disabled, false);
  await act(async () => action.click());
  assert.equal(action.getAttribute("aria-pressed"), "true");
  const [saved] = read().jobs;
  assert.ok(saved);
  assert.equal(saved.description, item.job.description);
  assert.equal(saved.application.stage, "saved");
  const open = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "查看记录");
  assert.ok(open);
  await act(async () => open.click());
  assert.deepEqual(reached, [saved.id]);
  await act(async () => action.click());
  assert.equal(action.getAttribute("aria-pressed"), "false");
  assert.equal(read().jobs[0]?.id, saved.id);
  host.remove();
});
