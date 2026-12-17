import assert from "node:assert/strict";
import test from "node:test";
import { careerTaskSourceFingerprint, createCareerTaskResume, projectResume } from "@better-me/core";
import { deliveryChecks, isEnglishAtsObjective, matchingRequirement, missingEnglishParts, previewCareerDelivery, recommendCareerFields } from "../src/lib/career-delivery";
import { getObjectivePresets } from "../src/lib/career-task-ui";
import { createInitialDocument } from "@better-me/storage";
import type { CareerTask } from "@better-me/agent-contracts";
import { resumeSaveCommand, inspectCareerTaskWorkspace } from "../src/lib/career-task-reconciliation";
import { approveCareerTaskStatement } from "../src/lib/career-task-facts";

async function scenario() {
  const doc = createInitialDocument("2026-01-01T00:00:00.000Z"), view = doc.resumeViews[0]!;
  const task: CareerTask = { id:"test-task",workspaceKey:doc.documentId!,ownerId:"synthetic",objective:"fixture",revision:4,status:"awaiting_review",
    job:{id:"j",title:"工程师",company:"合成公司",description:"合成要求"}, materials:[],directories:[],
    resume:{id:view.id,name:view.name,sourceFingerprint:await careerTaskSourceFingerprint(doc,view.id),fields:[]},
    runtimeBinding:{id:"test",label:"合成",location:"local"},budget:{maxActiveMs:60000,maxModelCalls:2,maxToolCalls:3},usage:{activeMs:0,modelCalls:1,toolCalls:1},
    evidence:[{id:"e",kind:"user_statement",sourceId:"answer",label:"本人陈述",excerpt:"我设计了测试。",hash:"test-hash"}],
    facts:[{id:"f",status:"proposed",text:"我设计了测试。",evidenceIds:["e"]}],events:[],createdAt:doc.factBase.updatedAt,updatedAt:doc.factBase.updatedAt,
    draft:{hash:"a".repeat(64),unknowns:[],patches:[{id:"p",fieldId:"hf",targetRef:{kind:"profile_headline",locale:"zh"},originalText:doc.factBase.profile.headline!.zh,
      proposedText:"一条合成改写",evidenceIds:["e"],rationale:"合成依据"}]} };
  return {doc,task};
}
test("the approved edition and its recovery command both bind the exact JD version", async () => {
  const { doc, task } = await scenario();
  task.job.version = "snapshot-one";
  const result = await createCareerTaskResume(doc, resumeSaveCommand(task, ["p"]));
  assert.equal(result.receipt.job.version, task.job.version);
  assert.equal((await inspectCareerTaskWorkspace(result.document, task, { kind: "resume" })).state, "current");
  task.job.version = "snapshot-two";
  assert.equal((await inspectCareerTaskWorkspace(result.document, task, { kind: "resume" })).state, "conflict");
});
test("an English delivery identifies remaining untranslated content, and exclusions match the durable receipt", async () => {
  const {doc,task} = await scenario();
  for (const locale of ["zh","en"] as const) {
    assert.ok(isEnglishAtsObjective(getObjectivePresets(locale).find(row => row.id === "ats")!.value));
  }
  const source = projectResume(doc.factBase, doc.resumeViews[0]!);
  const bullet = source.experiences.flatMap(item => item.claims).at(-1)!;
  assert.ok(bullet);
  const preview = previewCareerDelivery(source,task,["p"],[bullet.id]);
  assert.ok(missingEnglishParts(source).length);
  assert.ok(!preview.experiences.some(exp => exp.claims.some(item => item.id === bullet.id)));
  const {document} = await createCareerTaskResume(doc,resumeSaveCommand(task,["p"],[bullet.id]));
  assert.equal((await inspectCareerTaskWorkspace(document,task,{kind:"resume"})).state, "current");
  assert.deepEqual(projectResume(document.factBase,document.resumeViews.at(-1)!).experiences, preview.experiences);
  delete document.resumeViews.at(-1)!.careerTaskReceipt!.omittedClaimIds;
  assert.equal((await inspectCareerTaskWorkspace(document,task,{kind:"resume"})).state, "conflict");
});

function careerFields(texts: string[]) {
  return texts.map((text,index) =>
    ({id:String(index),label:"role",text,targetRef:{kind:"claim_text" as const, locale:"zh" as const, claimId:String(index),experienceId:"project"}}));
}

test("local recommendations rank relevant fields without selecting unrelated work", () => {
  const fields = careerFields(["Validated transaction retries", "Maintained CSV exports", "使用唯一约束防止重复入账"]);
  assert.deepEqual(new Set(recommendCareerFields(fields,"Payment transaction retries · 回调重复入账")), new Set(["0","2"]));
});

test("generic duties cannot crowd out concrete evidence or attach an unrelated JD quote", () => {
  const jd = "岗位职责：负责订单开发与维护。\n任职要求：Kafka、PostgreSQL。";
  const fields = careerFields(["负责公众号运营", "负责翻译说明文档", "负责招聘面试安排", "负责开发票", "维护部门通讯录",
    "开发报表", "负责核对账单", "负责沟通工作", "调试 Kafka 消费者", "为 PostgreSQL 编写索引。", "修复订单导出异常"]);
  assert.deepEqual(new Set(recommendCareerFields(fields, jd)), new Set(["8", "9", "10"]));
  assert.equal(matchingRequirement(jd, "负责招聘面试安排。"), "");
  assert.equal(matchingRequirement(jd, "维护 PostgreSQL 查询索引。"), "任职要求：Kafka、PostgreSQL。");
  assert.equal(matchingRequirement("Responsible for maintenance of payment services.", "Responsible for maintenance of email services."), "");
});

test("recommendations reserve space for distinct JD topics within the same eight visible claims", () => {
  const fields = careerFields([...Array.from({length: 9}, (_, i) => "排查 Kafka 消费异常 " + i),
    "修复库存扣减重复投递问题", "为 PostgreSQL 编写索引。"]);
  const ids = recommendCareerFields(fields, "负责 Kafka 消费异常排查。\n实现库存扣减。\n熟悉 PostgreSQL。");
  assert.equal(ids.length, 8);
  assert.ok(ids.slice(0, 3).includes("9") && ids.slice(0, 3).includes("10"));
  assert.equal(new Set(ids).size, 8);
});

test("short domain terms and punctuation-heavy technology names remain distinct", () => {
  const fields = careerFields(["处理支付回调幂等", "维护 .NET 服务", "维护 C++ 模块", "排查网络 NET 配置"]);
  const headline = {id:"header",label:"profile",text:"C++ 和 .NET",targetRef:{kind:"profile_headline" as const,locale:"zh" as const}};
  assert.deepEqual(new Set(recommendCareerFields([headline, ...fields], "熟悉幂等、.NET、C++。")), new Set(["0","1","2"]));
});

test("delivery checks only use included affirmative bullets, without skills-only, planned or denied work", () => {
  const doc = createInitialDocument();
  const resume = projectResume(doc.factBase, doc.resumeViews[0]!);
  const experience = resume.experiences[0]!;
  const texts = ["负责开发与维护。", "使用 C# 开发接口，未使用 Kafka。", "计划学习 Redis。", "Never used Kubernetes."];
  resume.experiences = [{...experience, claims: texts.map((text,i) => ({...experience.claims[0]!, id: String(i), text}))}];
  resume.skills = ["PostgreSQL"];
  const jd = "岗位职责：负责订单开发与维护。\n任职要求：C#、Kafka、PostgreSQL、Redis、Kubernetes。";
  assert.deepEqual(deliveryChecks(resume, jd).covered, ["c#"]);
  assert.deepEqual(recommendCareerFields(careerFields(texts), jd), ["1"]);
  assert.equal(matchingRequirement(jd, "尚未参与 Kafka 相关工作。"), "");
});

test("receipt recovery without a pointer or the source matches only the durable, exact approved edition and never creates a view", async () => {
  const {doc,task} = await scenario();
  const request = {kind:"resume" as const};
  assert.equal((await inspectCareerTaskWorkspace(doc,task,request)).state,"missing");
  const {document:saved,receipt} = await createCareerTaskResume(doc,resumeSaveCommand(task,["p"]));
  saved.resumeViews=saved.resumeViews.filter(v=>v.id!==task.resume.id);
  const before=structuredClone(saved);
  assert.deepEqual(await inspectCareerTaskWorkspace(saved,task,request),{state:"current",receipt:{versionId:receipt.resumeId,receiptId:receipt.id,draftHash:task.draft!.hash,approvedPatchIds:["p"]}});
  assert.deepEqual(saved,before);
  assert.equal((await inspectCareerTaskWorkspace(saved,task,{kind:"resume",hint:{versionId:"someone-else",draftHash:task.draft!.hash,approvedPatchIds:["p"]}})).state,"conflict");
  assert.equal((await inspectCareerTaskWorkspace(saved,task,{kind:"resume",hint:{versionId:receipt.resumeId,draftHash:task.draft!.hash,approvedPatchIds:["wrong-patch"]}})).state,"conflict");
  const changed=structuredClone(task);changed.draft!.patches[0]!.proposedText="另一条未获批准的描述";
  assert.equal((await inspectCareerTaskWorkspace(saved,changed,request)).state,"conflict");
  assert.equal((await inspectCareerTaskWorkspace(saved,{...task,workspaceKey:"unrelated"},request)).state,"conflict");
  saved.resumeViews[0]!.name="后来重命名";
  assert.equal((await inspectCareerTaskWorkspace(saved,task,request)).state,"edited");
  saved.resumeViews=[];
  assert.equal((await inspectCareerTaskWorkspace(saved,task,request)).state,"missing");
});
test("a fact pointer is not proof: a restored away, amended, superseded, or wrong-source statement cannot be acknowledged",async()=>{
  const {doc,task}=await scenario(), query={kind:"fact" as const,factId:"f"};
  assert.equal((await inspectCareerTaskWorkspace(doc,task,query)).state,"missing");
  doc.factBase=approveCareerTaskStatement(doc.factBase,task,"f");
  assert.equal((await inspectCareerTaskWorkspace(doc,task,query)).state,"current");
  const entry=doc.factBase.personalStatements![0]!;
  doc.factBase.personalStatements!.push({...entry,id:"replacement",supersedes:entry.id});
  assert.equal((await inspectCareerTaskWorkspace(doc,task,query)).state,"edited");
  doc.factBase.personalStatements!.pop();entry.evidence[0]!.hash="different-content";
  assert.equal((await inspectCareerTaskWorkspace(doc,task,query)).state,"conflict");
});
