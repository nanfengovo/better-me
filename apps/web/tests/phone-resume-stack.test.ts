import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProjectedResume } from "@better-me/core";
import { initialPhoneSearchQuery, PhoneSearchStackSchema, supportsPhoneSearchStack } from "@better-me/agent-contracts";
import { compatiblePhoneStack, derivePhoneResumeStack, rankPhoneJobsForResume } from "../src/lib/phone-resume-stack";

type Experience = ProjectedResume["experiences"][number];

function experience(text: string, techStack: string[] = []): Experience {
  return {
    id: "experience-1", type: "work", org: "示例公司", title: "工程师", start: "2024-01", end: null, techStack,
    claims: [{ id: "claim-1", kind: "achievement", text, tags: [] }],
  };
}
function infer(...experiences: Experience[]) {
  return derivePhoneResumeStack({ experiences }, "synthetic-resume", "合成简历");
}

describe("résumé stack for phone search", () => {
  it("prefers .NET + Vue 3 from responsibilities; only fixed public search labels leave the résumé", () => {
    const source = "在保密示例项目中开发 ASP.NET Core API，负责 Vue 3 管理端页面。";
    const resume = infer(experience(source));
    const stack = compatiblePhoneStack(resume, ".NET 全栈开发工程师");
    assert.deepEqual(stack, { backend: "ASP.NET Core", frontend: "Vue 3" });
    assert.ok(resume?.options[0]?.source.includes("保密示例项目"));
    assert.equal(initialPhoneSearchQuery(".NET 全栈开发工程师", stack), "ASP.NET Core Vue 3 全栈");
    assert.equal(PhoneSearchStackSchema.safeParse({ ...stack, source }).success, false);
    assert.deepEqual(compatiblePhoneStack(resume, ".NET Web 全栈工程师"), stack);
    assert.equal(compatiblePhoneStack(resume, "高级 .NET 全栈工程师"), undefined);
    assert.equal(compatiblePhoneStack(resume, "Java 全栈"), undefined);
    assert.equal(compatiblePhoneStack(resume, ".NET React 全栈"), undefined);
    assert.equal(compatiblePhoneStack(resume, ".NET 全栈 Vue 2"), undefined);
    assert.equal(compatiblePhoneStack(resume, ".NET 8 全栈"), undefined);
  });

  it("keeps .NET Core distinct from an observed ASP.NET Core web stack", () => {
    const resume = infer(experience("负责 .NET Core 服务开发与 React 页面实现"));
    const stack = compatiblePhoneStack(resume, ".NET Core 全栈");
    assert.deepEqual(stack, { backend: ".NET Core", frontend: "React" });
    assert.equal(compatiblePhoneStack(resume, "ASP.NET Core 全栈"), undefined);
    assert.equal(supportsPhoneSearchStack(".NET Core 全栈", { backend: ".NET", frontend: "Vue" }), false);
  });

  it("avoids filling in a stack across projects, education or indirect-only experience", () => {
    assert.equal(infer(experience("负责 ASP.NET Core 服务开发"), experience("负责 Vue 3 管理端开发")), undefined);
    assert.equal(infer({ ...experience("负责 ASP.NET Core 服务与 React 页面开发"), type: "education" }), undefined);
    assert.equal(infer(experience("负责 ASP.NET Core 接口开发；配合 React 团队联调", ["ASP.NET Core", "React"])), undefined);
    assert.equal(infer(experience("使用 Node.js、npm 和 Vite 打包 Vue 3 页面")), undefined);
    assert.deepEqual(compatiblePhoneStack(infer(experience("维护 ASP.NET Core API 与 Node.js 打包脚本，开发 Vue 3 页面")), "全栈"),
      { backend: "ASP.NET Core", frontend: "Vue 3" });
    assert.equal(infer(experience("负责 React Native App 与 ASP.NET Core API 开发")), undefined);
  });

  it("handles Java and server-side Node.js and leaves equal competing directions unchosen", () => {
    const java = experience("维护 Spring Boot 服务与 Vue 3 客户端页面");
    const node = experience("开发 Node.js 后端 API 与 React 页面");
    const resume = infer(java, node);
    assert.equal(compatiblePhoneStack(resume, "全栈"), undefined);
    assert.deepEqual(compatiblePhoneStack(resume, "Java 全栈"), { backend: "Java", frontend: "Vue 3" });
    assert.deepEqual(compatiblePhoneStack(resume, "Node.js 全栈"), { backend: "Node.js", frontend: "React" });
    assert.equal(infer(experience("维护 ASP.NET Core 后端、React 和 Vue 3 页面")), undefined);
    assert.equal(compatiblePhoneStack(undefined, "全栈"), undefined);
    assert.equal(initialPhoneSearchQuery("Python 全栈", { backend: "Java", frontend: "React" }), "Python 全栈");
  });

  it("sorts existing candidates stably without filtering, mutating or leaking résumé evidence", () => {
    const job = (title: string, body: string) => ({ title, tags: [], cardText: body });
    const jobs = [job("A", "ASP.NET Core React"), job("B", "ASP.NET Core Vue 3"), job("C", "ASP.NET Core React")];
    const ranked = rankPhoneJobsForResume(jobs, { backend: "ASP.NET Core", frontend: "Vue 3" });
    assert.deepEqual(ranked.map(row => row.title), ["B", "A", "C"]);
    assert.deepEqual(jobs.map(row => row.title), ["A", "B", "C"]);
    assert.equal(rankPhoneJobsForResume(jobs), jobs);
  });
});
