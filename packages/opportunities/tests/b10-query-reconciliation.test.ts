import assert from "node:assert/strict";
import test from "node:test";
import { queryJobs } from "../src/query.js";
import { findMergeCandidates } from "../src/reconciliation.js";
import { AtlasDatasetSchema, type AtlasDataset, type Evidenced, type SourceDefinition } from "../src/schema.js";

const AS_OF = "2026-10-18T12:00:00.000Z";
const OLD_DAY = "2026-09-01";
const FRESH_DAY = "2026-10-17";
const plain = <T>(value: T): Evidenced<T> => ({ value, evidence: [], method: "manual", verification: "unverified", revision: 0 });

function mkSource(sourceId: string): SourceDefinition {
  return {
    sourceId,
    name: sourceId,
    adapterId: "synthetic",
    adapterVersion: "1",
    capabilities: ["list-jobs"],
    runtime: ["local-service"],
    entityType: "job-posting",
    enabled: true,
    status: "active",
    remoteFilters: [],
    endpointPolicy: { allowedHosts: ["careers.example.test"], allowedPathPrefixes: ["/"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: sourceId, usage: "metadata", requiresAttribution: true },
    refreshPolicy: { mode: "manual", minIntervalSeconds: 60, maxRecords: 100, maxPages: 10, requestsPerMinute: 30 },
  };
}

test("B10: queryJobs evaluates publication filter across all item.sources using freshest disclosed date", async () => {
  const dataset: AtlasDataset = AtlasDatasetSchema.parse({
    schemaVersion: 1,
    revision: 1,
    sources: [mkSource("src-old"), mkSource("src-fresh")],
    companies: [{
      id: "cmp-1",
      names: ["Acme"],
      domains: [],
      parentCompanyIds: [],
      ultimateControllers: plain([]),
      manualOverrides: [],
    }],
    locations: [],
    compensations: [],
    listings: [
      { id: "lst-old", sourceId: "src-old", sourceRecordId: "r1", canonicalUrl: "https://careers.example.test/1", canonicalJobId: "job-1", firstDiscoveredAt: AS_OF, observationIds: ["obs-old"] },
      { id: "lst-fresh", sourceId: "src-fresh", sourceRecordId: "r2", canonicalUrl: "https://careers.example.test/2", canonicalJobId: "job-1", firstDiscoveredAt: AS_OF, observationIds: ["obs-fresh"] },
    ],
    observations: [
      { id: "obs-old", listingId: "lst-old", result: "read", fetchedAt: AS_OF, availability: "unknown", completeness: "detail", warnings: [], sourcePublishedRaw: OLD_DAY },
      { id: "obs-fresh", listingId: "lst-fresh", result: "read", fetchedAt: AS_OF, availability: "unknown", completeness: "detail", warnings: [], sourcePublishedRaw: FRESH_DAY },
    ],
    snapshots: [],
    jobs: [{
      id: "job-1",
      title: plain("Software Engineer"),
      companyId: "cmp-1",
      description: "Build APIs.",
      workMode: "unknown",
      employmentType: "social",
      remoteEligibleRegions: [],
      status: "open",
      revision: 0,
      updatedAt: AS_OF,
      locationIds: [],
      compensationIds: [],
      listingIds: ["lst-old", "lst-fresh"],
    }],
  });

  const matched = await queryJobs(dataset, { publication: "3d" }, { now: AS_OF });
  assert.equal(matched.items.length, 1, "freshest source (1 day old) must satisfy 3d filter even when sources[0] is >30d old");
});

test("B10: findMergeCandidates processes strong url/req groups before weak groups so weak pairs never crowd them out", async () => {
  const jobs = Array.from({ length: 15 }, (_, i) => ({
    id: `weak-${i}`,
    title: plain("Common Title"),
    companyId: "cmp-1",
    description: "Desc",
    workMode: "unknown" as const,
    employmentType: "social" as const,
    remoteEligibleRegions: [],
    status: "open" as const,
    revision: 0,
    updatedAt: AS_OF,
    locationIds: [],
    compensationIds: [],
    listingIds: [`lst-w-${i}`],
  }));
  jobs.push(
    {
      id: "strong-a",
      title: plain("Distinct Role A"),
      companyId: "cmp-1",
      description: "Desc",
      workMode: "unknown",
      employmentType: "social",
      remoteEligibleRegions: [],
      status: "open",
      revision: 0,
      updatedAt: AS_OF,
      locationIds: [],
      compensationIds: [],
      listingIds: ["lst-sa"],
    },
    {
      id: "strong-b",
      title: plain("Distinct Role B"),
      companyId: "cmp-1",
      description: "Desc",
      workMode: "unknown",
      employmentType: "social",
      remoteEligibleRegions: [],
      status: "open",
      revision: 0,
      updatedAt: AS_OF,
      locationIds: [],
      compensationIds: [],
      listingIds: ["lst-sb"],
    },
  );
  const listings = [
    ...Array.from({ length: 15 }, (_, i) => ({
      id: `lst-w-${i}`,
      sourceId: "src-a",
      sourceRecordId: `w-${i}`,
      canonicalUrl: `https://careers.example.test/w/${i}`,
      canonicalJobId: `weak-${i}`,
      firstDiscoveredAt: AS_OF,
      observationIds: [`obs-w-${i}`],
    })),
    {
      id: "lst-sa",
      sourceId: "src-a",
      sourceRecordId: "sa",
      canonicalUrl: "https://careers.example.test/sa",
      canonicalJobId: "strong-a",
      applicationUrl: "https://careers.example.test/apply/exact-same-req",
      firstDiscoveredAt: AS_OF,
      observationIds: ["obs-sa"],
    },
    {
      id: "lst-sb",
      sourceId: "src-b",
      sourceRecordId: "sb",
      canonicalUrl: "https://careers.example.test/sb",
      canonicalJobId: "strong-b",
      applicationUrl: "https://careers.example.test/apply/exact-same-req",
      firstDiscoveredAt: AS_OF,
      observationIds: ["obs-sb"],
    },
  ];
  const observations = listings.map((l) => ({
    id: l.observationIds[0]!,
    listingId: l.id,
    result: "read" as const,
    fetchedAt: AS_OF,
    availability: "unknown" as const,
    completeness: "detail" as const,
    warnings: [],
  }));
  const dataset = AtlasDatasetSchema.parse({
    schemaVersion: 1,
    revision: 1,
    sources: [mkSource("src-a"), mkSource("src-b")],
    companies: [{
      id: "cmp-1",
      names: ["Shared Co"],
      domains: [],
      parentCompanyIds: [],
      ultimateControllers: plain([]),
      manualOverrides: [],
    }],
    locations: [],
    compensations: [],
    listings,
    observations,
    snapshots: [],
    jobs,
  });

  const candidates = await findMergeCandidates(dataset, { limit: 1 });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.strong, true);
  assert.deepEqual([candidates[0]!.leftJobId, candidates[0]!.rightJobId].sort(), ["strong-a", "strong-b"]);
});
