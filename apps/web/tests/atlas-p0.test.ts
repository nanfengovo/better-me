import assert from "node:assert/strict";
import test from "node:test";
import { syntheticAtlas, SYNTHETIC_AT } from "../../../packages/opportunities/tests/synthetic-atlas";
import { queryJobPage } from "@better-me/opportunities";
import { filterDatasetCommuteLocations } from "../src/components/atlas/use-atlas-commute-housing";
import { captureOfficeScope } from "../src/components/atlas/office-scope";
import { extractExplicitOfficeAddresses, reverseLookupJobOfficesBatch, reverseLookupJobOffice } from "../server/office-reverse-lookup";
import { requestReverseOfficeLookupBatch } from "../src/components/atlas/reverse-office-lookup";

const anchor = { coordinateSystem: "WGS84" as const, latitude: 31.22, longitude: 121.43 };
function twoCities() {
  const data = syntheticAtlas(1, "sc");
  const near = data.locations[0]!;
  Object.assign(near, { kind: "office", raw: "上海", city: "上海", coordinates: { ...anchor, longitude: 121.431 },
    precision: "address", countryCode: "CN", verification: "unverified" });
  const far = { ...near, id: "far", raw: "杭州", city: "杭州", coordinates: { ...anchor, latitude: 30.26, longitude: 120.17 } };
  data.locations.push(far);
  data.jobs[0]!.locationIds.push(far.id);
  data.listings[0]!.locationIds!.push(far.id);
  data.jobs[0]!.workMode = "on-site";
  return data;
}
test("commute and place must match the same office, including map buckets and remote exemptions", async () => {
  const data = twoCities();
  const commuteLocationIds = filterDatasetCommuteLocations(data, anchor, "transit", "morning-peak", 45);
  assert.deepEqual(commuteLocationIds, [data.locations[0]!.id]);
  const search = (locationIds?: string[]) => queryJobPage(data, { commuteLocationIds, locationIds, page: { limit: 10 } }, { now: SYNTHETIC_AT });
  assert.equal((await search(["far"])).page.totalJobs, 0);
  assert.deepEqual((await search()).page.mapBuckets.flatMap(b => b.locationIds), commuteLocationIds);
  const remote = twoCities();
  remote.jobs[0]!.workMode = "remote";
  assert.equal((await queryJobPage(remote, { commuteLocationIds: [] }, { now: SYNTHETIC_AT })).page.totalJobs, 1);
});
test("office review only captures selected, unresolved job/location pairs", () => {
  const data = twoCities();
  const [near, far] = data.locations;
  delete far!.coordinates;
  far!.precision = "city";
  const job = data.jobs[0]!;
  const scope = captureOfficeScope([{job, locations: [near!, far!]}], false);
  assert.deepEqual(scope, [{jobId: job.id, locationIds: ["far"]}]);
  assert.deepEqual(captureOfficeScope([{job, locations: [near!]}], false), []);
  assert.deepEqual(captureOfficeScope([{job, locations: [near!]}], true), [{jobId: job.id, locationIds: [near!.id]}]);
});
test("exclude interview, registration, training and headquarters even with competing labels", () => {
  for (const label of ["面试地址", "公司地址", "培训地点", "总部地址", "注册地址", "仅面试使用", "面试地点"]) {
    assert.deepEqual(extractExplicitOfficeAddresses([label + "：上海市浦东新区示例路100号"]), []);
  }
  const leads = extractExplicitOfficeAddresses(["面试地址：上海市示例路100号；工作地址：上海市办公路111号"]);
  assert.ok(leads.some(l => l.streetAddress.includes("111号")));
  assert.ok(leads.every(l => !l.streetAddress.includes("100号")));
});
const input = { jobId: "j", locationId: "l", companyName: "Synthetic Company", countryCode: "US", city: "Seattle",
  locationRaw: "Seattle", allowWebSearch: false, allowDetailFetch: false };
test("throttling is not an empty result, no public Nominatim in bulk, targets survive", async () => {
  const calls: string[] = [];
  const {results} = await reverseLookupJobOfficesBatch({items: [input, {...input, locationId: "other"}]}, {
    disableCache: true, amapKey: "fake", fetch: async url => { calls.push(url); return new Response("", {status: 429}); },
  });
  assert.ok(calls.length && !calls.some(url => url.includes("nominatim.openstreetmap.org")));
  assert.deepEqual(results.map(r => r.locationId), ["l", "other"]);
  for (const result of results) {
    assert.equal(result.status, "failed");
    assert.ok(result.steps.some(s => s.status === "error"));
    assert.match(result.warnings.join(), /限流/);
  }
});
test("same district from another job alone never counts as a high confidence workplace", async () => {
  const result = await reverseLookupJobOffice({...input, district: "West", knownCompanyOffices: [{
    jobId: "another", streetAddress: "100 Sample Road", formattedAddress: "100 Sample Road, Seattle", countryCode: "US",
    city: "Seattle", district: "West", latitude: 47.61, longitude: -122.33, coordinateMeaning: "site", evidenceUrl: "https://example.org/work",
  }]}, {disableCache: true, amapKey: "fake", fetch: async () => new Response("[]")});
  assert.equal(result.candidates[0]?.confidence, "medium");
});
test("batch transport splits by UTF-8 bytes and rejects misrouted locations", async t => {
  const items = Array.from({length: 20}, (_, i) => ({...input, locationId: "loc" + i, description: "岗".repeat(12000)}));
  const sizes: number[] = [];
  let misroute = false;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sizes.push(Buffer.byteLength(String(init.body)));
    const { items: batch } = JSON.parse(String(init.body)) as { items: typeof items };
    return Response.json({ok: true, results: batch.map(i => ({jobId:i.jobId, locationId: misroute ? "wrong" : i.locationId,
      companyName:i.companyName, resolvedCountryCode:"US", status:"not-found", candidates:[], addressLeads:[], steps:[], warnings:[], providersUsed:[], cached:false, elapsedMs:0}))});
  });
  const {results} = await requestReverseOfficeLookupBatch(items);
  assert.deepEqual(results.map(r => r.locationId), items.map(i => i.locationId));
  assert.ok(sizes.length > 1 && sizes.every(n => n <= 512 * 1024));
  misroute = true;
  await assert.rejects(requestReverseOfficeLookupBatch([input]), /不匹配/);
});
