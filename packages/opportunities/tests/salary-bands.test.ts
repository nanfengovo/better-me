import assert from "node:assert/strict";
import test from "node:test";
import type { JobSearchItem } from "../src/query.js";
import { matchCardSalary, parseSalaryToMonthlyK } from "../src/salary-bands.js";

function mockItem(raw: string): JobSearchItem {
  return {
    job: { id: "job-1", title: { value: "Engineer", verification: "unverified", evidence: [] }, companyId: "c1", locationIds: [], listingIds: [], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    company: { id: "c1", names: ["Test"], verification: "unverified", evidence: [] },
    locations: [{ id: "l1", raw: "上海", countryCode: "CN", kind: "office", precision: "city", verification: "unverified", evidence: [] }],
    salary: { compensationId: "s1", raw, verification: "unverified", estimated: false, evidence: [] },
    salaryCandidates: [],
    salarySelection: "single",
    salaryLocationScope: "unscoped",
    color: "#000000",
    relevance: 1,
    matchedFields: [],
    sources: [{ sourceId: "boss", label: "Boss", listingId: "lst-1" }],
  } as unknown as JobSearchItem;
}

test("B10: Chinese annual 万 salaries normalize by /12 while monthly 万 stay monthly", () => {
  assert.deepEqual(parseSalaryToMonthlyK(mockItem("10-15万")), { minK: 8.3, maxK: 12.5, isNegotiable: false });
  assert.deepEqual(parseSalaryToMonthlyK(mockItem("20-30万/年")), { minK: 16.7, maxK: 25, isNegotiable: false });
  assert.deepEqual(parseSalaryToMonthlyK(mockItem("10-15万/月")), { minK: 100, maxK: 150, isNegotiable: false });
  assert.deepEqual(parseSalaryToMonthlyK(mockItem("1.5-2.5万")), { minK: 15, maxK: 25, isNegotiable: false });
});

test("B10: >50k band excludes 50k and 30-50k", () => {
  assert.equal(matchCardSalary(mockItem("50-50k"), "30-50k"), true);
  assert.equal(matchCardSalary(mockItem("50-50k"), ">50k"), false);
  assert.equal(matchCardSalary(mockItem("30-50k"), "30-50k"), true);
  assert.equal(matchCardSalary(mockItem("30-50k"), ">50k"), false);
  assert.equal(matchCardSalary(mockItem("40-60k"), ">50k"), true);
  assert.equal(matchCardSalary(mockItem("55-80k"), ">50k"), true);
});
