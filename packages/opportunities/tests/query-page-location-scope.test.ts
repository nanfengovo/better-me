import assert from "node:assert/strict";
import test from "node:test";
import { BrowsePageSchema, BrowseQuerySchema, BrowseQueryResultSchema } from "../src/browse-contract.js";
import { JobQueryError, type JobQueryInput } from "../src/query.js";
import { queryJobPage } from "../src/query-page.js";
import { syntheticAtlas, SYNTHETIC_AT } from "./synthetic-atlas.ts";

const options = { now: SYNTHETIC_AT };
const query = { page: { limit: 1 } };
const invalid = (error: unknown) => error instanceof JobQueryError && error.code === "invalid-query";

function fixture() {
  const data = syntheticAtlas(5, "place");
  const other = { ...data.locations[0]!, id: "alternate", raw: "杭州",
    coordinates: { latitude: 30.26, longitude: 120.17, coordinateSystem: "WGS84" as const } };
  data.locations.push(other);
  data.jobs[0]!.locationIds.push(other.id);
  data.listings[0]!.locationIds!.push(other.id);
  return data;
}

test("selection keeps the full summary and resolves each selected job at matching offices only", async () => {
  const data = fixture();
  const baseline = await queryJobPage(data, query, options);
  const selectedLocationIds = ["alternate"];
  const selected = await queryJobPage(data, query, options, { selectedLocationIds });
  assert.deepEqual(selected.summary, baseline.summary);
  assert.equal(selected.page.totalJobs, 1);
  assert.deepEqual(selected.page.items[0]!.locations.map(loc => loc.id), selectedLocationIds);
  assert.deepEqual(selected.page.mapBuckets.flatMap(bucket => bucket.locationIds), selectedLocationIds);
  assert.deepEqual(data.jobs[0]!.locationIds, ["location-place-0", "alternate"]);
});

test("job and office scopes intersect independently, including empty or disjoint selections", async () => {
  const data = fixture();
  const constrained: JobQueryInput = { jobIds: ["job-place-0", "job-place-1"], locationIds: ["location-place-0", "location-place-1"] };
  const selectedJobIds = ["job-place-0", "job-place-4"];
  const selectedLocationIds = ["location-place-0", "location-place-4", "alternate"];
  const { page, summary } = await queryJobPage(data, constrained, options, { selectedJobIds, selectedLocationIds });
  assert.equal(summary.totalJobs, 2);
  assert.deepEqual(page.normalizedQuery.locationIds, ["location-place-0"]);
  assert.deepEqual(page.normalizedQuery.jobIds, ["job-place-0"]);
  for (const selection of [
    { selectedLocationIds: [] }, { selectedLocationIds: ["alternate"] },
    { selectedJobIds, selectedLocationIds: ["location-place-1"] }, { selectedJobIds: [], selectedLocationIds },
  ]) {
    const result = await queryJobPage(data, constrained, options, selection);
    assert.deepEqual(result.summary, summary);
    assert.equal(result.page.totalJobs, 0);
    assert.deepEqual(result.page.items, []);
  }
  assert.equal((await queryJobPage(data, { locationIds: [] }, options, { selectedLocationIds })).page.totalJobs, 0);
});

test("selected office cursors are stable across permutations and bound to the accepted location set", async () => {
  const data = fixture();
  const selectedLocationIds = ["location-place-4", "alternate", "alternate"];
  const first = await queryJobPage(data, query, options, { selectedLocationIds });
  const cursor = first.page.nextCursor;
  assert.ok(cursor);
  const second = await queryJobPage(data, query, options, { selectedLocationIds: ["alternate", "location-place-4"], cursor });
  assert.equal(second.page.items[0]!.job.id, "job-place-4");
  assert.deepEqual(second.summary, first.summary);
  const last = await queryJobPage(data, query, options, { selectedLocationIds, pageIndex: 10 });
  assert.equal(last.pageIndex, 1);
  assert.deepEqual(last.page, second.page);
  await assert.rejects(queryJobPage(data, query, options, { selectedLocationIds: ["location-place-0", "location-place-4"], cursor }),
    (error: unknown) => error instanceof JobQueryError && error.code === "stale-cursor");
});

test("browse and local contracts validate selected locations before intersection", async () => {
  const data = fixture();
  for (const selectedLocationIds of [[], ["alternate"]]) {
    const input = BrowseQuerySchema.parse({ snapshot: "a".repeat(32), query, page: { selectedLocationIds } });
    const result = await queryJobPage(data, input.query, options, input.page);
    assert.equal(BrowseQueryResultSchema.safeParse(result).success, true);
    assert.equal(result.page.totalJobs, selectedLocationIds.length);
  }
  await assert.rejects(queryJobPage(data, JSON.parse('{"locationIds":{}}'), options, { selectedLocationIds: [] }), invalid);
  for (const selectedLocationIds of [["unsafe/id"], Array<string>(100_001).fill("alternate")]) {
    assert.equal(BrowsePageSchema.safeParse({ selectedLocationIds }).success, false);
    await assert.rejects(queryJobPage(data, { locationIds: [] }, options, { selectedLocationIds }), invalid);
  }
});
