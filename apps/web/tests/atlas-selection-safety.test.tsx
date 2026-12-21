import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { queryJobs, type JobQueryInput, type JobSearchItem, type MapBucket } from "@better-me/opportunities";
import { Window } from "happy-dom";
import * as React from "react";
import { syntheticAtlas, SYNTHETIC_AT } from "../../job-service/tests/synthetic-atlas.ts";
import type { AtlasJobDetailProps } from "../src/components/atlas/AtlasJobDetail.tsx";
import type { AtlasReverseOfficePanelProps } from "../src/components/atlas/AtlasReverseOfficePanel.tsx";
import type { UseAtlasSelectionAndRadarOptions as Options } from "../src/components/atlas/workspace/useAtlasSelectionAndRadar.ts";

const { createElement: h, act } = React;
const dom = new Window({ url: "https://atlas-selection.example.test" });
const data = syntheticAtlas(4);
data.sources[0]!.sourceId = "reviewed-platform-fixture";
for (const listing of data.listings) listing.sourceId = data.sources[0]!.sourceId;
const result = await queryJobs(data, {}, { now: SYNTHETIC_AT });
function row(index: number) {
  const item = result.items.find(entry => entry.job.id === data.jobs[index]?.id);
  assert.ok(item);
  return item;
}
const first = row(0), second = row(1), third = row(2), fourth = row(3);
const bucket = { id: "off-page", jobIds: [first.job.id] } as MapBucket;
const cardUrl = data.listings[0]!.canonicalUrl!;
const noop = () => {};
let detail: AtlasJobDetailProps;
let reverse: AtlasReverseOfficePanelProps | undefined;
type Request = { signal: AbortSignal; ids?: string[]; query: JobQueryInput; finish: (items: JobSearchItem[]) => void };
const requests: Request[] = [];
const globals = {
  window: dom, document: dom.document, navigator: dom.navigator, React, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => { throw new Error("network access disabled for selection tests"); },
  __atlasSelectionDetail: (props: AtlasJobDetailProps) => { detail = props; return props.children; },
  __atlasSelectionReverse: (props: AtlasReverseOfficePanelProps) => { reverse = props; return null; },
  // Intentionally allow an aborted request to finish: the consumer must reject late results.
  __atlasSelectionQuery: (_: unknown, query: JobQueryInput, _options: unknown, input: { signal: AbortSignal; selectedJobIds?: string[] }) =>
    new Promise(resolve => requests.push({
      query, signal: input.signal, ids: input.selectedJobIds, finish: items => resolve({ page: { ...result, items } }),
    })),
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const mock = (source: string) => ({ url: "data:text/javascript," + source, shortCircuit: true });
    if (specifier === "./AtlasJobDetail") return mock("export const AtlasJobDetail=globalThis.__atlasSelectionDetail");
    if (specifier === "./AtlasReverseOfficePanel") return mock("export const AtlasReverseOfficePanel=globalThis.__atlasSelectionReverse");
    if (context.parentURL?.endsWith("/useAtlasSelectionAndRadar.ts")) {
      if (specifier === "../client") return mock("export const queryAtlasPage=globalThis.__atlasSelectionQuery,buildAtlasJobAction=()=>({})");
      if (specifier === "../use-atlas-commute-housing") return mock("export const useAtlasCommuteHousing=()=>({})");
      if (specifier === "./useAtlasNearbyRadarController") return mock("export const useAtlasNearbyRadarController=()=>({})");
    }
    return nextResolve(specifier, context);
  },
});
const { createRoot } = await import("react-dom/client");
const { AtlasJobDetailPane } = await import("../src/components/atlas/AtlasJobDetailPane.tsx");
const { useAtlasSelectionAndRadar } = await import("../src/components/atlas/workspace/useAtlasSelectionAndRadar.ts");
let root: ReturnType<typeof createRoot> | undefined;
async function render(element: React.ReactElement) {
  root ??= createRoot(dom.document.body as unknown as HTMLElement);
  await act(async () => root!.render(element));
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  reverse = undefined;
  requests.length = 0;
});
after(() => {
  hooks.deregister();
  for (const [key, original] of descriptors) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
  dom.close();
});

const evidence = { data, detailData: data, loading: false };
type PaneProps = React.ComponentProps<typeof AtlasJobDetailPane>;
function pane(changes: Partial<PaneProps> = {}) {
  return render(h(AtlasJobDetailPane, {
    active: true, connected: true, dataMode: "live", data, resultData: data, displayedData: data, liveData: data,
    selected: second, selectedEvidence: evidence, setLocationReview: noop, setOfficeReview: noop, ...changes,
  } as PaneProps));
}
test("only a complete current live reading enables address actions, even while connected to another dataset", async () => {
  for (const changes of [
    { dataMode: "local" as const }, { dataMode: "demo" as const }, { active: false },
    { liveData: { ...data } }, { resultData: { ...data } },
    { selectedEvidence: { ...evidence, loading: true } },
    { selectedEvidence: { ...evidence, error: "missing" } },
    { selectedEvidence: { ...evidence, detailData: { ...data, jobs: [first.job] } } },
  ]) {
    await pane(changes);
    assert.deepEqual([detail.onConfirmLocation, detail.onConfirmOffice, detail.onReverseLookupOffice, detail.onReadLocations],
      [undefined, undefined, undefined, undefined]);
  }
  await pane();
  assert.ok(detail.onConfirmLocation && detail.onConfirmOffice && detail.onReverseLookupOffice && detail.onReadLocations);
  await act(async () => detail.onReverseLookupOffice!(first.locations[0]!));
  assert.equal(reverse, undefined);
  await act(async () => detail.onReverseLookupOffice!(second.locations[0]!));
  const payload = reverse as AtlasReverseOfficePanelProps | undefined;
  assert.equal(payload?.job, data.jobs[1]);
  assert.equal(payload?.location.id, second.locations[0]!.id);
  assert.equal(payload?.data.listings.find(row => row.id === payload.job.listingIds[0])?.canonicalUrl, data.listings[1]!.canonicalUrl);
});

let selection: ReturnType<typeof useAtlasSelectionAndRadar>;
function SelectionProbe({ options }: { options: Options }) {
  selection = useAtlasSelectionAndRadar(options);
  return null;
}
function fixture(changes: Partial<Options> = {}) {
  const identity = {};
  let options = {
    active: true, connected: true, dataMode: "live", data, resultData: data, displayedData: data, liveData: data,
    endpoint: "https://atlas-selection.example.test", token: "fixture", rawResult: result, result, listPage: result,
    listItems: [second], listIdentity: identity, listResultIdentity: identity, selectionKey: "scope", queryIdentity: {},
    query: {}, queryOptions: {}, locatedBuckets: [bucket], mapReferences: {}, mappableJobIds: new Set<string>(),
    locationAbort: { current: null }, setBucket: noop, setNearbySelection: noop, setCommandSection: noop,
    setSourceSearchMessage: noop, setSourceSearchError: noop, scopedMatchingCards: [{ card: { url: cardUrl } }], ...changes,
  } as unknown as Options;
  return async (patch: Partial<Options> = {}) => {
    options = { ...options, ...patch };
    await render(h(SelectionProbe, { options }));
  };
}

for (const action of ["select", "close", "inactive", "token", "query", "filter", "bucket"] as const) {
  test("late off-page activation cannot reopen a job after " + action, async () => {
    const update = fixture();
    await update();
    await act(async () => selection.activateMapBucket(bucket));
    const request = requests[0]!;
    assert.deepEqual(request.ids, [first.job.id]);
    if (action === "select") await act(async () => selection.openJob(second));
    if (action === "close") await act(async () => selection.closeJob());
    if (action === "inactive") await update({ active: false });
    if (action === "token") await update({ token: "another" });
    if (action === "query") await update({ queryIdentity: {} });
    if (action === "filter") await update({ selectionKey: "new scope" });
    if (action === "bucket") await update({ effectiveSelectedJobIds: [second.job.id] });
    assert.equal(request.signal.aborted, true);
    await act(async () => request.finish([first]));
    assert.equal(selection.selectedId, action === "select" ? second.job.id : "");
  });
}

test("indexed source cards obey the same cancellation and a point can still narrow the list while opening", async () => {
  const update = fixture();
  await update();
  await act(async () => selection.openIndexedLiveCard(cardUrl));
  await act(async () => selection.activateMapBucket(bucket));
  const [old, current] = requests;
  assert.ok(old?.signal.aborted);
  const identity = {};
  await update({ effectiveSelectedJobIds: bucket.jobIds, listItems: [first], listIdentity: identity, listResultIdentity: identity });
  await act(async () => old.finish([first]));
  assert.equal(selection.selectedId, "");
  assert.equal(current!.signal.aborted, false);
  await act(async () => current!.finish([first]));
  assert.equal(selection.selectedId, first.job.id);
});

test("a source card only opens the linked job in its current list scope", async () => {
  const update = fixture();
  await update();
  await act(async () => selection.openIndexedLiveCard(cardUrl));
  await act(async () => requests[0]!.finish([second]));
  assert.equal(selection.selectedId, "");
  await act(async () => selection.openIndexedLiveCard(cardUrl));
  const identity = {};
  await update({ listIdentity: identity, listResultIdentity: identity, listItems: [first] });
  assert.ok(requests[1]!.signal.aborted);
  await act(async () => requests[1]!.finish([first]));
  assert.equal(selection.selectedId, "");
  await act(async () => selection.openIndexedLiveCard(cardUrl));
  await act(async () => requests[2]!.finish([first]));
  assert.equal(selection.selectedId, first.job.id);
});

test("a personal dataset cannot trigger location lookups or open a batch on a connected live index", async () => {
  const update = fixture({ dataMode: "local", liveData: { ...data }, showingLiveRun: true, noPreciseLocationJobCount: 4 });
  await update();
  await act(async () => selection.locateJob(second));
  assert.match(selection.locationSearch?.error ?? "", /岗位索引/);
  await act(async () => selection.beginAddressEnrichment());
  await act(async () => selection.beginLiveAddressEnrichment());
  assert.equal(requests.length, 0);
  assert.equal(selection.enrichmentScope, null);
});

test("the selected job survives temporary city reference teardown but not a connection change", async () => {
  const withCity = { ...second, mapReferences: [{}] } as JobSearchItem;
  const update = fixture({ listItems: [withCity] });
  await update();
  await act(async () => selection.openJob(withCity));
  await update({ active: false, mapReferences: {} as Options["mapReferences"] });
  await update({ active: true, listItems: [second], mapReferences: { result: {} } as Options["mapReferences"] });
  assert.equal(selection.selected?.job.id, second.job.id);
  await update({ token: "new identity" });
  assert.equal(selection.selectedId, "");
});

test("continuous address review never fills a short page from unrelated jobs or expands a live search", async () => {
  const update = fixture({ liveIndexJobIds: [first.job.id, second.job.id, third.job.id], noPreciseLocationJobCount: 3 });
  await update();
  await act(async () => selection.beginAddressEnrichment());
  assert.deepEqual(selection.enrichmentBatchJobIds, [second.job.id]);
  await update({ showingLiveRun: true, queryIdentity: {}, query: { jobIds: [second.job.id, third.job.id, fourth.job.id] },
    effectiveSelectedJobIds: [third.job.id, fourth.job.id] });
  let pending!: Promise<void>;
  await act(async () => { pending = selection.beginLiveAddressEnrichment(); });
  assert.deepEqual(requests[0]?.query.jobIds, [third.job.id]);
  await act(async () => { requests[0]!.finish(result.items); await pending; });
  assert.deepEqual(selection.enrichmentScope, [{ jobId: third.job.id, locationIds: third.locations.map(place => place.id) }]);
  assert.deepEqual(selection.enrichmentBatchJobIds, [third.job.id]);
  await update({ liveIndexJobIds: [], listIdentity: {} });
  await act(async () => selection.beginLiveAddressEnrichment());
  assert.equal(selection.enrichmentScope, null);
  assert.equal(requests.length, 1);
});
