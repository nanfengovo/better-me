import assert from "node:assert/strict";
import test from "node:test";
import { createJobQueryIndex } from "../src/query-index.js";
import { JobQueryResultSchema } from "../src/query-output.js";
import { queryJobPage } from "../src/query-page.js";
import { JobQueryError, queryJobs, type JobQueryInput } from "../src/query.js";
import { syntheticAtlas, SYNTHETIC_AT } from "./synthetic-atlas.ts";

function companyFixture() {
  const data = syntheticAtlas(7, "round");
  const employers = [0, 0, 0, 1, 1, 2, 3];
  data.jobs.forEach((job, index) => {
    job.companyId = data.companies[employers[index]!]!.id;
    job.updatedAt = new Date(Date.parse(SYNTHETIC_AT) - index * 60_000).toISOString();
  });
  // Distinct companies can share the same displayed name.
  data.companies[1]!.names = data.companies[0]!.names.slice();
  return data;
}

const opts = { now: SYNTHETIC_AT };
const byCompany = { sort: { field: "companies", direction: "desc" } } as const;

test("company exploration interleaves all matching employers before paging and does not reorder other sorts", async () => {
  const data = companyFixture();
  const input: JobQueryInput = { ...byCompany, page: { limit: 3 } };
  const first = await queryJobPage(data, input, opts);
  const next = await queryJobPage(data, input, opts, { cursor: first.page.nextCursor });
  const last = await queryJobPage(data, input, opts, { pageIndex: 2 });
  const pages = [first, next, last].map(({ page }) => JobQueryResultSchema.parse(page));
  assert.deepEqual(pages.flatMap(page => page.items.map(item => item.job.id)), [
    "job-round-0", "job-round-3", "job-round-5", "job-round-6",
    "job-round-1", "job-round-4", "job-round-2",
  ]);
  assert.ok(pages.every(page => page.totalJobs === 7 && page.companyCount === 4 && page.queryId === pages[0]!.queryId));
  assert.equal(last.page.nextCursor, undefined);
  const updated = await queryJobPage(data, { sort: { field: "updated" }, page: { limit: 3 } }, opts);
  assert.deepEqual(updated.page.items.map(({ job }) => job.id), ["job-round-0", "job-round-1", "job-round-2"]);
  assert.deepEqual(first.summary.mapBuckets, updated.summary.mapBuckets);
  await assert.rejects(queryJobPage(data, { ...input, sort: { field: "updated" } }, opts, { cursor: first.page.nextCursor }),
    (error: unknown) => error instanceof JobQueryError && error.code === "stale-cursor");
});

test("company rounds respect increasing order, selection intersection, single-employer and empty results", async () => {
  const data = companyFixture();
  const asc = await queryJobs(data, { sort: { field: "companies", direction: "asc" } }, opts);
  assert.deepEqual(asc.items.map(({ job }) => job.id), [
    "job-round-6", "job-round-5", "job-round-4", "job-round-2", "job-round-3", "job-round-1", "job-round-0",
  ]);
  const result = await queryJobPage(data, { ...byCompany, jobIds: ["job-round-1", "job-round-2", "job-round-3", "job-round-4"] }, opts,
    { selectedJobIds: ["job-round-4", "job-round-0", "job-round-2", "job-round-1"] });
  assert.equal(result.summary.totalJobs, 4);
  assert.deepEqual(result.page.items.map(({ job }) => job.id), ["job-round-1", "job-round-4", "job-round-2"]);
  const index = createJobQueryIndex(data);
  const single = await index.search({ ...byCompany, companyIds: [data.companies[0]!.id] }, opts);
  assert.deepEqual(single.items.map(({ job }) => job.id), ["job-round-0", "job-round-1", "job-round-2"]);
  assert.equal((await index.search({ ...byCompany, jobIds: [] }, opts)).totalJobs, 0);
});

test("a stronger title hit outranks a newer description hit within a company and stable IDs break ties", async () => {
  const data = companyFixture();
  for (const job of data.jobs) {
    job.description = "Experience with Rust";
    job.title.value = "Engineer";
  }
  data.jobs[2]!.title.value = "Rust engineer";
  data.jobs[6]!.updatedAt = data.jobs[5]!.updatedAt;
  data.jobs.reverse();
  const input: JobQueryInput = { ...byCompany, search: { text: "Rust" } };
  const direct = await queryJobs(data, input, opts);
  const indexed = await createJobQueryIndex(data).search(input, opts);
  assert.deepEqual(direct.items.map(({ job }) => job.id), [
    "job-round-2", "job-round-3", "job-round-5", "job-round-6", "job-round-0", "job-round-4", "job-round-1",
  ]);
  assert.deepEqual(indexed, direct);
});
