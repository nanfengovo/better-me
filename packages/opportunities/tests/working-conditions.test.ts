import assert from "node:assert/strict";
import test from "node:test";
import { AtlasDatasetSchema, type Evidenced } from "../src/schema.js";
import { createJobQueryIndex } from "../src/query-index.js";
import { JobQueryError, queryJobs, type JobQueryInput } from "../src/query.js";
import { assessTravel, extractWorkingConditions, matchesWorkingConditions } from "../src/working-conditions.js";

const now = "2026-10-18T12:00:00.000Z";
const field = <T>(value: T): Evidenced<T> => ({ value, evidence: [], method: "manual", verification: "unverified", revision: 0 });
const posting = (description: string, title = "Software Engineer") => ({ title: field(title), description });

test("weekends off needs an explicit statement without contrary shifts, speculation or negation", () => {
  for (const text of ["周末双休", "不需要加班且双休", "非大小周、双休", "周六、周日休息", "Weekends off.", "Saturdays and Sundays off"]) {
    assert.equal(matchesWorkingConditions(posting(text), ["weekends-off"]), true, text);
  }
  for (const text of ["", "955公司名单", "每周休息两天", "大小周", "不能保证周末双休", "不提供双休", "双休吗？",
    "以前双休", "周末未必双休", "非周六、周日休息", "隔周双休", "周中双休", "双休；单休", "双休，周末需要值班", "双休；周六上班", "单双休轮换",
    "No weekends off", "Alternating weekends off", "Every other weekend off", "Weekends off are not guaranteed", "Weekends off. Weekend work is required."]) {
    assert.equal(matchesWorkingConditions(posting(text), ["weekends-off"]), false, text);
  }
  assert.equal(matchesWorkingConditions(posting("大小周", "双休 工程师"), ["weekends-off"]), false);
  assert.equal(matchesWorkingConditions(posting("非双休", "双休 工程师"), ["weekends-off"]), false);
  assert.equal(matchesWorkingConditions(posting("现场办公", "双休 工程师"), ["weekends-off"]), true);
});

test("low travel needs a disclosed limit or frequency and retains the exact original evidence", () => {
  for (const text of ["无需出差", "无出差要求", "不需要出差", "零出差", "不出差", "少出差", "偶尔出差", "低频出差",
    "出差较少", "出差占比≤10%", "You are not required to travel.", "出差比例：0–10%", "Travel Required:\r\n0%", "No travel required.", "Travel: None", "Minimal travel", "Travel up to 10%",
    "Occasional domestic travel required.", "Travel Required: 0% to 5%"]) {
    assert.equal(matchesWorkingConditions(posting(text), ["little-travel"]), true, text);
    const claim = extractWorkingConditions(text, { origin: "job-text" }, { includeTravel: true }).find(item => item.kind === "travel");
    assert.equal(claim?.quote, text);
    assert.equal(claim?.verification, "source-stated");
  }
  assert.equal(assessTravel("Travel Required: 0%").travel, "not-required");
  assert.equal(assessTravel("Travel Required: 0% – 10%").travel, "low-frequency");
  assert.equal(assessTravel("Travel Required: 0% – 25%").travel, "required");
  assert.equal(assessTravel("Travel is limited to 30%").travel, "required");
  assert.equal(assessTravel("双休").travel, "unknown");
});

test("all regional travel percentages in one field remain visible and only upper bounds qualify", () => {
  for (const text of [
    "Travel Required: 5% domestic, 30% international", "Travel Required: 5% domestic, international: 30%",
    "出差比例：国内 5%，海外 30%", "出差占比：5% 国内、30% 海外", "Travel Required: 0%, 30% for Europe",
    "Travel up to 5% domestic, 35% international.", "出差10%，高峰期可达50%",
    "Travel up to 5% domestically and 50% internationally.",
    "Travel up to 5%, international: 20%", "出差５％，旺季最高２０％",
  ]) {
    assert.deepEqual(assessTravel(text), { travel: "required", quotes: [text] }, text);
    assert.equal(matchesWorkingConditions(posting(text), ["little-travel"]), false, text);
  }
  for (const text of [
    "出差比例：>10%", "出差比例：≥5%", "出差比例：大于 5%", "出差比例：超过5%", "出差比例：5%起",
    "Travel Required: >=5%", "Travel Required: more than 5%", "Travel Required: 5%+", "Travel Required: minimum 5%",
    "Travel Required: 5% domestic, >5% international", "Travel Required: not limited to 5%", "出差比例：不止5%",
  ]) {
    assert.equal(matchesWorkingConditions(posting(text), ["little-travel"]), false, text);
  }
  for (const text of [
    "Travel Required: 2% domestic, 5% international", "Travel Required: no more than 5%", "出差比例：不超过10%",
    "Travel Required: <=10%, Bonus: 30%", "出差比例：不高于5%，奖金比例：20%",
  ]) {
    assert.equal(matchesWorkingConditions(posting(text), ["little-travel"]), true, text);
  }
});

test("travel evidence stops before unrelated compensation figures, with or without field labels", () => {
  for (const [quote, pay] of [
    ["Travel up to 5% domestic", ", 35% annual bonus."],
    ["Travel Required: 5%", ", target bonus 35%"],
    ["Travel Required: 5%", " and 30% bonus."],
    ["出差10%", "，高峰期奖金可达50%"],
    ["出差比例：5%", "，薪资涨幅30%"],
    ["Travel Required\nEstimated 5–10%", ", 30% commission"],
  ] as const) {
    assert.deepEqual(assessTravel(quote + pay), { travel: "low-frequency", quotes: [quote] });
  }
});

test("travel-related hiring exclusions and allowances do not promise travel-free work", () => {
  for (const text of ["不出差不录用", "不出差者不予录用", "无需出差补贴", "不需要出差津贴", "无须出差报销"]) {
    assert.deepEqual(assessTravel(text), { travel: "mentioned", quotes: [text] });
    assert.equal(matchesWorkingConditions(posting(text), ["little-travel"]), false, text);
    assert.deepEqual(extractWorkingConditions(text, { origin: "job-text" }, { includeTravel: true }), []);
  }
});

test("non-weekend days off, required attendance and seasonal exceptions cannot promise weekends off", () => {
  for (const text of ["双休（非周末）", "双休，周六需到岗", "Weekends off except during peak season.", "Weekends off, except during peak season."]) {
    assert.equal(matchesWorkingConditions(posting(text), ["weekends-off"]), false, text);
    assert.equal(extractWorkingConditions(text, { origin: "job-text" }).some(claim => claim.value === "双休"), false, text);
  }
  for (const text of ["双休，周六无需到岗", "双休，非周末工作时间需到岗", "Weekends off. Travel required except during peak season."]) {
    assert.equal(matchesWorkingConditions(posting(text), ["weekends-off"]), true, text);
  }
});

test("weekend rotations and on-call shifts contradict a general weekends-off label", () => {
  for (const text of [
    "双休，周末轮流值班", "周末双休；周六需轮值", "双休，周日安排轮换值班", "周末双休，周末需参与轮班",
    "Weekends off. Rotating weekend shifts.", "Weekends off, weekend on-call rotation required.",
    "Weekends off. On-call on weekends.", "Weekends off, Saturday duty required.",
  ]) {
    assert.equal(matchesWorkingConditions(posting(text), ["weekends-off"]), false, text);
  }
  for (const text of ["双休，周末无需轮流值班", "Weekends off. No weekend on-call rotation.", "Weekends off. No weekend work required."]) {
    assert.equal(matchesWorkingConditions(posting(text), ["weekends-off"]), true, text);
  }
});

test("silence, contrary statements, allowances and conditional travel are excluded", () => {
  for (const text of ["", "出差补贴", "无出差补助", "视情况偶尔出差", "需出差", "出差少不了", "此前不用出差", "出差比例：至少5%", "不承诺少出差", "不能保证少出差", "Travel Required: 5% or more", "不出差者勿扰", "不出差不行", "不是无需出差",
    "偶尔出差；需要出差", "此前无需出差，现在经常出差", "不少出差", "减少出差", "不接受少出差", "无需频繁出差", "出差比例：11%",
    "Travel: None\nOccasional travel required.", "No travel expenses reimbursed.", "No travel required, except for training.",
    "Travel Required: Unknown", "Occasional travel may be required.", "Not limited travel", "Minimal travel; must travel", "25% travel"]) {
    assert.equal(matchesWorkingConditions(posting(text), ["little-travel"]), false, text);
  }
  assert.equal(matchesWorkingConditions(posting("需要出差", "无需出差 工程师"), ["little-travel"]), false);
  const job = posting("双休 无需出差");
  assert.equal(matchesWorkingConditions(job, ["weekends-off", "little-travel"]), true);
  job.description = "出差频繁，大小周";
  assert.equal(matchesWorkingConditions(job, ["weekends-off"]), false);
  assert.equal(matchesWorkingConditions(job, ["little-travel"]), false);
  assert.equal(matchesWorkingConditions(job, []), true);
});

test("query, index, map, facets and pagination agree for independent and combined working conditions", async () => {
  const posts = [
    posting("偶尔出差", "软件工程师 周末双休"), posting("Weekends off. Travel Required: 0%."),
    posting("双休，频繁出差"), posting("单休，无需出差"), posting("薪资面议"),
    posting("双休，少量出差", "设计师"), posting("双休，少量出差"),
  ];
  const dataset = AtlasDatasetSchema.parse({
    schemaVersion: 1, revision: 3, sources: [], listings: [], observations: [], snapshots: [], compensations: [],
    companies: [{ id: "company", names: ["Synthetic"], domains: [], parentCompanyIds: [], ultimateControllers: field([]), manualOverrides: [] }],
    jobs: posts.map((post, i) => ({
      ...post, id: `job-${i}`, companyId: "company", locationIds: [`loc-${i}`], compensationIds: [], listingIds: [],
      employmentType: "social", workMode: "on-site", remoteEligibleRegions: [], status: "open", revision: 0, updatedAt: now,
    })),
    locations: posts.map((_, i) => ({
      id: `loc-${i}`, raw: `Synthetic ${i}`, kind: "office", countryCode: i === 6 ? "US" : "CN",
      coordinates: { latitude: 31 + i / 100, longitude: 121, coordinateSystem: "WGS84" },
      precision: "address", verification: "unverified", evidence: [],
    })),
  });
  const index = createJobQueryIndex(dataset);
  const search = (query: JobQueryInput) => index.search(query, { now });
  assert.equal((await search({})).totalJobs, posts.length);
  assert.equal((await search({ workingConditions: ["weekends-off"] })).totalJobs, 5);
  assert.equal((await search({ workingConditions: ["little-travel"] })).totalJobs, 5);
  assert.equal((await search({ workingConditions: ["little-travel", "weekends-off"] })).totalJobs, 4);
  const query: JobQueryInput = {
    workingConditions: ["weekends-off", "little-travel"], workCountryCodes: ["CN"], page: { limit: 1 },
    jobIds: ["job-0", "job-1", "job-2", "job-3", "job-4", "job-6"],
  };
  const first = await search(query);
  assert.deepEqual(first, await queryJobs(dataset, query, { now }));
  assert.equal(first.totalJobs, 2);
  assert.equal(first.items.length, 1);
  assert.equal(first.facets.countries.CN, 2);
  assert.equal(first.mappedJobs, 2);
  assert.deepEqual(first.mapBuckets.flatMap(bucket => bucket.jobIds).sort(), ["job-0", "job-1"]);
  assert.ok(first.nextCursor);
  const second = await search({ ...query, page: { limit: 1, cursor: first.nextCursor } });
  assert.equal(second.nextCursor, undefined);
  assert.deepEqual(second.mapBuckets, first.mapBuckets);
  assert.deepEqual(second.facets, first.facets);
  assert.deepEqual([first.items[0]!.job.id, second.items[0]!.job.id].sort(), ["job-0", "job-1"]);
  assert.equal((await search({ ...query, search: { text: "ＳＯＦＴＷＡＲＥ" } })).totalJobs, 1);
  assert.equal((await search({ workingConditions: [] })).totalJobs, posts.length);
  await assert.rejects(search({ workingConditions: ["unsupported"] } as unknown as JobQueryInput),
    (error: unknown) => error instanceof JobQueryError && error.code === "invalid-query");
});

test("a Workday travel heading keeps its numeric estimate on the next line, without consuming unrelated figures", () => {
  const field = "Travel Required\n\u00a0\u00a0Estimated 10-20%";
  assert.deepEqual(assessTravel("Requirements\n" + field + "\nAnnual bonus 30%"), { travel: "required", quotes: [field] });
  assert.equal(assessTravel("Travel Required\r\nEstimated 5–10%").travel, "low-frequency");
  const estimate = "Travel Required\nEstimated 10–20%";
  assert.deepEqual(assessTravel(estimate), { travel: "required", quotes: [estimate] });
  assert.equal(assessTravel("Travel Required\nBonus: 5%").travel, "required");
  assert.ok(!assessTravel("Travel Required\nBonus: 5%").quotes[0]?.includes("Bonus"));
});
