import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { SourceDefinition } from "@better-me/opportunities";
import { startLocalJobService } from "../../job-service/src/lifecycle";
import { openJobRepository } from "../../job-service/src/repository";
import { projectSourcePage } from "../../job-service/src/projection";
import {
  buildOsmSearchQueries,
  extractDetailPageOfficeAddresses,
  extractExplicitOfficeAddresses,
  isAnonymousCompanyPlaceholder,
  normalizeCompanySearchNames,
  parseJobLocationHints,
  readAmapKeyStatus,
  resolveReverseLookupDataDir,
  reverseLookupJobOffice,
  reverseLookupJobOfficesBatch,
  saveLocalAmapKey,
} from "../server/office-reverse-lookup";
import { readAtlasBrowseSnapshot, queryAtlasPageDirect } from "../src/components/atlas/client";
import {
  buildReverseLookupInputWithEvidence,
  collectKnownCompanyOffices,
  confirmReversedOfficeCandidate,
} from "../src/components/atlas/reverse-office-lookup";

test("parseJobLocationHints extracts city, district, business area and country from Chinese platform cards", () => {
  assert.deepEqual(parseJobLocationHints({ locationRaw: "上海·浦东新区·张江" }), {
    city: "上海市",
    district: "浦东新区",
    businessArea: "张江",
    countryCode: "CN",
  });
  assert.deepEqual(parseJobLocationHints({ locationRaw: "北京-海淀区-中关村" }), {
    city: "北京市",
    district: "海淀区",
    businessArea: "中关村",
    countryCode: "CN",
  });
  assert.deepEqual(parseJobLocationHints({ locationRaw: "香港" }), {
    city: "香港",
    countryCode: "HK",
  });
});

test("normalizeCompanySearchNames derives concise brand core names from legal entity names", () => {
  const variants = normalizeCompanySearchNames("上海米哈游天命科技有限公司");
  assert.ok(variants.includes("上海米哈游天命科技有限公司"));
  assert.ok(variants.some((v) => v.includes("米哈游") && v.length < "上海米哈游天命科技有限公司".length));

  const tencent = normalizeCompanySearchNames("深圳市腾讯计算机系统有限公司");
  assert.ok(tencent.includes("深圳市腾讯计算机系统有限公司"));
  assert.ok(tencent.some((v) => v.includes("腾讯")));
});

test("extractExplicitOfficeAddresses and extractDetailPageOfficeAddresses support BOSS/51job/Liepin/Zhaopin and reject remote/non-workplace text", () => {
  const jdAddresses = extractExplicitOfficeAddresses([
    "岗位职责：开发地图引擎。工作地址：上海市浦东新区张江高科技园区博云路2号浦软大厦。",
    "完全远程，无需到岗，上海合成路100号为总部",
    "仅供参考的总部地址：北京市海淀区中关村南大街1号",
  ]);
  assert.equal(jdAddresses.length, 1);
  assert.match(jdAddresses[0]!.streetAddress, /博云路2号/);
  assert.equal(jdAddresses[0]!.district, "浦东新区");

  const bossHtml = `<html><body>
    <div class="job-recommend"><div class="location-address">推荐岗位干扰路99号</div></div>
    <main><div class="location-address">上海市徐汇区宜山路700号C4栋</div></main>
  </body></html>`;
  const bossAddrs = extractDetailPageOfficeAddresses(bossHtml);
  assert.equal(bossAddrs.length, 1);
  assert.match(bossAddrs[0]!.streetAddress, /宜山路700号/);

  const zhaopinHtml = `<html><body><div class="job-address__content-text">北京市海淀区西北旺东路10号院西区9号楼</div></body></html>`;
  const zhaopinAddrs = extractDetailPageOfficeAddresses(zhaopinHtml);
  assert.equal(zhaopinAddrs.length, 1);
  assert.match(zhaopinAddrs[0]!.streetAddress, /西北旺东路10号院/);

  const job51Html = `<html><body><div class="bmsg inbox"><p class="fp"><span class="label">上班地址：</span>深圳市南山区海天二路33号腾讯滨海大厦</p></div></body></html>`;
  const job51Addrs = extractDetailPageOfficeAddresses(job51Html);
  assert.equal(job51Addrs.length, 1);
  assert.match(job51Addrs[0]!.streetAddress, /海天二路33号/);
});

test("reverseLookupJobOffice resolves Tier-1 JD street address via AMap GCJ-02 -> WGS-84 and automatically falls back to Nominatim/Photon on invalid AMap key", async () => {
  const requests: string[] = [];
  const fakeFetch = async (input: string): Promise<Response> => {
    requests.push(input);
    if (input.includes("restapi.amap.com")) {
      return new Response(JSON.stringify({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }), { status: 200 });
    }
    if (input.includes("nominatim.openstreetmap.org")) {
      return new Response(
        JSON.stringify([
          // Bare city centroid must be rejected
          { place_rank: 16, osm_type: "relation", osm_id: 99, lat: "31.23", lon: "121.47", display_name: "上海市", category: "boundary", type: "administrative", address: { state: "上海市", country_code: "cn" } },
          // Wrong city must be rejected
          { place_rank: 30, osm_type: "way", osm_id: 100, lat: "39.95", lon: "116.32", name: "博云大厦", display_name: "博云路2号, 北京市", category: "building", type: "office", address: { state: "北京市", road: "博云路", house_number: "2号", country_code: "cn" } },
          // Valid matching building in Shanghai Pudong
          { place_rank: 30, osm_type: "way", osm_id: 556677, lat: "31.202371", lon: "121.599107", name: "浦软大厦", display_name: "浦软大厦, 博云路 2号, 浦东新区, 上海市", category: "building", type: "office", address: { state: "上海市", city_district: "浦东新区", road: "博云路", house_number: "2号", country_code: "cn" } },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("[]", { status: 200 });
  };

  const result = await reverseLookupJobOffice(
    {
      jobId: "job-sh-1",
      companyName: "上海某创新科技有限公司",
      jobTitle: "地图引擎研发工程师",
      locationRaw: "上海·浦东新区·张江",
      description: "负责前端与图形渲染。上班地址：上海市浦东新区博云路2号浦软大厦。",
      listingUrl: "https://www.zhipin.com/job_detail/demo-1.html",
      allowWebSearch: false,
    },
    { fetch: fakeFetch, amapKey: "synthetic-invalid-key-1234567890", disableCache: true },
  );

  assert.equal(result.status, "resolved");
  assert.equal(result.candidates.length, 1);
  const cand = result.candidates[0]!;
  assert.equal(cand.tier, "jd-text");
  assert.equal(cand.coordinates.coordinateSystem, "WGS84");
  assert.ok(Math.abs(cand.coordinates.latitude - 31.202371) < 1e-5);
  assert.ok(Math.abs(cand.coordinates.longitude - 121.599107) < 1e-5);
  assert.equal(cand.evidenceUrl, "https://www.zhipin.com/job_detail/demo-1.html");
  assert.ok(result.warnings.some((w) => w.includes("10001")), "surfaces AMap key failure warning while falling back cleanly");
  assert.ok(requests.some((u) => u.includes("restapi.amap.com")));
  assert.ok(requests.some((u) => u.includes("nominatim.openstreetmap.org")));
});

test("reverseLookupJobOffice resolves Tier-2 Map POI by company name, Tier-3 web address extraction, Tier-4 same-company reuse, and NEVER fabricates pins when unmatched", async () => {
  // 1. Tier-2 Map POI match via Photon (zero API key required!)
  const poiFetch = async (input: string): Promise<Response> => {
    if (input.includes("nominatim.openstreetmap.org")) return new Response("[]", { status: 200 });
    if (input.includes("photon.komoot.io")) {
      return new Response(
        JSON.stringify({
          features: [
            {
              geometry: { coordinates: [121.41852, 31.17123] },
              properties: {
                osm_type: "W",
                osm_id: 888999,
                osm_key: "office",
                osm_value: "company",
                name: "米哈游总部",
                street: "宜山路",
                housenumber: "700号",
                district: "徐汇区",
                state: "上海市",
                countrycode: "CN",
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("", { status: 404 });
  };

  const poiResult = await reverseLookupJobOffice(
    {
      jobId: "job-mhy-1",
      companyName: "上海米哈游天命科技有限公司",
      jobTitle: "引擎工程师",
      locationRaw: "上海·徐汇区·漕河泾",
      allowDetailFetch: false,
      allowWebSearch: false,
    },
    { fetch: poiFetch, amapKey: "", disableCache: true },
  );
  assert.equal(poiResult.status, "resolved");
  assert.equal(poiResult.candidates[0]!.tier, "map-poi");
  assert.equal(poiResult.candidates[0]!.providerId, "photon");
  assert.equal(poiResult.candidates[0]!.evidenceUrl, "https://www.openstreetmap.org/way/888999");

  // 2. Tier-3 Public Web Search -> real street extraction -> geocode
  const webFetch = async (input: string): Promise<Response> => {
    if (input.includes("cn.bing.com")) {
      return new Response(
        `<html><body><ol id="b_results"><li class="b_algo">
          <h2><a href="https://www.example-corp.cn/contact">星海智算（上海）有限公司联系方式</a></h2>
          <div class="b_caption"><p>星海智算上海研发中心办公地址：上海市闵行区紫星路588号2号楼。</p></div>
        </li></ol></body></html>`,
        { status: 200 },
      );
    }
    if (input.includes("nominatim.openstreetmap.org") && input.includes(encodeURIComponent("紫星路588号"))) {
      return new Response(
        JSON.stringify([
          {
            place_rank: 30,
            osm_type: "way",
            osm_id: 777111,
            lat: "31.0238",
            lon: "121.4506",
            name: "紫星路588号2号楼",
            display_name: "紫星路588号, 闵行区, 上海市",
            category: "building",
            type: "commercial",
            address: { state: "上海市", city_district: "闵行区", road: "紫星路", house_number: "588号", country_code: "cn" },
          },
        ]),
        { status: 200 },
      );
    }
    return new Response("[]", { status: 200 });
  };

  const webResult = await reverseLookupJobOffice(
    {
      jobId: "job-web-1",
      companyName: "星海智算（上海）有限公司",
      jobTitle: "算法工程师",
      locationRaw: "上海·闵行区·紫竹",
      allowDetailFetch: false,
      allowWebSearch: true,
    },
    { fetch: webFetch, amapKey: "", disableCache: true },
  );
  assert.equal(webResult.status, "resolved");
  assert.equal(webResult.candidates[0]!.tier, "web-office-search");
  assert.equal(webResult.candidates[0]!.evidenceUrl, "https://www.example-corp.cn/contact");

  // 3. Tier-4 same-company reuse + honest not-found when nothing real matches (zero fabricated jitter!)
  const emptyFetch = async (): Promise<Response> => new Response("[]", { status: 200 });
  const notFound = await reverseLookupJobOffice(
    {
      jobId: "job-none-1",
      companyName: "完全未知的某小微企业",
      jobTitle: "工程师",
      locationRaw: "上海·浦东新区",
      allowDetailFetch: false,
      allowWebSearch: false,
    },
    { fetch: emptyFetch, amapKey: "", disableCache: true },
  );
  assert.equal(notFound.status, "not-found");
  assert.equal(notFound.candidates.length, 0, "must never fabricate district-hub jittered coordinates");

  const reused = await reverseLookupJobOfficesBatch(
    {
      items: [
        {
          jobId: "job-reuse-2",
          companyName: "星海智算（上海）有限公司",
          jobTitle: "后端工程师",
          locationRaw: "上海·闵行区",
          allowDetailFetch: false,
          allowWebSearch: false,
          knownCompanyOffices: [
            {
              jobId: "job-reuse-1",
              formattedAddress: "上海市闵行区紫星路588号2号楼",
              streetAddress: "紫星路588号2号楼",
              city: "上海市",
              district: "闵行区",
              countryCode: "CN",
              latitude: 31.0238,
              longitude: 121.4506,
              coordinateMeaning: "building",
              evidenceUrl: "https://www.example-corp.cn/contact",
            },
          ],
        },
        {
          jobId: "job-remote-1",
          companyName: "远程科技",
          jobTitle: "工程师",
          locationRaw: "完全远程 · 居家办公",
          allowDetailFetch: false,
          allowWebSearch: false,
        },
      ],
    },
    { fetch: emptyFetch, amapKey: "", disableCache: true },
  );
  assert.equal(reused.results.length, 2);
  assert.equal(reused.results[0]!.status, "resolved");
  assert.equal(reused.results[0]!.candidates[0]!.tier, "same-company-index");
  assert.equal(reused.results[1]!.status, "remote-only");
  assert.equal(reused.results[1]!.candidates.length, 0);
});

test("end-to-end: browseSnapshot hydration -> reverse lookup -> atomic unknown->office confirmation creates real map pin + honors BETTERME_DESKTOP_DATA", async () => {
  const tempDir = await realpath(await mkdtemp(join(tmpdir(), "betterme-reverse-e2e-")));
  const prevDesktopData = process.env.BETTERME_DESKTOP_DATA;
  const prevJobData = process.env.BETTERME_JOB_DATA_DIR;
  try {
    // 1. Verify BETTERME_DESKTOP_DATA directory resolution & local amap.key management
    delete process.env.BETTERME_JOB_DATA_DIR;
    process.env.BETTERME_DESKTOP_DATA = tempDir;
    const resolvedDir = resolveReverseLookupDataDir();
    assert.equal(resolvedDir, join(tempDir, "jobs"));

    const savedStatus = saveLocalAmapKey("amap_test_secret_key_1234567890", resolvedDir);
    assert.equal(savedStatus.configured, true);
    assert.equal(savedStatus.source, "file");
    assert.equal(savedStatus.maskedKey, "amap****7890");
    const clearedStatus = saveLocalAmapKey("", resolvedDir);
    assert.equal(clearedStatus.configured, false);
    assert.equal(readAmapKeyStatus(resolvedDir).configured, false);

    // 2. Seed a real SQLite job repository with an `unknown`-kind coarse location ("上海·浦东新区·张江")
    //    whose street address only appears inside the full JD body (stripped in browseSnapshot!).
    const dbPath = join(resolvedDir, "jobs.sqlite");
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

    const repo = openJobRepository(dbPath, { now: () => "2026-11-26T10:00:00.000Z" });
    try {
      const before = await repo.readProjectionSnapshot();
      const projection = await projectSourcePage(
        before,
        seedSource,
        {
          records: [
            {
              entityType: "job-posting",
              sourceRecordId: "boss-card-sh-1",
              url: "https://www.zhipin.com/job_detail/boss-card-sh-1.html",
              title: "三维地图引擎专家",
              companyName: "星穹图形科技（上海）有限公司",
              description: "负责 WebGL2 / MapLibre 渲染优化。办公地址：上海市浦东新区张江高科技园区博云路2号浦软大厦。",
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
          observedAt: "2026-11-26T10:00:00.000Z",
          coverage: { complete: true, partial: false, fetchedRecords: 1, appliedFilters: [], ignoredFilters: [] },
          warnings: [],
        },
        "seed-boss-unknown-loc",
      );
      // Simulate reviewed platform search card whose location kind starts as `unknown`.
      projection.delta.locations[0]!.kind = "unknown";
      await repo.importSnapshot(projection.delta, {
        actorScope: "local-owner",
        idempotencyKey: "seed-boss-unknown-loc",
        expectedRevision: before.revision,
      });
    } finally {
      repo.close();
    }

    // 3. Boot real loopback job-service and read lightweight `browseSnapshot`
    const svc = await startLocalJobService({
      dataDirectory: resolvedDir,
      host: "127.0.0.1",
      port: 0,
      allowedOrigins: ["http://127.0.0.1:5173"],
    });
    try {
      const token = (await readFile(svc.tokenPath, "utf8")).trim();
      const browse = await readAtlasBrowseSnapshot(svc.url, token);
      assert.equal(browse.jobs.length, 1);
      const browseJob = browse.jobs[0]!;
      assert.equal(browseJob.description, "", "browseSnapshot intentionally omits full JD text");
      const rawLoc = browse.locations.find((l) => l.id === browseJob.locationIds[0])!;
      assert.equal(rawLoc.kind, "unknown");
      assert.equal(rawLoc.coordinates, undefined);

      // Before reverse lookup confirmation, map has 0 exact office pins
      const beforePage = await queryAtlasPageDirect(browse, { mapLevel: "location" });
      assert.equal(beforePage.summary.mapBuckets.length, 0);

      // 4. Hydrate full JD evidence automatically from browseSnapshot and run reverse lookup
      const hydratedInput = await buildReverseLookupInputWithEvidence(browseJob, browse, rawLoc);
      assert.ok(hydratedInput);
      assert.match(hydratedInput.description ?? "", /博云路2号浦软大厦/, "hydrates full JD description from /api/v1/atlas/detail");

      const lookup = await reverseLookupJobOffice(
        { ...hydratedInput, city: "上海市", district: "浦东新区", allowDetailFetch: false, allowWebSearch: false },
        {
          dataDirectory: resolvedDir,
          disableCache: true,
          fetch: async () =>
            new Response(
              JSON.stringify([
                {
                  place_rank: 30,
                  osm_type: "way",
                  osm_id: 889900,
                  lat: "31.202371",
                  lon: "121.599107",
                  name: "浦软大厦",
                  display_name: "浦软大厦, 博云路 2号, 浦东新区, 上海市",
                  category: "building",
                  type: "office",
                  address: { state: "上海市", city_district: "浦东新区", road: "博云路", house_number: "2号", country_code: "cn" },
                },
              ]),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        },
      );
      assert.equal(lookup.status, "resolved");
      assert.equal(lookup.candidates.length, 1);

      // 5. Commit the site and its address in one audited request
      const confirmed = await confirmReversedOfficeCandidate({
        endpoint: svc.url,
        token,
        jobId: browseJob.id,
        locationId: rawLoc.id,
        candidate: lookup.candidates[0]!,
      });
      assert.equal(confirmed.location.kind, "office");
      assert.equal(confirmed.location.precision, "address");
      assert.ok(confirmed.location.officeResolution);
      assert.ok(Math.abs(confirmed.location.coordinates!.latitude - 31.202371) < 1e-5);
      assert.ok(Math.abs(confirmed.location.coordinates!.longitude - 121.599107) < 1e-5);

      // 6. Query map page on updated browseSnapshot -> exact map pin is now live!
      const afterPage = await queryAtlasPageDirect(confirmed.snapshot, { mapLevel: "location" });
      const exactBuckets = afterPage.summary.mapBuckets.filter((b) => b.displayGrade === "building");
      assert.equal(exactBuckets.length, 1);
      assert.ok(Math.abs(exactBuckets[0]!.latitude - 31.202371) < 1e-5);
      assert.ok(Math.abs(exactBuckets[0]!.longitude - 121.599107) < 1e-5);
    } finally {
      await svc.close();
    }
  } finally {
    if (prevDesktopData === undefined) delete process.env.BETTERME_DESKTOP_DATA;
    else process.env.BETTERME_DESKTOP_DATA = prevDesktopData;
    if (prevJobData === undefined) delete process.env.BETTERME_JOB_DATA_DIR;
    else process.env.BETTERME_JOB_DATA_DIR = prevJobData;
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("buildOsmSearchQueries tokenizes Chinese building and street addresses for OSM/Photon and batch lookup circuit-breaks invalid AMap keys", async () => {
  const queries = buildOsmSearchQueries("上海市浦东新区世纪大道1568号中建大厦（医科达中国区总部）", "上海市", "浦东新区");
  assert.ok(queries.some((q) => q.includes("中建大厦") && q.includes("上海")), `expected building+city query, got ${JSON.stringify(queries)}`);
  assert.ok(queries.some((q) => q === "世纪大道 1568 上海"), `expected spaced road+number query, got ${JSON.stringify(queries)}`);

  let amapCalls = 0;
  let photonCalls = 0;
  const batchFetch = async (input: string): Promise<Response> => {
    if (input.includes("restapi.amap.com")) {
      amapCalls++;
      return new Response(JSON.stringify({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }), { status: 200 });
    }
    if (input.includes("nominatim.openstreetmap.org")) {
      return new Response("[]", { status: 200 });
    }
    if (input.includes("photon.komoot.io")) {
      photonCalls++;
      return new Response(
        JSON.stringify({
          features: [
            {
              geometry: { coordinates: [121.529107, 31.225776] },
              properties: {
                osm_type: "W",
                osm_id: 424242,
                osm_key: "building",
                osm_value: "commercial",
                name: "中建大厦",
                street: "世纪大道",
                housenumber: "1568号",
                district: "浦东新区",
                state: "上海市",
                countrycode: "CN",
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("[]", { status: 200 });
  };

  const batch = await reverseLookupJobOfficesBatch(
    {
      items: [
        {
          jobId: "j-1",
          companyName: "中建大厦测试企业",
          locationRaw: "上海·浦东新区",
          streetAddress: "上海市浦东新区世纪大道1568号中建大厦",
          allowDetailFetch: false,
          allowWebSearch: false,
        },
        {
          jobId: "j-2",
          companyName: "中建大厦测试企业",
          locationRaw: "上海·浦东新区",
          streetAddress: "上海市浦东新区世纪大道1568号中建大厦",
          allowDetailFetch: false,
          allowWebSearch: false,
        },
      ],
    },
    { fetch: batchFetch, amapKey: "synthetic-batch-invalid-key-999999", disableCache: true },
  );

  assert.equal(batch.amapConfigured, true);
  assert.equal(batch.amapInvalid, true);
  assert.equal(amapCalls, 1, "circuit breaker prevents repeated invalid AMap key calls across batch");
  assert.equal(photonCalls, 1, "in-flight coalescing shares identical company+address lookup across batch");
  assert.equal(batch.results.length, 2);
  assert.equal(batch.results[0]!.status, "resolved");
  assert.equal(batch.results[1]!.status, "resolved");
  assert.equal(batch.results[1]!.jobId, "j-2");
});

test("collectKnownCompanyOffices matches normalized corporate legal-name variants for same-company reuse", () => {
  const dataset = {
    schemaVersion: 1,
    revision: 1,
    sources: [],
    listings: [],
    observations: [],
    snapshots: [],
    compensations: [],
    companies: [
      { id: "c1", names: ["腾讯"], domains: [], parentCompanyIds: [], manualOverrides: [], ultimateControllers: { value: [], evidence: [], method: "source-structured", verification: "unknown", revision: 0 } },
      { id: "c2", names: ["腾讯科技(深圳)有限公司"], domains: [], parentCompanyIds: [], manualOverrides: [], ultimateControllers: { value: [], evidence: [], method: "source-structured", verification: "unknown", revision: 0 } },
    ],
    locations: [
      {
        id: "loc-1",
        raw: "中国 · 深圳",
        kind: "office",
        precision: "address",
        countryCode: "CN",
        city: "深圳市",
        district: "南山区",
        streetAddress: "海德三道 128号",
        coordinates: { latitude: 22.525382, longitude: 113.929704, coordinateSystem: "WGS84" },
        verification: "unverified",
        evidence: [{ observationId: "obs-1", sourceUrl: "https://careers.tencent.com/jobdesc.html?postId=1", observedAt: "2026-10-20T00:00:00.000Z" }],
        officeResolution: {
          decisionId: "od-1",
          originalLocationId: "loc-1",
          method: "manual-user-confirmation",
          at: "2026-10-20T00:00:00.000Z",
          formattedAddress: "广东省深圳市南山区海德三道128号腾讯滨海大厦",
          streetAddress: "海德三道 128号",
          coordinateMeaning: "building",
          evidenceUrl: "https://www.openstreetmap.org/way/123",
        },
      },
    ],
    jobs: [
      {
        id: "job-1",
        companyId: "c1",
        title: { value: "后端开发", evidence: [], method: "source-structured", verification: "unverified", revision: 0 },
        description: "",
        locationIds: ["loc-1"],
        compensationIds: [],
        listingIds: [],
        remoteEligibleRegions: [],
        workMode: "unknown",
        employmentType: "unknown",
        status: "unknown",
        revision: 0,
        updatedAt: "2026-10-20T00:00:00.000Z",
      },
    ],
  } as unknown as Parameters<typeof collectKnownCompanyOffices>[0];

  const offices = collectKnownCompanyOffices(dataset, "c2", "腾讯科技(深圳)有限公司");
  assert.equal(offices.length, 1);
  assert.match(offices[0]!.formattedAddress, /腾讯滨海大厦/);

  // Anonymous headhunter placeholders must never reuse offices from any company
  assert.deepEqual(collectKnownCompanyOffices(dataset, "c1", "某知名公司"), []);
  assert.deepEqual(collectKnownCompanyOffices(dataset, "c1", "某上海电子/半导体/集成电路公司"), []);
});

test("anonymous headhunter placeholders skip POI/web/reuse lookup, map-poi rejects retail/transit/charging POIs, and buildOsmSearchQueries preserves parenthetical campuses", async () => {
  assert.equal(isAnonymousCompanyPlaceholder("某知名公司"), true);
  assert.equal(isAnonymousCompanyPlaceholder("某上海仪器仪表公司"), true);
  assert.equal(isAnonymousCompanyPlaceholder("Confidential"), true);
  assert.equal(isAnonymousCompanyPlaceholder("腾讯"), false);
  assert.equal(isAnonymousCompanyPlaceholder("Hudl"), false);
  assert.equal(isAnonymousCompanyPlaceholder("上海西门子医疗器械有限公司"), false);

  const queries = buildOsmSearchQueries(
    "上海市浦东新区周祝公路278号（上海西门子医疗器械研发制造基地）",
    "上海市",
    "浦东新区",
  );
  assert.ok(
    queries.some((q) => q === "上海西门子医疗器械研发制造基地 上海"),
    `expected parenthetical campus query, got ${JSON.stringify(queries)}`,
  );

  // Anonymous company with NO explicit JD street address must make 0 external POI/web calls and skip Tier-4 reuse
  let anonExternalCalls = 0;
  const anonResult = await reverseLookupJobOffice(
    {
      jobId: "job-anon-1",
      companyName: "某知名公司",
      jobTitle: "高级研发工程师",
      locationRaw: "上海·浦东新区",
      allowDetailFetch: false,
      allowWebSearch: true,
      knownCompanyOffices: [
        {
          jobId: "job-other",
          formattedAddress: "上海市浦东新区博云路2号",
          streetAddress: "博云路2号",
          city: "上海市",
          district: "浦东新区",
          countryCode: "CN",
          latitude: 31.202371,
          longitude: 121.599107,
          coordinateMeaning: "building",
          evidenceUrl: "https://www.openstreetmap.org/way/556677",
        },
      ],
    },
    {
      amapKey: "",
      disableCache: true,
      fetch: async () => {
        anonExternalCalls++;
        return new Response("[]", { status: 200 });
      },
    },
  );
  assert.equal(anonResult.status, "not-found");
  assert.equal(anonResult.candidates.length, 0);
  assert.equal(anonExternalCalls, 0, "anonymous placeholder must never query external POI or web search");
  assert.ok(anonResult.steps.some((s) => s.stage === "map-poi" && s.status === "skipped"));

  // Anonymous company WITH an explicit JD street address still resolves Tier-1A truthfully
  const anonWithStreet = await reverseLookupJobOffice(
    {
      jobId: "job-anon-street",
      companyName: "某上海半导体公司",
      jobTitle: "芯片工程师",
      locationRaw: "上海·浦东新区",
      description: "上班地址：上海市浦东新区博云路2号浦软大厦。",
      allowDetailFetch: false,
      allowWebSearch: false,
    },
    {
      amapKey: "",
      disableCache: true,
      fetch: async (url) => {
        if (url.includes("nominatim.openstreetmap.org")) {
          return new Response(
            JSON.stringify([
              {
                place_rank: 30,
                osm_type: "way",
                osm_id: 556677,
                lat: "31.202371",
                lon: "121.599107",
                name: "浦软大厦",
                display_name: "浦软大厦, 博云路 2号, 浦东新区, 上海市",
                category: "building",
                type: "office",
                address: { state: "上海市", city_district: "浦东新区", road: "博云路", house_number: "2号", country_code: "cn" },
              },
            ]),
            { status: 200 },
          );
        }
        return new Response("[]", { status: 200 });
      },
    },
  );
  assert.equal(anonWithStreet.status, "resolved");
  assert.equal(anonWithStreet.candidates[0]!.tier, "jd-text");

  // map-poi mode must reject retail shops (`shop=art`), bus stops (`highway=bus_stop`), and EV chargers (`amenity=charging_station`)
  const noisyPoiResult = await reverseLookupJobOffice(
    {
      jobId: "job-pigment-1",
      companyName: "Pigment",
      jobTitle: "Software Engineer",
      locationRaw: "Paris",
      city: "Paris",
      countryCode: "FR",
      allowDetailFetch: false,
      allowWebSearch: false,
    },
    {
      amapKey: "",
      disableCache: true,
      fetch: async (url) => {
        if (url.includes("nominatim.openstreetmap.org")) {
          return new Response(
            JSON.stringify([
              {
                place_rank: 30,
                osm_type: "node",
                osm_id: 111,
                lat: "48.8566",
                lon: "2.3522",
                name: "Pigment Gallery",
                display_name: "Pigment Gallery, Rue de Rivoli, Paris, France",
                category: "shop",
                type: "art",
                address: { city: "Paris", road: "Rue de Rivoli", country_code: "fr" },
              },
              {
                place_rank: 30,
                osm_type: "node",
                osm_id: 222,
                lat: "48.857",
                lon: "2.353",
                name: "Pigment Charger",
                display_name: "Pigment Charger, Paris, France",
                category: "amenity",
                type: "charging_station",
                address: { city: "Paris", road: "Rue de Rivoli", country_code: "fr" },
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes("photon.komoot.io")) {
          return new Response(
            JSON.stringify({
              features: [
                {
                  geometry: { coordinates: [2.3522, 48.8566] },
                  properties: {
                    osm_type: "N",
                    osm_id: 333,
                    osm_key: "highway",
                    osm_value: "bus_stop",
                    name: "Pigment Stop",
                    city: "Paris",
                    countrycode: "FR",
                  },
                },
                {
                  geometry: { coordinates: [2.3525, 48.8569] },
                  properties: {
                    osm_type: "N",
                    osm_id: 444,
                    osm_key: "shop",
                    osm_value: "bicycle",
                    name: "Pigment Shop",
                    city: "Paris",
                    countrycode: "FR",
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("[]", { status: 200 });
      },
    },
  );
  assert.equal(noisyPoiResult.status, "not-found");
  assert.equal(noisyPoiResult.candidates.length, 0);
});

test("reverse lookup cache keys isolate job ownership, original place, JD evidence, providers and local office context", async t => {
  // Skip the provider spacing delay in this cache-key test only.
  let clock = Date.now();
  t.mock.method(Date, "now", () => (clock += 1200));
  const dataDirectory = await mkdtemp(join(tmpdir(), "synthetic-reverse-cache-"));
  const deps = { dataDirectory, fetch: async () => new Response("[]"), amapKey: "synthetic-offline-cache-key" };
  const input = { jobId: "isolated-1", companyName: "保密公司", city: "上海市", district: "浦东新区", locationRaw: "上海·浦东新区",
    countryCode: "CN", description: "上班地址：上海市浦东新区博云路2号浦软大厦。", allowDetailFetch: false, allowWebSearch: false };
  try {
    const first = await reverseLookupJobOffice(input, deps);
    assert.equal(first.cached, false); assert.ok(first.addressLeads.length > 0);
    assert.equal((await reverseLookupJobOffice(input, deps)).cached, true);
    const variants = [
      { ...input, jobId: "isolated-2" }, { ...input, locationRaw: "上海·浦东新区·金桥" },
      { ...input, description: "暂未披露地址。" }, { ...input, allowWebSearch: true },
      { ...input, knownCompanyOffices: [{ jobId: "other", countryCode: "CN", streetAddress: "Synthetic", formattedAddress: "Synthetic",
        latitude: 31, longitude: 121, evidenceUrl: "https://example.invalid/record" }] },
    ];
    for (const variant of variants) {
      const result = await reverseLookupJobOffice(variant, deps);
      assert.equal(result.cached, false);
      if (variant.description !== input.description) assert.equal(result.addressLeads.length, 0);
    }
    assert.equal((await reverseLookupJobOffice({ ...input, forceRefresh: true }, deps)).cached, false);
    assert.equal((await reverseLookupJobOffice(input, deps)).cached, true);
  } finally {
    await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("the same map query keeps per-job office exclusions and local index evidence separate", async () => {
  const offices = ["one", "two"].map((jobId, index) => ({ jobId, countryCode: "CN", city: "上海市",
    streetAddress: "Synthetic street " + jobId, formattedAddress: "上海市 Synthetic " + jobId,
    latitude: 31 + 0.01 * index, longitude: 121, evidenceUrl: "https://example.invalid/" + jobId }));
  const { results } = await reverseLookupJobOfficesBatch({
    items: ["one", "two", "three"].map(jobId => ({ jobId, companyName: "Synthetic isolation", locationRaw: "上海", city: "上海市",
      allowDetailFetch: false, allowWebSearch: false, knownCompanyOffices: jobId === "three" ? [] : offices })),
  }, { fetch: async () => new Response("[]"), amapKey: "synthetic-batch-offices", disableCache: true });
  assert.deepEqual(results.map(result => result.candidates.map(item => item.evidenceUrl)), [
    ["https://example.invalid/two"], ["https://example.invalid/one"], [],
  ]);
  assert.ok(!results.some(result => result.candidates.some(item => item.tierLabel.includes("已核对"))));
});

test("a fresh empty lookup invalidates a stale cached map point", async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "synthetic-reverse-invalidate-"));
  let found = true;
  const input = { jobId: "refresh-1", companyName: "合成样本科技", locationRaw: "上海·浦东新区", allowDetailFetch: false, allowWebSearch: false };
  const deps = { dataDirectory, amapKey: "synthetic-offline-refresh", fetch: async (url: string) => {
    if (!found || !url.includes("photon.komoot.io")) return new Response("[]");
    return new Response(JSON.stringify({ features: [{ geometry: { coordinates: [121.528, 31.226] }, properties: {
      osm_type: "W", osm_id: 555222, osm_key: "office", osm_value: "company", name: "合成样本科技",
      street: "合成路", housenumber: "99号", district: "浦东新区", state: "上海市", countrycode: "CN" } }] }));
  } };
  try {
    const initial = await reverseLookupJobOffice(input, deps);
    assert.equal(initial.candidates.length, 1);
    assert.equal((await reverseLookupJobOffice(input, deps)).cached, true);
    found = false;
    assert.equal((await reverseLookupJobOffice({ ...input, forceRefresh: true }, deps)).status, "not-found");
    assert.equal((await reverseLookupJobOffice(input, deps)).status, "not-found");
  } finally {
    await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});
