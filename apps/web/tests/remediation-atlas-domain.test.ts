import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, mock } from "node:test";
import { z } from "zod";
import { createDefaultResumeView, projectResume, type FactBase } from "@better-me/core";
import type { AtlasDataset, JobLocation, SourceDefinition } from "@better-me/opportunities";
import { startLocalJobService } from "../../job-service/src/lifecycle";
import { openJobRepository } from "../../job-service/src/repository";
import { projectSourcePage } from "../../job-service/src/projection";
import {
  classifyEnterpriseOwnershipAndOrigin,
  NATIONAL_CITY_CENTROIDS,
  resolveEnterpriseOfficeAddress,
  SHANGHAI_DISTRICT_HUBS,
} from "../src/components/atlas/company-intelligence-catalog";
import { extractWorkingConditions } from "../src/components/atlas/job-working-conditions";
import { extractResumePrefill } from "../src/components/atlas/resume-prefill";
import {
  buildReverseOfficeIdempotencyKeys,
  confirmReversedOfficeCandidate,
  type ReverseOfficeCandidate,
} from "../src/components/atlas/reverse-office-lookup";
import { AtlasSourceServiceError, createAtlasToolRequest, type createAtlasSourceClient } from "../src/components/atlas/service-client";
import { atlasConnection, readAtlasEnvelope } from "../src/components/atlas/snapshot-transport";
import { harvestConnectionScope } from "../src/components/atlas/harvest-journal-idb";
import { readAtlasBrowseSnapshot } from "../src/components/atlas/client";
import { atlasAuthHeaders, isAtlasSessionAuth } from "../src/components/atlas/preview-origin";
import { parseAtlasConnectionSession } from "../src/components/atlas/connection-session";
import { readBackgroundEnrichmentStatus } from "../src/lib/background-enrichment-client";
import { activatePrincipal } from "../src/lib/identity";
import { SESSION_AUTH_TOKEN } from "../src/lib/runtime-connection";
import { fixtureResume } from "./fixtures/resume-recommendations";

const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, "location");

afterEach(() => {
  mock.restoreAll();
  activatePrincipal(undefined);
  if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
  else Reflect.deleteProperty(globalThis, "window");
  if (locationDescriptor) Object.defineProperty(globalThis, "location", locationDescriptor);
  else Reflect.deleteProperty(globalThis, "location");
});

// ---------------------------------------------------------------------------
// D-12: Enterprise ownership classification & honest coarse office resolution
// ---------------------------------------------------------------------------

test("D-12: classifyEnterpriseOwnershipAndOrigin avoids misclassifying domestic Shanghai subsidiaries and sole proprietorships as US foreign firms", () => {
  for (const name of [
    "云帆科技（上海）有限公司",
    "CloudSail Technology (Shanghai) Co., Ltd.",
    "沪上匠心软件开发个人独资企业",
    "张明软件工作室（个人独资）",
  ]) {
    const result = classifyEnterpriseOwnershipAndOrigin({ companyName: name });
    assert.equal(result.controllers[0]?.jurisdictionCode, "CN", name);
    assert.equal(result.controllers[0]?.kind, "private", name);
    assert.equal(result.categoryLabel.includes("外企"), false, name);
  }

  // Explicit 外商独资 / 港澳台独资 remain foreign without hardcoding US when jurisdiction is undisclosed
  const wfoe = classifyEnterpriseOwnershipAndOrigin({
    companyName: "某精密光学设备有限公司",
    jobTexts: ["企业性质：外商独资"],
  });
  assert.equal(wfoe.controllers[0]?.jurisdictionCode, "UNKNOWN");
  assert.ok(wfoe.categoryLabel.includes("外企"));

  const hmt = classifyEnterpriseOwnershipAndOrigin({
    companyName: "某电子制造有限公司",
    jobTexts: ["港澳台独资"],
  });
  assert.equal(hmt.controllers[0]?.jurisdictionCode, "UNKNOWN");

  const jpWfoe = classifyEnterpriseOwnershipAndOrigin({
    companyName: "精工电子（中国）有限公司",
    jobTexts: ["外商独资", "日资企业"],
  });
  assert.equal(jpWfoe.controllers[0]?.jurisdictionCode, "JP");

  // Known joint ventures map accurate partner jurisdiction; unknown JV defaults to UNKNOWN (never hardcoded US)
  assert.equal(
    classifyEnterpriseOwnershipAndOrigin({ companyName: "上汽大众汽车有限公司" }).controllers[1]?.jurisdictionCode,
    "DE",
  );
  assert.equal(
    classifyEnterpriseOwnershipAndOrigin({ companyName: "广汽本田汽车有限公司" }).controllers[1]?.jurisdictionCode,
    "JP",
  );
  assert.equal(
    classifyEnterpriseOwnershipAndOrigin({ companyName: "北京现代汽车有限公司" }).controllers[1]?.jurisdictionCode,
    "KR",
  );
  assert.equal(
    classifyEnterpriseOwnershipAndOrigin({ companyName: "卡斯柯信号有限公司" }).controllers[1]?.jurisdictionCode,
    "FR",
  );
  assert.equal(
    classifyEnterpriseOwnershipAndOrigin({ companyName: "上汽通用汽车有限公司" }).controllers[1]?.jurisdictionCode,
    "US",
  );
  assert.equal(
    classifyEnterpriseOwnershipAndOrigin({ companyName: "某合资汽车电子有限公司", jobTexts: ["中外合资"] }).controllers[1]?.jurisdictionCode,
    "UNKNOWN",
  );
});

test("D-12: resolveEnterpriseOfficeAddress never fabricates streets, parks, districts, or coordinate jitter and ignores JD jobTexts", () => {
  // City-only disclosure returns exact city centroid with empty district/street and zero jitter
  const shA = resolveEnterpriseOfficeAddress({
    companyId: "c-a",
    companyName: "甲科技有限公司",
    rawLocation: "上海市",
  });
  const shB = resolveEnterpriseOfficeAddress({
    companyId: "c-b",
    companyName: "乙科技有限公司",
    rawLocation: "Shanghai",
  });
  assert.ok(shA && shB);
  assert.equal(shA.district, "");
  assert.equal(shA.streetAddress, "");
  assert.equal(shA.formattedAddress, "上海市");
  assert.equal(shA.precision, "city");
  assert.equal(shA.verification, "unverified");
  assert.equal(shA.latitude, NATIONAL_CITY_CENTROIDS["上海"]!.lat);
  assert.equal(shA.longitude, NATIONAL_CITY_CENTROIDS["上海"]!.lon);
  assert.deepEqual(shA, shB);

  // District disclosure returns exact hub reference with empty streetAddress and zero jitter
  const pdA = resolveEnterpriseOfficeAddress({
    companyId: "c-a",
    companyName: "甲科技有限公司",
    rawLocation: "上海·浦东新区",
  });
  const pdB = resolveEnterpriseOfficeAddress({
    companyId: "c-b",
    companyName: "乙科技有限公司",
    rawLocation: "上海·浦东新区",
  });
  assert.ok(pdA && pdB);
  assert.equal(pdA.district, "浦东新区");
  assert.equal(pdA.streetAddress, "");
  assert.equal(pdA.precision, "district");
  assert.equal(pdA.verification, "unverified");
  assert.equal(pdA.latitude, SHANGHAI_DISTRICT_HUBS["浦东新区"]!.latitude);
  assert.equal(pdA.longitude, SHANGHAI_DISTRICT_HUBS["浦东新区"]!.longitude);
  assert.doesNotMatch(pdA.formattedAddress, /88号|科苑路|办公点/);
  assert.deepEqual(pdA, pdB);

  // National city-only disclosure does NOT invent a defaultDistrict or street
  const nbCity = resolveEnterpriseOfficeAddress({
    companyId: "c-nb",
    companyName: "宁波某公司",
    rawLocation: "浙江省·宁波市",
  });
  assert.ok(nbCity);
  assert.equal(nbCity.district, "");
  assert.equal(nbCity.streetAddress, "");
  assert.equal(nbCity.precision, "city");
  assert.equal(nbCity.latitude, NATIONAL_CITY_CENTROIDS["宁波"]!.lat);
  assert.equal(nbCity.longitude, NATIONAL_CITY_CENTROIDS["宁波"]!.lon);

  // Free-form JD jobTexts mentioning other cities must never fabricate an office location
  assert.equal(
    resolveEnterpriseOfficeAddress({
      companyId: "c-remote",
      companyName: "某远程公司",
      rawLocation: "Remote (Global)",
      jobTexts: ["对标上海浦东新区一线团队，偶尔去北京海淀区出差"],
    }),
    undefined,
  );
  const shWithBjJd = resolveEnterpriseOfficeAddress({
    companyId: "c-sh",
    companyName: "某上海公司",
    rawLocation: "上海市",
    jobTexts: ["汇报对象位于北京海淀区中关村，不定期出差临港"],
  });
  assert.equal(shWithBjJd?.formattedAddress, "上海市");
  assert.equal(shWithBjJd?.district, "");
  assert.equal(shWithBjJd?.latitude, NATIONAL_CITY_CENTROIDS["上海"]!.lat);

  // Explicitly supplied knownShanghaiAddress is preserved verbatim without synthetic jitter
  const known = {
    district: "徐汇区",
    streetAddress: "宜山路700号",
    formattedAddress: "上海市徐汇区宜山路700号",
    latitude: 31.17123,
    longitude: 121.41852,
    precision: "address" as const,
    verification: "verified" as const,
  };
  const resolvedKnown = resolveEnterpriseOfficeAddress({
    companyId: "c-known",
    companyName: "某公司",
    rawLocation: "上海·徐汇区",
    knownShanghaiAddress: known,
  });
  assert.deepEqual(resolvedKnown, known);
});

// ---------------------------------------------------------------------------
// D-13a: Working condition negation guards & claim-scoped negation
// ---------------------------------------------------------------------------

test("D-13a: 大小周 negation guards prevent false positives and claim-scoped negation preserves compound clauses", () => {
  const ctx = { origin: "job-text" as const, sourceUrl: "https://example.invalid/jd", observedAt: "2026-11-27T00:00:00Z" };

  for (const negated of ["非大小周", "无大小周", "不是大小周", "不搞大小周", "不实行大小周", "不采用大小周", "拒绝大小周"]) {
    assert.deepEqual(extractWorkingConditions(negated, ctx), [], negated);
  }
  assert.deepEqual(
    extractWorkingConditions("实行大小周", ctx).map((c) => [c.kind, c.value]),
    [["weekly-rest", "大小周"]],
  );

  // Compound clauses with 不需要加班 or 非大小周 must preserve independent positive claims
  assert.deepEqual(
    extractWorkingConditions("不需要加班，双休", ctx).map((c) => [c.kind, c.value]),
    [["overtime", "无加班要求"], ["weekly-rest", "双休"]],
  );
  assert.deepEqual(
    extractWorkingConditions("非大小周、不需要加班且周末双休", ctx).map((c) => [c.kind, c.value]),
    [["weekly-rest", "双休"], ["overtime", "无加班要求"]],
  );
  assert.deepEqual(
    extractWorkingConditions("不需要出差 双休 每天8小时", ctx).map((c) => [c.kind, c.value]),
    [["weekly-rest", "双休"], ["hours-per-day", "日工时8小时"]],
  );
});

// ---------------------------------------------------------------------------
// D-13b: Resume prefill anchored region codes, Remote handling & edition privacy
// ---------------------------------------------------------------------------

test("D-13b: resume prefill handles Remote/远程, anchors HK/MO/TW, and isolates hidden FactBase data", () => {
  const mkFact = (loc: string): FactBase => ({
    ...structuredClone(fixtureResume),
    profile: { ...structuredClone(fixtureResume.profile), location: { zh: loc } },
  });

  // Never misclassify words containing MO/TW/HK as Macau/Taiwan/Hong Kong
  for (const raw of ["Remote", "Remote (Worldwide)", "远程", "远程办公", "Redmond", "Santa Monica", "Montreal", "Moscow", "Antwerp", "Fremont"]) {
    const res = extractResumePrefill(null, mkFact(raw));
    assert.equal(res.mode, "global", raw);
    assert.deepEqual(res.chinaSelection, {}, raw);
    assert.equal(res.locationName, raw, raw);
  }

  assert.equal(extractResumePrefill(null, mkFact("CN-MO")).chinaSelection.provinceCode, "MO");
  assert.equal(extractResumePrefill(null, mkFact("Hong Kong (HK)")).chinaSelection.provinceCode, "HK");
  assert.equal(extractResumePrefill(null, mkFact("Taipei, TW")).chinaSelection.provinceCode, "TW");

  // Projected resume edition hides excluded experiences and hidden profile location
  const facts = structuredClone(fixtureResume);
  facts.profile.location = { zh: "北京市海淀区" };
  facts.profile.targetRoles = [];
  facts.experiences.unshift({
    ...structuredClone(facts.experiences[0]!),
    id: "exp-excluded",
    title: { zh: "未公开方向负责人" },
    techStack: ["PrivateStackXYZ"],
    claims: [{ id: "claim-excluded", kind: "action", text: { zh: "仅内部版" }, tags: ["HiddenSkillXYZ"] }],
  });
  const view = createDefaultResumeView(facts);
  view.experienceSelection = "selected";
  view.includedExperienceIds = ["test-exp"];
  view.profileVisibility = { ...(view.profileVisibility ?? {}), location: false };
  const projected = projectResume(facts, view);
  const prefill = extractResumePrefill(projected, facts);
  assert.equal(prefill.locationName, "");
  assert.notEqual(prefill.targetRole, "未公开方向负责人");
  assert.equal(prefill.skills.includes("PrivateStackXYZ"), false);
  assert.equal(prefill.skills.includes("HiddenSkillXYZ"), false);
});

// ---------------------------------------------------------------------------
// A2: Deterministic idempotency keys & resilient 2-step office confirmation
// ---------------------------------------------------------------------------

const sampleCandidate: ReverseOfficeCandidate = {
  id: "cand-1",
  tier: "jd-text",
  providerId: "nominatim",
  tierLabel: "JD原文地址",
  confidence: "high",
  score: 95,
  matchReasons: ["exact street"],
  countryCode: "CN",
  region: "上海市",
  city: "上海市",
  district: "浦东新区",
  formattedAddress: "浦软大厦, 博云路 2号, 浦东新区, 上海市",
  streetAddress: "博云路2号浦软大厦",
  coordinates: { latitude: 31.202371, longitude: 121.599107, coordinateSystem: "WGS84" },
  coordinateMeaning: "building",
  evidenceUrl: "https://www.zhipin.com/job_detail/demo-1.html",
  attribution: "OpenStreetMap Nominatim",
  verification: "unverified",
};

test("A2: buildReverseOfficeIdempotencyKeys is deterministic, schema-safe, and sensitive to candidate fields", async () => {
  const k1 = await buildReverseOfficeIdempotencyKeys({
    jobId: "job-1",
    locationId: "loc-1",
    countryCode: "CN",
    candidate: sampleCandidate,
  });
  const k2 = await buildReverseOfficeIdempotencyKeys({
    jobId: "job-1",
    locationId: "loc-1",
    countryCode: "CN",
    candidate: { ...sampleCandidate },
  });
  assert.deepEqual(k1, k2);
  assert.match(k1.locationKey, /^reverse-loc-[A-Za-z0-9._:-]+$/);
  assert.match(k1.officeKey, /^reverse-office-[A-Za-z0-9._:-]+$/);
  assert.ok(k1.locationKey.length <= 200 && k1.officeKey.length <= 200);

  const diffCoord = await buildReverseOfficeIdempotencyKeys({
    jobId: "job-1",
    locationId: "loc-1",
    countryCode: "CN",
    candidate: { ...sampleCandidate, coordinates: { ...sampleCandidate.coordinates, latitude: 31.209999 } },
  });
  assert.notEqual(k1.officeKey, diffCoord.officeKey);

  const diffJob = await buildReverseOfficeIdempotencyKeys({
    jobId: "job-2",
    locationId: "loc-1",
    countryCode: "CN",
    candidate: sampleCandidate,
  });
  assert.notEqual(k1.locationKey, diffJob.locationKey);
});

test("A2: confirmReversedOfficeCandidate retries Step 2 on stale-version after Step 1 succeeds without re-running Step 1, using deterministic keys", async () => {
  let revision = 10;
  let locationState: JobLocation = {
    id: "loc-1",
    raw: "上海·浦东新区·张江",
    kind: "unknown",
    precision: "city",
    verification: "unverified",
    countryCode: "CN",
    city: "上海市",
    district: "浦东新区",
    evidence: [{ observationId: "obs-1", sourceUrl: "https://www.zhipin.com/job_detail/demo-1.html", observedAt: "2026-11-26T10:00:00.000Z" }],
  };

  const step1Keys: string[] = [];
  const step2Keys: string[] = [];
  const step2ExpectedRevisions: number[] = [];
  let failStep2Once = true;

  const makeSnapshot = (): AtlasDataset => ({
    schemaVersion: 1,
    revision,
    sources: [],
    companies: [],
    jobs: [{
      id: "job-1", companyId: "company-1", workMode: "on-site", employmentType: "social", status: "open",
      description: "", title: { value: "Synthetic engineer", method: "manual", verification: "unverified", evidence: [], revision: 0 },
      locationIds: ["loc-1"], listingIds: [], compensationIds: [], remoteEligibleRegions: [], revision, updatedAt: "2026-11-26T10:00:00.000Z",
    }],
    locations: [structuredClone(locationState)],
    compensations: [],
    listings: [],
    observations: [],
    snapshots: [],
  });

  const fakeClient = {
    async browseSnapshot() {
      return makeSnapshot();
    },
    async previewLocationConfirmation() {
      return { previewFingerprint: "fp-loc" };
    },
    async confirmLocation(_input: unknown, options: { idempotencyKey: string }) {
      step1Keys.push(options.idempotencyKey);
      revision += 1;
      locationState = { ...locationState, kind: "office" };
      return { revision, jobId: "job-1", locationId: "loc-1", location: structuredClone(locationState) };
    },
    async previewOfficeConfirmation(input: { expectedRevision: number }) {
      return { previewFingerprint: `fp-office-${input.expectedRevision}` };
    },
    async confirmOfficeAddress(input: { expectedRevision: number }, options: { idempotencyKey: string }) {
      step2Keys.push(options.idempotencyKey);
      step2ExpectedRevisions.push(input.expectedRevision);
      if (failStep2Once) {
        failStep2Once = false;
        // Simulate concurrent writer bumping revision between Step 1 and Step 2
        revision += 1;
        throw new AtlasSourceServiceError("stale-version", "索引版本已变化", 409);
      }
      revision += 1;
      locationState = {
        ...locationState,
        kind: "office",
        precision: "address",
        streetAddress: sampleCandidate.streetAddress,
        coordinates: sampleCandidate.coordinates,
        officeResolution: {
          decisionId: "dec-1",
          originalLocationId: "loc-1",
          method: "manual-user-confirmation",
          formattedAddress: sampleCandidate.formattedAddress,
          streetAddress: sampleCandidate.streetAddress,
          coordinateMeaning: sampleCandidate.coordinateMeaning,
          evidenceUrl: sampleCandidate.evidenceUrl,
          at: "2026-11-27T00:00:00.000Z",
        },
      };
      return { revision, jobId: "job-1", locationId: "loc-1", location: structuredClone(locationState) };
    },
  } as unknown as ReturnType<typeof createAtlasSourceClient>;

  const result = await confirmReversedOfficeCandidate({
    endpoint: "http://127.0.0.1:5178",
    token: "synthetic-token",
    jobId: "job-1",
    locationId: "loc-1",
    candidate: sampleCandidate,
    client: fakeClient,
  });

  assert.equal(step1Keys.length, 1, "Step 1 must NOT re-run after promoting kind to office");
  assert.equal(step2Keys.length, 2, "Step 2 retries cleanly after stale-version conflict");
  assert.equal(step2Keys[0], step2Keys[1], "Step 2 retry reuses the exact same deterministic idempotency key");
  assert.deepEqual(step2ExpectedRevisions, [11, 12], "Step 2 retry refreshes expectedRevision from browseSnapshot");
  assert.equal(result.location.kind, "office");
  assert.equal(result.location.precision, "address");
  assert.equal(result.revision, 13);

  // Calling confirmReversedOfficeCandidate again for the already-confirmed candidate is a pure no-op
  const repeat = await confirmReversedOfficeCandidate({
    endpoint: "http://127.0.0.1:5178",
    token: "synthetic-token",
    jobId: "job-1",
    locationId: "loc-1",
    candidate: sampleCandidate,
    client: fakeClient,
  });
  assert.equal(step1Keys.length, 1);
  assert.equal(step2Keys.length, 2);
  assert.equal(repeat.revision, 13);
});

test("A2: end-to-end loopback confirmation is idempotent when invoked twice on the same candidate", async () => {
  const tempDir = await realpath(await mkdtemp(join(tmpdir(), "betterme-a2-idempotent-")));
  try {
    const dbPath = join(tempDir, "jobs.sqlite");
    const seedSource: SourceDefinition = {
      sourceId: "reviewed-platform-boss",
      name: "BOSS Reviewed Card",
      adapterId: "synthetic",
      adapterVersion: "1",
      capabilities: ["list-jobs"],
      runtime: ["local-service"],
      entityType: "job-posting",
      enabled: true,
      status: "active",
      remoteFilters: [],
      endpointPolicy: { allowedHosts: ["www.zhipin.com"], allowedPathPrefixes: ["/"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
      attribution: { label: "BOSS直聘", usage: "metadata", requiresAttribution: true },
      refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 10, maxPages: 1, requestsPerMinute: 30 },
    };
    const repo = openJobRepository(dbPath, { now: () => "2026-11-27T00:00:00.000Z" });
    try {
      const before = await repo.readProjectionSnapshot();
      const projection = await projectSourcePage(
        before,
        seedSource,
        {
          records: [
            {
              entityType: "job-posting",
              sourceRecordId: "boss-a2-1",
              url: "https://www.zhipin.com/job_detail/demo-1.html",
              title: "地图研发工程师",
              companyName: "星穹图形科技（上海）有限公司",
              description: "办公地址：上海市浦东新区博云路2号浦软大厦。",
              locations: [{ raw: "上海·浦东新区·张江" }],
              compensations: [],
              workMode: "unknown",
              employmentType: "unknown",
              remoteEligibleRegions: [],
              availability: "unknown",
              completeness: "detail",
              evidence: [],
              warnings: [],
            },
          ],
          observedAt: "2026-11-27T00:00:00.000Z",
          coverage: { complete: true, partial: false, fetchedRecords: 1, appliedFilters: [], ignoredFilters: [] },
          warnings: [],
        },
        "seed-a2",
      );
      projection.delta.locations[0]!.kind = "unknown";
      await repo.importSnapshot(projection.delta, {
        actorScope: "local-owner",
        idempotencyKey: "seed-a2",
        expectedRevision: before.revision,
      });
    } finally {
      repo.close();
    }

    const svc = await startLocalJobService({
      dataDirectory: tempDir,
      host: "127.0.0.1",
      port: 0,
      allowedOrigins: ["http://127.0.0.1:5173"],
    });
    try {
      const token = (await readFile(svc.tokenPath, "utf8")).trim();
      const browse = await readAtlasBrowseSnapshot(svc.url, token);
      const job = browse.jobs[0]!;
      const loc = browse.locations.find((l) => l.id === job.locationIds[0])!;
      const first = await confirmReversedOfficeCandidate({
        endpoint: svc.url,
        token,
        jobId: job.id,
        locationId: loc.id,
        candidate: sampleCandidate,
      });
      const second = await confirmReversedOfficeCandidate({
        endpoint: svc.url,
        token,
        jobId: job.id,
        locationId: loc.id,
        candidate: sampleCandidate,
      });
      assert.equal(first.location.kind, "office");
      assert.equal(first.location.precision, "address");
      assert.equal(second.revision, first.revision, "re-confirming the same candidate must not create a duplicate revision");
    } finally {
      await svc.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T9: Loopback + configured HTTPS / same-origin runtime transport & journal
// ---------------------------------------------------------------------------

test("T9: atlasConnection and harvestConnectionScope allow configured HTTPS runtime origins and same-origin HTTPS while rejecting arbitrary remotes", async () => {
  const token = "a".repeat(48);
  const httpsOrigin = "https://workspace.example.invalid";

  // 1. Main thread with injected HTTPS runtime gateway
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: httpsOrigin },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: httpsOrigin, agentToken: token, jobToken: token },
    },
  });

  const conn = atlasConnection(httpsOrigin, token);
  assert.equal(conn.url.origin, httpsOrigin);
  const scope = await harvestConnectionScope(httpsOrigin, token);
  assert.match(scope, /^[a-f0-9]{64}$/);
  assert.equal(scope, await harvestConnectionScope(`${httpsOrigin}/`, ` ${token} `));

  // Verify readAtlasEnvelope sends same-origin credentials on HTTPS same-origin deployment
  const fetchMock = mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify({ ok: true, requestId: "t9-https", value: { revision: 1 } }), { status: 200 }),
  );
  const envelope = await readAtlasEnvelope(httpsOrigin, token, {}, { path: "/api/v1/atlas/browse" });
  assert.equal(envelope.supported, true);
  assert.equal(fetchMock.mock.calls[0]!.arguments[1]?.credentials, "same-origin");

  // Cross-origin HTTPS and non-loopback HTTP remain rejected
  for (const rejected of [
    "https://other.example.invalid",
    "http://workspace.example.invalid",
    "https://workspace.example.invalid/subpath",
    "https://user:pass@workspace.example.invalid",
  ]) {
    assert.throws(() => atlasConnection(rejected, token));
    await assert.rejects(harvestConnectionScope(rejected, token));
  }

  // 2. Web Worker context (no window, only globalThis.location.origin on HTTPS)
  Reflect.deleteProperty(globalThis, "window");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: "https://oidc.corp.example" },
  });
  assert.equal(atlasConnection("https://oidc.corp.example", token).url.origin, "https://oidc.corp.example");
  assert.match(await harvestConnectionScope("https://oidc.corp.example", token), /^[a-f0-9]{64}$/);
  assert.throws(() => atlasConnection("https://attacker.invalid", token));
  await assert.rejects(harvestConnectionScope("https://attacker.invalid", token));
  assert.throws(() => atlasConnection("http://oidc.corp.example", token));
  await assert.rejects(harvestConnectionScope("http://oidc.corp.example", token));

  // 3. Desktop runtime with .localhost origin
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "http://betterme.localhost:8080" },
      __BETTER_ME_RUNTIME__: { mode: "desktop", origin: "http://betterme.localhost:8080", agentToken: token, jobToken: token },
    },
  });
  assert.equal(atlasConnection("http://betterme.localhost:8080", token).url.origin, "http://betterme.localhost:8080");
  assert.match(await harvestConnectionScope("http://betterme.localhost:8080", token), /^[a-f0-9]{64}$/);
});

// ---------------------------------------------------------------------------
// Step B: Docker/OIDC sessionAuth: true & T9 parity across Atlas transports
// ---------------------------------------------------------------------------

test("Step B: preview-origin and connection-session enforce SESSION_AUTH_TOKEN strictly against sessionAuth runtime origin", () => {
  const loopbackDocker = "http://127.0.0.1:8080";
  const httpsDocker = "https://workspace.example.invalid";
  const realToken = "b".repeat(48);

  // 1. Loopback HTTP Docker/OIDC runtime with sessionAuth: true
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: loopbackDocker },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: loopbackDocker, sessionAuth: true },
    },
  });

  assert.equal(isAtlasSessionAuth(new URL(loopbackDocker), SESSION_AUTH_TOKEN), true);
  assert.deepEqual(atlasAuthHeaders(new URL(loopbackDocker), SESSION_AUTH_TOKEN), {});
  // Different loopback port or different token must NOT qualify as sessionAuth
  assert.equal(isAtlasSessionAuth(new URL("http://127.0.0.1:5178"), SESSION_AUTH_TOKEN), false);
  assert.equal(isAtlasSessionAuth(new URL(loopbackDocker), realToken), false);
  assert.deepEqual(atlasAuthHeaders(new URL(loopbackDocker), realToken), { Authorization: `Bearer ${realToken}` });

  assert.deepEqual(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: loopbackDocker, token: SESSION_AUTH_TOKEN }),
    { schemaVersion: 1, dataMode: "live", endpoint: loopbackDocker, token: SESSION_AUTH_TOKEN },
  );
  // Reject SESSION_AUTH_TOKEN on non-runtime loopback origin or with whitespace padding
  assert.equal(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: "http://127.0.0.1:5178", token: SESSION_AUTH_TOKEN }),
    undefined,
  );
  assert.equal(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: loopbackDocker, token: ` ${SESSION_AUTH_TOKEN} ` }),
    undefined,
  );

  // 2. HTTPS Docker/OIDC runtime with sessionAuth: true
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: httpsDocker },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: httpsDocker, sessionAuth: true },
    },
  });

  assert.equal(isAtlasSessionAuth(new URL(httpsDocker), SESSION_AUTH_TOKEN), true);
  assert.deepEqual(atlasAuthHeaders(new URL(httpsDocker), SESSION_AUTH_TOKEN), {});
  assert.deepEqual(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: httpsDocker, token: SESSION_AUTH_TOKEN }),
    { schemaVersion: 1, dataMode: "live", endpoint: httpsDocker, token: SESSION_AUTH_TOKEN },
  );
  assert.equal(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: "https://attacker.invalid", token: SESSION_AUTH_TOKEN }),
    undefined,
  );

  // 3. Token-bearing runtime (non-sessionAuth): SESSION_AUTH_TOKEN is rejected while loopback .localhost runtime is accepted
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "http://betterme.localhost:8080" },
      __BETTER_ME_RUNTIME__: { mode: "desktop", origin: "http://betterme.localhost:8080", agentToken: realToken, jobToken: realToken },
    },
  });
  assert.equal(isAtlasSessionAuth(new URL("http://betterme.localhost:8080"), SESSION_AUTH_TOKEN), false);
  assert.equal(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: "http://betterme.localhost:8080", token: SESSION_AUTH_TOKEN }),
    undefined,
  );
  assert.deepEqual(
    parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: "http://betterme.localhost:8080", token: realToken }),
    { schemaVersion: 1, dataMode: "live", endpoint: "http://betterme.localhost:8080", token: realToken },
  );
});

test("Step B: snapshot-transport, service-client, and background-enrichment-client support sessionAuth: true and T9 HTTPS parity", async () => {
  const loopbackDocker = "http://127.0.0.1:8080";
  const httpsDocker = "https://workspace.example.invalid";
  const realToken = "c".repeat(48);

  const enrichmentValue = { revision: 3, pending: 0, running: 0, completed: 3, failed: 0 };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, requestId: "step-b", value: enrichmentValue }), { status: 200 });
  });

  // 1. Loopback HTTP Docker/OIDC sessionAuth: true -> omit Authorization, send credentials: "same-origin"
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: loopbackDocker },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: loopbackDocker, sessionAuth: true },
    },
  });

  await readAtlasEnvelope(loopbackDocker, SESSION_AUTH_TOKEN, {}, { path: "/api/v1/atlas/browse" });
  const toolRequestLoopback = createAtlasToolRequest(loopbackDocker, SESSION_AUTH_TOKEN);
  await toolRequestLoopback("enrichment/status", z.object({ revision: z.number() }).passthrough());
  await readBackgroundEnrichmentStatus(loopbackDocker, SESSION_AUTH_TOKEN);

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.init?.credentials, "same-origin", call.url);
    const headers = new Headers(call.init?.headers);
    assert.equal(headers.has("authorization"), false, `must not send Authorization header for ${call.url}`);
  }

  // 2. HTTPS Docker/OIDC sessionAuth: true -> allowed origin, credentials: "same-origin", no Authorization
  calls.length = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: httpsDocker },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: httpsDocker, sessionAuth: true },
    },
  });

  await readAtlasEnvelope(httpsDocker, SESSION_AUTH_TOKEN, {}, { path: "/api/v1/atlas/browse" });
  const toolRequestHttps = createAtlasToolRequest(httpsDocker, SESSION_AUTH_TOKEN);
  await toolRequestHttps("enrichment/status", z.object({ revision: z.number() }).passthrough());
  await readBackgroundEnrichmentStatus(httpsDocker, SESSION_AUTH_TOKEN);

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.init?.credentials, "same-origin", call.url);
    const headers = new Headers(call.init?.headers);
    assert.equal(headers.has("authorization"), false, `must not send Authorization header for ${call.url}`);
  }

  // Arbitrary remote HTTPS / non-loopback HTTP remain rejected across service-client and background-enrichment-client
  await assert.rejects(createAtlasToolRequest("https://evil.example.invalid", realToken)("enrichment/status", z.unknown()));
  await assert.rejects(readBackgroundEnrichmentStatus("https://evil.example.invalid", realToken));
  await assert.rejects(createAtlasToolRequest("http://workspace.example.invalid", realToken)("enrichment/status", z.unknown()));
  await assert.rejects(readBackgroundEnrichmentStatus("http://workspace.example.invalid", realToken));

  // 3. Normal desktop loopback token mode -> keeps Bearer Authorization and credentials: "omit"
  calls.length = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "http://127.0.0.1:5173" },
      __BETTER_ME_RUNTIME__: { mode: "desktop", origin: "http://127.0.0.1:5173", agentToken: realToken, jobToken: realToken },
    },
  });

  await readAtlasEnvelope("http://127.0.0.1:5178", realToken, {}, { path: "/api/v1/atlas/browse" });
  await createAtlasToolRequest("http://127.0.0.1:5178", realToken)("enrichment/status", z.object({ revision: z.number() }).passthrough());
  await readBackgroundEnrichmentStatus("http://127.0.0.1:5178", realToken);

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.init?.credentials, "omit", call.url);
    const headers = new Headers(call.init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${realToken}`, call.url);
  }

  // 4. Web Worker same-origin HTTPS parity (no window)
  calls.length = 0;
  Reflect.deleteProperty(globalThis, "window");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: "https://oidc.corp.example" },
  });
  await createAtlasToolRequest("https://oidc.corp.example", realToken)("enrichment/status", z.object({ revision: z.number() }).passthrough());
  await readBackgroundEnrichmentStatus("https://oidc.corp.example", realToken);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.init?.credentials, "same-origin", call.url);
    const headers = new Headers(call.init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${realToken}`, call.url);
  }
});

test("Step B: harvestConnectionScope isolates sequential Docker/OIDC users by principal ID in sessionAuth mode", async () => {
  const httpsDocker = "https://workspace.example.invalid";
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: httpsDocker },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: httpsDocker, sessionAuth: true },
    },
  });

  activatePrincipal(undefined);
  const anonScope = await harvestConnectionScope(httpsDocker, SESSION_AUTH_TOKEN);

  activatePrincipal({
    id: "11111111-1111-4111-8111-111111111111",
    username: "alice",
    displayName: "Alice",
  });
  const aliceScope = await harvestConnectionScope(httpsDocker, SESSION_AUTH_TOKEN);
  const aliceScopePadded = await harvestConnectionScope(`${httpsDocker}/`, ` ${SESSION_AUTH_TOKEN} `);

  activatePrincipal({
    id: "22222222-2222-4222-8222-222222222222",
    username: "bob",
    displayName: "Bob",
  });
  const bobScope = await harvestConnectionScope(httpsDocker, SESSION_AUTH_TOKEN);

  // Switch off sessionAuth: same token literal hashes as Bearer, distinct from session:*
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: httpsDocker },
      __BETTER_ME_RUNTIME__: { mode: "docker", origin: httpsDocker, agentToken: "d".repeat(48), jobToken: "e".repeat(48) },
    },
  });
  const bearerScope = await harvestConnectionScope(httpsDocker, SESSION_AUTH_TOKEN);

  assert.equal(aliceScope, aliceScopePadded);
  assert.equal(new Set([anonScope, aliceScope, bobScope, bearerScope]).size, 4);
});
