import assert from "node:assert/strict";
import test from "node:test";
import { listedExperienceThreshold, officialJobExcerpts } from "../src/components/atlas/official-job-excerpts.ts";

test("only compare an explicit experience threshold with the local resume", () => {
  for (const text of ["5+ years of professional experience", "At least 5 years of experience", "Minimum of 5 years of C# experience",
    "5-7 years of engineering experience", "5年以上软件开发经验", "五年以上开发经验"]) assert.equal(listedExperienceThreshold(text), 5, text);
  for (const text of ["Preferred: 5+ years of experience", "5年以上经验优先", "Our company has 40+ years of experience.",
    "15 years since founding", "Typically 5-7 years of experience, or equivalent training.", "No prior experience required."]) {
    assert.equal(listedExperienceThreshold(text), undefined, text);
  }
});

test("preference and employer sections retain quotes without setting a minimum", () => {
  for (const [heading, experience] of [
    ["Preferred Qualifications:\n", "5+ years of experience"],
    ["Preferred Qualifications:\n", "Minimum 5 years of experience"],
    ["Nice-to-have\r\n• Cloud familiarity\r\n", "• 5+ years of relevant experience"],
    ["加分项：\n", "5年以上经验"],
    ["【优先条件】\n熟悉云平台\n", "三年以上项目经验"],
    ["About us:\n", "10+ years of experience in the industry"],
    ["", "We have 10+ years of experience."],
    ["", "With 10+ years of experience, we serve our clients."],
    ["", "An employer with 10+ years of experience."],
    ["", "Our team has 15+ years of engineering experience."],
    ["", "我们拥有十年以上行业经验。"],
    ["", "公司有十二年以上的行业经验。"],
    ["", "我们具备十年以上的开发经验。"],
  ] as const) {
    assert.equal(listedExperienceThreshold(heading + experience), undefined, heading + experience);
    assert.equal(officialJobExcerpts(heading + experience).experience, experience);
  }
  assert.equal(listedExperienceThreshold("Preferred Qualifications:\n7+ years of experience\nRequired Qualifications:\n3+ years of experience"), 3);
  assert.equal(listedExperienceThreshold("加分项：\n五年以上开发经验\n任职要求：\n三年以上开发经验"), 3);
  assert.equal(listedExperienceThreshold("Minimum 3 years of experience.\nPreferred qualifications:\n5+ years of experience"), 3);
  assert.equal(listedExperienceThreshold("Preferred:\n5+ years of experience\nRequired:\n3+ years of experience"), 3);
  assert.equal(listedExperienceThreshold("We require 5+ years of experience in Java or C#."), 5);
  assert.equal(listedExperienceThreshold("任职要求：5年以上开发经验"), 5);
  assert.equal(listedExperienceThreshold("Required: 5+ years of experience"), 5);
});

test("do not select the first of several experience paths or competing requirements", () => {
  for (const text of [
    "Bachelor's degree and 7+ years of experience OR Master's degree and 3+ years of experience.",
    "Bachelor's degree with 7+ years of experience\nOR\nMaster's degree with 3+ years of experience",
    "学士学位且7年以上开发经验，或硕士学位且3年以上开发经验。",
    "学士 7+ OR 硕士 3+ 年开发经验",
    "A master's degree or 5+ years of experience.",
    "5+ years of experience or equivalent training.",
    "5+ years of experience\nor equivalent training.",
    "No experience required.\n5+ years of experience.",
    "5+ years of experience not mandatory.",
    "工作经验不限。五年以上工作经验。",
    "5+ years of software experience.\n3+ years of management experience.",
    "5年以上工作经验，其中2年以上团队管理经验。",
  ]) {
    assert.equal(listedExperienceThreshold(text), undefined, text);
    assert.ok(officialJobExcerpts(text).experience, text);
  }
});

test("a negated requirement is never a minimum, while alternative skills can share one", () => {
  for (const text of [
    "不要求5年以上开发经验", "不必具备5年以上开发经验", "无须具备三年以上工作经验",
    "No need for 5+ years of experience", "Does not require 5+ years of experience.", "No minimum of 5 years of experience.",
  ]) {
    assert.equal(listedExperienceThreshold(text), undefined, text);
    assert.equal(officialJobExcerpts(text).experience, text);
  }
  assert.equal(listedExperienceThreshold("Minimum 5+ years of experience in C# or Java required."), 5);
  assert.equal(listedExperienceThreshold("要求5年以上 C# 或 Java 开发经验"), 5);
});

test("read a complete Chinese numeral and never a suffix of a date or an ambiguous duration", () => {
  for (const [text, expected] of [
    ["十二年以上开发经验", 12], ["十年以上工程经验", 10], ["两年以上项目经验", 2],
    ["二十一年及以上项目经验", 21], ["三至五年工作经验", 3],
    ["二〇一二年以上开发经验", undefined], ["三四年以上项目经验", undefined],
    ["2025年以上开发经验", undefined], ["2.5年以上开发经验", undefined],
  ] as const) assert.equal(listedExperienceThreshold(text), expected, text);
  assert.equal(officialJobExcerpts("十二年以上开发经验").experience, "十二年以上开发经验");
});

test("surface the exact qualification, including alternative experience and spoken-language caveats", () => {
  const experience = "At least 3 years of professional software development experience in either front-end or back-end.";
  const language = "Proficiency in English reading and writing. Limited speaking ability is acceptable.";
  const pay = "Annual base salary range CNY 250,000 to 325,000, excluding discretionary bonus.";
  assert.deepEqual(officialJobExcerpts([experience, language, pay].join("\r\n")), { experience, language, pay });
  assert.deepEqual(officialJobExcerpts("三年以上软件开发经验。英文读写熟练。薪资 18-28K·13薪。"), {
    experience: "三年以上软件开发经验。", language: "英文读写熟练。", pay: "薪资 18-28K·13薪。",
  });
});

test("do not invent compensation or requirements from boilerplate, dates, headcount and titles", () => {
  assert.deepEqual(officialJobExcerpts("15 years since founding. 20K employees. English version below.\nContact us about the salary range.\nFounded in 2015年，专注系统开发。"), {});
  const long = "X".repeat(15000) + " 5+ years of experience with data systems " + "A".repeat(15000);
  const result = officialJobExcerpts(long);
  assert.ok(result.experience && result.experience.length < 250);
  assert.ok(long.includes(result.experience.slice(1, -1)));
});
