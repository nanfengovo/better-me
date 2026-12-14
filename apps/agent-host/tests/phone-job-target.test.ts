import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessPhoneJobTarget, canInspectPhoneJobForTarget, PHONE_REVIEW_PROCEDURE_VERSION } from "../src/phone-use/job-target.js";
import type { PhoneCollectedJob } from "../src/phone-use/types.js";

function card(title: string, jdText?: string): PhoneCollectedJob {
  return {
    id: "example", platform: "boss", platformName: "BOSS直聘", title, company: "示例公司",
    tags: [], cardText: title, jdText, capturedAt: "2026-12-09", screenshotHash: "fixture",
  };
}
const target = ".NET 全栈开发工程师";
describe("phone job target evidence", () => {
  it("rejects device work and backend-only collaboration even when OCR contains stack vocabulary", () => {
    for (const job of [
      card("设备软件工程师（C#）", "掌握 Microsoft 全栈技术、C#、WPF。负责开发运动控制接口"),
      card(".NET 后端工程师", "负责 ASP.NET API，配合前端团队进行接口联调。"),
      card(".NET 全栈工程师", "负责接口开发，不负责前端开发。"),
      card(".NET 后端工程师", "负责为 Vue 前端提供 ASP.NET Core 接口。"),
    ]) {
      assert.equal(assessPhoneJobTarget(job, target).status, "excluded");
    }
  });

  it("supports a generic title with evidence of actual duties on both sides", () => {
    const job = card("软件工程师", "独立开发 ASP.NET Core 服务。使用 Vue 3 实现 Web 前端页面。");
    assert.ok(canInspectPhoneJobForTarget(job, target));
    const result = assessPhoneJobTarget(job, target);
    assert.equal(result.status, "matched");
    assert.deepEqual(result.criteria.map(item => item.quote), [
      "独立开发 ASP.NET Core 服务", "使用 Vue 3 实现 Web 前端页面",
    ]);
    assert.equal(assessPhoneJobTarget(card("软件工程师", "独立开发 ASP.NET Core 服务。熟悉 Vue 3 前端开发优先。"), target).status, "pending");
  });

  it("uses Web duties without requiring the English word and preserves an explicit .NET Core requirement", () => {
    const webJob = card("软件工程师", "使用 ASP.NET Core 开发订单服务。负责 Vue 3 控制台页面开发。");
    assert.equal(assessPhoneJobTarget(webJob, ".NET Web 全栈工程师").status, "matched");
    assert.equal(assessPhoneJobTarget(webJob, ".NET Core 全栈").status, "matched");
    assert.equal(assessPhoneJobTarget(card("C# 全栈工程师"), ".NET Core 全栈").status, "pending");
  });

  it("keeps an explicit combined title admissible; source of its evidence is visible", () => {
    const job = card("C# 全栈工程师");
    const result = assessPhoneJobTarget(job, target);
    assert.equal(result.status, "matched");
    assert.ok(result.criteria.every(item => item.quote === job.title && item.reason.includes("标题")));
    assert.equal(assessPhoneJobTarget({ ...job, jdText: "负责开发 WPF 设备控制软件。" }, target).status, "pending");
  });

  it("does not use company or recruiter to prove stack, or Vue 2 + years to prove Vue 3", () => {
    const job = { ...card("软件工程师"), company: "ASP.NET 公司", recruiterText: "Vue 工程师 · HR",
      cardText: "ASP.NET 公司\nVue 工程师 · HR", tags: ["SQL"] };
    assert.equal(assessPhoneJobTarget(job, ".NET").status, "pending");
    const vue = { ...card("C# 全栈工程师"), tags: ["ASP.NET Core", "Vue2", "3年"] };
    assert.equal(assessPhoneJobTarget(vue, "ASP.NET Core 全栈 + Vue 3").status, "pending");
    assert.equal(assessPhoneJobTarget({ ...vue, tags: ["ASP.NET Core", "Vue3"] }, "ASP.NET Core 全栈 + Vue 3").status, "matched");
  });

  it("preserves C++ keyword identity and allows an explicitly alternative web framework", () => {
    const job = { ...card(".NET 全栈工程师"), tags: ["React"] };
    assert.equal(assessPhoneJobTarget(job, ".NET 全栈 Vue 3/React").status, "matched");
    assert.equal(assessPhoneJobTarget(card("C 软件工程师"), "C++ 工程师").status, "pending");
    assert.equal(assessPhoneJobTarget(card("C++ 工程师"), "C++ 工程师").status, "matched");
  });

  it("requires the requested Java or Node.js backend, including when a generic full-stack title or a tag matches", () => {
    const nodeJob = card("软件工程师", "使用 Node.js 实现业务 API。使用 React 开发 Web 页面。");
    const javaJob = card("软件工程师", "使用 Java 17 开发后端服务。负责 Vue 3 前端开发。");
    assert.equal(assessPhoneJobTarget(javaJob, "Java 全栈").status, "matched");
    assert.equal(assessPhoneJobTarget(nodeJob, "Node.js 全栈").status, "matched");
    assert.notEqual(assessPhoneJobTarget({ ...nodeJob, tags: ["JavaScript"] }, "Java 全栈").status, "matched");
    assert.notEqual(assessPhoneJobTarget(card("JavaScript 全栈工程师"), "Java").status, "matched");

    const frontendTools = { ...card("全栈工程师", "使用 Java 开发后端服务及 Node.js 前端构建工具。负责 React 页面开发。"), tags: ["Node.js"] };
    assert.notEqual(assessPhoneJobTarget(frontendTools, "Node.js 全栈").status, "matched");
    const mislabeled = card("Node.js 全栈工程师", "使用 Java 开发后端服务。使用 Node.js 维护前端构建脚本。");
    assert.notEqual(assessPhoneJobTarget(mislabeled, "Node.js 全栈").status, "matched");
    assert.equal(assessPhoneJobTarget(card("Node.js 全栈工程师", "使用 Node.js 维护构建脚本。"), "Node.js 全栈").status, "pending");
    assert.equal(assessPhoneJobTarget(card("Node.js 全栈工程师"), "Node.js 全栈").status, "matched");
  });

  it("checks the published monthly floor in CNY and retains both the original quote and procedure version", () => {
    const base = { ...card("C# 全栈工程师"), locationText: "上海" };
    for (const [salaryText, expected] of [
      ["25–35K·14薪", "matched"], ["20–35K", "excluded"], ["25K-35K", "matched"],
      ["30000-35000元/月", "matched"], ["2.5-3.5万/月", "matched"],
      ["20–35万/年", "pending"], ["250-350元/天", "pending"], ["USD 25-35K", "pending"],
      ["薪资面议", "pending"], ["2.5-3.5万", "pending"], ["35–25K", "pending"],
    ] as const) {
      const review = assessPhoneJobTarget({ ...base, salaryText }, undefined, undefined, 25_000);
      assert.equal(review.status, expected, salaryText);
      assert.equal(review.criteria[0]?.quote, salaryText);
      assert.equal(review.procedureVersion, PHONE_REVIEW_PROCEDURE_VERSION);
    }
    assert.equal(assessPhoneJobTarget(base, undefined, undefined, 25_000).status, "pending");
    assert.equal(assessPhoneJobTarget({ ...base, locationText: "香港", salaryText: "35-45K" }, undefined, undefined, 25_000).status, "pending");
    assert.equal(assessPhoneJobTarget({ ...base, platform: "linkedin", salaryText: "35-45K" }, undefined, undefined, 25_000).status, "pending");
    assert.equal(assessPhoneJobTarget({ ...base, platform: "linkedin", salaryText: "RMB 25-35K/月" }, undefined, undefined, 25_000).status, "matched");
  });

  it("distinguishes missing city evidence from positively different known locations", () => {
    const job = card("Java 开发工程师");
    assert.equal(assessPhoneJobTarget(job, "Java 开发工程师", "上海").status, "pending");
    assert.equal(assessPhoneJobTarget({ ...job, locationText: "深圳" }, "Java 开发工程师", "上海").status, "excluded");
    assert.equal(assessPhoneJobTarget({ ...job, locationText: "浦东新区" }, "Java 开发工程师", "上海").status, "matched");
    assert.equal(assessPhoneJobTarget(job).status, "matched");
  });

  it("rules out a low domestic monthly range even when the location footer was clipped", () => {
    const example = card("C# 工程师");
    for (const platform of ["boss", "51job", "liepin", "zhaopin"] as const) {
      for (const salaryText of ["15-18K", "15-30K", "15-30K·14薪", "20-25K•13薪", "2-3万元/月", "月薪 20000-30000元"]) {
        const review = assessPhoneJobTarget({ ...example, platform, salaryText }, "C#", "上海", 25_000);
        assert.equal(review.status, "excluded", platform + salaryText);
        assert.equal(review.criteria.at(-2)?.status, "pending");
        assert.equal(review.criteria.at(-1)?.status, "excluded");
        assert.equal(review.criteria.at(-1)?.quote, salaryText);
      }
    }
    const enough = assessPhoneJobTarget({ ...example, salaryText: "35-45K" }, "C#", "上海", 25_000);
    assert.equal(enough.status, "pending");
    assert.equal(enough.criteria.at(-1)?.status, "pending");
  });

  it("keeps ambiguous pay, conflicting currencies and non-mainland cards out of inferred monthly exclusions", () => {
    const example = { ...card("C# 开发工程师"), salaryText: "15–30K" };
    for (const patch of [
      { platform: "linkedin" as const }, { locationText: "香港" }, { locationText: "澳门" },
      { locationText: "台北" }, { locationText: "Tokyo" }, { locationText: "新加坡" },
      { title: "驻外 C# 开发工程师" }, { title: "C# 工程师 (Hong Kong)" },
      { salaryText: "15-30K/年" }, { salaryText: "200-500元/天" }, { salaryText: "USD 15-30K" },
      { salaryText: "薪资面议" }, { salaryText: "20-30万" }, { salaryText: "20K" },
      { salaryText: "25-10K" }, { cardText: "15-30K 港币" }, { cardText: "年薪 15-30K" },
    ]) {
      assert.equal(assessPhoneJobTarget({ ...example, ...patch }, undefined, undefined, 25_000).status,
        "pending", JSON.stringify(patch));
    }
  });

  it("recognizes the domestic city after a recruiter label in a combined OCR footer", () => {
    for (const [locationText, salaryText] of [
      ["示例甲•人力资源专员 上海 闵行区 莘庄", "20-25K•13薪"],
      ["示例乙．HRBP 上海 闵行区 虹桥", "15-30K"],
      ["示例丙 · 招聘经理 北京 朝阳区", "16-25K"],
    ]) {
      const review = assessPhoneJobTarget({ ...card("C# 开发"), locationText, salaryText }, "C#", undefined, 25000);
      assert.equal(review.criteria.at(-1)?.status, "excluded", locationText);
    }
    const abroad = { ...card("C# 开发"), locationText: "上海招聘部 HRBP 香港", salaryText: "15-30K" };
    assert.equal(assessPhoneJobTarget(abroad, undefined, undefined, 25000).status, "pending");
  });
});
