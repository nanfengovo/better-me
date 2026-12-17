import assert from "node:assert/strict";
import test from "node:test";
import { projectBrowseRows, queryJobs, type AtlasDataset } from "@better-me/opportunities";
import { syntheticAtlas, SYNTHETIC_AT } from "../../job-service/tests/synthetic-atlas";
import { atlasSourceScope, atlasSearchDraft, atlasSnapshotOutsideSources, intersectAtlasScopes, resolveAtlasReading } from "../src/components/atlas/atlas-journey";
import { indexAtlasSavedJobs } from "../src/components/atlas/atlas-saved-jobs";
import { buildAtlasJobAction } from "../src/components/atlas/client";
import { createOpportunity } from "../src/lib/opportunities";

const first = async (data: AtlasDataset) => (await queryJobs(data, { jobIds: [data.jobs[0]!.id] }, { now: SYNTHETIC_AT })).items[0]!;

test("saved, live, nearby, commute and profile restrictions intersect, including explicit zero hits", () => {
  assert.equal(intersectAtlasScopes(undefined, undefined), undefined);
  assert.deepEqual(intersectAtlasScopes(["a"], [], ["a", "b"]), []);
  assert.deepEqual(intersectAtlasScopes(["a", "b"], undefined, ["a", "b", "c"], ["b", "c"], ["b"], ["b"]), ["b"]);
  assert.deepEqual(intersectAtlasScopes(["a"], ["b"]), []);
});

test("blank map criteria leave the composer empty, and a public draft cannot copy a location fix or credentials", () => {
  assert.equal(atlasSearchDraft({ text: " ", region: "", preferences: [] }), undefined);
  const input = { text: " C# ", region: "上海", salaryMin: "30", salaryMax: "45", preferences: ["周末双休", "少出差"],
    token: "PRIVATE", anchor: { latitude: 31.77, longitude: 121.987 }, resume: "private biography" };
  const draft = atlasSearchDraft(input)!;
  assert.match(draft, /上海.*C#.*周末双休.*少出差.*30.*45/);
  assert.doesNotMatch(draft, /private|31\.77|121\.987/i);
});

test("opening a compact card resolves the matching full JD without restoring offices excluded by the user", async () => {
  const data = syntheticAtlas(2);
  const item = await first(data);
  const browse = projectBrowseRows(data);
  const card = { ...item, job: browse.jobs[0]!, locations: [] };
  const reading = resolveAtlasReading(card, data)!;
  assert.ok(reading.job.description);
  assert.equal(reading.job, data.jobs[0]);
  assert.deepEqual(reading.locations, []);
  assert.equal(resolveAtlasReading(card, { ...data, jobs: [data.jobs[1]!] }), undefined);
  assert.equal(resolveAtlasReading({ ...card, company: item.company, job: { ...card.job, revision: card.job.revision + 1 } }, data), undefined);
  assert.equal(resolveAtlasReading({ ...card, job: { ...card.job, title: { ...card.job.title, value: "另一个岗位" } } }, data), undefined);
});

test("a different official listing cannot claim the selected platform JD, URL or publication", async () => {
  const data = syntheticAtlas(1);
  const item = await first(data);
  const selected = data.listings[0]!;
  const official = { ...selected, id: "official-listed-elsewhere", sourceId: "official-job-discovery",
    canonicalUrl: "https://jobs.example.test/careers/other-id" };
  const job = { ...data.jobs[0]!, listingIds: [selected.id, official.id] };
  const evidence = { ...data, jobs: [job], listings: [selected, official] };
  const alternative = { ...item.sources[0]!, listingId: official.id, sourceId: official.sourceId, label: "企业官网" };
  const merged = { ...item, job, sources: [alternative, ...item.sources] };
  const action = buildAtlasJobAction(evidence, merged);
  assert.ok(job.selectedSnapshotId);
  assert.equal(action.platform, item.sources[0]!.label);
  assert.equal(action.url, data.snapshots[0]!.sourceUrl ?? selected.canonicalUrl);
  assert.ok(resolveAtlasReading(merged, evidence));
  const officialOnly = { ...merged, sources: [alternative] };
  assert.equal(atlasSnapshotOutsideSources(officialOnly, evidence), true);
  assert.equal(resolveAtlasReading(officialOnly, evidence), undefined);
  assert.equal(buildAtlasJobAction(evidence, officialOnly).url, undefined);
});

test("the advisor receives the private ID only for a unique binding with unchanged company, title and body", async () => {
  const data = syntheticAtlas(2);
  const item = await first(data);
  const action = buildAtlasJobAction(data, item);
  const legacy = createOpportunity({ title: action.jobTitle, company: action.company, description: action.text,
    sourcePlatform: action.platform, sourceUrl: action.url });
  const linked = indexAtlasSavedJobs(data, "live", [legacy]);
  assert.equal(linked.forAnalysis(action).opportunityId, legacy.id);
  for (const field of ["company", "jobTitle", "text"]) {
    const updated = linked.forAnalysis({ ...action, [field]: "更新后的内容" });
    assert.equal(updated.opportunityId, undefined);
    assert.equal(updated.atlasLinkChecked, true);
  }
  data.listings[1]!.canonicalUrl = data.listings[0]!.canonicalUrl;
  const ambiguous = indexAtlasSavedJobs(data, "live", [legacy]);
  assert.equal(ambiguous.lookup(item), undefined);
  assert.equal(ambiguous.forAnalysis(action).opportunityId, undefined);
  assert.equal(ambiguous.forAnalysis(action).atlasLinkChecked, true);
});

test("a platform and a configured source intersect at the same posting, including empty results", () => {
  const row = syntheticAtlas(1).sources[0]!;
  const sources = ["BOSS直聘", "猎聘"].map((label, i) => ({ ...row, sourceId: "source-" + i, attribution: { ...row.attribution, label } }));
  assert.equal(atlasSourceScope(sources, "", ""), undefined);
  assert.deepEqual(atlasSourceScope(sources, "source-1", ""), ["source-1"]);
  assert.deepEqual(atlasSourceScope(sources, "", "boss"), ["source-0"]);
  assert.deepEqual(atlasSourceScope(sources, "source-0", "boss"), ["source-0"]);
  assert.deepEqual(atlasSourceScope(sources, "source-1", "boss"), []);
  assert.deepEqual(atlasSourceScope(sources, "", "linkedin"), []);
});
