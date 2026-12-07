import assert from "node:assert/strict";
import test from "node:test";
import { createAtlasSearchPlan, planAtlasPlatformSearch } from "../src/components/atlas/atlas-search-plan";

const input = {
  mode: "domestic", country: "", region: "", regionText: "", regionLabel: "",
  chinaSelection: { provinceCode: "31", cityCode: "3101", districtCode: "310115" }, depth: "standard",
} as const;

test("company click freezes the new employer and city/district for configured and platform routes", () => {
  const state = { ...input, keyword: "Java", chinaSelection: { ...input.chinaSelection, districtCode: input.chinaSelection.districtCode as string } };
  const company = "西门子";
  const plan = createAtlasSearchPlan({ ...state, keyword: company, companyName: company, sourceId: "synthetic-source" });
  state.keyword = "Python";
  state.chinaSelection.districtCode = "310112";
  assert.deepEqual(plan.scope.roles, []);
  assert.deepEqual(plan.scope.companyNames, [company]);
  assert.deepEqual(plan.scope.countryCodes, ["CN"]);
  assert.deepEqual(plan.scope.regions, ["浦东新区"]);
  assert.ok(plan.scope.regionGroups.some(group => group.includes("上海")));
  assert.ok(plan.scope.regionGroups.some(group => group.includes("浦东新区")));
  assert.equal(plan.sourceId, "synthetic-source");
  assert.equal(plan.harvestInput.keyword, company);
  assert.equal(plan.harvestInput.companyName, company);
  assert.equal(plan.harvestInput.chinaSelection?.districtCode, "310115");
  const boss = planAtlasPlatformSearch(plan.platform).searches.find(entry => entry.provider.id === "boss")?.request;
  assert.ok(boss);
  assert.deepEqual(boss.input, { provider: "boss", keyword: company, regionId: "cn-shanghai", districtCode: "310115" });
  assert.equal(new URL(boss.url).searchParams.get("multiBusinessDistrict"), "310115");
});

test("role and company can be combined and a manual exact configured company is recognized", () => {
  const combined = createAtlasSearchPlan({ ...input, keyword: "C#", companyName: "西门子" });
  assert.deepEqual(combined.scope.roles, ["C#"]);
  assert.deepEqual(combined.scope.companyNames, ["西门子"]);
  assert.equal(combined.platform.keyword, "西门子 C#");
  const exact = createAtlasSearchPlan({ ...input, keyword: "  acme  ", configuredCompanies: ["ACME"] });
  assert.deepEqual(exact.scope.roles, []);
  assert.deepEqual(exact.scope.companyNames, ["ACME"]);
  const unmapped = planAtlasPlatformSearch({ keyword: "C#", regionText: "上海", countryCode: "US", districtCode: undefined });
  assert.equal(unmapped.regionError, "mismatch");
  assert.ok(unmapped.searches.every(search => !search.request));
});
