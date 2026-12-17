import assert from "node:assert/strict";
import test from "node:test";
import { AtlasDatasetSchema, DATASET_SYNC_PROTOCOL, freezeValidatedAtlasSnapshot, type ToolHandlerContext } from "@better-me/opportunities";
import { createAtlasBrowse } from "../../job-service/src/browse.ts";
import { BrowseQuerySchema } from "../../job-service/src/browse-contract.ts";
import { syntheticAtlas, SYNTHETIC_AT } from "../../job-service/tests/synthetic-atlas.ts";
import { queryAtlasPage, readAtlasBrowseSnapshot } from "../src/components/atlas/client.ts";
import { compute } from "./fixtures/atlas-compute-harness.ts";

const options = { now: SYNTHETIC_AT };
const query = { page: { limit: 1 } };
const selection = {
  selectedJobIds: ["job-place-0", "job-place-1", "job-place-2"],
  selectedLocationIds: ["location-place-1", "location-place-2", "location-place-3"],
};

test("local and worker queries select offices consistently without filtering summary geometry", async () => {
  const data = syntheticAtlas(5, "place");
  const { client } = compute();
  try {
    const result = await client.queryPage(data, query, options, selection);
    const local = await queryAtlasPage(data, query, options, selection);
    assert.deepEqual(result.page, local.page);
    assert.equal(result.summary.totalJobs, 5);
    assert.equal(result.page.totalJobs, 2);
    assert.equal(result.page.items[0]?.job.id, "job-place-1");
    const cursor = result.page.nextCursor;
    assert.ok(cursor);
    assert.equal((await client.queryPage(data, query, options, { ...selection, cursor })).page.items[0]?.job.id, "job-place-2");
    const empty = await client.queryPage(data, query, options, { selectedLocationIds: [] });
    assert.equal(empty.page.totalJobs, 0);
    assert.deepEqual(empty.geometry, result.geometry);
  } finally { client.dispose(); }
});

test("browse projection passes the location selection through service validation and query caching", async t => {
  const data = freezeValidatedAtlasSnapshot(AtlasDatasetSchema.parse(syntheticAtlas(5, "place")));
  const browse = createAtlasBrowse({
    readSnapshot: async () => data,
    syncSnapshot: async () => ({ protocol: DATASET_SYNC_PROTOCOL, kind: "baseline-required", reason: "initial",
      cursor: { epoch: "a".repeat(32), revision: data.revision } }),
  });
  const context: ToolHandlerContext = {
    actorScope: "local-owner", signal: new AbortController().signal, requestId: "page-scope-test",
    budget: { requests: 0, bytes: 0, timeoutMs: 10_000 }, consumeBytes() {}, consumeRequests() {}, throwIfCancelled() {},
  };
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.ok(["/api/v1/atlas/browse", "/api/v1/atlas/query"].includes(url.pathname));
    const body = JSON.parse(String(init.body));
    const value = url.pathname.endsWith("/query")
      ? await browse.query(BrowseQuerySchema.parse(body), context)
      : await browse.read(body);
    return Response.json({ ok: true, requestId: context.requestId, value });
  });
  const view = await readAtlasBrowseSnapshot("http://127.0.0.1:5178", "synthetic-atlas-page-scope-token-123456");
  assert.equal(view.jobs[0]!.description, "");
  const first = await queryAtlasPage(view, query, options, selection);
  assert.equal(first.summary.totalJobs, 5);
  assert.equal(first.page.totalJobs, 2);
  assert.equal(first.page.items[0]?.job.id, "job-place-1");
  assert.ok(first.page.nextCursor);
  const second = await queryAtlasPage(view, query, options, { ...selection, cursor: first.page.nextCursor });
  assert.equal(second.page.items[0]?.job.id, "job-place-2");
  const empty = await queryAtlasPage(view, query, options, { ...selection, selectedLocationIds: [] });
  assert.deepEqual(empty.summary, first.summary);
  assert.equal(empty.page.totalJobs, 0);
  assert.deepEqual(await queryAtlasPage(view, query, options, selection), first);
});
