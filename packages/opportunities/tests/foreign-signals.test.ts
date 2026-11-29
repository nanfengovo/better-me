import assert from "node:assert/strict";
import test from "node:test";
import {
  extractForeignDecisionSignals,
  FOREIGN_SIGNAL_LIMITS,
  ForeignDecisionSignalsSchema,
  hasForeignDecisionSignals,
  matchesForeignSignalFilters,
  matchesRemoteEligibleRegionGroups,
  remoteEligibilityGroups,
} from "../src/foreign-signals.js";

function assertValidQuotes(input: { title: string; description: string }, signals: ReturnType<typeof extractForeignDecisionSignals>) {
  const parsed = ForeignDecisionSignalsSchema.safeParse(signals);
  assert.equal(parsed.success, true, parsed.success ? undefined : JSON.stringify(parsed.error.issues));
  for (const field of [signals.employment, signals.workArrangement, signals.english, signals.teamRole]) {
    if (!field) continue;
    assert.ok(field.quote.length >= 1 && field.quote.length <= FOREIGN_SIGNAL_LIMITS.quoteLength, `quote length ${field.quote.length}`);
    assert.ok(
      input.title.includes(field.quote) || input.description.includes(field.quote),
      `quote must be a verbatim substring of title or description: ${JSON.stringify(field.quote)}`,
    );
  }
}

test("employment signals: FTE vs contractor in Chinese & English, contractor precedence, and guards", () => {
  const fteZh = { title: "高级后端工程师（正编）", description: "公司直签劳动合同，正式编制。" };
  const fteZhSignals = extractForeignDecisionSignals(fteZh);
  assertValidQuotes(fteZh, fteZhSignals);
  assert.equal(fteZhSignals.employment?.value, "fte");

  const fteNonOutsource = { title: "Java 开发工程师", description: "本岗位非外包，直接签订劳动合同。" };
  const fteNonOutsourceSignals = extractForeignDecisionSignals(fteNonOutsource);
  assertValidQuotes(fteNonOutsource, fteNonOutsourceSignals);
  assert.equal(fteNonOutsourceSignals.employment?.value, "fte");

  const fteEn = { title: "Staff Engineer", description: "This is a full-time, permanent role with equity." };
  const fteEnSignals = extractForeignDecisionSignals(fteEn);
  assertValidQuotes(fteEn, fteEnSignals);
  assert.equal(fteEnSignals.employment?.value, "fte");

  const ftePermanentRemote = { title: "Platform Engineer", description: "Permanent remote role across APAC." };
  const ftePermanentRemoteSignals = extractForeignDecisionSignals(ftePermanentRemote);
  assertValidQuotes(ftePermanentRemote, ftePermanentRemoteSignals);
  assert.equal(ftePermanentRemoteSignals.employment?.value, "fte");
  assert.equal(ftePermanentRemoteSignals.workArrangement?.value, "remote");

  const contractorZh = { title: "Java 工程师（外包）", description: "福利待遇对标正式员工，本岗位性质为人力外包，驻场办公。" };
  const contractorZhSignals = extractForeignDecisionSignals(contractorZh);
  assertValidQuotes(contractorZh, contractorZhSignals);
  assert.equal(contractorZhSignals.employment?.value, "contractor", "explicit contractor must override FTE benefits wording");

  const contractorEn = { title: "Frontend Engineer (Contractor)", description: "Employed through a vendor on a 12-month contract position." };
  const contractorEnSignals = extractForeignDecisionSignals(contractorEn);
  assertValidQuotes(contractorEn, contractorEnSignals);
  assert.equal(contractorEnSignals.employment?.value, "contractor");

  const clientSite = { title: "实施工程师", description: "需外派至客户现场办公，配合系统交付。" };
  const clientSiteSignals = extractForeignDecisionSignals(clientSite);
  assertValidQuotes(clientSite, clientSiteSignals);
  assert.equal(clientSiteSignals.employment?.value, "contractor");

  // Negative & guard cases: client outsourcing service, vendor management, internship conversion, uncertainty
  const guards = [
    { title: "外包管理经理", description: "负责管理外包团队和供应商考核。" },
    { title: "交付架构师", description: "为客户提供外包服务与驻场服务解决方案。" },
    { title: "Platform Engineer", description: "We build an outsourcing platform and vendor management software for our clients." },
    { title: "后端实习生", description: "表现优秀可转为正式员工，与正式员工同等福利。" },
    { title: "高级工程师", description: "是否外包待确认？可能需要驻场。" },
    { title: "Senior Engineer", description: "Vendor management: manage vendor resources across teams." },
    { title: "Java 工程师（非外包）", description: "不接受外包，外包勿扰。" },
  ];
  for (const input of guards) {
    const signals = extractForeignDecisionSignals(input);
    assertValidQuotes(input, signals);
    assert.notEqual(signals.employment?.value, "contractor", `should not tag contractor for: ${input.title} / ${input.description}`);
  }
  assert.equal(extractForeignDecisionSignals(guards[6]!).employment?.value, "fte");
});

test("workArrangement signals: remote, hybrid with day counts, on-site, negations and product guards", () => {
  const hybridEn = { title: "Senior Software Engineer", description: "Work mode: Hybrid 3 days in office, 2 days remote." };
  const hybridEnSignals = extractForeignDecisionSignals(hybridEn);
  assertValidQuotes(hybridEn, hybridEnSignals);
  assert.equal(hybridEnSignals.workArrangement?.value, "hybrid");
  assert.equal(hybridEnSignals.workArrangement?.daysInOffice, 3);
  assert.equal(hybridEnSignals.workArrangement?.daysRemote, 2);

  const hybridZh = { title: "前端开发", description: "支持混合办公模式，每周 2 天 WFH，每周3天到岗。" };
  const hybridZhSignals = extractForeignDecisionSignals(hybridZh);
  assertValidQuotes(hybridZh, hybridZhSignals);
  assert.equal(hybridZhSignals.workArrangement?.value, "hybrid");
  assert.equal(hybridZhSignals.workArrangement?.daysInOffice, 3);
  assert.equal(hybridZhSignals.workArrangement?.daysRemote, 2);

  const hybridRange = { title: "Backend Engineer", description: "Hybrid (2-3 days in office per week)." };
  const hybridRangeSignals = extractForeignDecisionSignals(hybridRange);
  assertValidQuotes(hybridRange, hybridRangeSignals);
  assert.equal(hybridRangeSignals.workArrangement?.value, "hybrid");
  assert.equal(hybridRangeSignals.workArrangement?.daysInOffice, undefined, "ranged days should not pick an arbitrary integer");

  const remoteEn = { title: "Distributed Systems Engineer (Remote - APAC)", description: "100% remote role across Asia Pacific." };
  const remoteEnSignals = extractForeignDecisionSignals(remoteEn);
  assertValidQuotes(remoteEn, remoteEnSignals);
  assert.equal(remoteEnSignals.workArrangement?.value, "remote");

  const remoteZh = { title: "全栈工程师", description: "本岗位支持长期全远程办公。" };
  const remoteZhSignals = extractForeignDecisionSignals(remoteZh);
  assertValidQuotes(remoteZh, remoteZhSignals);
  assert.equal(remoteZhSignals.workArrangement?.value, "remote");

  const onsiteNegatedZh = { title: "算法工程师", description: "不接受远程办公，需每天到岗坐班。" };
  const onsiteNegatedZhSignals = extractForeignDecisionSignals(onsiteNegatedZh);
  assertValidQuotes(onsiteNegatedZh, onsiteNegatedZhSignals);
  assert.equal(onsiteNegatedZhSignals.workArrangement?.value, "on-site");

  const onsiteNegatedEn = { title: "Hardware Engineer", description: "Remote work is not possible. This is an on-site role." };
  const onsiteNegatedEnSignals = extractForeignDecisionSignals(onsiteNegatedEn);
  assertValidQuotes(onsiteNegatedEn, onsiteNegatedEnSignals);
  assert.equal(onsiteNegatedEnSignals.workArrangement?.value, "on-site");

  // Product / service / negation guards: must NOT emit remote or hybrid
  const productGuards = [
    { title: "IoT Engineer", description: "Build our remote monitoring product and hybrid cloud infrastructure for enterprise clients." },
    { title: "云原生工程师", description: "负责远程运维平台、远程控制设备与混合云架构研发。" },
    { title: "Field Engineer", description: "Provide on-site support and customer visits for industrial equipment." },
    { title: "后端工程师", description: "是否支持远程办公视情况待定？无需坐班。" },
  ];
  for (const input of productGuards) {
    const signals = extractForeignDecisionSignals(input);
    assertValidQuotes(input, signals);
    assert.equal(signals.workArrangement, undefined, `must not misclassify product/uncertain text: ${input.description}`);
  }
});

test("english signals: working-env beats reading-writing, negations and preference-only guards", () => {
  const workingZh = { title: "系统架构师", description: "英语作为日常工作语言，向海外总部经理汇报，同时需阅读英文技术文档。" };
  const workingZhSignals = extractForeignDecisionSignals(workingZh);
  assertValidQuotes(workingZh, workingZhSignals);
  assert.equal(workingZhSignals.english?.value, "working-env", "working-env takes precedence over reading-writing");

  const workingEn = { title: "Staff Engineer", description: "Report directly to a global director and collaborate daily with international teams." };
  const workingEnSignals = extractForeignDecisionSignals(workingEn);
  assertValidQuotes(workingEn, workingEnSignals);
  assert.equal(workingEnSignals.english?.value, "working-env");

  const rwZh = { title: "C++ 工程师", description: "要求英语读写流畅，能够阅读英文技术文档，CET-6。" };
  const rwZhSignals = extractForeignDecisionSignals(rwZh);
  assertValidQuotes(rwZh, rwZhSignals);
  assert.equal(rwZhSignals.english?.value, "reading-writing");

  const rwEn = { title: "Embedded Engineer", description: "Able to read and write technical documentation in English." };
  const rwEnSignals = extractForeignDecisionSignals(rwEn);
  assertValidQuotes(rwEn, rwEnSignals);
  assert.equal(rwEnSignals.english?.value, "reading-writing");

  const negatedOrOptional = [
    { title: "后端工程师", description: "无需英语，不要求英文口语。" },
    { title: "前端工程师", description: "英文口语流利者优先，英语读写作为加分项。" },
    { title: "Software Engineer", description: "Fluent English is a plus. No English required." },
  ];
  for (const input of negatedOrOptional) {
    const signals = extractForeignDecisionSignals(input);
    assertValidQuotes(input, signals);
    assert.equal(signals.english, undefined, `optional/negated English must stay omitted: ${input.description}`);
  }
});

test("teamRole signals: rnd-center, global-support, regional-sales, and product-title guards", () => {
  const rnd = { title: "Senior Backend Engineer", description: "Join our Shanghai R&D center building core distributed storage." };
  const rndSignals = extractForeignDecisionSignals(rnd);
  assertValidQuotes(rnd, rndSignals);
  assert.equal(rndSignals.teamRole?.value, "rnd-center");

  const support = { title: "售前解决方案架构师", description: "协助客户进行技术方案验证。" };
  const supportSignals = extractForeignDecisionSignals(support);
  assertValidQuotes(support, supportSignals);
  assert.equal(supportSignals.teamRole?.value, "global-support");

  const sales = { title: "华东区大客户销售经理", description: "负责华东区域销售与市场开拓。" };
  const salesSignals = extractForeignDecisionSignals(sales);
  assertValidQuotes(sales, salesSignals);
  assert.equal(salesSignals.teamRole?.value, "regional-sales");

  const salesSystemDev = { title: "销售系统开发工程师", description: "负责内部 CRM 后端接口开发。" };
  const salesSystemSignals = extractForeignDecisionSignals(salesSystemDev);
  assertValidQuotes(salesSystemDev, salesSystemSignals);
  assert.equal(salesSystemSignals.teamRole, undefined, "building sales software is not a sales team role");
});

test("long sentence quotes stay verbatim substrings within quote length limits", () => {
  const prefix = "a".repeat(160);
  const suffix = "b".repeat(160);
  const input = { title: "Engineer", description: `${prefix} Hybrid 3 days in office ${suffix}` };
  const signals = extractForeignDecisionSignals(input);
  assertValidQuotes(input, signals);
  assert.equal(signals.workArrangement?.value, "hybrid");
  assert.equal(signals.workArrangement?.daysInOffice, 3);
  assert.ok(signals.workArrangement!.quote.includes("Hybrid 3 days in office"));
});

test("hasForeignDecisionSignals, matchesForeignSignalFilters, and remoteEligibilityGroups", () => {
  assert.equal(hasForeignDecisionSignals(undefined), false);
  assert.equal(hasForeignDecisionSignals({}), false);

  const contractor = extractForeignDecisionSignals({ title: "开发（外包）", description: "Hybrid 2 days in office." });
  const fte = extractForeignDecisionSignals({ title: "高级开发（正编）", description: "英语作为工作语言，上海研发中心。" });
  const unknown = extractForeignDecisionSignals({ title: "开发工程师", description: "负责后端服务。" });

  assert.equal(hasForeignDecisionSignals(fte), true);
  assert.equal(hasForeignDecisionSignals(unknown), false);

  assert.equal(matchesForeignSignalFilters(contractor, { employmentSignals: ["exclude-contractor"] }), false);
  assert.equal(matchesForeignSignalFilters(fte, { employmentSignals: ["exclude-contractor"] }), true);
  assert.equal(matchesForeignSignalFilters(unknown, { employmentSignals: ["exclude-contractor"] }), true);
  assert.equal(matchesForeignSignalFilters(fte, { employmentSignals: ["fte"] }), true);
  assert.equal(matchesForeignSignalFilters(unknown, { employmentSignals: ["fte"] }), false);
  assert.equal(matchesForeignSignalFilters(unknown, { employmentSignals: ["fte", "exclude-contractor"] }), false);
  assert.equal(matchesForeignSignalFilters(contractor, { employmentSignals: ["contractor", "exclude-contractor"] }), false);
  assert.equal(matchesForeignSignalFilters(fte, { englishSignals: ["working-env"], teamRoleSignals: ["rnd-center"] }), true);

  assert.deepEqual(
    [...remoteEligibilityGroups({ remoteEligibleRegions: ["China", "APAC"] }, [])].sort(),
    ["APAC", "CN"],
  );
  assert.equal(matchesRemoteEligibleRegionGroups({ remoteEligibleRegions: ["Worldwide"] }, [], ["china-apac"]), true);
  assert.equal(matchesRemoteEligibleRegionGroups({ remoteEligibleRegions: ["US Only"] }, [], ["china-apac"]), false);
  assert.equal(
    matchesRemoteEligibleRegionGroups({ remoteEligibleRegions: [] }, [{ kind: "remote-region", countryCode: "SG", raw: "Remote - SG" }], ["china-apac"]),
    true,
  );
  assert.equal(
    matchesRemoteEligibleRegionGroups({ remoteEligibleRegions: [] }, [{ kind: "office", countryCode: "CN", raw: "上海" }], ["china-apac"]),
    false,
    "office locations must never count as remote eligibility",
  );
});
