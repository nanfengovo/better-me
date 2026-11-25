import assert from "node:assert/strict";
import test from "node:test";
import { parseDisclosedCardFields } from "../src/disclosed-card-fields.js";

test("structured domestic cards preserve source text, explicit periods, location scopes and role labels", () => {
  const value = parseDisclosedCardFields({ title: "C# 软件工程实习生【远程办公】", locationText: "上海·苏州", salaryText: "25-35K·15薪" });
  assert.deepEqual(value.locations.map(place => [place.raw, place.city, place.countryCode]),
    [["上海", "上海", "CN"], ["苏州", "苏州", "CN"]]);
  assert.deepEqual(value.compensations, [{ raw: "25-35K·15薪", min: 25_000, max: 35_000, period: "month",
    monthsPerYear: 15, tax: "unknown", kind: "unknown" }]);
  assert.equal(value.workMode, "remote");
  assert.equal(value.employmentType, "internship");
  assert.deepEqual(parseDisclosedCardFields({ title: "SRE", salaryText: "CNY 60–90元/时" }).compensations,
    [{ raw: "CNY 60–90元/时", min: 60, max: 90, currency: "CNY", period: "hour", tax: "unknown", kind: "unknown" }]);
});

test("card descriptions with uncertain or conflicting labels remain source-only", () => {
  const value = parseDisclosedCardFields({ title: "Remote Desktop Engineer（混合办公）", locationText: "远程",
    salaryText: "35000-25000/月·15薪" });
  assert.equal(value.employmentType, "unknown");
  assert.equal(value.workMode, "unknown");
  assert.deepEqual(value.locations, [{ raw: "远程" }]);
  assert.deepEqual(value.compensations, [{ raw: "35000-25000/月·15薪", period: "unknown", kind: "unknown", tax: "unknown" }]);
  assert.equal(parseDisclosedCardFields({ title: "Remote Desktop Engineer" }).workMode, "unknown");
});
