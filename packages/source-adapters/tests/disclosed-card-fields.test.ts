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

test("adjacent cities retain their own district text, while address punctuation stays local", () => {
  const locations = (locationText: string) => parseDisclosedCardFields({ title: "C# 工程师", locationText }).locations;
  assert.deepEqual(locations("上海，深圳").map(place => [place.raw, place.city]), [["上海", "上海"], ["深圳", "深圳"]]);
  assert.deepEqual(locations("上海·浦东新区/苏州·吴中区").map(place => [place.raw, place.city]),
    [["上海·浦东新区", "上海市"], ["苏州·吴中区", "苏州市"]]);
  assert.deepEqual(locations("南京市建邺区 · 徐州市鼓楼区").map(place => [place.raw, place.city]),
    [["南京市建邺区", "南京市"], ["徐州市鼓楼区", "徐州市"]]);
  assert.equal(locations("上海市, 中国")[0]?.city, "上海");
  assert.deepEqual(locations("上海·浦东新区，世纪大道3/5号").map(place => place.raw), ["上海·浦东新区，世纪大道3/5号"]);
});

test("English domestic city labels do not borrow another city's comma-separated region", () => {
  const value = parseDisclosedCardFields({ title: "Engineer", locationText: "Shanghai, China / Shenzhen, China" });
  assert.deepEqual(value.locations.map(place => [place.raw, place.city, place.countryCode]),
    [["Shanghai, China", "上海", "CN"], ["Shenzhen, China", "深圳", "CN"]]);
  const comma = parseDisclosedCardFields({ title: "Engineer", locationText: "Shanghai, Shenzhen" });
  assert.deepEqual(comma.locations.map(place => place.city), ["上海", "深圳"]);
});

test("bracketed domestic cities in Liepin titles are extracted when locationText is absent, while non-location tags are ignored", () => {
  const shanghai = parseDisclosedCardFields({ title: ".net后端开发专家【上海】", salaryText: "25-40k·13薪" });
  assert.deepEqual(shanghai.locations.map(place => [place.raw, place.city, place.countryCode]), [["上海", "上海", "CN"]]);

  const datong = parseDisclosedCardFields({ title: "大同沃飞科技【大同-平城区】", salaryText: "20-30k" });
  assert.deepEqual(datong.locations.map(place => [place.raw, place.city, place.countryCode]), [["大同-平城区", "大同市", "CN"]]);

  const dongguan = parseDisclosedCardFields({ title: "出纳主管【东莞-莞城区】" });
  assert.deepEqual(dongguan.locations.map(place => [place.raw, place.city, place.countryCode]), [["东莞-莞城区", "东莞市", "CN"]]);

  const nonPlace = parseDisclosedCardFields({ title: "高级架构师【急招】【25-40K】【后端开发】" });
  assert.deepEqual(nonPlace.locations, []);
});

test("explicit campus, social and English intern role titles classify employmentType conservatively", () => {
  assert.equal(parseDisclosedCardFields({ title: "2026届校招后端开发工程师" }).employmentType, "campus");
  assert.equal(parseDisclosedCardFields({ title: "Software Engineer - New Grad 2027" }).employmentType, "campus");
  assert.equal(parseDisclosedCardFields({ title: "Software Engineer Intern" }).employmentType, "internship");
  assert.equal(parseDisclosedCardFields({ title: "【社招】高级Java开发工程师" }).employmentType, "social");
  assert.equal(parseDisclosedCardFields({ title: "Internal Platform Engineer" }).employmentType, "unknown");
});
