import assert from "node:assert/strict";
import test from "node:test";
import {
  decomposeJdText,
  alignJdWithResume,
  addsUnsupportedJobTool,
  DecomposedJdSchema,
  JdEvidenceAlignmentReportSchema,
} from "../dist/index.js";

test("local JD keyword alignment never manufactures ownership, production results or mechanism depth",()=>{
  for(const text of ["为设备告警接口编写输入校验，并补充自动化回归测试。","参与 C# .NET 接口测试","参与 C# .NET 接口测试。"]){
    const resume={locale:"zh",templateId:"zh-classic",profile:{displayName:"合成",links:[],targetRoles:[],traits:[]},experiences:[{id:"e",type:"work",org:"合成设备部",title:"软件工程师",start:"2025-01",end:null,techStack:["C#",".NET"],claims:[{id:"c",kind:"action",text,tags:[]}]}]};
    const result=alignJdWithResume(decomposeJdText("岗位要求\n了解 C# 与 .NET 接口测试。\n能核对测试环境行为。"),resume);
    assert.ok(result.alignments.some(item=>item.status!=="gap"));
    for(const item of result.alignments){
      if(item.suggestedText)assert.equal(item.suggestedText,item.currentResumeText,"deterministic keyword retrieval is not permission to rewrite a fact");
      assert.doesNotMatch(item.rationale,/充分对应的实践证明/);
    }
  }
});

test("interview topics do not infer a candidate diploma, years, delivery record or mandatory numeric results",()=>{
  const jd=decomposeJdText("任职要求\n本科及以上学历。\n具备设备日志分析能力，并能解释本人负责的验证过程及未覆盖范围。"),result=alignJdWithResume(jd,sampleResume);
  assert.ok(result.interviewDefenses.some(item=>item.category==="education_gap"));
  const text=JSON.stringify(result.interviewDefenses);
  assert.doesNotMatch(text,/你的履历为大专|3 年|独立交付多款|零致命故障|明确承认大专|可验证的量化上线成效/);
  for(const defense of result.interviewDefenses.filter(item=>item.category==="education_gap"))assert.match(defense.question,/请先说明你已确认的学历/);
  const source=[...jd.responsibilities,...jd.hardRequirements].find(item=>item.originalQuote.includes("设备日志"));assert.ok(source);
  assert.ok(result.interviewDefenses.some(item=>item.question.includes(source.originalQuote)),"full requirement quote must survive the interview handoff");
});

const sampleJdText = `
【岗位职责】
1. 负责核心业务分布式后端服务的架构设计与核心研发。
2. 负责高并发消息队列（Kafka/RabbitMQ）与 Redis 缓存架构优化，保障 99.99% 高可用。
3. 配合团队解决生产环境性能瓶颈与疑难崩溃故障。

【任职要求】
1. 本科及以上学历，计算机相关专业，5年及以上 C# / .NET 开发经验。
2. 熟练掌握 ASP.NET Core、微服务架构以及 RESTful / gRPC 接口开发。
3. 熟悉 MySQL / PostgreSQL 数据库设计与 SQL 性能调优。
4. 深入理解 Kubernetes 与云原生容器化部署运维。

【加分项】
1. 有开源项目贡献经历者优先。
2. 熟悉 Go 语言或 Rust 语言者优先。

【工作地点】
上海市浦东新区张江高科技园区
`;

const sampleResume = {
  locale: "zh",
  templateId: "zh-classic",
  profile: { displayName: "张测试", links: [], targetRoles: ["高级后端工程师"], traits: [] },
  experiences: [
    {
      id: "exp-1",
      type: "work",
      org: "某知名互联网科技",
      title: "资深后端开发工程师",
      start: "2021-03",
      end: null,
      techStack: ["C#", ".NET", "Redis", "Kafka", "MySQL"],
      claims: [
        {
          id: "claim-1",
          kind: "action",
          text: "主导分布式消息推送中台研发，基于 Kafka 与 Redis 缓存重构消息流转机制，支撑日常 QPS 8000+，峰值延迟下降 45%。",
          tags: ["architecture", "performance"],
        },
        {
          id: "claim-2",
          kind: "action",
          text: "负责核心服务基于 ASP.NET Core 的微服务微重构，编写 gRPC 内部调用链路与 MySQL 读写分离方案。",
          tags: ["backend"],
        },
      ],
    },
  ],
};

test("inline and multiline bilingual section bodies cite exact spans in the original JD", () => {
  for (const [group, title, quote] of [
    ["hardRequirements", "岗位要求", "熟悉 PostgreSQL"],
    ["hardRequirements", "Qualifications", "Design database schemas"],
    ["responsibilities", "Responsibilities", "Maintain core services"],
    ["preferredQualifications", "Preferred Qualifications", "Write clear reviews"],
    ["constraints", "工作地点", "北京"],
  ]) {
    for (const header of [title, `【${title}】`, `[${title}]`]) {
      for (const separator of [": ", "：　", ":\r\n    ", "\n"]) {
        const text = `📌 Example\r\n   ${header}${separator}${quote}  `;
        const result = decomposeJdText(text)[group].filter(item => item.originalQuote === quote);
        assert.equal(result.length, 1, text);
        const [item] = result;
        const start = text.indexOf(quote);
        assert.equal(item.parserVersion, 2);
        assert.equal(item.summary, quote);
        assert.deepEqual(item.sourceSpan, { start, end: start + quote.length, line: text.slice(0, start).split("\n").length });
      }
    }
  }
});

test("newly recognized items preserve positional IDs for all earlier bindings, including duplicate quotes", () => {
  const text = "任职要求：熟悉 PostgreSQL\nC#\n熟悉 PostgreSQL\n熟悉 PostgreSQL\nResponsibilities: Review changes\nReview changes\nPreferred: Write tests\nWrite tests";
  const parsed = decomposeJdText(text);
  const required = parsed.hardRequirements;
  assert.deepEqual(required.slice(2).map(item => [item.id, item.originalQuote]), [
    ["req-1", "熟悉 PostgreSQL"], ["req-2", "熟悉 PostgreSQL"],
  ]);
  assert.equal(parsed.responsibilities[1].id, "resp-1");
  assert.equal(parsed.preferredQualifications[1].id, "pref-1");
  const items = [...required, ...parsed.responsibilities, ...parsed.preferredQualifications];
  assert.equal(new Set(items.map(item => item.id)).size, items.length);
  for (const item of items) assert.equal(text.slice(item.sourceSpan.start, item.sourceSpan.end), item.originalQuote);
  const { parserVersion, sourceSpan, ...old } = required[2];
  assert.doesNotThrow(() => DecomposedJdSchema.parse({ rawText: text, hardRequirements: [old] }));
});

test("decomposeJdText correctly separates sections and preserves exact quotes", () => {
  const decomposed = decomposeJdText(sampleJdText, {
    title: "资深 .NET 后端开发",
    company: "未来科技",
    location: "上海",
  });

  // Check Schema validity
  assert.doesNotThrow(() => DecomposedJdSchema.parse(decomposed));

  assert.equal(decomposed.title, "资深 .NET 后端开发");
  assert.equal(decomposed.company, "未来科技");

  // Check Responsibilities
  assert.equal(decomposed.responsibilities.length, 3);
  assert.equal(
    decomposed.responsibilities[1].originalQuote,
    "2. 负责高并发消息队列（Kafka/RabbitMQ）与 Redis 缓存架构优化，保障 99.99% 高可用。"
  );
  assert.ok(decomposed.responsibilities[1].keywords.includes("Kafka"));
  assert.ok(decomposed.responsibilities[1].keywords.includes("Redis"));
  assert.equal(decomposed.responsibilities[1].section, "responsibility");

  // Check Hard Requirements
  assert.equal(decomposed.hardRequirements.length, 4);
  assert.ok(
    decomposed.hardRequirements.some((r) => r.originalQuote.includes("C# / .NET 开发经验"))
  );
  assert.ok(
    decomposed.hardRequirements.some((r) => r.keywords.includes("Kubernetes"))
  );

  // Check Preferences
  assert.equal(decomposed.preferredQualifications.length, 2);
  assert.ok(
    decomposed.preferredQualifications.some((p) => p.keywords.includes("Go") || p.keywords.includes("Rust"))
  );

  // Check Constraints
  assert.equal(decomposed.constraints.length, 1);
  assert.ok(decomposed.constraints[0].originalQuote.includes("上海市浦东新区"));

  // Check global detected tech stack
  assert.ok(decomposed.detectedTechStack.includes("C#"));
  assert.ok(decomposed.detectedTechStack.includes(".NET"));
  assert.ok(decomposed.detectedTechStack.includes("Kafka"));
  assert.ok(decomposed.detectedTechStack.includes("Redis"));
  assert.ok(decomposed.detectedTechStack.includes("Kubernetes"));
});

test("alignJdWithResume accurately matches evidence and detects gaps without fabricating", () => {
  const decomposed = decomposeJdText(sampleJdText, { title: "资深工程师" });
  const alignment = alignJdWithResume(decomposed, sampleResume);

  // Check Schema validity
  assert.doesNotThrow(() => JdEvidenceAlignmentReportSchema.parse(alignment));

  // Should have verified match for Kafka + Redis
  const verifiedItems = alignment.alignments.filter((a) => a.status === "verified_match");
  assert.ok(verifiedItems.length >= 1, "Should have at least 1 verified match");
  const kafkaMatch = verifiedItems.find((v) => v.jdItem.keywords.includes("Kafka"));
  assert.ok(kafkaMatch, "Kafka/Redis responsibility should be verified");
  assert.equal(kafkaMatch.matchedClaimId, "claim-1");
  assert.ok(kafkaMatch.currentResumeText.includes("QPS 8000+"));

  // Should have weak expression for C# / .NET / MySQL where claim has no metrics or needs focus
  const weakItems = alignment.alignments.filter((a) => a.status === "weak_expression");
  assert.ok(weakItems.length >= 1, "Should have at least 1 weak expression");

  // Should have gap for Kubernetes (not in resume)
  const gapItems = alignment.alignments.filter((a) => a.status === "gap");
  const k8sGap = gapItems.find((g) => g.jdItem.keywords.includes("Kubernetes"));
  assert.ok(k8sGap, "Kubernetes requirement should be flagged as gap");
  assert.match(k8sGap.rationale, /防编造原则/);

  // Metrics check
  assert.ok(alignment.metrics.matchScore > 0 && alignment.metrics.matchScore <= 100);
  assert.equal(
    alignment.metrics.verifiedCount + alignment.metrics.weakCount + alignment.metrics.gapCount,
    alignment.alignments.length
  );

  // Defense questions generated
  assert.ok(alignment.defenseQuestions.length > 0);
});


test("inline sections from a copied JD retain separate raw clauses and the old following ID", () => {
  const raw = " 岗位职责：交付库存接口；岗位要求：独立设计数据库。加分项：PostgreSQL\r\n分析失败路径";
  const result = decomposeJdText(raw);
  assert.deepEqual(result.responsibilities.map(item => item.originalQuote), ["交付库存接口", "分析失败路径"]);
  assert.deepEqual(result.hardRequirements.map(item => item.originalQuote), ["独立设计数据库"]);
  assert.deepEqual(result.preferredQualifications.map(item => item.originalQuote), ["PostgreSQL"]);
  assert.equal(result.responsibilities[1].id, "resp-1");
  for (const item of [...result.responsibilities, ...result.hardRequirements, ...result.preferredQualifications]) {
    assert.equal(raw.slice(item.sourceSpan.start, item.sourceSpan.end), item.originalQuote);
  }
});

test("degree thresholds distinguish lower, sufficient and unfinished or ambiguous education", () => {
  for (const [degree, requirement, expected] of [
    ["高中", "本科及以上学历", "gap"], ["本科", "硕士及以上学历", "gap"],
    ["硕士", "本科及以上学历", "verified_match"], ["硕士在读", "硕士及以上学历", "weak_expression"],
    ["本科", "本科及以上学历，软件工程相关专业", "weak_expression"],
  ]) {
    const jd = decomposeJdText("岗位要求\n" + requirement);
    const report = alignJdWithResume(jd, {...sampleResume, educationSummary:degree});
    assert.equal(report.alignments[0].status, expected, degree + requirement);
  }
});

test("an education requirement without education evidence cannot match a project claim", () => {
  const requirement = "本科及以上学历，熟悉现场调试、故障、异常和调度。";
  const jd = decomposeJdText(`岗位要求\n${requirement}`);
  assert.equal(jd.hardRequirements[0].category, "education");
  const resume = {
    ...sampleResume,
    experiences: [{
      ...sampleResume.experiences[0],
      type: "project",
      claims: [{
        ...sampleResume.experiences[0].claims[0],
        text: "参与现场调试，记录故障、异常和调度过程。",
      }],
    }],
  };

  for (const educationSummary of [undefined, "   "]) {
    const report = alignJdWithResume(jd, { ...resume, educationSummary });
    assert.equal(report.alignments[0].status, "gap");
    assert.equal(report.alignments[0].matchedClaimId, undefined);
    assert.equal(report.alignments[0].matchedExperienceId, undefined);
    assert.match(report.alignments[0].rationale, /未提供教育信息/);
    assert.equal(report.metrics.verifiedCount, 0);
  }

  const degreeOnly = decomposeJdText("岗位要求\n本科及以上学历。");
  const legacy = alignJdWithResume(degreeOnly, {
    ...resume,
    educationSummary: "   ",
    profile: { ...resume.profile, education: "硕士" },
  });
  assert.equal(legacy.alignments[0].status, "verified_match");
});

test("alignJdWithResume respects ASCII token boundaries while keeping CJK substring and symbol tech matching intact", () => {
  const jd = decomposeJdText([
    "任职要求",
    "1. 熟悉 Java 后端开发。",
    "2. 精通 Go 语言并发编程。",
    "3. 熟悉 CAN 总线工业通讯协议。",
    "4. 熟悉 C# 与 C++ 及微服务架构。",
  ].join("\n"));

  const falsePositiveResume = {
    locale: "en",
    templateId: "en-ats",
    skills: ["JavaScript"],
    profile: { displayName: "Alex", links: [], targetRoles: [], traits: [] },
    experiences: [{
      id: "exp-fp",
      type: "work",
      org: "Web Corp",
      title: "Frontend Engineer",
      start: "2023-01",
      end: null,
      techStack: ["JavaScript", "MongoDB", "Django"],
      claims: [{
        id: "claim-fp",
        kind: "action",
        text: "Built JavaScript widgets for Google Workspace; good candidates can scan 100% of pages.",
        tags: [],
      }],
    }],
  };

  const falseReport = alignJdWithResume(jd, falsePositiveResume);
  assert.deepEqual(
    falseReport.alignments.map((item) => item.status),
    ["gap", "gap", "gap", "gap"],
    "Java/Go/CAN/C#/C++ must not match JavaScript, Google/good/MongoDB/Django, or lowercase English can/scan",
  );

  const truePositiveResume = {
    locale: "zh",
    templateId: "zh-classic",
    skills: ["Java", "Go", "CAN", "C#", "C++"],
    profile: { displayName: "李工", links: [], targetRoles: [], traits: [] },
    experiences: [{
      id: "exp-tp",
      type: "work",
      org: "智造科技",
      title: "系统工程师",
      start: "2022-01",
      end: null,
      techStack: ["Java", "Go", "CAN", "C#", "C++"],
      claims: [{
        id: "claim-tp",
        kind: "action",
        text: "使用 Java 与 Go 重构微服务网关，并通过 C#/C++ 对接底层 CAN 总线设备，延迟下降 40%。",
        tags: [],
      }],
    }],
  };

  const trueReport = alignJdWithResume(jd, truePositiveResume);
  assert.ok(trueReport.alignments.every((item) => item.status === "verified_match"));
});

test("degree, seniority and technical labels carry literal hard requirements without displacing old IDs", () => {
  const raw = "学历要求：本科及以上\r\n经验要求：5 年以上 C# 经验\r\n技术要求：熟悉 Redis 和 Kafka\r\n任职要求\r\n核对接口文档\r\n工作地点：苏州";
  const parsed = decomposeJdText(raw);
  assert.deepEqual(parsed.hardRequirements.map(row => row.originalQuote), ["本科及以上", "5 年以上 C# 经验", "熟悉 Redis 和 Kafka", "核对接口文档"]);
  assert.equal(parsed.hardRequirements.at(-1).id, "req-1");
  assert.deepEqual(parsed.constraints.map(row => row.originalQuote), ["苏州"]);
  for (const row of parsed.hardRequirements) assert.equal(raw.slice(row.sourceSpan.start, row.sourceSpan.end), row.originalQuote);
  const multiline = decomposeJdText("学历要求\n本科及以上\n经验要求\n至少五年软件开发经验\n技术要求\n熟悉 Redis 和 Kafka\n工作地点\n苏州市高新区");
  assert.deepEqual(multiline.hardRequirements.map(row => row.id), ["constr-1", "constr-2", "constr-3"]);
  assert.equal(multiline.constraints[0].id, "constr-4");
  assert.equal(multiline.hardRequirements[1].category, "experience");
});

test("a leading role heading is not candidate evidence or a required item", () => {
  const title = "软件工程师（仓储系统方向）";
  const jd = decomposeJdText(title + "\n岗位职责\n处理消息重复投递。\n任职要求\n熟悉 PostgreSQL。");
  assert.equal(jd.title, title);
  assert.deepEqual(jd.hardRequirements.map(row => [row.originalQuote, row.id]), [["熟悉 PostgreSQL。", "req-2"]]);
  for (const line of ["至少5年 C# 开发经验", "曾任软件工程师", "必须是高级工程师", "熟悉 PostgreSQL", "软件工程师（5 年以上）"]) {
    const parsed = decomposeJdText(line + "\n岗位职责\n维护消息接口。");
    assert.equal(parsed.hardRequirements[0].originalQuote, line);
  }
});

function isolatedResume(text, skills = [], educationSummary = "大专") {
  return {
    ...sampleResume, skills, educationSummary,
    experiences: [{
      ...sampleResume.experiences[0], start: "2025-01", end: "2025-02", title: "实习生", techStack: skills,
      claims: [{ id: "short", kind: "action", text, tags: [] }],
    }],
  };
}

test("a combined degree and tenure threshold cannot be satisfied by quantified text or skill tags", () => {
  const text = "本科及以上，至少5年 C# .NET Redis Kafka 开发经验";
  const jd = decomposeJdText("任职要求：" + text);
  const resume = isolatedResume("为客户整理了 12 个接口用例。", ["C#", ".NET", "Redis", "Kafka"]);
  const report = alignJdWithResume(jd, resume);
  assert.equal(report.metrics.gapCount, 1);
  assert.equal(report.metrics.matchScore, 0);
  assert.equal(report.alignments[0].matchedClaimId, undefined);
  assert.match(report.alignments[0].rationale, /学历/);
  assert.ok(report.interviewDefenses.some(row => row.category === "education_gap" && row.question.includes(text)));
  const sufficient = alignJdWithResume(jd, { ...resume, educationSummary: "本科" });
  assert.notEqual(sufficient.alignments[0].status, "verified_match");
  assert.match(sufficient.alignments[0].rationale, /年限/);
});

test("tenure requires an explicit check even with a quantified matching claim", () => {
  const resume = isolatedResume("使用 C# 和 Redis 排查了 12 个接口故障。");
  for (const line of ["至少5年 C# 和 Redis 经验", "三年以上 C# 和 Redis 开发经验", "5+ years of C# and Redis", "3 至 5 年 C# 和 Redis 经验"]) {
    const report = alignJdWithResume(decomposeJdText("经验要求：" + line), resume);
    assert.notEqual(report.alignments[0].status, "verified_match");
    assert.match(report.alignments[0].rationale, /年限/);
    assert.ok(report.interviewDefenses.some(item => item.category === "experience_gap" && item.question.includes(line)));
  }
});

test("tags alone never attribute unrelated achievements and missing technologies remain visible", () => {
  const jd = decomposeJdText("技术要求：熟悉 Redis 和 Kafka");
  const resume = isolatedResume("整理了 12 个接口用例。", ["Redis", "Kafka"]);
  const hint = alignJdWithResume(jd, resume).alignments[0];
  assert.equal(hint.status, "weak_expression");
  assert.equal(hint.matchedClaimId, undefined);
  assert.equal(hint.currentResumeText, undefined);
  assert.match(hint.rationale, /技能|标签/);
  const partial = alignJdWithResume(jd, isolatedResume("负责 Redis 缓存，排查 12 个故障。", ["Kafka"])).alignments[0];
  assert.equal(partial.status, "weak_expression");
  assert.match(partial.rationale, /Kafka/);
  const missing = alignJdWithResume(jd, isolatedResume("编写自动化测试。")).alignments[0];
  assert.equal(missing.status, "gap");
  const related = alignJdWithResume(jd, isolatedResume("使用 Redis 和 Kafka 记录重复投递并排查失败任务。")).alignments[0];
  assert.equal(related.status, "verified_match");
});

test("technical heading variants preserve literal data and legacy positions", () => {
  const raw = "【技术要求】\n熟悉 Kafka。\n1. 技术要求：了解 PostgreSQL。\n熟悉 Redis。";
  const parsed = decomposeJdText(raw);
  assert.deepEqual(parsed.hardRequirements.map(item => item.originalQuote), ["熟悉 Kafka。", "了解 PostgreSQL。", "熟悉 Redis。"]);
  assert.deepEqual(parsed.hardRequirements.map(item => item.id), ["req-2", "req-at-" + raw.indexOf("了解"), "req-3"]);
  const inline = decomposeJdText("【技术要求】熟悉 Redis。\n熟悉 Kafka。");
  assert.equal(inline.hardRequirements[0].originalQuote, "熟悉 Redis。");
  assert.equal(inline.hardRequirements[1].id, "req-2");
});

test("denials, study plans and test environments are not proof of production experience", () => {
  for (const [jd, claim] of [
    ["熟悉 Redis 和 Kafka。", "仅做过 Redis 开发，未使用过 Kafka。"],
    ["熟悉 Redis 和 Kafka。", "下季度计划学习 Redis 和 Kafka。"],
    ["熟悉 Redis 和 Kafka。", "熟悉 Redis，不熟悉 Kafka。"],
    ["具备 Kubernetes 生产集群运维经验。", "在开发环境为 Kubernetes 编写了12个用例。"],
    ["具备 Kubernetes 生产集群运维经验。", "在预生产环境为 Kubernetes 编写了12个用例。"],
  ]) {
    const item = alignJdWithResume(decomposeJdText(jd), isolatedResume(claim)).alignments[0];
    assert.equal(item.status, "weak_expression", claim);
    assert.match(item.rationale, /核对|核实/);
  }
  const real = alignJdWithResume(decomposeJdText("具备 Kubernetes 生产集群运维经验。"), isolatedResume("负责 Kubernetes 生产集群运维，完成12次扩容。"));
  assert.equal(real.alignments[0].status, "verified_match");
});

test("technology rewrites need positive evidence in the cited clause, not a denial or future plan", () => {
  const target = "使用 Kafka 维护订单接口。";
  for (const source of [
    "未使用 Kafka，仅维护原有订单接口。",
    "Kafka 未使用，维护订单接口。",
    "没有 Kafka 经验。",
    "未在生产环境中使用 Kafka。",
    "下一步计划将 Kafka 引入消息模块。",
    "Kafka 计划中。",
    "计划接入 Kafka，已完成订单接口。",
    "Kafka 尚在评估，未接入。",
    "目前仅学习 Kafka，维护订单接口。",
    "使用 Redis，尚未实际使用 Kafka。",
    "We did not use Kafka. Maintained the order API.",
    "Kafka is planned for the next release.",
  ]) {
    assert.equal(addsUnsupportedJobTool(target, [source]), true, source);
    assert.equal(addsUnsupportedJobTool(source, [source]), false, "unchanged source " + source);
  }
  assert.equal(addsUnsupportedJobTool("未使用 Kafka，维护订单接口。", ["未使用 Kafka，仅维护原有订单接口。"]), false);
  assert.equal(addsUnsupportedJobTool("使用 Redis 维护订单接口。", ["使用 Redis，尚未使用 Kafka。"]), false);
  assert.equal(addsUnsupportedJobTool(target, ["未使用 Kafka。", "后来使用 Kafka 维护订单接口。"]), false);
  assert.equal(addsUnsupportedJobTool("使用 Redis 保存排产计划。", ["基于 Redis 缓存排产计划。"]), false);
  assert.equal(addsUnsupportedJobTool("维护 .NET 订单接口。", ["从未使用 .NET。"]), true);
});

test("alias pairs preserve equivalent tools without lifting negative evidence or matching substrings", () => {
  for (const [alias, name] of [["K8s", "Kubernetes"], ["Go", "Golang"]]) {
    for (const [before, after] of [[alias, name], [name, alias]]) {
      const proposal = "使用 " + after + " 维护服务。";
      assert.equal(addsUnsupportedJobTool(proposal, ["使用 " + before + " 实现服务。"]), false);
      assert.equal(addsUnsupportedJobTool(proposal, ["未使用 " + before + "。"]), true);
    }
  }
  assert.equal(addsUnsupportedJobTool("使用 Go 编写接口。", ["Google Cloud 和 MongoDB。"]), true);
  assert.equal(addsUnsupportedJobTool("使用 Java 开发。", ["使用 JavaScript 开发。"]), true);
});
