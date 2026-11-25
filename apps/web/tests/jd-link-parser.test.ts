import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanPlatformTitle,
  parseJobTextHeuristics,
  extractAndParseJobLink,
  applyJdMetadata,
} from "../src/lib/jd-link-parser";
import {completeMetadataText,metadataResult} from "../../agent-host/tests/fixtures/jd-intake";

test("rule intake retains full exact source, never dispatches a model and metadata unknowns remain empty",async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("plain text must not invoke a provider or browser");};
  try{
    const parsed=await extractAndParseJobLink(completeMetadataText,{signal:new AbortController().signal});
    assert.equal(calls,0);assert.equal(parsed.sourceText,completeMetadataText);assert.ok(parsed.sourceText.length>3000);
    const refined=applyJdMetadata(parsed,metadataResult(completeMetadataText));assert.equal(refined.title,"合成接口测试工程师");assert.equal(refined.sourceText,completeMetadataText);
    const unknown=applyJdMetadata(parsed,{kind:"metadata",fields:{title:null,company:null,salary:null,location:null}});assert.equal(unknown.title,"");assert.equal(unknown.company,"");assert.equal(unknown.salary,"");assert.equal(unknown.location,"");
  }finally{globalThis.fetch=original;}
});

test("browser login and verification errors stay actionable without a second browser or a pasted share summary", async t => {
  for (const code of ["login_required", "verification_required", "job_mismatch"] as const) {
    const fetch = t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL) => Response.json({
      error: "请核对原职位", failure: { code, stage: "page", message: "请核对原职位" },
    }, { status: 422 }));
    try {
      await assert.rejects(extractAndParseJobLink(
        "分享合成职位摘要，查看原岗位 https://www.zhipin.com/job_detail/synthetic.html",
        { signal: new AbortController().signal, mode: "browser" },
      ), { failure: { code, stage: "page", message: "请核对原职位" } });
      assert.equal(fetch.mock.callCount(), 1);
      assert.equal(fetch.mock.calls[0]?.arguments[0], "/api/jd/extract");
    } finally { fetch.mock.restore(); }
  }
});

test("cleanPlatformTitle strips platform suffixes and extracts delimiters", () => {
  const cases = [
    {
      input: "资深前端架构师_阿里巴巴招聘-BOSS直聘",
      expectedTitle: "资深前端架构师",
      expectedCompany: "阿里巴巴",
    },
    {
      input: "【北京】高级算法专家_字节跳动招聘_猎聘",
      expectedTitle: "高级算法专家",
      expectedCompany: "字节跳动",
      expectedLocation: "北京",
    },
    {
      input: "全栈工程师 - 腾讯科技 - 51JOB",
      expectedTitle: "全栈工程师",
      expectedCompany: "腾讯科技",
    },
    {
      input: "【某知名外资企业】招聘 技术总监",
      expectedTitle: "技术总监",
      expectedCompany: "某知名外资企业",
    },
  ];

  for (const c of cases) {
    const res = cleanPlatformTitle(c.input);
    assert.equal(res.title, c.expectedTitle);
    if (c.expectedCompany) {
      assert.equal(res.company, c.expectedCompany);
    }
    if (c.expectedLocation) {
      assert.equal(res.location, c.expectedLocation);
    }
  }
});

test("parseJobTextHeuristics extracts title, company, salary, location from structured text", () => {
  const sampleText = `资深前端开发专家

某互联网高科技集团

薪资范围：35k-50k · 16薪
工作地点：上海 · 浦东新区

岗位职责：
1. 负责微前端平台搭建与核心框架研发；
2. 优化首屏加载与性能指标。

任职要求：
1. 本科以上，5年以上相关经验；
2. 熟练掌握 React、TypeScript。`;

  const res = parseJobTextHeuristics(
    "",
    sampleText,
    {
      kind: "link",
      observedAt: new Date().toISOString(),
      url: "https://www.zhipin.com/job_detail/123.html",
      platform: "BOSS直聘",
    }
  );

  assert.equal(res.title, "资深前端开发专家");
  assert.equal(res.company, "某互联网高科技集团");
  assert.equal(res.salary, "35k-50k · 16薪");
  assert.ok(res.location.includes("上海"));
  assert.ok(res.description.includes("微前端"));
  assert.equal(res.sourcePlatform, "BOSS直聘");
});

test("parseJobTextHeuristics extracts from mobile share text", () => {
  const shareText = `【杭州·架构师】某头部电商科技公司诚聘全栈架构师！40k-60k·16薪，负责核心交易中台建设：https://www.zhipin.com/job_detail/abc.html`;

  const res = parseJobTextHeuristics(
    shareText,
    shareText,
    null
  );

  assert.ok(res.company.includes("电商科技公司") || res.company.includes("头部"));
  assert.ok(res.salary.includes("40k-60k"));
  assert.ok(res.location.includes("杭州"));
});

test("extractAndParseJobLink parses fallback share text without calling remote service if plain text", async () => {
  const shareText = `【北京】资深工程经理 某智能硬件科技有限公司
薪资：50k-70k · 14薪
工作地点：北京海淀区
岗位职责：主导机器人嵌入式研发`;

  const res = await extractAndParseJobLink(shareText, {
    signal: new AbortController().signal,
  });

  assert.equal(res.title, "资深工程经理");
  assert.ok(res.company.includes("智能硬件科技有限公司"));
  assert.ok(res.salary.includes("50k-70k"));
  assert.ok(res.location.includes("北京"));
});
